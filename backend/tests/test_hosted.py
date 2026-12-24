"""Running on Vercel with Supabase: nothing on disk, many copies of the app."""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from app import limits, main, photos
from app.config import settings
from app.db import postgres_address, schema_for
from app.models import Coordinator

from .conftest import auth
from .test_api import tiny_png
from .test_launch import from_address


@pytest.fixture()
def bucket(monkeypatch):
    """Just enough of Supabase Storage: no bucket until someone makes one."""
    files, buckets, seen = {}, [], []

    class Storage(BaseHTTPRequestHandler):
        def answer(self, status, body=b"{}"):
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def handle_any(self):
            data = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            seen.append(self.headers.get("apikey"))
            path = self.path.removeprefix("/storage/v1/")
            if path == "bucket":
                buckets.append(json.loads(data))
                return self.answer(200)
            key = path.removeprefix("object/").removeprefix("authenticated/")
            if self.command == "POST":
                if not buckets:
                    return self.answer(400, b'{"error":"Bucket not found"}')
                files[key] = data
                return self.answer(200)
            if key not in files:
                return self.answer(400, b'{"error":"not_found"}')
            if self.command == "DELETE":
                del files[key]
                return self.answer(200)
            self.answer(200, files[key])

        do_GET = do_POST = do_DELETE = handle_any
        log_message = lambda *_: None  # noqa: E731

    server = ThreadingHTTPServer(("127.0.0.1", 0), Storage)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(settings, "supabase_url", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setattr(settings, "supabase_key", "sb_secret_test")
    yield files, buckets, seen
    server.shutdown()


def test_photos_live_in_a_private_bucket(client, bucket):
    from .test_api import REQUEST

    files, buckets, seen = bucket
    h = auth(client.post("/v1/auth/guest").json()["token"])
    rid = client.post("/v1/requests", headers=h, json=REQUEST).json()["id"]
    p = client.post(f"/v1/requests/{rid}/photos", headers=h, content=tiny_png())
    assert p.status_code == 201 and buckets[0]["public"] is False
    url = f"/v1/requests/{rid}/photos/{p.json()['id']}"
    assert client.get(url, headers=h).content == tiny_png() == list(files.values())[0]
    assert set(seen) == {"sb_secret_test"}
    assert client.delete(url, headers=h).status_code == 204 and not files
    assert photos.load("gone/gone.png") is None


@pytest.mark.parametrize("given", [
    "postgresql://postgres.abc:p%40ss@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
    "postgres://postgres.abc:p%40ss@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require&supa=x&pgbouncer=true",
])
def test_supabase_address(given, monkeypatch):
    monkeypatch.delenv("AIDFLOW_DB_SCHEMA", raising=False)
    a = postgres_address(given)
    assert a.drivername == "postgresql+psycopg" and a.password == "p@ss" and dict(a.query) == {"sslmode": "require"}
    # Not in `public`, which Supabase can publish as a web API.
    assert schema_for(a.host) == "aidflow" and schema_for("db.example.org") is None


def test_shared_limits(client, monkeypatch):
    w = limits.SharedWindow()
    w.reset()
    results = []
    threads = [threading.Thread(target=lambda: results.append(w.take("k", 3, 60))) for _ in range(8)]
    if limits.SessionLocal.kw["bind"].dialect.name == "postgresql":
        [t.start() for t in threads]
        [t.join() for t in threads]
    else:
        [t.run() for t in threads]
    assert sorted(results) == [False] * 5 + [True] * 3
    assert w.count("k", 60) == 3 and w.count("other", 60) == 0
    w.clear("k")
    assert w.take("k", 1, 60)
    w.reset()


def test_address_comes_from_vercel(monkeypatch):
    from starlette.requests import Request

    from app.security import is_local

    r = Request({"type": "http", "client": ("127.0.0.1", 1), "headers": [(b"x-vercel-forwarded-for", b"203.0.113.9")]})
    monkeypatch.setattr(settings, "serverless", True)
    assert limits.address(r) == "203.0.113.9" and not is_local(r)


def test_setup_code(client, monkeypatch):
    from app.routes import dashboard

    monkeypatch.setattr(dashboard, "has_coordinators", lambda db: False)
    far = from_address("203.0.113.20")
    body = {"full_name": "First Person", "email": "first@example.org", "password": "long enough password"}
    assert far.get("/v1/dashboard/setup").json()["setup_needs_code"] is False
    assert far.post("/v1/dashboard/auth/setup", json=body).status_code == 403
    monkeypatch.setattr(settings, "setup_code", "blue-otter-lantern")
    assert far.get("/v1/dashboard/setup").json()["setup_needs_code"] is True
    assert far.post("/v1/dashboard/auth/setup", json=body).status_code == 403
    assert far.post("/v1/dashboard/auth/setup", json=dict(body, setup_code="nope")).status_code == 403
    r = far.post("/v1/dashboard/auth/setup", json=dict(body, setup_code="blue-otter-lantern"))
    assert r.status_code == 200
    # Leave the other tests with the coordinators they expect.
    with limits.SessionLocal() as db:
        db.delete(db.get(Coordinator, r.json()["coordinator"]["id"]))
        db.commit()


def test_unfinished_hosting_says_what_is_missing(monkeypatch):
    monkeypatch.setattr(main, "started", False)
    monkeypatch.setattr(settings, "database_url", "sqlite:///x")
    assert "DATABASE_URL" in main.serverless_problem()
    monkeypatch.setattr(settings, "database_url", "postgresql://x")
    assert "SUPABASE_SECRET_KEY" in main.serverless_problem()
