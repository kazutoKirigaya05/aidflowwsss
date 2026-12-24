import os
import tempfile

import pytest

_tmp = tempfile.mkdtemp(prefix="aidflow-test-")
# Set AIDFLOW_TEST_DATABASE_URL to an empty Postgres database to test against it.
os.environ["DATABASE_URL"] = os.environ.get("AIDFLOW_TEST_DATABASE_URL") or f"sqlite:///{_tmp}/test.sqlite3"
os.environ["AIDFLOW_PHOTO_DIR"] = f"{_tmp}/photos"
os.environ["AIDFLOW_COORDINATOR_KEY"] = "test-coordinator-key"
os.environ["AIDFLOW_SECRET"] = "test-secret"
os.environ["AIDFLOW_DEV_MODE"] = "1"
for key in ("TWILIO_ACCOUNT_SID", "SMTP_HOST", "AIDFLOW_ALERT_PHONES", "AIDFLOW_ALERT_EMAILS",
            "VERCEL", "SUPABASE_URL", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY", "AIDFLOW_SETUP_CODE"):
    os.environ.pop(key, None)

from fastapi.testclient import TestClient  # noqa: E402

from app.limits import window  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(scope="session")
def client():
    # A browser on the server's own computer, where dev mode shows codes.
    with TestClient(app, client=("127.0.0.1", 50000)) as c:
        yield c


@pytest.fixture(autouse=True)
def fresh_limits():
    window.reset()


COORD = {"Authorization": "Bearer test-coordinator-key"}


def sign_in(client, phone, profile=None, token=None):
    r = client.post("/v1/auth/start", json={"channel": "phone", "destination": phone})
    assert r.status_code == 200, r.text
    start = r.json()
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    r = client.post(
        "/v1/auth/verify",
        json={"challenge_id": start["challenge_id"], "code": start["dev_code"], "profile": profile},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    return r.json()


def auth(token):
    return {"Authorization": f"Bearer {token}"}
