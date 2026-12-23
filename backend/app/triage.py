"""Suggested severity, flags and possible duplicates for a request.

This is a transparent rules engine, not a trained model. It reads the need
type and the requester's own words, suggests a level, and says exactly which
words led there. A coordinator always makes the call; the app never sees a
suggestion, only the severity a person set.

`strength` (0-1) says how much evidence the rules found, not a calibrated
probability. Swap `suggest` for a real model later and keep the same shape.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from datetime import timedelta
from typing import List, Optional

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .models import AidRequest

# Where each need starts, before anything in the description moves it.
BASE_LEVEL = {
    "water_rescue": 2,
    "medical": 2,
    "shelter": 3,
    "food_and_water": 3,
    "debris": 4,
    "other": None,
}

# Words that mean someone's life may be at risk right now: straight to S1.
LIFE_THREAT = [
    r"chest pain", r"not breathing", r"can'?t breathe", r"trouble breathing", r"unconscious",
    r"unresponsive", r"bleeding", r"stroke", r"seizure", r"heart attack", r"drowning",
    r"trapped", r"on (the|our|a) roof", r"in the attic", r"water (is )?(still )?rising",
    r"swept away", r"overdose", r"insulin", r"oxygen", r"dialysis",
]

# People who need help sooner. Each raises the level one step.
VULNERABLE = {
    "Elderly": [r"\belderly\b", r"\bsenior\b", r"\bgrand(mother|father|ma|pa)\b",
                r"\baged? (6[5-9]|[7-9]\d|1[01]\d)\b", r"\((6[5-9]|[7-9]\d|1[01]\d)\)",
                r"\b(6[5-9]|[7-9]\d|1[01]\d)[- ]?(years?[- ]old|yo)\b"],
    "Children": [r"\bbab(y|ies)\b", r"\binfant\b", r"\btoddler\b", r"\bkids?\b", r"\bchild(ren)?\b",
                 r"\bnewborn\b"],
    "Disability": [r"wheelchair", r"can'?t walk", r"cannot walk", r"bedridden", r"disabled",
                   r"\bblind\b", r"\bdeaf\b", r"walker"],
    "Pregnant": [r"pregnan"],
}

MEDICAL_WORDS = [r"chest pain", r"bleeding", r"injur", r"insulin", r"oxygen", r"dialysis",
                 r"medication", r"medicine", r"diabet", r"stroke", r"seizure", r"broken",
                 r"fever", r"unconscious", r"heart"]


@dataclass
class Suggestion:
    level: Optional[int]
    strength: Optional[float]
    found: List[str] = field(default_factory=list)
    flags: List[str] = field(default_factory=list)
    # Words that mean someone's life may be at risk right now.
    threats: List[str] = field(default_factory=list)

    @property
    def reasons(self) -> str:
        if not self.found:
            return ""
        return "Found in the description: " + ", ".join(self.found) + "."


NEGATION = re.compile(r"\b(no|not|without|never|isn'?t|aren'?t|wasn'?t|nobody)\b[\w ,']{0,12}$", re.IGNORECASE)


def _matches(patterns: List[str], text: str) -> List[str]:
    """Words found, skipping ones the requester ruled out ("no injuries")."""
    hits = []
    for pattern in patterns:
        for m in re.finditer(pattern, text, flags=re.IGNORECASE):
            if NEGATION.search(text[max(0, m.start() - 24):m.start()]):
                continue
            hits.append(m.group(0).strip("() "))
            break
    return hits


def flags_for(need: str, details: str) -> List[str]:
    flags = [label for label, patterns in VULNERABLE.items() if _matches(patterns, details)]
    if need == "medical" or _matches(MEDICAL_WORDS, details):
        flags.append("Medical")
    return flags


def suggest(need: str, details: str, people_count: int) -> Suggestion:
    text = details or ""
    level = BASE_LEVEL.get(need)
    found: List[str] = []
    evidence = 0

    threats = _matches(LIFE_THREAT, text)
    if threats:
        level = 1
        found += threats
        evidence += len(threats)

    vulnerable_hits = []
    for patterns in VULNERABLE.values():
        vulnerable_hits += _matches(patterns, text)
    if vulnerable_hits:
        found += vulnerable_hits
        evidence += len(vulnerable_hits)
        if level is None:
            level = 3
        level = max(1, level - 1)

    if people_count >= 5 and level is not None:
        found.append(f"{people_count} people")
        evidence += 1
        level = max(1, level - 1)

    flags = flags_for(need, text)
    if level is None:
        return Suggestion(level=None, strength=None, found=[], flags=flags, threats=threats)

    # Need type alone is weak evidence; each matched signal adds some, and a
    # short or empty description caps how sure the rules can be.
    strength = 0.45 + 0.1 * min(evidence, 4)
    if len(text.strip()) < 20:
        strength -= 0.15
    strength = round(max(0.2, min(0.9, strength)), 2)
    return Suggestion(level=level, strength=strength, found=found, flags=flags, threats=threats)


# MARK: - Combining the photo model and the rules


def severity_from_damage(damage_label: str, life_threat: bool) -> int:
    
    if damage_label == "severe":
        return 1 if life_threat else 2
    if damage_label == "mild":
        return 3
    return 4  # little_or_none


DAMAGE_TEXT = {"little_or_none": "little or no damage", "mild": "mild damage", "severe": "severe damage"}


def worst_photo(request: AidRequest):
    """The scored photo showing the most damage; ties go to the more confident."""
    scored = [p for p in request.photos if p.damage_label]
    if not scored:
        return None
    rank = {"severe": 0, "mild": 1, "little_or_none": 2}
    return min(scored, key=lambda p: (rank.get(p.damage_label, 3), -(p.damage_confidence or 0)))


def apply_suggestion(request: AidRequest) -> Suggestion:
    """Works out the suggestion from the description and, once the damage model
    has scored a photo, from the photos too. The more severe of the two wins,
    so a calm photo never talks down an urgent description."""
    rules = suggest(request.need, request.details, request.people_count)
    photo = worst_photo(request)
    if photo is None:
        request.suggested_severity = rules.level
        request.suggestion_strength = rules.strength
        request.suggestion_reasons = rules.reasons
        request.suggestion_source = "rules" if rules.level is not None else None
        return rules

    image_level = severity_from_damage(photo.damage_label, bool(rules.threats))
    level = image_level if rules.level is None else min(image_level, rules.level)
    reasons = [f"Photo shows {DAMAGE_TEXT.get(photo.damage_label, photo.damage_label)}."]
    if rules.threats and photo.damage_label == "severe":
        reasons.append(f"Raised to S1 by the description: {', '.join(rules.threats)}.")
    elif rules.level is not None and rules.level < image_level:
        why = f"the description: {', '.join(rules.found)}" if rules.found else "the type of help asked for"
        reasons.append(f"Raised to S{rules.level} by {why}.")
    elif rules.found:
        reasons.append(rules.reasons)
    request.suggested_severity = level
    request.suggestion_reasons = " ".join(reasons)
    if rules.level is not None and rules.level < image_level:
        # The description set this level, not the photo, so the photo's
        # confidence (in less damage) mustn't be shown as confidence in it.
        request.suggestion_source = "rules"
        request.suggestion_strength = rules.strength
    else:
        request.suggestion_source = "model"
        request.suggestion_strength = photo.damage_confidence
    return rules


# MARK: - Duplicates


def _digits(phone: str) -> str:
    d = re.sub(r"\D", "", phone or "")
    return d[-10:]


def _distance_m(a_lat, a_lon, b_lat, b_lon) -> float:
    r = 6371000
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dp, dl = p2 - p1, math.radians(b_lon - a_lon)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def possible_duplicate(db: Session, request: AidRequest) -> Optional[AidRequest]:
    """An earlier open request, within a day, with the same phone, the same
    street address, or a location within 150 m."""
    since = request.submitted_at - timedelta(hours=24)
    candidates = db.scalars(
        select(AidRequest).where(
            AidRequest.id != request.id,
            AidRequest.submitted_at >= since,
            AidRequest.submitted_at <= request.submitted_at,
            AidRequest.is_cancelled.is_(False),
            AidRequest.duplicate_of_id.is_(None),
            or_(AidRequest.stage != "done", AidRequest.stage.is_(None)),
        ).order_by(AidRequest.submitted_at.asc())
    ).all()
    phone = _digits(request.contact_phone)
    street = (request.street or "").strip().lower()
    for other in candidates:
        if phone and len(phone) == 10 and _digits(other.contact_phone) == phone:
            return other
        if street and other.street.strip().lower() == street and other.town.lower() == request.town.lower():
            return other
        if None not in (request.latitude, request.longitude, other.latitude, other.longitude):
            if _distance_m(request.latitude, request.longitude, other.latitude, other.longitude) <= 150:
                return other
    return None


def distance_miles(a_lat, a_lon, b_lat, b_lon) -> Optional[float]:
    if None in (a_lat, a_lon, b_lat, b_lon):
        return None
    return round(_distance_m(a_lat, a_lon, b_lat, b_lon) / 1609.344, 1)
