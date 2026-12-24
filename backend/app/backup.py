"""Backups of the SQLite database and the photos.

Each run writes a dated, compressed copy of the database, checked before it is
kept, and copies photos it hasn't copied yet. Photos never change once saved,
so one mirrored folder serves every dated database. It is safe to run while
the server is taking requests.
"""

from __future__ import annotations

import gzip
import os
import shutil
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from sqlalchemy.engine import make_url

from .config import settings

PREFIX = "aidflow-"
SUFFIX = ".sqlite3.gz"


def database_file() -> Path:
    url = make_url(settings.database_url)
    if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
        raise RuntimeError("This backs up SQLite only. For Postgres, use pg_dump or your host's backups.")
    return Path(url.database)


def _check(path: Path) -> None:
    with closing(sqlite3.connect(path)) as db:
        result = db.execute("PRAGMA integrity_check").fetchone()[0]
    if result != "ok":
        raise RuntimeError(f"The database copy is damaged: {result}")


def _copy_photos(source: Path, target: Path) -> int:
    copied = 0
    if not source.is_dir():
        return 0
    for photo in source.rglob("*"):
        if not photo.is_file():
            continue
        to = target / photo.relative_to(source)
        try:
            if to.exists() and to.stat().st_size == photo.stat().st_size:
                continue
            to.parent.mkdir(parents=True, exist_ok=True)
            part = to.with_name(to.name + ".part")
            shutil.copy2(photo, part)
            os.replace(part, to)
            copied += 1
        except FileNotFoundError:
            continue  # Its requester deleted it just now.
    return copied


def backup(folder: Path, keep: int = 14) -> Path:
    """Returns the new database copy. Keeps the newest `keep` of them."""
    source = database_file()
    if not source.exists():
        raise RuntimeError(f"There's no database at {source}.")
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    final = folder / f"{PREFIX}{stamp}{SUFFIX}"
    raw, packed = folder / f".{stamp}.sqlite3", folder / f".{stamp}.gz"
    try:
        # SQLite's own online backup: a consistent copy, even mid-write.
        with closing(sqlite3.connect(source)) as live, closing(sqlite3.connect(raw)) as copy:
            live.backup(copy)
            copy.execute("PRAGMA journal_mode=DELETE")
        _check(raw)
        with open(raw, "rb") as src, gzip.open(packed, "wb") as dst:
            shutil.copyfileobj(src, dst)
        _copy_photos(settings.photo_dir, folder / "photos")
        os.replace(packed, final)
    finally:
        raw.unlink(missing_ok=True)
        packed.unlink(missing_ok=True)
    for old in sorted(folder.glob(f"{PREFIX}*{SUFFIX}"))[:-max(1, keep)]:
        old.unlink()
    return final


def newest(folder: Path) -> Optional[Path]:
    copies = sorted(folder.glob(f"{PREFIX}*{SUFFIX}"))
    return copies[-1] if copies else None


def restore(copy: Path) -> Optional[Path]:
    """Puts a backup in place. Stop the server first. The database it replaces
    is moved aside, not deleted; returns where to."""
    target = database_file()
    target.parent.mkdir(parents=True, exist_ok=True)
    incoming = target.with_name(target.name + ".incoming")
    try:
        with gzip.open(copy, "rb") as src, open(incoming, "wb") as dst:
            shutil.copyfileobj(src, dst)
        _check(incoming)
        aside = None
        if target.exists():
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            aside = target.with_name(f"{target.name}.before-restore-{stamp}")
            # The -wal file holds recent writes, so it has to move along.
            for extra in ("-wal", "-shm", ""):
                part = Path(f"{target}{extra}")
                if part.exists():
                    os.replace(part, f"{aside}{extra}")
        os.replace(incoming, target)
    finally:
        incoming.unlink(missing_ok=True)
    _copy_photos(copy.parent / "photos", settings.photo_dir)
    return aside
