"""Tables.

The coordinator dashboard reads the same tables the app writes, so a request
sent from a phone is a row in `requests` the moment the API accepts it.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import List, Optional

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base, utcnow


def new_id() -> str:
    return str(uuid.uuid4())


NEEDS = ("medical", "water_rescue", "shelter", "food_and_water", "debris", "other")
STAGES = ("received", "assigned", "help_on_the_way", "done")
LANGUAGES = ("english", "spanish")


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    # "guest" (no account, by design) or "account".
    kind: Mapped[str] = mapped_column(String(16), default="account")
    full_name: Mapped[str] = mapped_column(String(200), default="")
    phone: Mapped[Optional[str]] = mapped_column(String(32), unique=True, nullable=True)
    email: Mapped[Optional[str]] = mapped_column(String(254), unique=True, nullable=True)
    # Only a verified email can be used to sign in. One typed at sign-up is
    # kept for contact but cannot open the account until it is proven.
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    apple_sub: Mapped[Optional[str]] = mapped_column(String(255), unique=True, nullable=True)
    wants_text_updates: Mapped[bool] = mapped_column(Boolean, default=True)
    language: Mapped[str] = mapped_column(String(16), default="english")
    emergency_contact_name: Mapped[str] = mapped_column(String(200), default="")
    emergency_contact_phone: Mapped[str] = mapped_column(String(32), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)

    requests: Mapped[List["AidRequest"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )


class AuthToken(Base):
    __tablename__ = "auth_tokens"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    last_used_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)

    user: Mapped[User] = relationship()


class OtpChallenge(Base):
    __tablename__ = "otp_challenges"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    channel: Mapped[str] = mapped_column(String(8))  # "phone" | "email"
    destination: Mapped[str] = mapped_column(String(254), index=True)
    # "sign_in" (find or create the account) or "change_phone".
    purpose: Mapped[str] = mapped_column(String(16), default="sign_in")
    code_hash: Mapped[str] = mapped_column(String(64))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    consumed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)


class LimitEvent(Base):
    """One counted event for app/limits.py, where memory doesn't last. The key
    is hashed, so this isn't a log of who did what."""

    __tablename__ = "limit_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(String(64), index=True)
    at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)


class AidRequest(Base):
    __tablename__ = "requests"
    # Declared here as well as on the column: `duplicate_of_id` points at `id`,
    # and Postgres needs the constraint to exist as the table is made.
    __table_args__ = (UniqueConstraint("id"),)

    # `seq` gives each request a short, ordered number for its reference.
    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    id: Mapped[str] = mapped_column(String(36), unique=True, index=True, default=new_id)
    reference: Mapped[Optional[str]] = mapped_column(String(32), unique=True, nullable=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)

    need: Mapped[str] = mapped_column(String(32), index=True)
    people_count: Mapped[int] = mapped_column(Integer, default=1)
    street: Mapped[str] = mapped_column(String(300), default="")
    locality: Mapped[str] = mapped_column(String(300), default="")
    latitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    longitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    details: Mapped[str] = mapped_column(Text, default="")
    contact_phone: Mapped[str] = mapped_column(String(32), default="")

    # Set by a coordinator. Null means nobody has scored it yet.
    severity: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, index=True)
    stage: Mapped[str] = mapped_column(String(32), default="received", index=True)
    received_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    assigned_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    help_on_the_way_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    done_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    team_distance_miles: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    assigned_team: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    team_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("volunteer_teams.id", ondelete="SET NULL"), nullable=True, index=True
    )
    coordinator_notes: Mapped[str] = mapped_column(Text, default="")

    # The rules-based suggestion, worked out when the request arrives or
    # changes. Advice only: `severity` stays empty until a person decides.
    suggested_severity: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    suggestion_strength: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    suggestion_reasons: Mapped[str] = mapped_column(Text, default="")
    # "model" when the damage CNN scored a photo, "rules" when only the text
    # rules had anything to go on.
    suggestion_source: Mapped[Optional[str]] = mapped_column(String(8), nullable=True)
    # How the current severity was set: "confirmed" (agreed with the
    # suggestion), "override" (differed from it) or "rated" (no suggestion).
    severity_source: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    rated_by_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("coordinators.id", ondelete="SET NULL"), nullable=True
    )
    first_opened_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True, index=True)
    duplicate_of_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("requests.id", ondelete="SET NULL"), nullable=True, index=True
    )

    is_cancelled: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    cancelled_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    submitted_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=utcnow, onupdate=utcnow, index=True
    )

    user: Mapped[User] = relationship(back_populates="requests")
    photos: Mapped[List["RequestPhoto"]] = relationship(
        back_populates="request",
        cascade="all, delete-orphan",
        order_by="RequestPhoto.created_at",
    )
    events: Mapped[List["RequestEvent"]] = relationship(
        back_populates="request",
        cascade="all, delete-orphan",
        order_by="RequestEvent.at",
    )

    team: Mapped[Optional["VolunteerTeam"]] = relationship(foreign_keys=[team_id])
    rated_by: Mapped[Optional["Coordinator"]] = relationship(foreign_keys=[rated_by_id])
    duplicate_of: Mapped[Optional["AidRequest"]] = relationship(
        remote_side="AidRequest.id", foreign_keys=[duplicate_of_id]
    )

    @property
    def is_open(self) -> bool:
        return not self.is_cancelled and self.stage != "done" and self.duplicate_of_id is None

    @property
    def town(self) -> str:
        """The town part of the locality line: "Noblesville, IN 46060" -> "Noblesville"."""
        return town_of(self.locality)

    def stage_timestamp(self, stage: str) -> Optional[datetime]:
        return getattr(self, f"{stage}_at")

    def set_stage_timestamp(self, stage: str, value: Optional[datetime]) -> None:
        setattr(self, f"{stage}_at", value)


class RequestPhoto(Base):
    __tablename__ = "request_photos"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    request_id: Mapped[str] = mapped_column(
        ForeignKey("requests.id", ondelete="CASCADE"), index=True
    )
    storage_key: Mapped[str] = mapped_column(String(300))
    content_type: Mapped[str] = mapped_column(String(64))
    size_bytes: Mapped[int] = mapped_column(Integer)
    # An automated quality note (too dark, say). Advice, never a gate.
    warning: Mapped[Optional[str]] = mapped_column(String(300), nullable=True)
    # The requester chose "Keep anyway".
    warning_acknowledged: Mapped[bool] = mapped_column(Boolean, default=False)

    # The damage CNN's reading of this photo (see app/vision.py). Null until
    # scored, or if no model is loaded.
    damage_label: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    damage_confidence: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    damage_probabilities: Mapped[str] = mapped_column(Text, default="")  # JSON
    model_version: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    scored_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    request: Mapped[AidRequest] = relationship(back_populates="photos")


class RequestEvent(Base):
    """An audit trail the dashboard can show: who changed what, and when."""

    __tablename__ = "request_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    request_id: Mapped[str] = mapped_column(
        ForeignKey("requests.id", ondelete="CASCADE"), index=True
    )
    actor: Mapped[str] = mapped_column(String(16))  # requester | coordinator | system
    coordinator_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("coordinators.id", ondelete="SET NULL"), nullable=True
    )
    kind: Mapped[str] = mapped_column(String(32))
    detail: Mapped[str] = mapped_column(Text, default="")
    # A coordinator's decision, in words, for the Operations decision log.
    summary: Mapped[str] = mapped_column(String(300), default="")
    reason: Mapped[str] = mapped_column(Text, default="")
    at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)

    request: Mapped[AidRequest] = relationship(back_populates="events")
    coordinator: Mapped[Optional["Coordinator"]] = relationship()


class ReliefOperation(Base):
    __tablename__ = "relief_operations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200))
    area: Mapped[str] = mapped_column(String(200), default="")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    # Where requesters go to ask for help, shown on the coordinator sign-in.
    request_link: Mapped[str] = mapped_column(String(300), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class Coordinator(Base):
    __tablename__ = "coordinators"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)
    full_name: Mapped[str] = mapped_column(String(200))
    password_hash: Mapped[str] = mapped_column(String(300))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    last_seen_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    @property
    def initials(self) -> str:
        parts = [p for p in self.full_name.split() if p]
        if not parts:
            return self.email[:2].upper()
        return (parts[0][0] + (parts[-1][0] if len(parts) > 1 else "")).upper()


class CoordinatorToken(Base):
    __tablename__ = "coordinator_tokens"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    coordinator_id: Mapped[str] = mapped_column(
        ForeignKey("coordinators.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    # Where the sign-in came from (a keyed hash of the address), so strangers
    # guessing passwords can't lock someone out of a place they've used before.
    address_hash: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    coordinator: Mapped[Coordinator] = relationship()


class PasswordReset(Base):
    __tablename__ = "password_resets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    coordinator_id: Mapped[str] = mapped_column(
        ForeignKey("coordinators.id", ondelete="CASCADE"), index=True
    )
    code_hash: Mapped[str] = mapped_column(String(64))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    consumed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)


class VolunteerTeam(Base):
    """A field team a coordinator can send. Its members are the volunteers the
    Coverage Map counts in its town."""

    __tablename__ = "volunteer_teams"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    lead_name: Mapped[str] = mapped_column(String(200), default="")
    lead_phone: Mapped[str] = mapped_column(String(32), default="")
    town: Mapped[str] = mapped_column(String(120), default="", index=True)
    latitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    longitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    members: Mapped[int] = mapped_column(Integer, default=1)
    # Off duty: kept on the books, not offered for assignment.
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Shelter(Base):
    __tablename__ = "shelters"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200))
    county: Mapped[str] = mapped_column(String(120), default="")
    address: Mapped[str] = mapped_column(String(300), default="")
    town: Mapped[str] = mapped_column(String(120), default="")
    beds: Mapped[int] = mapped_column(Integer, default=0)
    open_from: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    offers: Mapped[str] = mapped_column(Text, default="[]")  # JSON list of labels
    contact_name: Mapped[str] = mapped_column(String(200), default="")
    contact_phone: Mapped[str] = mapped_column(String(32), default="")
    contact_email: Mapped[str] = mapped_column(String(254), default="")
    # Registered by the public, so a coordinator approves it before use.
    status: Mapped[str] = mapped_column(String(16), default="pending")  # pending|approved|declined
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


def town_of(locality: str) -> str:
    import re

    first = (locality or "").split(",")[0].strip()
    first = re.sub(r"\s*\b\d{5}(-\d{4})?\b", "", first).strip()
    return first
