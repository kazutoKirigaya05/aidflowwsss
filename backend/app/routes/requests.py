"""A requester's own requests and photos."""

from __future__ import annotations

import json
import logging
from datetime import timedelta
from typing import List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import notify
from .. import photos as storage
from ..config import settings
from ..db import get_db, lock, utcnow
from ..limits import limit
from ..models import AidRequest, ReliefOperation, RequestEvent, RequestPhoto, User
from ..schemas import OperationOut, PhotoOut, PhotoPatch, RequestIn, RequestOut, RequestPatch
from ..security import current_user
from ..serialize import photo_out, request_out
from ..scoring import score_photo
from ..triage import apply_suggestion

log = logging.getLogger("aidflow.requests")
router = APIRouter(prefix="/v1", tags=["requests"])

MAX_PHOTOS_PER_REQUEST = 10
MAX_REQUESTS_PER_HOUR = 6


def reference_for(seq: int) -> str:
    return f"AF-{seq:04d}"


def own_request(db: Session, user: User, request_id: str) -> AidRequest:
    request = db.scalar(select(AidRequest).where(AidRequest.id == request_id))
    # Someone else's request reads as missing, not forbidden.
    if request is None or request.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This request is no longer available.")
    return request


def log_event(
    db: Session,
    request: AidRequest,
    actor: str,
    kind: str,
    detail: dict,
    coordinator_id: Optional[str] = None,
    summary: str = "",
    reason: str = "",
) -> None:
    db.add(RequestEvent(
        request_id=request.id, actor=actor, kind=kind, detail=json.dumps(detail),
        coordinator_id=coordinator_id, summary=summary, reason=reason,
    ))


def alert_critical(background: BackgroundTasks, request: AidRequest) -> None:
    need = request.need.replace("_", " ").capitalize()
    notify.later(background, notify.alert_critical, request.reference, need, request.town)


@router.get("/operation", response_model=Optional[OperationOut])
def operation(db: Session = Depends(get_db)) -> Optional[OperationOut]:
    op = db.scalar(
        select(ReliefOperation)
        .where(ReliefOperation.is_active.is_(True))
        .order_by(ReliefOperation.updated_at.desc())
    )
    if op is None:
        return None
    return OperationOut(name=op.name, area=op.area, is_active=op.is_active)


@router.get("/requests", response_model=List[RequestOut])
def list_requests(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.scalars(
        select(AidRequest)
        .where(AidRequest.user_id == user.id)
        .order_by(AidRequest.submitted_at.desc(), AidRequest.seq.desc())
    )
    return [request_out(r) for r in rows]


@router.post("/requests", response_model=RequestOut, status_code=status.HTTP_201_CREATED)
def create_request(
    body: RequestIn, http: Request, background: BackgroundTasks,
    user: User = Depends(current_user), db: Session = Depends(get_db),
) -> RequestOut:
    if not body.address.street.strip() and not body.address.locality.strip() and (
        body.latitude is None or body.longitude is None
    ):
        raise HTTPException(
            422, "Tell us where you are so volunteers can find you."
        )
    now = utcnow()
    recent = db.scalar(select(func.count()).select_from(AidRequest).where(
        AidRequest.user_id == user.id, AidRequest.submitted_at >= now - timedelta(hours=1)
    ))
    if recent >= MAX_REQUESTS_PER_HOUR:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            f"You've sent {recent} requests in the last hour, and coordinators can see them. "
            "If you're in danger, call 911.",
        )
    limit(http, "request", "Too many requests have come from this connection in the last hour. "
                           "Try again in a few minutes. If you're in danger, call 911.")
    request = AidRequest(
        user_id=user.id,
        need=body.need,
        people_count=body.people_count,
        street=body.address.street.strip(),
        locality=body.address.locality.strip(),
        latitude=body.latitude,
        longitude=body.longitude,
        details=body.details.strip(),
        contact_phone=body.contact_phone.strip(),
        stage="received",
        received_at=now,
        submitted_at=now,
    )
    apply_suggestion(request)
    # Numbers are handed out in the order requests are saved, so an alert
    # watching for higher numbers can't miss one.
    lock(db, 727102)
    db.add(request)
    db.flush()
    request.reference = reference_for(request.seq)
    log_event(db, request, "requester", "created", {"need": body.need})
    db.commit()
    db.refresh(request)
    if request.suggested_severity == 1:
        alert_critical(background, request)
    return request_out(request)


@router.get("/requests/{request_id}", response_model=RequestOut)
def get_request(request_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return request_out(own_request(db, user, request_id))


@router.patch("/requests/{request_id}", response_model=RequestOut)
def update_request(
    request_id: str,
    body: RequestPatch,
    background: BackgroundTasks,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RequestOut:
    request = own_request(db, user, request_id)
    if not request.is_open:
        raise HTTPException(status.HTTP_409_CONFLICT, "This request is closed and can't be changed.")

    changed = {}
    sent = body.model_fields_set
    for field in ("need", "people_count", "latitude", "longitude"):
        if field in sent:
            value = getattr(body, field)
            if value is None and field in ("need", "people_count"):
                continue
            if getattr(request, field) != value:
                changed[field] = value
                setattr(request, field, value)
    for field in ("details", "contact_phone"):
        if field in sent and getattr(body, field) is not None:
            value = getattr(body, field).strip()
            if getattr(request, field) != value:
                changed[field] = value
                setattr(request, field, value)
    if "address" in sent and body.address is not None:
        street, locality = body.address.street.strip(), body.address.locality.strip()
        if not street and not locality and (request.latitude is None or request.longitude is None):
            raise HTTPException(
                422,
                "Tell us where you are so volunteers can find you.",
            )
        if (street, locality) != (request.street, request.locality):
            changed["address"] = {"street": street, "locality": locality}
            request.street, request.locality = street, locality

    if changed:
        before = request.suggested_severity
        apply_suggestion(request)
        log_event(db, request, "requester", "updated", changed)
        db.commit()
        db.refresh(request)
        if request.suggested_severity == 1 and before != 1:
            alert_critical(background, request)
    return request_out(request)


@router.post("/requests/{request_id}/cancel", response_model=RequestOut)
def cancel_request(
    request_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)
) -> RequestOut:
    request = own_request(db, user, request_id)
    if not request.is_cancelled:
        request.is_cancelled = True
        request.cancelled_at = utcnow()
        log_event(db, request, "requester", "cancelled", {})
        db.commit()
        db.refresh(request)
    return request_out(request)


# MARK: - Photos


@router.post(
    "/requests/{request_id}/photos",
    response_model=PhotoOut,
    status_code=status.HTTP_201_CREATED,
)
async def upload_photo(
    request_id: str,
    http: Request,
    background: BackgroundTasks,
    warning: Optional[str] = Query(default=None, max_length=300),
    warning_acknowledged: bool = False,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> PhotoOut:
    """The body is the image itself (JPEG, PNG or HEIC), not a form."""
    request = own_request(db, user, request_id)
    if len(request.photos) >= MAX_PHOTOS_PER_REQUEST:
        raise HTTPException(status.HTTP_409_CONFLICT, "That's the most photos one request can hold.")

    limit(http, "photo", "Too many photos have come from this connection in the last hour. Try again later.")

    data = await http.body()
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The photo was empty.")
    if len(data) > settings.max_photo_bytes:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "That photo is too large.")
    content_type = storage.sniff(data)
    if content_type is None:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "That file isn't a photo we can read.")

    photo = RequestPhoto(request_id=request.id, content_type=content_type, size_bytes=len(data),
                         storage_key="", warning=(warning or None),
                         warning_acknowledged=warning_acknowledged)
    db.add(photo)
    db.flush()
    photo.storage_key = await run_in_threadpool(storage.save, request.id, photo.id, data, content_type)
    log_event(db, request, "requester", "photo_added", {"photo_id": photo.id})
    request.updated_at = utcnow()
    db.commit()
    # The damage model scores it after the response, so the app never waits. On
    # Vercel nothing runs after the response, so there it takes a second longer.
    if settings.serverless:
        try:
            await run_in_threadpool(score_photo, photo.id)
        except Exception:  # noqa: BLE001
            # The photo is saved, which is what matters to the person sending it.
            log.exception("Couldn't score photo %s", photo.id)
        db.refresh(photo)
    else:
        background.add_task(score_photo, photo.id)
    return photo_out(photo, f"/v1/requests/{request.id}/photos")


def own_photo(db: Session, user: User, request_id: str, photo_id: str) -> RequestPhoto:
    request = own_request(db, user, request_id)
    photo = next((p for p in request.photos if p.id == photo_id), None)
    if photo is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That photo is no longer available.")
    return photo


@router.get("/requests/{request_id}/photos/{photo_id}")
def get_photo(
    request_id: str, photo_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)
) -> Response:
    photo = own_photo(db, user, request_id, photo_id)
    data = storage.load(photo.storage_key)
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That photo is no longer available.")
    return Response(content=data, media_type=photo.content_type,
                    headers={"Cache-Control": "private, max-age=86400"})


@router.patch("/requests/{request_id}/photos/{photo_id}", response_model=PhotoOut)
def patch_photo(
    request_id: str,
    photo_id: str,
    body: PhotoPatch,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> PhotoOut:
    photo = own_photo(db, user, request_id, photo_id)
    photo.warning_acknowledged = body.warning_acknowledged
    db.commit()
    return photo_out(photo, f"/v1/requests/{request_id}/photos")


@router.delete("/requests/{request_id}/photos/{photo_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_photo(
    request_id: str, photo_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)
) -> None:
    photo = own_photo(db, user, request_id, photo_id)
    request = photo.request
    storage.delete(photo.storage_key)
    request.photos.remove(photo)
    apply_suggestion(request)
    log_event(db, request, "requester", "photo_removed", {"photo_id": photo_id})
    request.updated_at = utcnow()
    db.commit()
