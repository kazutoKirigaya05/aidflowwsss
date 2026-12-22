"""Scores request photos with the damage model, off the upload's path.

Uploads return as soon as the photo is stored; scoring runs afterwards in a
background task, then refreshes the request's suggestion so the dashboard
queue re-sorts on its next refresh.
"""

from __future__ import annotations

import json
import logging
from typing import Optional

from sqlalchemy import select

from . import photos as storage
from .db import SessionLocal, utcnow
from .models import RequestPhoto
from .triage import apply_suggestion
from .vision import damage_model

log = logging.getLogger("aidflow.scoring")


def score_photo(photo_id: str) -> Optional[str]:
    """Scores one photo and updates its request. Returns the label, or None if
    there's no model or the photo couldn't be read."""
    with SessionLocal() as db:
        photo = db.get(RequestPhoto, photo_id)
        if photo is None:
            return None
        data = storage.load(photo.storage_key)
        prediction = damage_model.predict(data) if data else None
        if prediction is None:
            return None
        photo.damage_label = prediction.label
        photo.damage_confidence = prediction.confidence
        photo.damage_probabilities = json.dumps(prediction.probabilities)
        photo.model_version = prediction.version
        photo.scored_at = utcnow()
        request = photo.request
        db.flush()
        db.refresh(request)
        apply_suggestion(request)
        request.updated_at = utcnow()
        db.commit()
        log.info("Scored photo %s: %s (%.2f)", photo_id, prediction.label, prediction.confidence)
        return prediction.label


def rescore(all_photos: bool = False) -> int:
    """Scores photos that haven't been scored by the current model (or every
    photo, with all_photos). Returns how many were scored."""
    if not damage_model.load():
        raise RuntimeError(damage_model.error or "The damage model isn't loaded.")
    with SessionLocal() as db:
        query = select(RequestPhoto.id)
        if not all_photos:
            query = query.where(
                (RequestPhoto.model_version.is_(None)) | (RequestPhoto.model_version != damage_model.version)
            )
        ids = list(db.scalars(query))
    return sum(1 for pid in ids if score_photo(pid))
