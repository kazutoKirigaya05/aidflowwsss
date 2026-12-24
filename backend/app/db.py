"""Database engine and session.

SQLite by default, so it runs with nothing installed. Point `DATABASE_URL` at
Postgres (`postgresql://user:pass@host/db`, as Supabase shows it) and the same
models work.
"""

from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Iterator, Optional

from sqlalchemy import URL, Connection, create_engine, event, inspect, make_url, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings


class Base(DeclarativeBase):
    pass


def utcnow() -> datetime:
    """Naive UTC, so SQLite and Postgres store the same thing."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def make_engine(url: str):
    if url.startswith("sqlite"):
        if ":memory:" not in url:
            path = url.split("///", 1)[-1]
            from pathlib import Path

            Path(path).parent.mkdir(parents=True, exist_ok=True)
        engine = create_engine(url, connect_args={"check_same_thread": False})

        @event.listens_for(engine, "connect")
        def _sqlite_pragmas(dbapi_conn, _):
            cursor = dbapi_conn.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.close()

        return engine
    address = postgres_address(url)
    schema = schema_for(address.host)
    return create_engine(
        address,
        # A paused function wakes up with dead connections; check before use.
        pool_pre_ping=True, pool_size=5, max_overflow=5, pool_recycle=300, pool_timeout=10,
        # Supabase's pooler hands each transaction to a different connection,
        # so statements prepared on one aren't there on the next.
        connect_args={"prepare_threshold": None, "connect_timeout": 10},
        execution_options={"schema_translate_map": {None: schema}} if schema else {},
    )


def postgres_address(url: str) -> URL:
    """Takes the address as Supabase or Vercel shows it: names the driver, and
    drops settings meant for other tools (`pgbouncer=true`, `supa=...`)."""
    address = make_url(url.strip().strip("\"'"))
    query = {k: v for k, v in address.query.items() if k in ("sslmode", "sslrootcert", "options", "application_name")}
    if is_supabase(address.host):
        query.setdefault("sslmode", "require")
    return address.set(drivername="postgresql+psycopg", query=query)


def is_supabase(host: Optional[str]) -> bool:
    return (host or "").endswith((".supabase.com", ".supabase.co"))


def schema_for(host: Optional[str]) -> Optional[str]:
    """Supabase can publish the `public` schema as a web API. These tables hold
    names, addresses and medical details, so they go in one it doesn't."""
    return os.environ.get("AIDFLOW_DB_SCHEMA", "").strip() or ("aidflow" if is_supabase(host) else None)


engine = make_engine(settings.database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    from . import models  # noqa: F401  (registers the tables)

    schema = (engine.get_execution_options().get("schema_translate_map") or {}).get(None)
    with engine.begin() as conn:
        if engine.dialect.name == "postgresql":
            if not _missing(conn, schema):
                return
            # Several copies of the function can start at once; one does the work.
            conn.execute(text("SELECT pg_advisory_xact_lock(727101)"))
            if schema:
                conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
        Base.metadata.create_all(conn)
        add_missing_columns(conn, schema)


def _missing(conn: Connection, schema: Optional[str]) -> bool:
    """Whether any table or column isn't there yet, in one quick query."""
    there = set(conn.execute(
        text("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = "
             "COALESCE(:schema, current_schema())"), {"schema": schema},
    ).tuples())
    return any((t.name, c.name) not in there for t in Base.metadata.sorted_tables for c in t.columns)


def add_missing_columns(conn: Connection, schema: Optional[str] = None) -> None:
    """Adds columns that newer code defines to tables an older version made.

    Enough for this app's additive changes, so an existing database keeps its
    data. Renames and type changes would need a real migration tool (Alembic).
    """
    inspector = inspect(conn)
    for table in Base.metadata.sorted_tables:
        name = f'"{schema}".{table.name}' if schema else table.name
        existing = {c["name"] for c in inspector.get_columns(table.name, schema=schema)}
        for column in table.columns:
            if column.name in existing:
                continue
            kind = column.type.compile(dialect=engine.dialect)
            conn.execute(text(f'ALTER TABLE {name} ADD COLUMN "{column.name}" {kind}'))
            default = column.default.arg if column.default is not None else None
            if default is not None and not callable(default):
                conn.execute(text(f'UPDATE {name} SET "{column.name}" = :v'), {"v": default})


def lock(db: Session, name: int) -> None:
    """Holds a lock until this transaction ends. SQLite already lets only one
    transaction write at a time."""
    if engine.dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(:n)"), {"n": name})
