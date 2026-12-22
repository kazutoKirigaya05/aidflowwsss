"""Photo storage on local disk. Swap `save`/`load`/`delete` for S3 or similar
when this runs somewhere other than one machine."""

from __future__ import annotations

from pathlib import Path
from typing import Optional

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


def save(request_id: str, photo_id: str, data: bytes, content_type: str) -> str:
    key = f"{request_id}/{photo_id}.{EXTENSIONS[content_type]}"
    path = _path(key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return key


def load(key: str) -> Optional[bytes]:
    path = _path(key)
    return path.read_bytes() if path.exists() else None


def delete(key: str) -> None:
    path = _path(key)
    if path.exists():
        path.unlink()
