"""The damage-severity CNN from AidFlowCNN.ipynb, used to score request photos.

The model is torchvision's ResNet-50 with its last layer replaced by a 3-way
classifier, fine-tuned on the MEDIC disaster image dataset (QCRI/MEDIC,
"damage_severity"). Its classes, in index order, are the dataset's labels
sorted alphabetically, exactly as the notebook built them.

On Vercel, where PyTorch doesn't fit, the same model runs from
backend/models/resnet50_medic.onnx instead. Make that file with
`python -m app.manage convert-model`.

Weights live at backend/models/resnet50_medic.pth (or AIDFLOW_MODEL_PATH). If
the file or torch is missing, nothing breaks: photos simply go unscored and
the dashboard falls back to the text rules, saying the model isn't loaded.
"""

from __future__ import annotations

import hashlib
import io
import logging
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional

from .config import BACKEND_DIR, settings

log = logging.getLogger("aidflow.vision")

LABELS = ("little_or_none", "mild", "severe")
LABEL_TEXT = {"little_or_none": "Little or no damage", "mild": "Mild damage", "severe": "Severe damage"}
DEFAULT_PATH = BACKEND_DIR / "models" / "resnet50_medic.pth"
# A half-precision copy (about 47 MB) is accepted too, for when the full file
# is too big to send. It loads as float32, so predictions are unchanged.
HALF_PATH = DEFAULT_PATH.with_name("resnet50_medic_fp16.pth")
# Small enough for Vercel. Used when there's no .pth beside it.
ONNX_PATH = DEFAULT_PATH.with_suffix(".onnx")


def model_path() -> Path:
    configured = os.environ.get("AIDFLOW_MODEL_PATH")
    if configured:
        return Path(configured)
    if not DEFAULT_PATH.exists() and HALF_PATH.exists():
        return HALF_PATH
    if not DEFAULT_PATH.exists() and ONNX_PATH.exists():
        return ONNX_PATH
    return DEFAULT_PATH


@dataclass
class Prediction:
    label: str
    confidence: float  # the top class's probability, 0-1
    probabilities: Dict[str, float]
    version: str


class _Model:
    """Loads once, on first use or at startup, and serializes inference."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._net = None
        self._transform = None
        self._torch = None
        self.version: Optional[str] = None
        self.error: Optional[str] = None
        self._tried_path: Optional[Path] = None

    def load(self) -> bool:
        path = model_path()
        with self._lock:
            if self._net is not None and self._tried_path == path:
                return True
            self._net, self._torch, self.version, self.error, self._tried_path = None, None, None, None, path
            if not path.exists():
                self.error = f"No model file at {path}."
                return False
            if path.suffix == ".onnx":
                return self._load_onnx(path)
            try:
                import torch
                from torch import nn
                from torchvision import models, transforms
            except ImportError:
                self.error = "PyTorch isn't installed in the backend's environment."
                return False
            try:
                net = models.resnet50(weights=None)
                net.fc = nn.Linear(net.fc.in_features, len(LABELS))
                state = torch.load(path, map_location="cpu", weights_only=True)
                state = {k: (v.float() if v.is_floating_point() else v) for k, v in state.items()}
                net.load_state_dict(state, strict=True)
                net.eval()
            except Exception as e:  # noqa: BLE001
                log.exception("Couldn't load the damage model")
                self.error = f"The model file couldn't be loaded: {e}"
                return False
            # Exactly the notebook's preprocessing.
            self._transform = transforms.Compose([
                transforms.Resize((224, 224)),
                transforms.ToTensor(),
                transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
            ])
            self._torch = torch
            self._net = net
            self.version = "resnet50_medic-" + _sha256(path)[:12]
            log.info("Damage model loaded from %s (%s)", path, self.version)
            return True

    def _load_onnx(self, path: Path) -> bool:
        try:
            import numpy as np
            import onnxruntime
        except ImportError:
            self.error = "ONNX Runtime isn't installed in the backend's environment."
            return False
        try:
            session = onnxruntime.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        except Exception as e:  # noqa: BLE001
            log.exception("Couldn't load the damage model")
            self.error = f"The model file couldn't be loaded: {e}"
            return False
        mean, std = np.array([0.485, 0.456, 0.406], np.float32), np.array([0.229, 0.224, 0.225], np.float32)

        def probabilities(image) -> List[float]:
            # The notebook's preprocessing, without torchvision.
            from PIL import Image

            pixels = np.asarray(image.resize((224, 224), Image.Resampling.BILINEAR), np.float32) / 255
            batch = ((pixels - mean) / std).transpose(2, 0, 1)[None]
            scores = session.run(None, {"image": batch})[0][0]
            odds = np.exp(scores - scores.max())
            return (odds / odds.sum()).tolist()

        self._net = probabilities
        self.version = "resnet50_medic-onnx-" + _sha256(path)[:12]
        log.info("Damage model loaded from %s (%s)", path, self.version)
        return True

    @property
    def loaded(self) -> bool:
        return self._net is not None

    def predict(self, image_bytes: bytes) -> Optional[Prediction]:
        if not self.load():
            return None
        from PIL import Image, ImageFile

        ImageFile.LOAD_TRUNCATED_IMAGES = True
        try:
            image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
        except Exception:  # noqa: BLE001
            log.warning("A photo couldn't be decoded for scoring")
            return None
        torch = self._torch
        with self._lock:
            if torch is None:
                probs = self._net(image)
            else:
                tensor = self._transform(image).unsqueeze(0)
                with torch.no_grad():
                    probs = torch.softmax(self._net(tensor), dim=1)[0].tolist()
        best = max(range(len(LABELS)), key=lambda i: probs[i])
        return Prediction(
            label=LABELS[best],
            confidence=round(probs[best], 4),
            probabilities={LABELS[i]: round(p, 4) for i, p in enumerate(probs)},
            version=self.version or "",
        )


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


damage_model = _Model()


def load_in_background() -> None:
    """Warm the model at startup without delaying the server."""
    threading.Thread(target=damage_model.load, name="load-damage-model", daemon=True).start()


def status() -> dict:
    if settings.serverless:
        # Each copy of the function loads the model when first asked, so an
        # idle one would wrongly say it's missing.
        damage_model.load()
    return {
        "loaded": damage_model.loaded,
        "version": damage_model.version,
        "path": str(model_path()),
        "error": None if damage_model.loaded else (damage_model.error or "Not loaded yet."),
    }
