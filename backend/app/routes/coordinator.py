"""What the volunteer coordinator dashboard uses.

Every route here needs `Authorization: Bearer <AIDFLOW_COORDINATOR_KEY>`.
To keep a dashboard live, poll `GET /v1/coordinator/requests?updated_since=`
with the `server_time` from the previous response.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session, selectinload

from .. import notify
from .. import photos as storage
from ..db import get_db, utcnow
from ..models import NEEDS, STAGES, AidRequest, ReliefOperation, RequestPhoto, User
from ..schemas import (
    CoordinatorPatch,
    CoordinatorRequestDetailOut,
    CoordinatorRequestList,
    CoordinatorRequestOut,
    OperationIn,
    OperationOut,
    StatsOut,
    iso,
)
from ..security import normalize_phone, require_coordinator
from ..serialize import coordinator_detail_out, coordinator_request_out
from .requests import log_event

router = APIRouter(
    prefix="/v1/coordinator",
    tags=["coordinator"],
    dependencies=[Depends(require_coordinator)],
)


def parse_time(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(422, "updated_since must be ISO 8601.")
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


@router.get("/requests", response_model=CoordinatorRequestList)
def list_requests(
    db: Session = Depends(get_db),
    stage: Optional[List[str]] = Query(default=None, description="Repeat to match any of several."),
    need: Optional[List[str]] = Query(default=None),
    severity: Optional[List[str]] = Query(
        default=None, description="1-4, or `unscored` for requests nobody has scored."
    ),
    status_: Optional[str] = Query(
        default=None, alias="status", description="`open`, `closed`, `cancelled` or `done`."
    ),
    q: Optional[str] = Query(default=None, description="Searches reference, address, details, phone, name."),
    updated_since: Optional[str] = None,
    sort: str = Query(default="newest", pattern="^(newest|oldest|severity|updated)$"),
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> CoordinatorRequestList:
    server_time = utcnow()
    query = select(AidRequest).join(User)

    if stage:
        bad = set(stage) - set(STAGES)
        if bad:
            raise HTTPException(422, f"Unknown stage: {', '.join(bad)}")
        query = query.where(AidRequest.stage.in_(stage))
    if need:
        bad = set(need) - set(NEEDS)
        if bad:
            raise HTTPException(422, f"Unknown need: {', '.join(bad)}")
        query = query.where(AidRequest.need.in_(need))
    if severity:
        levels = [int(s) for s in severity if s.isdigit()]
        clauses = []
        if levels:
            clauses.append(AidRequest.severity.in_(levels))
        if "unscored" in severity:
            clauses.append(AidRequest.severity.is_(None))
        if clauses:
            query = query.where(or_(*clauses))
    if status_ == "open":
        query = query.where(AidRequest.is_cancelled.is_(False), AidRequest.stage != "done")
    elif status_ == "closed":
        query = query.where(or_(AidRequest.is_cancelled.is_(True), AidRequest.stage == "done"))
    elif status_ == "cancelled":
        query = query.where(AidRequest.is_cancelled.is_(True))
    elif status_ == "done":
        query = query.where(AidRequest.stage == "done")
    elif status_ is not None:
        raise HTTPException(422, "Unknown status.")
    if q:
        like = f"%{q.strip()}%"
        query = query.where(
            or_(
                AidRequest.reference.ilike(like),
                AidRequest.street.ilike(like),
                AidRequest.locality.ilike(like),
                AidRequest.details.ilike(like),
                AidRequest.contact_phone.ilike(like),
                User.full_name.ilike(like),
                User.phone.ilike(like),
            )
        )
    since = parse_time(updated_since)
    if since is not None:
        query = query.where(AidRequest.updated_at >= since)

    total = db.scalar(select(func.count()).select_from(query.subquery()))

    if sort == "oldest":
        order = [AidRequest.submitted_at.asc(), AidRequest.seq.asc()]
    elif sort == "updated":
        order = [AidRequest.updated_at.desc()]
    elif sort == "severity":
        # Most severe first, unscored ahead of scored so nothing waits unseen.
        order = [
            case((AidRequest.severity.is_(None), 0), else_=1),
            AidRequest.severity.asc(),
            AidRequest.submitted_at.asc(),
        ]
    else:
        order = [AidRequest.submitted_at.desc(), AidRequest.seq.desc()]

    rows = db.scalars(
        query.options(selectinload(AidRequest.photos), selectinload(AidRequest.user))
        .order_by(*order)
        .limit(limit)
        .offset(offset)
    ).all()
    return CoordinatorRequestList(
        items=[coordinator_request_out(r) for r in rows],
        total=total,
        limit=limit,
        offset=offset,
        server_time=iso(server_time),
    )


def find(db: Session, request_id: str) -> AidRequest:
    """Accepts the id or the reference, so `AF-0042` works in a URL too."""
    request = db.scalar(
        select(AidRequest).where(or_(AidRequest.id == request_id, AidRequest.reference == request_id))
    )
    if request is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such request.")
    return request


@router.get("/requests/{request_id}", response_model=CoordinatorRequestDetailOut)
def get_request(request_id: str, db: Session = Depends(get_db)):
    return coordinator_detail_out(find(db, request_id))


@router.patch("/requests/{request_id}", response_model=CoordinatorRequestOut)
def update_request(
    request_id: str, body: CoordinatorPatch, db: Session = Depends(get_db)
) -> CoordinatorRequestOut:
    request = find(db, request_id)
    sent = body.model_fields_set
    changed = {}

    if "severity" in sent and body.severity != request.severity:
        changed["severity"] = body.severity
        request.severity = body.severity

    if "reference" in sent:
        reference = (body.reference or "").strip() or None
        if reference != request.reference:
            if reference and db.scalar(
                select(AidRequest).where(AidRequest.reference == reference, AidRequest.id != request.id)
            ):
                raise HTTPException(status.HTTP_409_CONFLICT, "Another request already has that reference.")
            changed["reference"] = reference
            request.reference = reference

    for field in ("team_distance_miles", "assigned_team"):
        if field in sent and getattr(body, field) != getattr(request, field):
            changed[field] = getattr(body, field)
            setattr(request, field, getattr(body, field))

    if "coordinator_notes" in sent and body.coordinator_notes is not None:
        if body.coordinator_notes != request.coordinator_notes:
            changed["coordinator_notes"] = True
            request.coordinator_notes = body.coordinator_notes

    new_stage = body.stage if "stage" in sent and body.stage else None
    if new_stage and new_stage != request.stage:
        now = utcnow()
        index = STAGES.index(new_stage)
        # Moving back clears the later stages, so the tracker never shows a
        # step as reached that the request has been pulled back from.
        for later in STAGES[index + 1:]:
            request.set_stage_timestamp(later, None)
        if request.stage_timestamp(new_stage) is None:
            request.set_stage_timestamp(new_stage, now)
        changed["stage"] = {"from": request.stage, "to": new_stage}
        request.stage = new_stage

    if changed:
        log_event(db, request, "coordinator", "updated", changed)
        db.commit()
        db.refresh(request)

    if new_stage and "stage" in changed:
        notify_stage(request)
    return coordinator_request_out(request)


def notify_stage(request: AidRequest) -> None:
    user = request.user
    if not user.wants_text_updates or request.is_cancelled:
        return
    phone = request.contact_phone or user.phone
    text = notify.stage_text(request.stage, request.reference)
    if phone and text:
        to = normalize_phone(phone)
        if to:
            notify.send_sms(to, text)


@router.get("/photos/{photo_id}")
def get_photo(photo_id: str, db: Session = Depends(get_db)) -> Response:
    photo = db.get(RequestPhoto, photo_id)
    data = storage.load(photo.storage_key) if photo else None
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such photo.")
    return Response(content=data, media_type=photo.content_type)


@router.get("/stats", response_model=StatsOut)
def stats(db: Session = Depends(get_db)) -> StatsOut:
    def count(*where) -> int:
        return db.scalar(select(func.count()).select_from(AidRequest).where(*where)) or 0

    is_open = (AidRequest.is_cancelled.is_(False), AidRequest.stage != "done")
    return StatsOut(
        total=count(),
        open=count(*is_open),
        cancelled=count(AidRequest.is_cancelled.is_(True)),
        unscored_open=count(*is_open, AidRequest.severity.is_(None)),
        by_stage={s: count(AidRequest.stage == s, AidRequest.is_cancelled.is_(False)) for s in STAGES},
        by_need={n: count(AidRequest.need == n, *is_open) for n in NEEDS},
        by_severity={
            **{str(level): count(AidRequest.severity == level, *is_open) for level in (1, 2, 3, 4)},
            "unscored": count(AidRequest.severity.is_(None), *is_open),
        },
    )


@router.get("/operation", response_model=Optional[OperationOut])
def get_operation(db: Session = Depends(get_db)) -> Optional[OperationOut]:
    op = db.scalar(select(ReliefOperation).order_by(ReliefOperation.updated_at.desc()))
    return OperationOut(name=op.name, area=op.area, is_active=op.is_active) if op else None


@router.put("/operation", response_model=OperationOut)
def put_operation(body: OperationIn, db: Session = Depends(get_db)) -> OperationOut:
    """Sets the one relief operation the app's home screen announces."""
    op = db.scalar(select(ReliefOperation).order_by(ReliefOperation.updated_at.desc()))
    if op is None:
        op = ReliefOperation(name=body.name)
        db.add(op)
    op.name, op.area, op.is_active = body.name.strip(), body.area.strip(), body.is_active
    op.updated_at = utcnow()
    db.commit()
    return OperationOut(name=op.name, area=op.area, is_active=op.is_active)

