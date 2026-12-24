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
    r"chest pain", r"not breathing", r"can'?t breathe", r"cannot breathe", r"trouble breathing", r"unconscious",
    r"unresponsive", r"not responding", r"won'?t wake", r"(passed|passing) out", r"bleeding", r"stroke", r"seizure",
    r"heart attack", r"drowning", r"trapped", r"on (the|our|a) roof", r"in the attic",
    r"water (is )?(still )?rising", r"swept away", r"overdose", r"insulin", r"oxygen", r"dialysis",
    r"\bon fire\b", r"\bhouse fire\b",
    # Carbon monoxide, and the things that cause it in a cold house.
    r"monoxide", r"\bco\b (alarms?|detectors?|poisoning|leak)",
    r"generator (is )?(running )?(inside|indoors|in (the|our|my) (house|home|garage|basement))",
    r"(grill|charcoal)( is)?( burning| going)? (inside|indoors)",
    # Gas
    r"\bgas (is )?(leak|smell|odou?r)", r"\bsmell(s|ed|ing)? (of |like |a |some |strong |natural )*(gas|propane)\b",
    r"\bleaking (natural )?gas\b", r"propane (is )?(leak|smell)", r"rotten eggs?",
    # Power lines
    r"\b(downed|fallen|live|sparking|arcing|exposed) (live |power |electric(al)? |utility )*(power ?)?(lines?|wires?|cables?)\b",
    r"\b(power|electric(al)?|utility|live) ?(lines?|wires?|cables?)\b[\w ]{0,20}?\b(down|fell|fallen|sparking|arcing|on (the|our|my))\b",
    r"\bwires? (is |are )?(down|sparking|arcing)\b",
    # Cold
    r"hypothermi", r"frostbit", r"freezing to death",
]

# Not yet life-threatening, but it gets there in hours: at least S2.
URGENT = [
    r"\b(no|without|lost( our| the| my)?) (heat|heating)\b", r"\bheat(ing)? (is |has been |went |has )?(out|off|gone|not working|stopped)\b",
    r"\b(dead|broken|failed) (furnace|boiler|heater|heat pump)\b",
    r"\b(furnace|boiler|heater|heat pump)\b[\w ']{0,20}?\b(dead|out|off|broke|broken|broke down|died|quit|stopped|failed|not working|isn't working|won't (start|turn on|light|work))\b",
    r"-\d{1,2} ?(degrees|°)", r"\b([0-4]?\d|5[0-5]) ?(degrees|°)", r"\b(below zero|sub-?zero)\b",
    r"\bfreezing\b", r"\bshivering\b",
    r"\b(car|truck|van|vehicle|suv|bus)\b[\w ',]{0,30}?\b(stuck|stranded|slid|off the road|in (a|the) ditch)\b",
    r"\b(stuck|stranded) (here )?(in|inside|off|on) (the |a |my |our |an )?(\w+ )?(car|truck|van|road|roadside|highway|interstate|ditch|snow|drift|ice)\b",
    r"\b(slid|went|ran) off the (road|highway|interstate)\b", r"\bin (a|the) (ditch|snowdrift|snow drift)\b",
    r"\bdizz(y|iness)\b", r"\bfaint(ed|ing)\b",
]

# Needs someone, though not first: at least S3, even when filed as "Other".
SERIOUS = [
    r"\b(no|without|lost) (power|electricity)\b(?! ?(lines?|wires?|cables?))", r"\bpower (is |has been |went |has )?(out|off|gone)\b", r"\bpower outage\b",
    r"\b(burst|frozen|broken) (water )?pipes?\b", r"\bpipes? (have |has |is |are )?(burst|froze|frozen|broke)\b",
    r"\bsnowed in\b", r"\bcan'?t (get|dig) out\b", r"\bno (food|water|running water)\b", r"\bout of (food|fuel|propane|heating oil)\b",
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


# Anything a "no ... or ..." can list.
SYMPTOM = re.compile(
    "(" + "|".join(LIFE_THREAT + MEDICAL_WORDS + [w for ws in VULNERABLE.values() for w in ws]
             + [r"hurt", r"sick", r"damage", r"flooding"]) + r")\w*",
    re.IGNORECASE)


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


# "No injuries" rules a word out, but "no heat, chest pain" doesn't. So a "no"
# only counts when it is in the same clause as the word and nothing but filler
# stands between them. When unsure, the word counts: a request rated too high
# costs a coordinator a look, one rated too low can cost a life.
CLAUSE_END = re.compile(r"[.,;:!?\n()]|\b(and|but|so|plus|with|because|then|while|now)\b", re.IGNORECASE)
NEGATOR = re.compile(
    r"\b(no|not|without|never|nobody|none|isn'?t|aren'?t|wasn'?t|weren'?t|don'?t|doesn'?t|didn'?t|hasn'?t|haven'?t)\b",
    re.IGNORECASE)
FILLER = {
    "a", "an", "any", "the", "one", "is", "are", "was", "were", "am", "been", "being", "has", "have", "had", "having",
    "sign", "signs", "of", "visible", "obvious", "serious", "severe", "major", "active", "currently", "longer", "yet",
    "here", "anyone", "anybody", "people", "or", "nor", "reported", "my", "our",
}
# Being without these is the emergency, so "no oxygen" is never a "no".
LACK_IS_WORSE = re.compile(r"insulin|oxygen|dialysis|medication|medicine", re.IGNORECASE)


def _plain(text: str) -> str:
    """Phones type curly apostrophes; the patterns use straight ones."""
    return (text or "").replace("\u2019", "'").replace("\u2018", "'")


def _ruled_out(text: str, start: int, word: str) -> bool:
    if LACK_IS_WORSE.search(word):
        return False
    before = CLAUSE_END.split(text[max(0, start - 80):start])[-1] or ""
    negators = list(NEGATOR.finditer(before))
    if not negators:
        return False
    between = before[negators[-1].end():]
    if re.search(r"\b(or|nor)\b", between, re.IGNORECASE):
        # "no injuries or bleeding": the "no" carries across to the next one.
        between = SYMPTOM.sub(" ", between)
    return all(w in FILLER for w in re.findall(r"[\w']+", between.lower()))


def _matches(patterns: List[str], text: str) -> List[str]:
    """Words found, skipping ones the requester ruled out ("no injuries")."""
    text = _plain(text)
    hits = []
    for pattern in patterns:
        for m in re.finditer(pattern, text, flags=re.IGNORECASE):
            if _ruled_out(text, m.start(), m.group(0)):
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
    for patterns, floor in ((URGENT, 2), (SERIOUS, 3)):
        hits = _matches(patterns, text)
        if hits:
            level = min(level or floor, floor)
            found += hits
            evidence += len(hits)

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
    if rules.level is None and photo.damage_label == "little_or_none":
        # The words didn't say how bad it is, and an ordinary-looking photo
        # can't rule out cold, gas or illness. Leave it for a person to rate.
        request.suggested_severity = request.suggestion_strength = request.suggestion_source = None
        request.suggestion_reasons = ""
        return rules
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


def refresh_suggestions(db: Session) -> int:
    """Works out the suggestion again for open requests nobody has rated, so
    better rules also reach requests that arrived before them."""
    rows = db.scalars(select(AidRequest).where(
        AidRequest.severity.is_(None), AidRequest.is_cancelled.is_(False), AidRequest.stage != "done"
    )).all()
    changed = 0
    for r in rows:
        before = r.suggested_severity
        apply_suggestion(r)
        changed += r.suggested_severity != before
    db.commit()
    return changed
