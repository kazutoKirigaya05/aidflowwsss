"""What has to hold before real people use this: codes stay private, dangers
are recognized, floods are bounded, and backups restore."""

import logging
import re
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import backup, limits, notify
from app.config import DEFAULT_SECRET, settings
from app.main import app, startup
from app.triage import suggest

from .conftest import auth
from .test_api import REQUEST
from .test_dashboard import PASSWORD, coordinator

LOGIN = "/v1/dashboard/auth/login"


def from_address(host):
    return TestClient(app, client=(host, 40000))


def guest(client):
    r = client.post("/v1/auth/guest")
    assert r.status_code == 200, r.text
    return auth(r.json()["token"])


# MARK: - Codes


def test_dev_codes_only_reach_this_computer(client):
    body = {"channel": "phone", "destination": "3175550901"}
    assert client.post("/v1/auth/start", json=body).json()["dev_code"]
    assert from_address("192.168.1.20").post("/v1/auth/start", json=body).json()["dev_code"] is None
    # A tunnel or proxy on this computer, passing on a stranger's request.
    proxied = client.post("/v1/auth/start", json=body, headers={"X-Forwarded-For": "203.0.113.9"})
    assert proxied.json()["dev_code"] is None


def test_production_never_shows_or_logs_codes(client, monkeypatch, caplog):
    coordinator(client)
    monkeypatch.setattr(settings, "dev_mode", False)
    caplog.set_level(logging.INFO)
    r = client.post("/v1/auth/start", json={"channel": "phone", "destination": "3175550902"})
    assert r.status_code == 503
    r = client.post("/v1/dashboard/auth/forgot", json={"email": "serena@example.org"})
    assert r.json() == {"sent": False, "email_set_up": False}
    notify.send_email("a@example.org", "Hi", "Your code is 123456")
    assert not re.search(r"code is \d{6}", caplog.text)


def test_production_needs_a_secret(monkeypatch):
    monkeypatch.setattr(settings, "dev_mode", False)
    monkeypatch.setattr(settings, "secret", DEFAULT_SECRET)
    with pytest.raises(RuntimeError, match="AIDFLOW_SECRET"):
        startup()


# MARK: - Triage


@pytest.mark.parametrize("need, details, level", [
    # A nearby "no" about something else doesn't cancel the danger.
    ("other", "No heat, chest pain", 1),
    ("other", "no power and trapped", 1),
    ("other", "No power, on oxygen concentrator", 1),
    ("other", "no heat no power chest pain", 1),
    ("other", "Not sure if she is unconscious", 1),
    ("other", "No oxygen left", 1),
    ("other", "Not breathing", 1),
    ("other", "My son can’t breathe", 1),  # an iPhone's curly apostrophe
    ("other", "hasn't stopped bleeding", 1),
    # Winter
    ("other", "Carbon monoxide alarm going off and I feel dizzy", 1),
    ("other", "Our CO detector keeps beeping", 1),
    ("other", "I think there is a gas leak", 1),
    ("other", "It smells like gas in the kitchen", 1),
    ("other", "Running a generator in the garage", 1),
    ("debris", "Downed live power line across the driveway", 1),
    ("debris", "A power line is down in the yard", 1),
    ("debris", "Tree took the powerlines down", 1),
    ("other", "Furnace is dead and it's 40 degrees in here", 2),
    ("other", "The furnace won't start", 2),
    ("other", "No heat since last night", 2),
    ("other", "No heat and we have a newborn", 1),
    ("other", "My car is stuck off the road", 2),
    ("other", "We slid into a ditch, in the ditch by exit 210", 2),
    ("other", "Stuck in the snow on 146th", 2),
    ("other", "Power is out", 3),
    ("other", "Pipes burst", 3),
])
def test_dangers_are_recognized(need, details, level):
    assert suggest(need, details, 1).level == level


@pytest.mark.parametrize("details", [
    "Tree down, no injuries, nobody is trapped.",
    "No chest pain or bleeding.",
    "No injuries or bleeding",
    "He is not bleeding",
    "There isn't any bleeding",
    "Nobody trapped",
    "No sign of a gas leak",
    "No power lines down",
    "No downed power lines",
    "No longer trapped",
])
def test_real_denials_still_count(details):
    assert suggest("debris", details, 1).level == 4


def test_unreadable_requests_are_not_last(client):
    h = coordinator(client)
    g = guest(client)
    odd = client.post("/v1/requests", headers=g, json=dict(REQUEST, need="other", details="Please come", people_count=1))
    low = client.post("/v1/requests", headers=g, json=dict(REQUEST, need="debris", details="Branch on lawn", people_count=1))
    ids = [r["id"] for r in client.get("/v1/dashboard/queue", headers=h).json()["items"]]
    assert ids.index(odd.json()["id"]) < ids.index(low.json()["id"])


def test_calm_photo_does_not_rate_an_unread_request():
    from app.models import AidRequest, RequestPhoto
    from app.triage import apply_suggestion

    r = AidRequest(need="other", details="Please come", people_count=1)
    r.photos = [RequestPhoto(damage_label="little_or_none", damage_confidence=0.95)]
    apply_suggestion(r)
    assert r.suggested_severity is None


# MARK: - Limits


def test_one_person_cannot_flood_the_queue(client):
    g = guest(client)
    codes = [client.post("/v1/requests", headers=g, json=REQUEST).status_code for _ in range(7)]
    assert codes == [201] * 6 + [429]


def test_one_address_cannot_flood(monkeypatch):
    monkeypatch.setitem(limits.PER_ADDRESS, "guest", (3, 3600))
    monkeypatch.setitem(limits.PER_ADDRESS, "request", (2, 3600))
    a, b = from_address("203.0.113.5"), from_address("203.0.113.6")
    people = [guest(a) for _ in range(3)]
    assert a.post("/v1/auth/guest").status_code == 429
    codes = [a.post("/v1/requests", headers=p, json=REQUEST).status_code for p in people]
    assert codes == [201, 201, 429]
    assert "911" in a.post("/v1/requests", headers=people[2], json=REQUEST).json()["detail"]
    assert b.post("/v1/requests", headers=guest(b), json=REQUEST).status_code == 201


def test_ipv6_neighbors_share_a_limit(monkeypatch):
    monkeypatch.setitem(limits.PER_ADDRESS, "guest", (1, 3600))
    assert from_address("2001:db8:1:2::1").post("/v1/auth/guest").status_code == 200
    assert from_address("2001:db8:1:2::ffff").post("/v1/auth/guest").status_code == 429
    assert from_address("2001:db8:1:3::1").post("/v1/auth/guest").status_code == 200


def test_limits_run_out():
    w = limits.Window()
    assert w.take("k", 1, 0.05) and not w.take("k", 1, 0.05)
    import time
    time.sleep(0.06)
    assert w.take("k", 1, 0.05)


def test_sign_in_texts_are_bounded(client, monkeypatch):
    sent = []
    monkeypatch.setattr(notify, "send_sms", lambda to, body: sent.append(to) or True)
    start = lambda c, n: c.post("/v1/auth/start", json={"channel": "phone", "destination": n}).status_code  # noqa: E731
    stranger = from_address("198.51.100.7")
    codes = [start(stranger, f"31755510{i:02d}") for i in range(16)]
    assert codes == [200] * 15 + [429] and len(sent) == 15
    assert start(client, "+44 20 7946 0958") == 422
    # Across everyone, once texts cost money.
    for k in ("twilio_account_sid", "twilio_auth_token", "twilio_from"):
        monkeypatch.setattr(settings, k, "x")
    monkeypatch.setattr(settings, "max_code_texts_per_day", 1)
    assert start(client, "3175551099") == 429


def test_strangers_cannot_lock_out_a_coordinator(client):
    coordinator(client)
    good, bad = {"email": "serena@example.org", "password": PASSWORD}, {"email": "serena@example.org", "password": "nope"}
    stranger = from_address("198.51.100.8")
    assert [stranger.post(LOGIN, json=bad).status_code for _ in range(6)] == [401] * 5 + [429]
    assert client.post(LOGIN, json=good).status_code == 200


def test_many_addresses_guessing_one_account(client):
    coordinator(client)
    good = {"email": "serena@example.org", "password": PASSWORD}
    assert client.post(LOGIN, json=good).status_code == 200
    for _ in range(50):
        limits.window.add("login-to:serena@example.org", 900)
    # A new address has to wait, but one she has used before still works.
    assert from_address("198.51.100.99").post(LOGIN, json=good).status_code == 429
    assert client.post(LOGIN, json=good).status_code == 200


# MARK: - Alerts


def test_arrivals(client):
    h = coordinator(client)
    start = client.get("/v1/dashboard/arrivals", headers=h).json()
    assert start["items"] == []
    new = client.post("/v1/requests", headers=guest(client), json=REQUEST).json()
    got = client.get(f"/v1/dashboard/arrivals?after={start['latest']}", headers=h).json()
    assert [(i["id"], i["level"], i["town"]) for i in got["items"]] == [(new["id"], 1, "Noblesville")]
    assert client.get(f"/v1/dashboard/arrivals?after={got['latest']}", headers=h).json()["items"] == []
    assert client.get("/v1/dashboard/arrivals").status_code == 401


def test_critical_requests_text_whoever_is_on_call(client, monkeypatch):
    sent = []
    monkeypatch.setattr(settings, "alert_phones", ["+13175550199"])
    monkeypatch.setattr(notify, "send_sms", lambda to, body: sent.append((to, body)) or True)
    g = guest(client)
    calm = client.post("/v1/requests", headers=g, json=dict(REQUEST, need="debris", details="Branch on lawn", people_count=1))
    assert not sent
    client.patch(f"/v1/requests/{calm.json()['id']}", headers=g, json={"details": "It pulled a live wire down"})
    client.post("/v1/requests", headers=g, json=REQUEST)
    assert len(sent) == 2 and "Noblesville" in sent[1][1]
    assert REQUEST["address"]["street"] not in sent[1][1]


# MARK: - Backups


sqlite_only = pytest.mark.skipif(not settings.database_url.startswith("sqlite"), reason="Postgres hosts do their own backups")


@sqlite_only
def test_backup_and_restore(client, tmp_path, monkeypatch):
    g = guest(client)
    before = client.post("/v1/requests", headers=g, json=REQUEST).json()["reference"]
    from .test_api import tiny_png
    rid = client.get("/v1/requests", headers=g).json()[0]["id"]
    client.post(f"/v1/requests/{rid}/photos", headers=g, content=tiny_png())
    folder = tmp_path / "backups"
    copy = backup.backup(folder)
    after = client.post("/v1/requests", headers=g, json=REQUEST).json()["reference"]

    # Restore over a different, older database, as on a new server.
    target, photos = tmp_path / "new" / "db.sqlite3", tmp_path / "new" / "photos"
    target.parent.mkdir()
    sqlite3.connect(target).execute("create table old (x)").connection.close()
    monkeypatch.setattr(settings, "database_url", f"sqlite:///{target}")
    monkeypatch.setattr(settings, "photo_dir", photos)
    aside = backup.restore(copy)
    refs = {r[0] for r in sqlite3.connect(target).execute("select reference from requests")}
    assert before in refs and after not in refs
    assert aside.exists() and list(photos.rglob("*.png"))


@sqlite_only
def test_old_backups_are_dropped(client, tmp_path):
    for day in range(1, 5):
        (tmp_path / f"aidflow-2020010{day}T000000Z.sqlite3.gz").write_bytes(b"")
    new = backup.backup(tmp_path, keep=2)
    kept = sorted(p.name for p in tmp_path.glob("*.gz"))
    assert kept == ["aidflow-20200104T000000Z.sqlite3.gz", new.name]


def test_broken_backup_changes_nothing(tmp_path, monkeypatch):
    import gzip
    target = tmp_path / "db.sqlite3"
    target.write_bytes(b"current")
    monkeypatch.setattr(settings, "database_url", f"sqlite:///{target}")
    bad = tmp_path / "aidflow-x.sqlite3.gz"
    bad.write_bytes(gzip.compress(b"not a database" * 100))
    with pytest.raises(sqlite3.DatabaseError):
        backup.restore(bad)
    assert target.read_bytes() == b"current"
