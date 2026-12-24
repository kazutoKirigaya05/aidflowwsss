import re
import pytest

from .conftest import COORD, auth, sign_in
from .test_api import REQUEST, tiny_png

PASSWORD = "correct horse battery"


@pytest.fixture(autouse=True)
def local_browser(monkeypatch, request):
    """The test client isn't on 127.0.0.1; treat it as this computer's browser."""
    from app.routes import dashboard

    if request.node.name == "test_setup_only_from_this_computer":
        return
    monkeypatch.setattr(dashboard, "is_local", lambda request: True)


def coordinator(client):
    """The first coordinator, set up once; signs in after."""
    state = client.get("/v1/dashboard/setup").json()
    if state["needs_setup"]:
        r = client.post("/v1/dashboard/auth/setup", json={
            "full_name": "Serena Williams", "email": "serena@example.org", "password": PASSWORD})
        assert r.status_code == 200, r.text
    r = client.post("/v1/dashboard/auth/login", json={"email": "Serena@Example.org", "password": PASSWORD})
    assert r.status_code == 200, r.text
    return auth(r.json()["token"])


def test_setup_happens_once(client):
    h = coordinator(client)
    assert client.get("/v1/dashboard/me", headers=h).json()["initials"] == "SW"
    r = client.post("/v1/dashboard/auth/setup", json={"full_name": "X", "email": "x@example.org", "password": PASSWORD})
    assert r.status_code == 409
    assert client.get("/v1/dashboard/setup").json()["needs_setup"] is False


def test_setup_only_from_this_computer():
    from starlette.requests import Request
    from app.routes.dashboard import is_local

    def req(host, headers=()):
        return Request({"type": "http", "client": (host, 5000), "headers": [(k.encode(), v.encode()) for k, v in headers]})

    assert is_local(req("127.0.0.1")) and is_local(req("::1"))
    assert not is_local(req("192.168.1.20"))
    # A proxy on this machine forwarding someone else's request is not local.
    assert not is_local(req("127.0.0.1", [("x-forwarded-for", "203.0.113.9")]))


def test_login_rejects_and_throttles(client):
    coordinator(client)
    for _ in range(5):
        r = client.post("/v1/dashboard/auth/login", json={"email": "serena@example.org", "password": "nope"})
        assert r.status_code == 401
    r = client.post("/v1/dashboard/auth/login", json={"email": "serena@example.org", "password": PASSWORD})
    assert r.status_code == 429


def test_requests_and_dashboard_need_a_session(client):
    assert client.get("/v1/dashboard/queue").status_code == 401
    assert client.get("/v1/dashboard/queue", headers=auth("made-up")).status_code == 401
    assert client.get("/v1/dashboard/queue", headers=COORD).status_code == 200


def emailed_code(client, monkeypatch, email):
    """Asks for a reset, and reads the code from the email, not the answer."""
    from app import notify

    sent = []
    monkeypatch.setattr(notify, "send_email", lambda to, subject, body: sent.append((to, body)) or True)
    r = client.post("/v1/dashboard/auth/forgot", json={"email": email})
    code = re.search(r"\d{6}", sent[0][1]).group(0) if sent else None
    assert code is None or code not in r.text
    return r.json(), code


def test_password_reset(client, monkeypatch):
    coordinator(client)
    known, code = emailed_code(client, monkeypatch, "serena@example.org")
    assert client.post("/v1/dashboard/auth/reset", json={"email": "serena@example.org", "code": "000000"
                       if code != "000000" else "111111", "password": "a new long password"}).status_code == 400
    r = client.post("/v1/dashboard/auth/reset", json={"email": "serena@example.org", "code": code,
                                                      "password": "a new long password"})
    assert r.status_code == 200
    # Back to the usual password for the other tests.
    _, code = emailed_code(client, monkeypatch, "serena@example.org")
    client.post("/v1/dashboard/auth/reset", json={"email": "serena@example.org", "code": code,
                                                  "password": PASSWORD})
    # An unknown address gets the same answer, and no email.
    unknown, code = emailed_code(client, monkeypatch, "nobody@example.org")
    assert unknown == known and code is None


def test_app_request_reaches_queue_and_triage_reaches_app(client):
    h = coordinator(client)
    s = sign_in(client, "3175550201", {"full_name": "Daniel Ortiz"})
    app = auth(s["token"])
    body = dict(REQUEST, details="Water came in fast. My father (78) has chest pain and can't walk out.",
                address={"street": "214 S 9th St", "locality": "Noblesville, IN 46060"},
                contact_phone="3175550201", latitude=40.045, longitude=-86.012)
    req = client.post("/v1/requests", json=body, headers=app).json()
    client.post(f"/v1/requests/{req['id']}/photos", content=tiny_png(), headers=app)

    q = client.get("/v1/dashboard/queue", headers=h).json()
    row = next(i for i in q["items"] if i["id"] == req["id"])
    assert row["town"] == "Noblesville" and row["suggested_severity"] == 1
    assert row["severity"] is None and "Elderly" in row["flags"] and "Medical" in row["flags"]
    assert row["photo_count"] == 1 and "Noblesville" in q["towns"]
    # The app still says unscored: a suggestion is not a decision.
    assert client.get(f"/v1/requests/{req['id']}", headers=app).json()["severity"] is None

    detail = client.get(f"/v1/dashboard/requests/{req['reference']}", headers=h).json()
    assert "chest pain" in detail["suggestion_reasons"]
    assert client.get(f"/v1/dashboard/photos/{detail['photos'][0]['id']}", headers=h).content == tiny_png()

    assert detail["opened"] is False
    client.post(f"/v1/dashboard/requests/{req['id']}/open", headers=h)
    assert client.get(f"/v1/dashboard/requests/{req['id']}", headers=h).json()["opened"] is True
    ops = client.get("/v1/dashboard/operations", headers=h).json()
    assert req["id"] not in [o["id"] for o in ops["oldest"]]

    # Override needs a reason.
    r = client.post(f"/v1/dashboard/requests/{req['id']}/triage", headers=h, json={"severity": 2})
    assert r.status_code == 422

    team = client.post("/v1/dashboard/teams", headers=h, json={
        "name": "White River", "lead_name": "Marcus Hale", "lead_phone": "3175550300",
        "town": "Noblesville", "members": 1, "latitude": 40.05, "longitude": -86.02}).json()
    teams = client.get("/v1/dashboard/teams", headers=h, params={"request": req["id"]}).json()
    wr = next(t for t in teams if t["id"] == team["id"])
    assert wr["free"] == 1 and wr["distance_miles"] is not None

    r = client.post(f"/v1/dashboard/requests/{req['id']}/triage", headers=h, json={
        "severity": 2, "reason": "Called back: EMS en route.", "team_id": team["id"]})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["severity"] == 2 and d["severity_source"] == "override" and d["overridden_from"] == 1
    assert d["stage"] == "assigned" and d["assigned_team"] == "White River" and d["rated_by"] == "SW"

    mine = client.get(f"/v1/requests/{req['id']}", headers=app).json()
    assert mine["severity"] == 2 and mine["stage"] == "assigned" and mine["team_distance_miles"] is not None

    # The team's only member is now on this call.
    other = client.post("/v1/requests", json=dict(REQUEST, contact_phone="3175550299",
                        address={"street": "1 Other St", "locality": "Carmel, IN"}), headers=app).json()
    r = client.post(f"/v1/dashboard/requests/{other['id']}/triage", headers=h,
                    json={"severity": 3, "reason": "x", "team_id": team["id"]})
    assert r.status_code == 409

    r = client.post(f"/v1/dashboard/requests/{req['id']}/stage", headers=h, json={"stage": "help_on_the_way"})
    assert client.get(f"/v1/requests/{req['id']}", headers=app).json()["stage"] == "help_on_the_way"
    client.post(f"/v1/dashboard/requests/{req['id']}/stage", headers=h, json={"stage": "done"})
    assert client.get(f"/v1/requests/{req['id']}", headers=app).json()["stage"] == "done"
    assert req["id"] not in [i["id"] for i in client.get("/v1/dashboard/queue", headers=h).json()["items"]]

    log = client.get("/v1/dashboard/operations", headers=h).json()["log"]
    entry = next(l for l in log if l["request_id"] == req["id"])
    assert entry["decision"] == "Override S1 to S2, assigned White River" and entry["by"] == "SW"
    assert entry["reason"] == "Called back: EMS en route."


def test_duplicates(client):
    h = coordinator(client)
    a = auth(sign_in(client, "3175550210")["token"])
    b = auth(sign_in(client, "3175550211")["token"])
    first = client.post("/v1/requests", json=dict(REQUEST, need="water_rescue", contact_phone="3175550210",
                        details="Family of four on the roof, water rising",
                        address={"street": "88 Lantern Rd", "locality": "Fishers, IN"}), headers=a).json()
    second = client.post("/v1/requests", json=dict(REQUEST, need="water_rescue", contact_phone="",
                         details="Saw people on a roof", address={"street": "88 lantern rd",
                         "locality": "Fishers"}), headers=b).json()
    rows = {i["id"]: i for i in client.get("/v1/dashboard/queue", headers=h).json()["items"]}
    assert rows[second["id"]]["possible_duplicate_of"] == first["reference"]

    r = client.post(f"/v1/dashboard/requests/{second['id']}/duplicate", headers=h,
                    json={"of": first["reference"], "reason": "Same address."})
    assert r.json()["duplicate_of"] == first["reference"]
    assert second["id"] not in [i["id"] for i in client.get("/v1/dashboard/queue", headers=h).json()["items"]]

    # The second requester now follows the first request's progress.
    team = client.post("/v1/dashboard/teams", headers=h, json={"name": "Boat 3", "town": "Fishers", "members": 3}).json()
    client.post(f"/v1/dashboard/requests/{first['id']}/triage", headers=h,
                json={"severity": 1, "team_id": team["id"]})
    assert client.get(f"/v1/requests/{second['id']}", headers=b).json()["stage"] == "assigned"


def test_coverage_and_gap(client):
    h = coordinator(client)
    a = auth(sign_in(client, "3175550220")["token"])
    client.post("/v1/requests", json=dict(REQUEST, address={"street": "5 Elm", "locality": "Arcadia, IN"},
                contact_phone="3175550220"), headers=a)
    cov = client.get("/v1/dashboard/coverage", headers=h).json()
    arcadia = next(t for t in cov["towns"] if t["name"] == "Arcadia")
    assert arcadia["status"] == "gap" and arcadia["volunteers"] == 0
    assert cov["gap"] is not None and cov["open"] >= 1


def test_map_points_carry_the_suggestion(client):
    """Unrated pins on the street map are colored by the rules' suggestion."""
    h = coordinator(client)
    a = auth(sign_in(client, "3175550221")["token"])
    created = client.post("/v1/requests", json=dict(
        REQUEST, need="water_rescue", details="We are trapped on the roof",
        address={"street": "9 River Rd", "locality": "Noblesville"},
        latitude=40.045, longitude=-86.01, contact_phone="3175550221"), headers=a).json()
    cov = client.get("/v1/dashboard/coverage", headers=h).json()
    point = next(p for p in cov["points"] if p["id"] == created["id"])
    assert point["severity"] is None
    assert point["suggested_severity"] == 1


def test_event_and_shelters(client):
    h = coordinator(client)
    r = client.put("/v1/dashboard/event", headers=h, json={"name": "Flood Response",
                   "area": "Hamilton County, IN", "request_link": "aidflow.app/hamilton"})
    assert r.json()["started_at"] is not None
    assert client.get("/v1/dashboard/setup").json()["event"]["area"] == "Hamilton County, IN"
    assert client.get("/v1/operation").json()["name"] == "Flood Response"

    r = client.post("/v1/dashboard/shelters", json={
        "name": "Grace United Methodist", "county": "Hamilton County, IN", "address": "318 E Main St",
        "town": "Westfield", "beds": 40, "offers": ["Meals", "Made up"], "contact_name": "M. Reyes",
        "contact_phone": "(317) 555-0192", "contact_email": "m@example.org"})
    assert r.status_code == 201 and r.json()["offers"] == ["Meals"] and r.json()["status"] == "pending"
    shelters = client.get("/v1/dashboard/shelters", headers=h).json()
    r = client.put(f"/v1/dashboard/shelters/{shelters[0]['id']}/status", headers=h, json={"status": "approved"})
    assert r.json()["status"] == "approved"


def test_rules_respect_negation():
    from app.triage import flags_for, suggest
    assert "Medical" not in flags_for("debris", "Fallen tree blocking driveway, no injuries.")
    assert suggest("debris", "Fallen tree blocking driveway, no injuries.", 1).level == 4
    assert "Medical" in flags_for("debris", "Tree fell, my son is injured.")
    s = suggest("medical", "My father (78) has chest pain and can't walk.", 3)
    assert s.level == 1 and "Elderly" in s.flags and "chest pain" in s.reasons


def test_phone_link(client, monkeypatch):
    from app.routes import dashboard

    assert client.get("/v1/dashboard/phone-link").status_code == 401
    h = coordinator(client)
    monkeypatch.setattr(dashboard, "lan_address", lambda: "192.168.1.20")
    local = client.get("http://localhost:8000/v1/dashboard/phone-link", headers=h).json()
    assert local["url"] == "http://192.168.1.20:8000"
    monkeypatch.setattr(dashboard, "lan_address", lambda: None)
    assert client.get("http://localhost:8000/v1/dashboard/phone-link", headers=h).json()["url"] is None
