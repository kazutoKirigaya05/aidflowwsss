"""The damage CNN wiring. Uses a randomly initialised ResNet-50 with the
notebook's 3-class head, so these test the plumbing, not the model's skill."""

import io

import pytest

from app import vision
from app.triage import severity_from_damage

from .conftest import auth, sign_in
from .test_dashboard import coordinator
from .test_api import REQUEST

def jpeg(color=(120, 110, 100)) -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (320, 240), color).save(buf, "JPEG")
    return buf.getvalue()

@pytest.fixture(scope="module")
def random_weights(tmp_path_factory):
    import torch
    from torch import nn
    from torchvision import models

    net = models.resnet50(weights=None)
    net.fc = nn.Linear(net.fc.in_features, 3)
    path = tmp_path_factory.mktemp("model") / "resnet50_medic.pth"
    torch.save(net.state_dict(), path)
    return path

@pytest.fixture()
def model_at(monkeypatch):
    def use(path):
        monkeypatch.setenv("AIDFLOW_MODEL_PATH", str(path))
    yield use
    # Forget whatever was loaded so other tests start clean.
    vision.damage_model._net = None
    vision.damage_model._tried_path = None

def test_mapping():
    assert severity_from_damage("severe", life_threat=True) == 1
    assert severity_from_damage("severe", life_threat=False) == 2
    assert severity_from_damage("mild", life_threat=True) == 3
    assert severity_from_damage("little_or_none", life_threat=False) == 4

def test_real_forward_pass_scores_upload(client, random_weights, model_at):
    model_at(random_weights)
    h = coordinator(client)
    app = auth(sign_in(client, "3175550601")["token"])
    req = client.post("/v1/requests", json=dict(REQUEST, need="debris", details="Tree down.", contact_phone=""), headers=app).json()
    r = client.post(f"/v1/requests/{req['id']}/photos", content=jpeg(), headers=app)
    assert r.status_code == 201

    detail = client.get(f"/v1/dashboard/requests/{req['id']}", headers=h).json()
    photo = detail["photos"][0]
    assert photo["damage_label"] in vision.LABELS
    assert abs(sum(photo["damage_probabilities"].values()) - 1) < 0.01
    assert detail["suggestion_source"] == "model" and detail["damage_label"] == photo["damage_label"]
    assert detail["suggestion_strength"] == photo["damage_confidence"]
    status = client.get("/v1/dashboard/model", headers=h).json()
    assert status["loaded"] is True and status["version"].startswith("resnet50_medic-")
    # The requester still never sees a suggestion.
    assert client.get(f"/v1/requests/{req['id']}", headers=app).json()["severity"] is None

def test_half_precision_weights_load(client, random_weights, tmp_path, model_at):
    import torch

    state = torch.load(random_weights, map_location="cpu", weights_only=True)
    half = tmp_path / "resnet50_medic_fp16.pth"
    torch.save({k: (v.half() if v.is_floating_point() else v) for k, v in state.items()}, half)
    model_at(half)
    p = vision.damage_model.predict(jpeg())
    assert p is not None and p.label in vision.LABELS


@pytest.fixture(scope="module")
def small_model(random_weights, tmp_path_factory):
    pytest.importorskip("onnxscript")
    pytest.importorskip("onnxruntime")
    from app.convert_model import convert

    path = tmp_path_factory.mktemp("onnx") / "resnet50_medic.onnx"
    assert convert(random_weights, path) < 0.01
    return path


def test_small_model_agrees_with_the_original(random_weights, small_model, model_at):
    assert small_model.stat().st_size < 50_000_000
    photos = [jpeg(), jpeg((250, 20, 20)), jpeg((5, 5, 5))]
    model_at(random_weights)
    full = [vision.damage_model.predict(p) for p in photos]
    model_at(small_model)
    small = [vision.damage_model.predict(p) for p in photos]
    for a, b in zip(full, small):
        assert a.label == b.label and "onnx" in b.version
        assert all(abs(a.probabilities[k] - b.probabilities[k]) < 0.01 for k in vision.LABELS)


def test_photos_are_scored_during_upload_when_hosted(client, small_model, model_at, monkeypatch):
    from app.config import settings
    from app.routes import requests

    monkeypatch.setattr(settings, "serverless", True)
    h = auth(client.post("/v1/auth/guest").json()["token"])
    rid = client.post("/v1/requests", headers=h, json=REQUEST).json()["id"]
    model_at(small_model)
    assert client.post(f"/v1/requests/{rid}/photos", content=jpeg(), headers=h).status_code == 201
    detail = client.get(f"/v1/dashboard/requests/{rid}", headers=coordinator(client)).json()
    assert detail["photos"][0]["damage_label"] in vision.LABELS
    # A failing model never costs someone their photo.
    monkeypatch.setattr(requests, "score_photo", lambda _: 1 / 0)
    assert client.post(f"/v1/requests/{rid}/photos", content=jpeg(), headers=h).status_code == 201


def fake_prediction(monkeypatch, label, confidence=0.8):
    probs = {k: (confidence if k == label else (1 - confidence) / 2) for k in vision.LABELS}
    monkeypatch.setattr(vision.damage_model, "predict",
                        lambda data: vision.Prediction(label, confidence, probs, "test-model"))

def test_photo_and_words_combine(client, monkeypatch):
    h = coordinator(client)
    app = auth(sign_in(client, "3175550602")["token"])

    # Severe damage alone: S2. With a threat to life in the words: S1.
    fake_prediction(monkeypatch, "severe", 0.71)
    a = client.post("/v1/requests", json=dict(REQUEST, need="shelter", details="Roof gone.", contact_phone=""), headers=app).json()
    client.post(f"/v1/requests/{a['id']}/photos", content=jpeg(), headers=app)
    da = client.get(f"/v1/dashboard/requests/{a['id']}", headers=h).json()
    assert da["suggested_severity"] == 2 and da["suggestion_strength"] == 0.71
    assert "severe damage" in da["suggestion_reasons"]

    b = client.post("/v1/requests", json=dict(REQUEST, need="medical", contact_phone="",
                    details="House collapsed, my father has chest pain."), headers=app).json()
    client.post(f"/v1/requests/{b['id']}/photos", content=jpeg(), headers=app)
    db_ = client.get(f"/v1/dashboard/requests/{b['id']}", headers=h).json()
    assert db_["suggested_severity"] == 1 and "Raised to S1" in db_["suggestion_reasons"]

    # A calm photo never talks down urgent words.
    fake_prediction(monkeypatch, "little_or_none", 0.9)
    c = client.post("/v1/requests", json=dict(REQUEST, need="medical", contact_phone="",
                    details="Grandmother is unconscious."), headers=app).json()
    client.post(f"/v1/requests/{c['id']}/photos", content=jpeg(), headers=app)
    dc = client.get(f"/v1/dashboard/requests/{c['id']}", headers=h).json()
    assert dc["suggested_severity"] == 1 and dc["damage_label"] == "little_or_none"
    # The words set that level, so the photo's 0.9 isn't shown as confidence in it.
    assert dc["suggestion_source"] == "rules" and dc["suggestion_strength"] != 0.9
    assert dc["damage_confidence"] == 0.9

    # Removing the only photo falls back to the rules.
    photo = client.get(f"/v1/requests/{a['id']}", headers=app).json()["photos"][0]
    client.delete(photo["url"], headers=app)
    assert client.get(f"/v1/dashboard/requests/{a['id']}", headers=h).json()["suggestion_source"] == "rules"

def test_queue_sorts_by_model(client, monkeypatch):
    h = coordinator(client)
    app = auth(sign_in(client, "3175550603")["token"])
    fake_prediction(monkeypatch, "little_or_none")
    calm = client.post("/v1/requests", json=dict(REQUEST, need="debris", details="Branch in yard.", contact_phone="",
                       address={"street": "1 Quiet Ln", "locality": "Zionsville, IN"}), headers=app).json()
    client.post(f"/v1/requests/{calm['id']}/photos", content=jpeg(), headers=app)
    fake_prediction(monkeypatch, "severe")
    bad = client.post("/v1/requests", json=dict(REQUEST, need="debris", details="Branch in yard.", contact_phone="",
                      address={"street": "2 Quiet Ln", "locality": "Zionsville, IN"}), headers=app).json()
    client.post(f"/v1/requests/{bad['id']}/photos", content=jpeg(), headers=app)
    ids = [i["id"] for i in client.get("/v1/dashboard/queue", headers=h, params={"town": "Zionsville"}).json()["items"]]
    assert ids.index(bad["id"]) < ids.index(calm["id"])

def test_missing_weights_falls_back(client, tmp_path, model_at):
    model_at(tmp_path / "nothing-here.pth")
    h = coordinator(client)
    app = auth(sign_in(client, "3175550604")["token"])
    req = client.post("/v1/requests", json=dict(REQUEST, contact_phone=""), headers=app).json()
    assert client.post(f"/v1/requests/{req['id']}/photos", content=jpeg(), headers=app).status_code == 201
    d = client.get(f"/v1/dashboard/requests/{req['id']}", headers=h).json()
    assert d["photos"][0]["damage_label"] is None and d["suggestion_source"] == "rules"
    status = client.get("/v1/dashboard/model", headers=h).json()
    assert status["loaded"] is False and "No model file" in status["error"]
