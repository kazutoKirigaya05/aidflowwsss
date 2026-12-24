"""The coordinator dashboard: sign-in, and one endpoint per screen.

Everything under /v1/dashboard except the sign-in calls needs a coordinator's
session token (or the shared coordinator key, for scripts).
"""

from __future__ import annotations

import json
import socket
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from .. import notify
from .. import photos as storage
from ..config import settings
from ..db import get_db, lock, utcnow
from ..limits import address, limit, window
from ..models import (
    NEEDS,
    STAGES,
    AidRequest,
    Coordinator,
    CoordinatorToken,
    PasswordReset,
    ReliefOperation,
    RequestPhoto,
    Shelter,
    VolunteerTeam,
)
from ..schemas import iso
from ..security import (
    CoordinatorAccess,
    check_password,
    hash_code,
    hash_password,
    hash_token,
    is_local,
    new_code,
    normalize_email,
    normalize_phone,
    require_coordinator,
)
from ..triage import distance_miles, flags_for, possible_duplicate, worst_photo
from .. import vision
from .requests import log_event

public = APIRouter(prefix="/v1/dashboard", tags=["dashboard"])
router = APIRouter(prefix="/v1/dashboard", tags=["dashboard"])

NEED_LABELS = {
    "medical": "Medical",
    "water_rescue": "Water Rescue",
    "shelter": "Shelter",
    "food_and_water": "Food and Water",
    "debris": "Debris",
    "other": "Other",
}
SEVERITY_LABELS = {1: "Critical", 2: "High", 3: "Moderate", 4: "Low"}
ACTIVE_STAGES = ("assigned", "help_on_the_way")


def sev_name(level: Optional[int]) -> str:
    return f"S{level} {SEVERITY_LABELS[level]}" if level else "Unscored"


# MARK: - Shapes


class CoordinatorOut(BaseModel):
    id: str
    email: str
    full_name: str
    initials: str


def coordinator_out(c: Coordinator) -> CoordinatorOut:
    return CoordinatorOut(id=c.id, email=c.email, full_name=c.full_name, initials=c.initials)


class EventOut(BaseModel):
    name: str
    area: str
    is_active: bool
    request_link: str
    started_at: Optional[str]


def current_operation(db: Session) -> Optional[ReliefOperation]:
    return db.scalar(select(ReliefOperation).order_by(ReliefOperation.updated_at.desc()))


def event_out(op: Optional[ReliefOperation]) -> Optional[EventOut]:
    if op is None:
        return None
    return EventOut(name=op.name, area=op.area, is_active=op.is_active,
                    request_link=op.request_link or "", started_at=iso(op.started_at))


# MARK: - Sign in (no session needed)


def has_coordinators(db: Session) -> bool:
    return bool(db.scalar(select(func.count()).select_from(Coordinator)))


class SetupStateOut(BaseModel):
    needs_setup: bool
    # Setup works from the computer running the server, or from anywhere with
    # the setup code its owner chose.
    setup_allowed_here: bool
    setup_needs_code: bool
    event: Optional[EventOut]


@public.get("/setup", response_model=SetupStateOut)
def setup_state(request: Request, db: Session = Depends(get_db)) -> SetupStateOut:
    needs = not has_coordinators(db)
    return SetupStateOut(
        needs_setup=needs, setup_allowed_here=needs and is_local(request),
        setup_needs_code=needs and not is_local(request) and bool(settings.setup_code), event=event_out(current_operation(db))
    )


class SetupIn(BaseModel):
    full_name: str = Field(min_length=1, max_length=200)
    email: str
    password: str = Field(min_length=10, max_length=200)
    setup_code: str = Field(default="", max_length=200)


class SessionOut(BaseModel):
    token: str
    expires_at: str
    coordinator: CoordinatorOut


def start_session(db: Session, coordinator: Coordinator, remember: bool, source: str) -> SessionOut:
    token = secrets.token_urlsafe(32)
    expires = utcnow() + (timedelta(days=30) if remember else timedelta(hours=12))
    db.add(CoordinatorToken(coordinator_id=coordinator.id, token_hash=hash_token(token), expires_at=expires,
                            address_hash=hash_code("address", source)))
    coordinator.last_seen_at = utcnow()
    db.commit()
    return SessionOut(token=token, expires_at=iso(expires), coordinator=coordinator_out(coordinator))


@public.post("/auth/setup", response_model=SessionOut)
def setup(body: SetupIn, request: Request, db: Session = Depends(get_db)) -> SessionOut:
    """Creates the first coordinator. Only while there are none at all, and only
    from a browser on the server's own computer or with AIDFLOW_SETUP_CODE; after that, coordinators add
    each other. A server reached over a network is set up with
    `python -m app.manage create-coordinator` instead."""
    if has_coordinators(db):
        raise HTTPException(status.HTTP_409_CONFLICT, "This dashboard is already set up. Sign in instead.")
    if not is_local(request) and settings.setup_code:
        limit(request, "setup", "Too many tries. Wait an hour, then try again.")
        if not secrets.compare_digest(body.setup_code.strip().encode(), settings.setup_code.encode()):
            raise HTTPException(status.HTTP_403_FORBIDDEN,
                                "That setup code isn't right. It's the AIDFLOW_SETUP_CODE you chose for this server.")
    elif not is_local(request):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Set up the first coordinator from the computer running AidFlow, at http://localhost:8000.",
        )
    email = normalize_email(body.email)
    if email is None:
        raise HTTPException(422, "Enter an email address like name@example.org.")
    # Two people setting up at once: only the first gets in.
    lock(db, 727103)
    if has_coordinators(db):
        raise HTTPException(status.HTTP_409_CONFLICT, "This dashboard is already set up. Sign in instead.")
    c = Coordinator(email=email, full_name=body.full_name.strip(), password_hash=hash_password(body.password))
    db.add(c)
    db.flush()
    return start_session(db, c, remember=True, source=address(request))


class LoginIn(BaseModel):
    email: str
    password: str
    remember: bool = True


# Wrong passwords are counted per email and internet address together, so a
# stranger's guesses only ever lock out the stranger.
FAILURE_WINDOW = 15 * 60
MAX_FAILURES = 5
# One address trying many different emails.
MAX_ADDRESS_FAILURES = 30
# One email tried from many addresses. Past this, only an address that has
# signed in to that account before may keep trying.
MAX_ACCOUNT_FAILURES = 50


@public.post("/auth/login", response_model=SessionOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)) -> SessionOut:
    email = normalize_email(body.email) or body.email.strip().lower()
    source = address(request)
    pair, place, account = f"login:{email}|{source}", f"login-from:{source}", f"login-to:{email}"
    c = db.scalar(select(Coordinator).where(Coordinator.email == email))
    blocked = (
        window.count(pair, FAILURE_WINDOW) >= MAX_FAILURES
        or window.count(place, FAILURE_WINDOW) >= MAX_ADDRESS_FAILURES
        or (window.count(account, FAILURE_WINDOW) >= MAX_ACCOUNT_FAILURES and not signed_in_from(db, c, source))
    )
    if blocked:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS,
                            "Too many tries. Wait 15 minutes, or reset your password.")
    if c is None or not c.is_active or not check_password(body.password, c.password_hash):
        for key in (pair, place, account):
            window.add(key, FAILURE_WINDOW)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "That email and password don't match.")
    window.clear(pair)
    return start_session(db, c, body.remember, source)


def signed_in_from(db: Session, c: Optional[Coordinator], source: str) -> bool:
    return c is not None and db.scalar(select(CoordinatorToken.id).where(
        CoordinatorToken.coordinator_id == c.id, CoordinatorToken.address_hash == hash_code("address", source)
    ).limit(1)) is not None


class ForgotIn(BaseModel):
    email: str


class ForgotOut(BaseModel):
    sent: bool
    # False when this server can't email anyone. It says nothing about the
    # address that was typed.
    email_set_up: bool


@public.post("/auth/forgot", response_model=ForgotOut)
def forgot(body: ForgotIn, request: Request, background: BackgroundTasks, db: Session = Depends(get_db)) -> ForgotOut:
    started = time.monotonic()
    answer = start_reset(body, request, background, db)
    if settings.serverless and answer.email_set_up:
        # Here the email goes out before the answer. Always take as long as
        # that would, so timing doesn't show who has an account.
        time.sleep(max(0.0, 4 - (time.monotonic() - started)))
    return answer


def start_reset(body: ForgotIn, request: Request, background: BackgroundTasks, db: Session) -> ForgotOut:
    """Emails a reset code. Answers the same whether or not the address has an
    account, so it can't be used to find out who coordinates. The code itself
    is never in the answer, in any mode: anyone can ask for anyone's."""
    limit(request, "forgot", "Too many tries. Wait an hour, or ask whoever runs this server.")
    answer = ForgotOut(sent=settings.email_configured, email_set_up=settings.email_configured)
    if not settings.email_configured and not settings.dev_mode:
        return answer
    email = normalize_email(body.email)
    c = db.scalar(select(Coordinator).where(Coordinator.email == email)) if email else None
    if c is None or not c.is_active:
        return answer
    recent = db.scalar(
        select(func.count()).select_from(PasswordReset).where(
            PasswordReset.coordinator_id == c.id,
            PasswordReset.created_at >= utcnow() - timedelta(minutes=15),
        )
    )
    if recent >= 3:
        return answer
    code = new_code()
    reset = PasswordReset(coordinator_id=c.id, code_hash="", expires_at=utcnow() + timedelta(minutes=30))
    db.add(reset)
    db.flush()
    reset.code_hash = hash_code(reset.id, code)
    db.commit()
    # After the response, so its timing doesn't give away who has an account.
    notify.later(
        background, notify.send_email, c.email, "Reset your AidFlow password",
        f"Your AidFlow password reset code is {code}. It expires in 30 minutes. "
        "If you didn't ask for this, ignore this email.",
    )
    return answer


class ResetIn(BaseModel):
    email: str
    code: str
    password: str = Field(min_length=10, max_length=200)


@public.post("/auth/reset", response_model=SessionOut)
def reset(body: ResetIn, request: Request, db: Session = Depends(get_db)) -> SessionOut:
    limit(request, "reset", "Too many tries. Wait 15 minutes, then ask for a new code.")
    source = address(request)
    email = normalize_email(body.email)
    c = db.scalar(select(Coordinator).where(Coordinator.email == email)) if email else None
    bad = HTTPException(status.HTTP_400_BAD_REQUEST, "That code didn't match or has expired. Ask for a new one.")
    if c is None:
        raise bad
    row = db.scalar(
        select(PasswordReset).where(
            PasswordReset.coordinator_id == c.id,
            PasswordReset.consumed_at.is_(None),
            PasswordReset.expires_at >= utcnow(),
        ).order_by(PasswordReset.created_at.desc())
    )
    if row is None or row.attempts >= 5:
        raise bad
    if row.code_hash != hash_code(row.id, body.code.strip()):
        row.attempts += 1
        db.commit()
        raise bad
    row.consumed_at = utcnow()
    c.password_hash = hash_password(body.password)
    # Every other session ends: whoever had the old password is out.
    for t in db.scalars(select(CoordinatorToken).where(CoordinatorToken.coordinator_id == c.id)):
        t.revoked = True
    window.clear(f"login:{c.email}|{source}")
    return start_session(db, c, remember=False, source=source)


# MARK: - Public shelter registration


class ShelterIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    county: str = Field(default="", max_length=120)
    address: str = Field(min_length=1, max_length=300)
    town: str = Field(min_length=1, max_length=120)
    beds: int = Field(ge=0, le=10000)
    open_from: Optional[datetime] = None
    offers: List[str] = Field(default_factory=list, max_length=20)
    contact_name: str = Field(min_length=1, max_length=200)
    contact_phone: str = Field(min_length=7, max_length=32)
    contact_email: str = Field(default="", max_length=254)


class ShelterOut(BaseModel):
    id: str
    name: str
    county: str
    address: str
    town: str
    beds: int
    open_from: Optional[str]
    offers: List[str]
    contact_name: str
    contact_phone: str
    contact_email: str
    status: str
    created_at: str


SHELTER_OFFERS = ["Overnight beds", "Meals", "Wheelchair accessible", "Pets allowed", "Medical staff on site"]


def shelter_out(s: Shelter) -> ShelterOut:
    return ShelterOut(
        id=s.id, name=s.name, county=s.county, address=s.address, town=s.town, beds=s.beds,
        open_from=iso(s.open_from), offers=json.loads(s.offers or "[]"), contact_name=s.contact_name,
        contact_phone=s.contact_phone, contact_email=s.contact_email, status=s.status,
        created_at=iso(s.created_at),
    )


@public.post("/shelters", response_model=ShelterOut, status_code=201)
def register_shelter(body: ShelterIn, request: Request, db: Session = Depends(get_db)) -> ShelterOut:
    """Anyone can offer a shelter; a coordinator approves it before it's used."""
    limit(request, "shelter", "Too many registrations from this connection. Try again in an hour.")
    if normalize_phone(body.contact_phone) is None:
        raise HTTPException(422, "Enter a phone number with its area code.")
    email = body.contact_email.strip()
    if email and normalize_email(email) is None:
        raise HTTPException(422, "Enter an email address like name@example.org.")
    since = utcnow() - timedelta(hours=1)
    if (db.scalar(select(func.count()).select_from(Shelter).where(Shelter.created_at >= since)) or 0) > 50:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many registrations right now. Try again later.")
    open_from = body.open_from
    if open_from is not None and open_from.tzinfo is not None:
        open_from = open_from.astimezone(timezone.utc).replace(tzinfo=None)
    s = Shelter(
        name=body.name.strip(), county=body.county.strip(), address=body.address.strip(),
        town=body.town.strip(), beds=body.beds, open_from=open_from,
        offers=json.dumps([o for o in body.offers if o in SHELTER_OFFERS]),
        contact_name=body.contact_name.strip(), contact_phone=body.contact_phone.strip(),
        contact_email=email,
    )
    db.add(s)
    db.commit()
    return shelter_out(s)


# MARK: - Session


@router.get("/me", response_model=CoordinatorOut)
def me(access: CoordinatorAccess = Depends(require_coordinator)) -> CoordinatorOut:
    if access.coordinator is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The coordinator key has no profile. Sign in as a person.")
    return coordinator_out(access.coordinator)


@router.post("/auth/logout", status_code=204)
def logout(
    authorization: Optional[str] = Header(default=None),
    _: CoordinatorAccess = Depends(require_coordinator),
    db: Session = Depends(get_db),
) -> None:
    token = (authorization or "").partition(" ")[2].strip()
    row = db.scalar(select(CoordinatorToken).where(CoordinatorToken.token_hash == hash_token(token)))
    if row is not None:
        row.revoked = True
        db.commit()


class NewCoordinatorIn(BaseModel):
    full_name: str = Field(min_length=1, max_length=200)
    email: str
    password: str = Field(min_length=10, max_length=200)


@router.get("/coordinators", response_model=List[CoordinatorOut])
def list_coordinators(
    _: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)
) -> List[CoordinatorOut]:
    rows = db.scalars(select(Coordinator).where(Coordinator.is_active.is_(True)).order_by(Coordinator.full_name))
    return [coordinator_out(c) for c in rows]


@router.post("/coordinators", response_model=CoordinatorOut, status_code=201)
def add_coordinator(
    body: NewCoordinatorIn,
    _: CoordinatorAccess = Depends(require_coordinator),
    db: Session = Depends(get_db),
) -> CoordinatorOut:
    email = normalize_email(body.email)
    if email is None:
        raise HTTPException(422, "Enter an email address like name@example.org.")
    if db.scalar(select(Coordinator).where(Coordinator.email == email)):
        raise HTTPException(status.HTTP_409_CONFLICT, "There's already a coordinator with that email.")
    c = Coordinator(email=email, full_name=body.full_name.strip(), password_hash=hash_password(body.password))
    db.add(c)
    db.commit()
    return coordinator_out(c)


# MARK: - Event


class EventStateOut(BaseModel):
    event: Optional[EventOut]
    coordinators: List[str]


class PhoneLinkOut(BaseModel):
    url: Optional[str]


def lan_address() -> Optional[str]:
    """This computer's address on its own network. Connecting a UDP socket
    picks the right interface without sending anything."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            address = s.getsockname()[0]
    except OSError:
        return None
    return None if address.startswith("127.") or address == "0.0.0.0" else address


@router.get("/phone-link", response_model=PhoneLinkOut)
def phone_link(request: Request, _: CoordinatorAccess = Depends(require_coordinator)) -> PhoneLinkOut:
    """Where a phone on the same Wi-Fi can open AidFlow."""
    if settings.serverless:
        return PhoneLinkOut(url=f"https://{request.headers.get('x-forwarded-host') or request.url.netloc}")
    if (request.url.hostname or "") not in ("localhost", "127.0.0.1", "::1"):
        return PhoneLinkOut(url=str(request.base_url).rstrip("/"))
    address = lan_address()
    return PhoneLinkOut(url=f"http://{address}:{request.url.port or 80}" if address else None)


@router.get("/event", response_model=EventStateOut)
def get_event(_: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)):
    active_since = utcnow() - timedelta(hours=12)
    on_duty = db.scalars(
        select(Coordinator).where(Coordinator.is_active.is_(True), Coordinator.last_seen_at >= active_since)
        .order_by(Coordinator.full_name)
    )
    return EventStateOut(event=event_out(current_operation(db)), coordinators=[c.initials for c in on_duty])


class EventIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    area: str = Field(default="", max_length=200)
    request_link: str = Field(default="", max_length=300)
    is_active: bool = True


@router.put("/event", response_model=EventOut)
def put_event(body: EventIn, _: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)):
    op = current_operation(db)
    if op is None:
        op = ReliefOperation(name=body.name, started_at=utcnow())
        db.add(op)
    if body.is_active and not op.is_active:
        op.started_at = utcnow()
    op.name, op.area, op.is_active = body.name.strip(), body.area.strip(), body.is_active
    op.request_link = body.request_link.strip()
    op.started_at = op.started_at or utcnow()
    op.updated_at = utcnow()
    db.commit()
    return event_out(op)


# MARK: - Queue


class QueueRowOut(BaseModel):
    id: str
    reference: Optional[str]
    town: str
    need: str
    need_label: str
    people: int
    details: str
    stage: str
    severity: Optional[int]
    severity_source: Optional[str]
    rated_by: Optional[str]
    overridden_from: Optional[int]
    suggested_severity: Optional[int]
    suggestion_strength: Optional[float]
    # "model" when the damage CNN scored a photo, else "rules".
    suggestion_source: Optional[str]
    # The worst photo's damage class and the model's confidence in it.
    damage_label: Optional[str]
    damage_confidence: Optional[float]
    flags: List[str]
    possible_duplicate_of: Optional[str]
    possible_duplicate_id: Optional[str]
    unverified: bool
    photo_count: int
    first_photo_id: Optional[str]
    assigned_team: Optional[str]
    submitted_at: str
    opened: bool


def _overridden_from(r: AidRequest) -> Optional[int]:
    return r.suggested_severity if r.severity_source == "override" else None


def queue_row(db: Session, r: AidRequest) -> QueueRowOut:
    dup = possible_duplicate(db, r) if r.duplicate_of_id is None else None
    photo = worst_photo(r)
    return QueueRowOut(
        id=r.id, reference=r.reference, town=r.town, need=r.need, need_label=NEED_LABELS.get(r.need, r.need),
        people=r.people_count, details=r.details, stage=r.stage, severity=r.severity,
        severity_source=r.severity_source, rated_by=r.rated_by.initials if r.rated_by else None,
        overridden_from=_overridden_from(r), suggested_severity=r.suggested_severity,
        suggestion_strength=r.suggestion_strength, suggestion_source=r.suggestion_source,
        damage_label=photo.damage_label if photo else None,
        damage_confidence=photo.damage_confidence if photo else None,
        flags=flags_for(r.need, r.details),
        possible_duplicate_of=dup.reference if dup else None, possible_duplicate_id=dup.id if dup else None,
        unverified=r.user.kind == "guest" and not r.user.phone,
        photo_count=len(r.photos), first_photo_id=r.photos[0].id if r.photos else None,
        assigned_team=r.assigned_team, submitted_at=iso(r.submitted_at), opened=r.first_opened_at is not None,
    )


class QueueOut(BaseModel):
    items: List[QueueRowOut]
    total_open: int
    in_progress: int
    resolved: int
    towns: List[str]
    updated_at: str


def open_requests_query():
    return select(AidRequest).where(
        AidRequest.is_cancelled.is_(False),
        AidRequest.stage != "done",
        AidRequest.duplicate_of_id.is_(None),
    )


def effective_level(r: AidRequest) -> float:
    """For sorting: the rated severity, else the suggestion. A request the rules
    couldn't read goes after High and before Moderate, not last: nobody knows
    yet how bad it is, so a person should look soon."""
    return r.severity or r.suggested_severity or 2.5


@router.get("/queue", response_model=QueueOut)
def queue(
    tab: Literal["severity", "new", "unassigned"] = "severity",
    town: Optional[str] = None,
    need: Optional[str] = None,
    q: Optional[str] = None,
    _: CoordinatorAccess = Depends(require_coordinator),
    db: Session = Depends(get_db),
) -> QueueOut:
    now = utcnow()
    rows = db.scalars(
        open_requests_query().options(selectinload(AidRequest.photos), selectinload(AidRequest.user))
    ).all()
    towns = sorted({r.town for r in rows if r.town}, key=str.lower)
    total_open = len(rows)

    if town:
        rows = [r for r in rows if r.town.lower() == town.lower()]
    if need:
        if need not in NEEDS:
            raise HTTPException(422, "Unknown need type.")
        rows = [r for r in rows if r.need == need]
    if q:
        needle = q.strip().lower()
        rows = [r for r in rows if needle in " ".join(
            [r.reference or "", r.street, r.locality, r.details, r.contact_phone, r.user.full_name or ""]
        ).lower()]

    if tab == "new":
        rows = [r for r in rows if r.first_opened_at is None]
        rows.sort(key=lambda r: r.submitted_at, reverse=True)
    elif tab == "unassigned":
        rows = [r for r in rows if r.stage == "received"]
        rows.sort(key=lambda r: (effective_level(r), r.submitted_at))
    else:
        rows.sort(key=lambda r: (effective_level(r), r.submitted_at))

    def count_stage(stage: str) -> int:
        return db.scalar(select(func.count()).select_from(AidRequest).where(
            AidRequest.stage == stage, AidRequest.is_cancelled.is_(False), AidRequest.duplicate_of_id.is_(None)
        )) or 0

    return QueueOut(
        items=[queue_row(db, r) for r in rows], total_open=total_open,
        in_progress=count_stage("help_on_the_way"), resolved=count_stage("done"),
        towns=towns, updated_at=iso(now),
    )


class ArrivalOut(BaseModel):
    id: str
    reference: Optional[str]
    need_label: str
    town: str
    level: Optional[int]


class ArrivalsOut(BaseModel):
    latest: int
    items: List[ArrivalOut]


@router.get("/arrivals", response_model=ArrivalsOut)
def arrivals(
    after: Optional[int] = Query(default=None, ge=0),
    _: CoordinatorAccess = Depends(require_coordinator),
    db: Session = Depends(get_db),
) -> ArrivalsOut:
    """Requests that came in after number `after`, for the dashboard's alerts.
    Without `after`, only says where to start from."""
    latest = db.scalar(select(func.max(AidRequest.seq))) or 0
    if after is None:
        return ArrivalsOut(latest=latest, items=[])
    rows = db.scalars(open_requests_query().where(AidRequest.seq > after, AidRequest.seq <= latest)).all()
    rows = sorted(rows, key=effective_level)
    return ArrivalsOut(latest=latest, items=[
        ArrivalOut(id=r.id, reference=r.reference, need_label=NEED_LABELS.get(r.need, r.need), town=r.town,
                   level=r.severity or r.suggested_severity)
        for r in rows[:50]
    ])


# MARK: - Review


class PhotoOut(BaseModel):
    id: str
    uploaded_at: str
    warning: Optional[str]
    damage_label: Optional[str]
    damage_confidence: Optional[float]
    damage_probabilities: Dict[str, float]


class TimelineOut(BaseModel):
    at: str
    actor: str
    by: Optional[str]
    kind: str
    summary: str
    reason: str


class RequestDetailOut(QueueRowOut):
    street: str
    locality: str
    latitude: Optional[float]
    longitude: Optional[float]
    contact_phone: str
    requester_name: str
    requester_phone: str
    wants_text_updates: bool
    suggestion_reasons: str
    team_id: Optional[str]
    team_distance_miles: Optional[float]
    is_cancelled: bool
    duplicate_of: Optional[str]
    duplicate_of_id: Optional[str]
    stage_timestamps: Dict[str, str]
    photos: List[PhotoOut]
    timeline: List[TimelineOut]


def find_request(db: Session, ref: str) -> AidRequest:
    r = db.scalar(select(AidRequest).where(or_(AidRequest.id == ref, AidRequest.reference == ref)))
    if r is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such request.")
    return r


def detail_out(db: Session, r: AidRequest) -> RequestDetailOut:
    base = queue_row(db, r)
    stamps = {s: iso(r.stage_timestamp(s)) for s in STAGES if r.stage_timestamp(s)}
    return RequestDetailOut(
        **base.model_dump(),
        street=r.street, locality=r.locality, latitude=r.latitude, longitude=r.longitude,
        contact_phone=r.contact_phone or (r.user.phone or ""), requester_name=r.user.full_name or "",
        requester_phone=r.user.phone or "", wants_text_updates=r.user.wants_text_updates,
        suggestion_reasons=r.suggestion_reasons or "", team_id=r.team_id,
        team_distance_miles=r.team_distance_miles, is_cancelled=r.is_cancelled,
        duplicate_of=r.duplicate_of.reference if r.duplicate_of else None, duplicate_of_id=r.duplicate_of_id,
        stage_timestamps=stamps,
        photos=[
            PhotoOut(
                id=p.id, uploaded_at=iso(p.created_at), warning=p.warning, damage_label=p.damage_label,
                damage_confidence=p.damage_confidence,
                damage_probabilities=json.loads(p.damage_probabilities) if p.damage_probabilities else {},
            )
            for p in r.photos
        ],
        timeline=[
            TimelineOut(at=iso(e.at), actor=e.actor, by=e.coordinator.initials if e.coordinator else None,
                        kind=e.kind, summary=e.summary or e.kind.replace("_", " ").capitalize(), reason=e.reason or "")
            for e in reversed(r.events)
        ],
    )


@router.get("/requests/{ref}", response_model=RequestDetailOut)
def get_request(ref: str, _: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)):
    return detail_out(db, find_request(db, ref))


@router.post("/requests/{ref}/open", status_code=204)
def mark_opened(ref: str, _: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)) -> None:
    """Called when a coordinator opens the review screen. Feeds "Oldest untouched"."""
    r = find_request(db, ref)
    if r.first_opened_at is None:
        r.first_opened_at = utcnow()
        db.commit()


@router.get("/photos/{photo_id}")
def photo(photo_id: str, _: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)):
    p = db.get(RequestPhoto, photo_id)
    data = storage.load(p.storage_key) if p else None
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such photo.")
    return Response(content=data, media_type=p.content_type, headers={"Cache-Control": "private, max-age=3600"})


def set_stage(r: AidRequest, stage: str) -> None:
    index = STAGES.index(stage)
    for later in STAGES[index + 1:]:
        r.set_stage_timestamp(later, None)
    if r.stage_timestamp(stage) is None:
        r.set_stage_timestamp(stage, utcnow())
    r.stage = stage


def text_requesters(db: Session, r: AidRequest) -> None:
    """The requester, and anyone whose request was merged into this one."""
    from .coordinator import notify_stage

    notify_stage(r)
    for dup in db.scalars(select(AidRequest).where(AidRequest.duplicate_of_id == r.id)):
        text = notify.stage_text(r.stage, r.reference)
        phone = normalize_phone(dup.contact_phone or dup.user.phone or "")
        if text and phone and dup.user.wants_text_updates and not dup.is_cancelled:
            notify.send_sms(phone, text)


class TriageIn(BaseModel):
    severity: int = Field(ge=1, le=4)
    reason: str = Field(default="", max_length=2000)
    team_id: Optional[str] = None


@router.post("/requests/{ref}/triage", response_model=RequestDetailOut)
def triage(
    ref: str,
    body: TriageIn,
    access: CoordinatorAccess = Depends(require_coordinator),
    db: Session = Depends(get_db),
) -> RequestDetailOut:
    """Sets the severity a person decided on and, with a team, assigns it.
    Differing from the suggestion is an override, which needs a reason."""
    r = find_request(db, ref)
    if not r.is_open:
        raise HTTPException(status.HTTP_409_CONFLICT, "This request is closed.")

    suggested = r.suggested_severity
    if suggested is None:
        source, summary = "rated", f"Rated S{body.severity}"
    elif body.severity == suggested:
        source, summary = "confirmed", f"Confirmed S{body.severity}"
    else:
        source, summary = "override", f"Override S{suggested} to S{body.severity}"
        if not body.reason.strip():
            raise HTTPException(422, "Say why you're overriding the suggestion. It's logged with your name.")

    severity_changed = r.severity != body.severity
    r.severity = body.severity
    r.severity_source = source
    r.rated_by_id = access.id
    if r.first_opened_at is None:
        r.first_opened_at = utcnow()

    team = None
    if body.team_id:
        team = db.get(VolunteerTeam, body.team_id)
        if team is None or not team.is_active:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "That team isn't available.")
        if team_free(db, team, excluding=r.id) <= 0:
            raise HTTPException(status.HTTP_409_CONFLICT, f"{team.name} is booked. Pick another team.")
        r.team_id = team.id
        r.assigned_team = team.name
        r.team_distance_miles = distance_miles(team.latitude, team.longitude, r.latitude, r.longitude)
        summary += f", assigned {team.name}"
        if r.stage == "received":
            set_stage(r, "assigned")

    if severity_changed or team is not None:
        log_event(db, r, "coordinator", "triage",
                  {"severity": body.severity, "source": source, "team": team.name if team else None},
                  coordinator_id=access.id, summary=summary, reason=body.reason.strip())
    db.commit()
    db.refresh(r)

    if team is not None:
        if team.lead_phone and normalize_phone(team.lead_phone):
            place = ", ".join(x for x in [r.street, r.town] if x)
            notify.send_sms(
                normalize_phone(team.lead_phone),
                f"AidFlow: {r.reference} assigned to {team.name}. {sev_name(r.severity)}, "
                f"{NEED_LABELS.get(r.need, r.need)}, {r.people_count} people, {place}. "
                f"Contact {r.contact_phone or 'not given'}.",
            )
        if r.stage == "assigned":
            text_requesters(db, r)
    return detail_out(db, r)


class StageIn(BaseModel):
    stage: Literal["received", "assigned", "help_on_the_way", "done"]
    reason: str = Field(default="", max_length=2000)


STAGE_WORDS = {"received": "New", "assigned": "Assigned", "help_on_the_way": "In Progress", "done": "Resolved"}


@router.post("/requests/{ref}/stage", response_model=RequestDetailOut)
def change_stage(
    ref: str, body: StageIn, access: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)
) -> RequestDetailOut:
    r = find_request(db, ref)
    if r.is_cancelled or r.duplicate_of_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "This request is closed.")
    if body.stage == r.stage:
        return detail_out(db, r)
    if body.stage in ACTIVE_STAGES and r.team_id is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Assign a team first.")
    before = r.stage
    set_stage(r, body.stage)
    if body.stage == "received":
        r.team_id, r.assigned_team, r.team_distance_miles = None, None, None
    log_event(db, r, "coordinator", "stage", {"from": before, "to": body.stage}, coordinator_id=access.id,
              summary=f"Moved to {STAGE_WORDS[body.stage]}", reason=body.reason.strip())
    db.commit()
    db.refresh(r)
    text_requesters(db, r)
    return detail_out(db, r)


class DuplicateIn(BaseModel):
    of: str
    reason: str = Field(default="", max_length=2000)


@router.post("/requests/{ref}/duplicate", response_model=RequestDetailOut)
def mark_duplicate(
    ref: str, body: DuplicateIn, access: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)
) -> RequestDetailOut:
    r = find_request(db, ref)
    primary = find_request(db, body.of.strip())
    if primary.id == r.id:
        raise HTTPException(422, "A request can't be a duplicate of itself.")
    while primary.duplicate_of is not None:
        primary = primary.duplicate_of
    if primary.id == r.id:
        raise HTTPException(422, "That would make a loop of duplicates.")
    r.duplicate_of_id = primary.id
    if r.first_opened_at is None:
        r.first_opened_at = utcnow()
    # Anything already merged into this one now follows the primary too.
    for child in db.scalars(select(AidRequest).where(AidRequest.duplicate_of_id == r.id)):
        child.duplicate_of_id = primary.id
    log_event(db, r, "coordinator", "duplicate", {"of": primary.reference}, coordinator_id=access.id,
              summary=f"Marked duplicate of {primary.reference}", reason=body.reason.strip())
    db.commit()
    db.refresh(r)
    return detail_out(db, r)


@router.post("/requests/{ref}/not-duplicate", response_model=RequestDetailOut)
def unmark_duplicate(
    ref: str, access: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)
) -> RequestDetailOut:
    r = find_request(db, ref)
    if r.duplicate_of_id:
        was = r.duplicate_of.reference
        r.duplicate_of_id = None
        log_event(db, r, "coordinator", "duplicate", {"undone": was}, coordinator_id=access.id,
                  summary=f"No longer a duplicate of {was}")
        db.commit()
        db.refresh(r)
    return detail_out(db, r)


# MARK: - Teams


class TeamOut(BaseModel):
    id: str
    name: str
    lead_name: str
    lead_phone: str
    town: str
    latitude: Optional[float]
    longitude: Optional[float]
    members: int
    is_active: bool
    active_calls: int
    free: int
    distance_miles: Optional[float]
    current: List[str]


def active_calls(db: Session, team: VolunteerTeam, excluding: Optional[str] = None) -> List[AidRequest]:
    q = open_requests_query().where(AidRequest.team_id == team.id, AidRequest.stage.in_(ACTIVE_STAGES))
    if excluding:
        q = q.where(AidRequest.id != excluding)
    return db.scalars(q).all()


def team_free(db: Session, team: VolunteerTeam, excluding: Optional[str] = None) -> int:
    """Each active call takes one member, so a team of four on three calls has
    one free."""
    return max(0, team.members - len(active_calls(db, team, excluding)))


def team_out(db: Session, t: VolunteerTeam, request: Optional[AidRequest] = None) -> TeamOut:
    calls = active_calls(db, t, excluding=request.id if request else None)
    return TeamOut(
        id=t.id, name=t.name, lead_name=t.lead_name, lead_phone=t.lead_phone, town=t.town,
        latitude=t.latitude, longitude=t.longitude, members=t.members, is_active=t.is_active,
        active_calls=len(calls), free=max(0, t.members - len(calls)),
        distance_miles=distance_miles(t.latitude, t.longitude, request.latitude, request.longitude) if request else None,
        current=[c.reference for c in calls if c.reference],
    )


@router.get("/teams", response_model=List[TeamOut])
def list_teams(
    request: Optional[str] = Query(default=None, description="Id or reference: adds distance to it."),
    _: CoordinatorAccess = Depends(require_coordinator),
    db: Session = Depends(get_db),
) -> List[TeamOut]:
    r = find_request(db, request) if request else None
    teams = [team_out(db, t, r) for t in db.scalars(select(VolunteerTeam).order_by(VolunteerTeam.name))]
    if r is not None:
        # Nearest first, then same town, then the most free hands.
        teams.sort(key=lambda t: (
            not t.is_active, t.free <= 0,
            t.distance_miles if t.distance_miles is not None else float("inf"),
            t.town.lower() != r.town.lower(), -t.free,
        ))
    return teams


class TeamIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    lead_name: str = Field(default="", max_length=200)
    lead_phone: str = Field(default="", max_length=32)
    town: str = Field(min_length=1, max_length=120)
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)
    members: int = Field(default=1, ge=1, le=500)
    is_active: bool = True


def _check_team(db: Session, body: TeamIn, team_id: Optional[str] = None) -> None:
    clash = db.scalar(select(VolunteerTeam).where(func.lower(VolunteerTeam.name) == body.name.strip().lower()))
    if clash is not None and clash.id != team_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "There's already a team with that name.")
    if body.lead_phone.strip() and normalize_phone(body.lead_phone) is None:
        raise HTTPException(422, "Enter the lead's phone number with its area code.")


@router.post("/teams", response_model=TeamOut, status_code=201)
def create_team(body: TeamIn, _: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)):
    _check_team(db, body)
    t = VolunteerTeam(**{**body.model_dump(), "name": body.name.strip(), "town": body.town.strip()})
    db.add(t)
    db.commit()
    return team_out(db, t)


@router.put("/teams/{team_id}", response_model=TeamOut)
def update_team(team_id: str, body: TeamIn, _: CoordinatorAccess = Depends(require_coordinator),
                db: Session = Depends(get_db)):
    t = db.get(VolunteerTeam, team_id)
    if t is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such team.")
    _check_team(db, body, team_id)
    for k, v in body.model_dump().items():
        setattr(t, k, v.strip() if isinstance(v, str) else v)
    db.commit()
    return team_out(db, t)


@router.delete("/teams/{team_id}", status_code=204)
def delete_team(team_id: str, _: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)):
    t = db.get(VolunteerTeam, team_id)
    if t is None:
        return
    if active_calls(db, t):
        raise HTTPException(status.HTTP_409_CONFLICT, "This team has active calls. Finish or reassign them first.")
    db.delete(t)
    db.commit()


# MARK: - Coverage and operations


class TownOut(BaseModel):
    name: str
    open: int
    in_progress: int
    volunteers: int
    status: Literal["worked", "silent", "gap"]


def town_table(db: Session) -> List[TownOut]:
    open_rows = db.scalars(open_requests_query()).all()
    teams = db.scalars(select(VolunteerTeam).where(VolunteerTeam.is_active.is_(True))).all()
    names: Dict[str, str] = {}
    for r in open_rows:
        if r.town:
            names.setdefault(r.town.lower(), r.town)
    for t in teams:
        if t.town:
            names.setdefault(t.town.lower(), t.town)
    out = []
    for key, name in names.items():
        o = [r for r in open_rows if r.town.lower() == key]
        vols = sum(t.members for t in teams if t.town.lower() == key)
        status_ = "silent" if not o else ("gap" if vols == 0 else "worked")
        out.append(TownOut(name=name, open=len(o), in_progress=sum(r.stage == "help_on_the_way" for r in o),
                           volunteers=vols, status=status_))
    out.sort(key=lambda t: (-t.open, t.name.lower()))
    return out


class PointOut(BaseModel):
    id: str
    reference: Optional[str]
    latitude: float
    longitude: float
    severity: Optional[int]
    suggested_severity: Optional[int] = None
    stage: str
    town: str
    need_label: str


class TeamPointOut(BaseModel):
    name: str
    latitude: float
    longitude: float
    free: int


class CoverageOut(BaseModel):
    area: str
    updated_at: str
    open: int
    in_progress: int
    zones_idle: int
    towns: List[TownOut]
    gap: Optional[TownOut]
    points: List[PointOut]
    teams: List[TeamPointOut]


@router.get("/coverage", response_model=CoverageOut)
def coverage(_: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)) -> CoverageOut:
    towns = town_table(db)
    open_rows = db.scalars(open_requests_query()).all()
    gaps = [t for t in towns if t.status == "gap"]
    op = current_operation(db)
    teams = db.scalars(select(VolunteerTeam).where(VolunteerTeam.is_active.is_(True))).all()
    return CoverageOut(
        area=op.area if op else "", updated_at=iso(utcnow()),
        open=len(open_rows), in_progress=sum(r.stage == "help_on_the_way" for r in open_rows),
        zones_idle=sum(t.status == "silent" for t in towns), towns=towns,
        gap=max(gaps, key=lambda t: t.open) if gaps else None,
        points=[PointOut(id=r.id, reference=r.reference, latitude=r.latitude, longitude=r.longitude,
                         severity=r.severity, suggested_severity=r.suggested_severity, stage=r.stage, town=r.town, need_label=NEED_LABELS.get(r.need, r.need))
                for r in open_rows if r.latitude is not None and r.longitude is not None],
        teams=[TeamPointOut(name=t.name, latitude=t.latitude, longitude=t.longitude, free=team_free(db, t))
               for t in teams if t.latitude is not None and t.longitude is not None],
    )


class OldestOut(BaseModel):
    id: str
    reference: Optional[str]
    need_label: str
    town: str
    severity: Optional[int]
    # False while the severity is only a suggestion.
    rated: bool
    submitted_at: str


class LogOut(BaseModel):
    at: str
    request_id: str
    reference: Optional[str]
    decision: str
    by: str
    reason: str


class OperationsOut(BaseModel):
    since: Optional[str]
    total: int
    updated_at: str
    new: int
    assigned: int
    in_progress: int
    resolved: int
    open: int
    by_severity: Dict[str, int]
    by_town: List[TownOut]
    oldest: List[OldestOut]
    log: List[LogOut]


@router.get("/operations", response_model=OperationsOut)
def operations(_: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)) -> OperationsOut:
    from ..models import RequestEvent

    op = current_operation(db)
    since = op.started_at if op and op.started_at else None
    counted = select(func.count()).select_from(AidRequest).where(AidRequest.duplicate_of_id.is_(None))
    if since:
        counted = counted.where(AidRequest.submitted_at >= since)
    total = db.scalar(counted) or 0
    if since is None:
        since = db.scalar(select(func.min(AidRequest.submitted_at)))

    def stage_count(stage: str) -> int:
        return db.scalar(select(func.count()).select_from(AidRequest).where(
            AidRequest.stage == stage, AidRequest.is_cancelled.is_(False), AidRequest.duplicate_of_id.is_(None))) or 0

    open_rows = db.scalars(open_requests_query()).all()
    by_sev = {str(l): sum(r.severity == l for r in open_rows) for l in (1, 2, 3, 4)}
    by_sev["unscored"] = sum(r.severity is None for r in open_rows)

    untouched = sorted([r for r in open_rows if r.first_opened_at is None], key=lambda r: r.submitted_at)[:4]
    events = db.scalars(
        select(RequestEvent).where(RequestEvent.actor == "coordinator", RequestEvent.kind.in_(["triage", "duplicate"]))
        .order_by(RequestEvent.at.desc()).limit(8)
    ).all()
    return OperationsOut(
        since=iso(since), total=total, updated_at=iso(utcnow()),
        new=stage_count("received"), assigned=stage_count("assigned"),
        in_progress=stage_count("help_on_the_way"), resolved=stage_count("done"), open=len(open_rows),
        by_severity=by_sev, by_town=town_table(db),
        oldest=[OldestOut(id=r.id, reference=r.reference, need_label=NEED_LABELS.get(r.need, r.need), town=r.town,
                          severity=r.severity or r.suggested_severity, rated=r.severity is not None,
                          submitted_at=iso(r.submitted_at))
                for r in untouched],
        log=[LogOut(at=iso(e.at), request_id=e.request_id, reference=e.request.reference, decision=e.summary,
                    by=e.coordinator.initials if e.coordinator else "Key", reason=e.reason or "") for e in events],
    )


# MARK: - Damage model


class ModelStatusOut(BaseModel):
    loaded: bool
    version: Optional[str]
    path: str
    error: Optional[str]
    labels: List[str]


@router.get("/model", response_model=ModelStatusOut)
def model_status(_: CoordinatorAccess = Depends(require_coordinator)) -> ModelStatusOut:
    """Whether the photo damage model is loaded, for the review screen."""
    return ModelStatusOut(**vision.status(), labels=list(vision.LABELS))


# MARK: - Shelters (coordinator side)


@router.get("/shelters", response_model=List[ShelterOut])
def list_shelters(_: CoordinatorAccess = Depends(require_coordinator), db: Session = Depends(get_db)):
    rows = db.scalars(select(Shelter).order_by(Shelter.status != "pending", Shelter.created_at.desc()))
    return [shelter_out(s) for s in rows]


class ShelterStatusIn(BaseModel):
    status: Literal["pending", "approved", "declined"]


@router.put("/shelters/{shelter_id}/status", response_model=ShelterOut)
def set_shelter_status(shelter_id: str, body: ShelterStatusIn, _: CoordinatorAccess = Depends(require_coordinator),
                       db: Session = Depends(get_db)):
    s = db.get(Shelter, shelter_id)
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such shelter.")
    s.status = body.status
    db.commit()
    return shelter_out(s)

