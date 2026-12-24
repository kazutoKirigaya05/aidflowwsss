"""Photo storage: a private Supabase bucket when one is set up, else local disk.

The bucket is never public. Photos only leave through this API, which checks
who is asking."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path
from typing import Optional, Tuple

from .config import settings

SIGNATURES = (
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"\x89PNG\r\n\x1a\n", "image/png"),
)


def sniff(data: bytes) -> Optional[str]:
    """The image type from the bytes themselves, never from what a client claims."""
    for magic, content_type in SIGNATURES:
        if data.startswith(magic):
            return content_type
    # HEIC/HEIF: an ISO-BMFF `ftyp` box with a HEIF brand.
    if len(data) >= 12 and data[4:8] == b"ftyp" and data[8:12] in {
        b"heic", b"heix", b"hevc", b"heim", b"heis", b"mif1", b"msf1",
    }:
        return "image/heic"
    return None


EXTENSIONS = {"image/jpeg": "jpg", "image/png": "png", "image/heic": "heic"}


def _path(key: str) -> Path:
    path = (settings.photo_dir / key).resolve()
    if settings.photo_dir.resolve() not in path.parents:
        raise ValueError("bad storage key")
    return path


def in_bucket() -> bool:
    return bool(settings.supabase_url and settings.supabase_key)


def _bucket(method: str, path: str, data: Optional[bytes] = None, content_type: str = "") -> Tuple[int, bytes]:
    headers = {"apikey": settings.supabase_key, "Authorization": f"Bearer {settings.supabase_key}"}
    if content_type:
        headers["Content-Type"] = content_type
    call = urllib.request.Request(f"{settings.supabase_url}/storage/v1/{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(call, timeout=20) as answer:
            return answer.status, answer.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def _create_bucket() -> None:
    body = json.dumps({"id": settings.photo_bucket, "name": settings.photo_bucket, "public": False}).encode()
    status, answer = _bucket("POST", "bucket", body, "application/json")
    # Another copy of the server may have just made it.
    if status >= 300 and b"already exists" not in answer.lower() and b"duplicate" not in answer.lower():
        raise RuntimeError(f"Couldn't create the photo bucket ({status}): {answer[:300]!r}")


def save(request_id: str, photo_id: str, data: bytes, content_type: str) -> str:
    key = f"{request_id}/{photo_id}.{EXTENSIONS[content_type]}"
    if in_bucket():
        path = f"object/{settings.photo_bucket}/{key}"
        status, answer = _bucket("POST", path, data, content_type)
        if status >= 300 and b"bucket not found" in answer.lower():
            _create_bucket()
            status, answer = _bucket("POST", path, data, content_type)
        if status >= 300:
            raise RuntimeError(f"Couldn't store the photo ({status}): {answer[:300]!r}")
        return key
    path = _path(key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return key


def load(key: str) -> Optional[bytes]:
    if in_bucket():
        status, answer = _bucket("GET", f"object/authenticated/{settings.photo_bucket}/{key}")
        if status == 200:
            return answer
        if status in (400, 404):  # Storage says 400 for a file that isn't there.
            return None
        raise RuntimeError(f"Couldn't read a photo ({status}): {answer[:300]!r}")
    path = _path(key)
    return path.read_bytes() if path.exists() else None


def delete(key: str) -> None:
    if in_bucket():
        status, answer = _bucket("DELETE", f"object/{settings.photo_bucket}/{key}")
        if status >= 300 and status not in (400, 404):
            raise RuntimeError(f"Couldn't delete a photo ({status}): {answer[:300]!r}")
        return
    path = _path(key)
    if path.exists():
        path.unlink()
