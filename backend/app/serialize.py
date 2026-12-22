"""Rows to response shapes."""

from __future__ import annotations

from .models import STAGES, AidRequest, RequestPhoto, User
from .schemas import (
    AddressOut,
    CoordinatorRequestDetailOut,
    CoordinatorRequestOut,
    EmergencyContactOut,
    EventOut,
    PhotoOut,
    ProfileOut,
    RequesterOut,
    RequestOut,
    iso,
)


def profile_out(user: User) -> ProfileOut:
    return ProfileOut(
        id=user.id,
        kind=user.kind,
        full_name=user.full_name or "",
        phone=user.phone or "",
        email=user.email or "",
        wants_text_updates=user.wants_text_updates,
        language=user.language,
        emergency_contact=EmergencyContactOut(
            name=user.emergency_contact_name or "", phone=user.emergency_contact_phone or ""
        ),
    )


def photo_out(photo: RequestPhoto, prefix: str) -> PhotoOut:
    return PhotoOut(
        id=photo.id,
        content_type=photo.content_type,
        size_bytes=photo.size_bytes,
        warning=photo.warning,
        warning_acknowledged=photo.warning_acknowledged,
        created_at=photo.created_at,
        url=f"{prefix}/{photo.id}",
    )


def _base_fields(r: AidRequest, photo_prefix: str) -> dict:
    stamps = {}
    for stage in STAGES:
        value = r.stage_timestamp(stage)
        if value is not None:
            stamps[stage] = iso(value)
    return dict(
        id=r.id,
        reference=r.reference,
        need=r.need,
        people_count=r.people_count,
        address=AddressOut(street=r.street, locality=r.locality),
        latitude=r.latitude,
        longitude=r.longitude,
        details=r.details,
        contact_phone=r.contact_phone,
        severity=r.severity,
        stage=r.stage,
        stage_timestamps=stamps,
        team_distance_miles=r.team_distance_miles,
        is_cancelled=r.is_cancelled,
        submitted_at=r.submitted_at,
        updated_at=r.updated_at,
        photos=[photo_out(p, photo_prefix) for p in r.photos],
    )


def request_out(r: AidRequest) -> RequestOut:
    fields = _base_fields(r, f"/v1/requests/{r.id}/photos")
    # A request merged into another follows that one: the requester sees the
    # help actually coming, not a request nobody is working.
    primary = r.duplicate_of
    if primary is not None and not r.is_cancelled:
        mirrored = _base_fields(primary, "")
        for key in ("severity", "stage", "stage_timestamps", "team_distance_miles"):
            fields[key] = mirrored[key]
    return RequestOut(**fields)


def requester_out(user: User) -> RequesterOut:
    p = profile_out(user)
    return RequesterOut(**p.model_dump())


def coordinator_request_out(r: AidRequest) -> CoordinatorRequestOut:
    return CoordinatorRequestOut(
        **_base_fields(r, "/v1/coordinator/photos"),
        seq=r.seq,
        assigned_team=r.assigned_team,
        coordinator_notes=r.coordinator_notes or "",
        cancelled_at=r.cancelled_at,
        requester=requester_out(r.user),
    )


def coordinator_detail_out(r: AidRequest) -> CoordinatorRequestDetailOut:
    base = coordinator_request_out(r)
    return CoordinatorRequestDetailOut(
        **base.__dict__,
        events=[EventOut(actor=e.actor, kind=e.kind, detail=e.detail, at=e.at) for e in r.events],
    )
