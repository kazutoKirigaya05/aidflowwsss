import struct
import zlib

from .conftest import COORD, auth, sign_in

REQUEST = {
    "need": "medical",
    "people_count": 3,
    "address": {"street": "214 S 9th St", "locality": "Noblesville, IN 46060"},
    "details": "Water rising in the basement, my father needs his insulin.",
    "contact_phone": "(317) 555-0100",
}


def tiny_png() -> bytes:
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(b"\x00\x00\x00\x00"))
        + chunk(b"IEND", b"")
    )


def test_health(client):
    assert client.get("/health").json() == {"ok": True}


def test_sign_up_then_sign_in_finds_same_account(client):
    first = sign_in(client, "317-555-0101", {"full_name": "Ana Ruiz", "email": "ana@example.org",
                                              "wants_text_updates": False})
    p = first["profile"]
    assert p["full_name"] == "Ana Ruiz" and p["phone"] == "+13175550101"
    assert p["email"] == "ana@example.org" and p["wants_text_updates"] is False
    again = sign_in(client, "+1 (317) 555-0101")
    assert again["profile"]["id"] == p["id"]
    assert client.get("/v1/me", headers=auth(again["token"])).json()["full_name"] == "Ana Ruiz"


def test_wrong_code_and_lockout(client):
    start = client.post("/v1/auth/start", json={"channel": "phone", "destination": "3175550102"}).json()
    for _ in range(5):
        r = client.post("/v1/auth/verify", json={"challenge_id": start["challenge_id"], "code": "000000"
                                                   if start["dev_code"] != "000000" else "111111"})
        assert r.status_code == 400
    r = client.post("/v1/auth/verify", json={"challenge_id": start["challenge_id"], "code": start["dev_code"]})
    assert r.status_code == 429


def test_code_cannot_be_reused(client):
    start = client.post("/v1/auth/start", json={"channel": "phone", "destination": "3175550103"}).json()
    body = {"challenge_id": start["challenge_id"], "code": start["dev_code"]}
    assert client.post("/v1/auth/verify", json=body).status_code == 200
    assert client.post("/v1/auth/verify", json=body).status_code == 400


def test_bad_phone_is_explained(client):
    r = client.post("/v1/auth/start", json={"channel": "phone", "destination": "12345"})
    assert r.status_code == 422 and "area code" in r.json()["detail"]


def test_unverified_email_cannot_open_someone_elses_account(client):
    attacker = sign_in(client, "3175550104", {"email": "victim@example.org"})
    start = client.post("/v1/auth/start", json={"channel": "email", "destination": "victim@example.org"}).json()
    victim = client.post("/v1/auth/verify", json={"challenge_id": start["challenge_id"],
                                                   "code": start["dev_code"]}).json()
    assert victim["profile"]["id"] != attacker["profile"]["id"]
    assert client.get("/v1/me", headers=auth(attacker["token"])).json()["email"] == ""


def test_request_lifecycle_reaches_dashboard(client):
    s = sign_in(client, "3175550105", {"full_name": "Daniel Ortiz"})
    h = auth(s["token"])

    r = client.post("/v1/requests", json=REQUEST, headers=h)
    assert r.status_code == 201, r.text
    req = r.json()
    assert req["reference"].startswith("AF-") and req["stage"] == "received"
    assert req["severity"] is None and "received" in req["stage_timestamps"]

    # It is on the dashboard straight away, with who sent it.
    listing = client.get("/v1/coordinator/requests", params={"status": "open"}, headers=COORD).json()
    row = next(i for i in listing["items"] if i["id"] == req["id"])
    assert row["requester"]["full_name"] == "Daniel Ortiz"

    # Coordinator triages it; the requester sees it.
    r = client.patch(f"/v1/coordinator/requests/{req['reference']}", headers=COORD,
                     json={"severity": 1, "stage": "assigned", "team_distance_miles": 1.4,
                           "assigned_team": "Boat 3"})
    assert r.status_code == 200, r.text
    mine = client.get(f"/v1/requests/{req['id']}", headers=h).json()
    assert mine["severity"] == 1 and mine["stage"] == "assigned"
    assert mine["team_distance_miles"] == 1.4 and "assigned" in mine["stage_timestamps"]
    assert "assigned_team" not in mine  # dashboard-only

    # Moving back clears the later stage.
    client.patch(f"/v1/coordinator/requests/{req['id']}", headers=COORD, json={"stage": "help_on_the_way"})
    client.patch(f"/v1/coordinator/requests/{req['id']}", headers=COORD, json={"stage": "assigned"})
    mine = client.get(f"/v1/requests/{req['id']}", headers=h).json()
    assert "help_on_the_way" not in mine["stage_timestamps"]

    # Clearing severity with an explicit null.
    client.patch(f"/v1/coordinator/requests/{req['id']}", headers=COORD, json={"severity": None})
    assert client.get(f"/v1/requests/{req['id']}", headers=h).json()["severity"] is None

    # Requester updates, then cancels.
    r = client.patch(f"/v1/requests/{req['id']}", headers=h, json={"people_count": 4, "details": "Now 4 of us"})
    assert r.json()["people_count"] == 4
    r = client.post(f"/v1/requests/{req['id']}/cancel", headers=h)
    assert r.json()["is_cancelled"] is True
    assert client.patch(f"/v1/requests/{req['id']}", headers=h, json={"people_count": 2}).status_code == 409

    detail = client.get(f"/v1/coordinator/requests/{req['id']}", headers=COORD).json()
    kinds = [e["kind"] for e in detail["events"]]
    assert kinds[0] == "created" and "cancelled" in kinds


def test_requests_are_private(client):
    a = sign_in(client, "3175550106")
    b = sign_in(client, "3175550107")
    req = client.post("/v1/requests", json=REQUEST, headers=auth(a["token"])).json()
    assert client.get(f"/v1/requests/{req['id']}", headers=auth(b["token"])).status_code == 404
    assert client.post(f"/v1/requests/{req['id']}/cancel", headers=auth(b["token"])).status_code == 404
    assert all(r["id"] != req["id"] for r in client.get("/v1/requests", headers=auth(b["token"])).json())
    assert client.get("/v1/requests").status_code == 401


def test_request_needs_a_place(client):
    s = sign_in(client, "3175550108")
    body = dict(REQUEST, address={"street": " ", "locality": ""})
    r = client.post("/v1/requests", json=body, headers=auth(s["token"]))
    assert r.status_code == 422 and "where you are" in r.json()["detail"]
    body["latitude"], body["longitude"] = 40.04, -86.01
    assert client.post("/v1/requests", json=body, headers=auth(s["token"])).status_code == 201


def test_photos(client):
    s = sign_in(client, "3175550109")
    h = auth(s["token"])
    req = client.post("/v1/requests", json=REQUEST, headers=h).json()

    png = tiny_png()
    r = client.post(f"/v1/requests/{req['id']}/photos", params={"warning": "Too dark to see"},
                    content=png, headers={**h, "Content-Type": "image/png"})
    assert r.status_code == 201, r.text
    photo = r.json()
    assert photo["content_type"] == "image/png" and photo["warning"] == "Too dark to see"

    assert client.get(photo["url"], headers=h).content == png
    assert client.get(f"/v1/coordinator/photos/{photo['id']}", headers=COORD).content == png

    r = client.patch(photo["url"], headers=h, json={"warning_acknowledged": True})
    assert r.json()["warning_acknowledged"] is True

    r = client.post(f"/v1/requests/{req['id']}/photos", content=b"not an image", headers=h)
    assert r.status_code == 415

    assert client.delete(photo["url"], headers=h).status_code == 204
    assert client.get(f"/v1/requests/{req['id']}", headers=h).json()["photos"] == []


def test_guest_keeps_requests_after_signing_in(client):
    g = client.post("/v1/auth/guest").json()
    assert g["profile"]["kind"] == "guest"
    req = client.post("/v1/requests", json=REQUEST, headers=auth(g["token"])).json()

    # Into an existing account: the request moves over.
    existing = sign_in(client, "3175550110", {"full_name": "Existing"})
    merged = sign_in(client, "3175550110", token=g["token"])
    assert merged["profile"]["id"] == existing["profile"]["id"]
    ids = [r["id"] for r in client.get("/v1/requests", headers=auth(merged["token"])).json()]
    assert req["id"] in ids

    # Into a brand-new account: the guest becomes it.
    g2 = client.post("/v1/auth/guest").json()
    req2 = client.post("/v1/requests", json=REQUEST, headers=auth(g2["token"])).json()
    new = sign_in(client, "3175550111", {"full_name": "New"}, token=g2["token"])
    assert new["profile"]["id"] == g2["profile"]["id"] and new["profile"]["kind"] == "account"
    assert [r["id"] for r in client.get("/v1/requests", headers=auth(new["token"])).json()] == [req2["id"]]


def test_profile_settings_and_phone_change(client):
    s = sign_in(client, "3175550112", {"full_name": "Sam Lee"})
    h = auth(s["token"])
    r = client.patch("/v1/me", headers=h, json={"language": "spanish", "wants_text_updates": False,
                                                 "emergency_contact": {"name": "Jo Lee", "phone": "3175550199"}})
    p = r.json()
    assert p["language"] == "spanish" and p["emergency_contact"]["name"] == "Jo Lee"

    start = client.post("/v1/auth/start", json={"channel": "phone", "destination": "3175550113",
                                                 "purpose": "change_phone"}).json()
    r = client.post("/v1/me/phone", headers=h, json={"challenge_id": start["challenge_id"],
                                                      "code": start["dev_code"]})
    assert r.status_code == 200 and r.json()["phone"] == "+13175550113"

    # A sign-in code can't be used to change a number, and vice versa.
    start = client.post("/v1/auth/start", json={"channel": "phone", "destination": "3175550114"}).json()
    r = client.post("/v1/me/phone", headers=h, json={"challenge_id": start["challenge_id"],
                                                      "code": start["dev_code"]})
    assert r.status_code == 400


def test_signout_and_delete(client):
    s = sign_in(client, "3175550115")
    h = auth(s["token"])
    client.post("/v1/requests", json=REQUEST, headers=h)
    assert client.post("/v1/auth/signout", headers=h).status_code == 204
    assert client.get("/v1/me", headers=h).status_code == 401

    s = sign_in(client, "3175550115")
    h = auth(s["token"])
    assert client.delete("/v1/me", headers=h).status_code == 204
    assert client.get("/v1/me", headers=h).status_code == 401


def test_coordinator_requires_key_and_filters(client):
    assert client.get("/v1/coordinator/requests").status_code == 401
    assert client.get("/v1/coordinator/requests", headers=auth("wrong")).status_code == 401

    s = sign_in(client, "3175550116", {"full_name": "Filter Test"})
    h = auth(s["token"])
    shelter = client.post("/v1/requests", json=dict(REQUEST, need="shelter"), headers=h).json()

    r = client.get("/v1/coordinator/requests", headers=COORD,
                   params={"need": "shelter", "severity": "unscored", "q": "Filter Test"}).json()
    assert [i["id"] for i in r["items"]] == [shelter["id"]]

    since = r["server_time"]
    client.patch(f"/v1/coordinator/requests/{shelter['id']}", headers=COORD, json={"severity": 2})
    changed = client.get("/v1/coordinator/requests", headers=COORD, params={"updated_since": since}).json()
    assert shelter["id"] in [i["id"] for i in changed["items"]]

    stats = client.get("/v1/coordinator/stats", headers=COORD).json()
    assert stats["total"] >= 1 and set(stats["by_stage"]) == {"received", "assigned", "help_on_the_way", "done"}

    assert client.get("/v1/coordinator/requests", headers=COORD, params={"stage": "bogus"}).status_code == 422


def test_operation_banner(client):
    assert client.put("/v1/coordinator/operation", headers=COORD,
                      json={"name": "Flood Response", "area": "Hamilton County, IN"}).status_code == 200
    assert client.get("/v1/operation").json() == {"name": "Flood Response", "area": "Hamilton County, IN",
                                                  "is_active": True}
    client.put("/v1/coordinator/operation", headers=COORD, json={"name": "Flood Response", "is_active": False})
    assert client.get("/v1/operation").json() is None
