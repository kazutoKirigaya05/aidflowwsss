"""Request and response shapes. JSON keys are snake_case throughout."""

from __future__ import annotations

from datetime import datetime
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_serializer

Need = Literal["medical", "water_rescue", "shelter", "food_and_water", "debris", "other"]
Stage = Literal["received", "assigned", "help_on_the_way", "done"]
Language = Literal["english", "spanish"]


def iso(value: Optional[datetime]) -> Optional[str]:
    """UTC with milliseconds and a Z, which every client parses the same way."""
    if value is None:
        return None
    return value.strftime("%Y-%m-%dT%H:%M:%S.") + f"{value.microsecond // 1000:03d}Z"


class Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# MARK: - Auth


class AuthStartIn(BaseModel):
    channel: Literal["phone", "email"]
    destination: str = Field(min_length=3, max_length=254)
    # "change_phone" is for a signed-in person proving a new number.
    purpose: Literal["sign_in", "change_phone"] = "sign_in"


class AuthStartOut(BaseModel):
    challenge_id: str
    channel: str
    # Where the code went, masked, for "We sent a code to ••• 0148".
    sent_to: str
    # Only in dev mode, when no SMS or email provider is configured.
    dev_code: Optional[str] = None


class ProfileFields(BaseModel):
    full_name: Optional[str] = Field(default=None, max_length=200)
    phone: Optional[str] = Field(default=None, max_length=32)
    email: Optional[str] = Field(default=None, max_length=254)
    wants_text_updates: Optional[bool] = None
    language: Optional[Language] = None


class AuthVerifyIn(BaseModel):
    challenge_id: str
    code: str = Field(min_length=4, max_length=10)
    # Sent by sign-up; ignored fields stay as they are on an existing account.
    profile: Optional[ProfileFields] = None


class AppleSignInIn(BaseModel):
    identity_token: str
    full_name: Optional[str] = None
    email: Optional[str] = None


class ChangePhoneIn(BaseModel):
    challenge_id: str
    code: str = Field(min_length=4, max_length=10)


class EmergencyContactOut(Out):
    name: str = ""
    phone: str = ""


class ProfileOut(BaseModel):
    id: str
    kind: str
    full_name: str
    phone: str
    email: str
    wants_text_updates: bool
    language: str
    emergency_contact: EmergencyContactOut


class SessionOut(BaseModel):
    token: str
    profile: ProfileOut


class EmergencyContactIn(BaseModel):
    name: str = Field(default="", max_length=200)
    phone: str = Field(default="", max_length=32)


class ProfilePatch(BaseModel):
    full_name: Optional[str] = Field(default=None, max_length=200)
    email: Optional[str] = Field(default=None, max_length=254)
    wants_text_updates: Optional[bool] = None
    language: Optional[Language] = None
    emergency_contact: Optional[EmergencyContactIn] = None


# MARK: - Requests


class AddressIn(BaseModel):
    street: str = Field(default="", max_length=300)
    locality: str = Field(default="", max_length=300)


class RequestIn(BaseModel):
    need: Need
    people_count: int = Field(default=1, ge=1, le=500)
    address: AddressIn
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)
    details: str = Field(default="", max_length=4000)
    contact_phone: str = Field(default="", max_length=32)


class RequestPatch(BaseModel):
    need: Optional[Need] = None
    people_count: Optional[int] = Field(default=None, ge=1, le=500)
    address: Optional[AddressIn] = None
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)
    details: Optional[str] = Field(default=None, max_length=4000)
    contact_phone: Optional[str] = Field(default=None, max_length=32)


class PhotoOut(BaseModel):
    id: str
    content_type: str
    size_bytes: int
    warning: Optional[str]
    warning_acknowledged: bool
    created_at: datetime
    # Relative to the API root; fetch with the same Authorization header.
    url: str

    @field_serializer("created_at")
    def ser_dates(self, v: datetime) -> Optional[str]:
        return iso(v)


class PhotoPatch(BaseModel):
    warning_acknowledged: bool


class AddressOut(BaseModel):
    street: str
    locality: str


class RequestOut(BaseModel):
    id: str
    reference: Optional[str]
    need: str
    people_count: int
    address: AddressOut
    latitude: Optional[float]
    longitude: Optional[float]
    details: str
    contact_phone: str
    severity: Optional[int]
    stage: str
    stage_timestamps: Dict[str, str]
    team_distance_miles: Optional[float]
    is_cancelled: bool
    submitted_at: datetime
    updated_at: datetime
    photos: List[PhotoOut]

    @field_serializer("submitted_at", "updated_at")
    def ser_dates(self, v: datetime) -> Optional[str]:
        return iso(v)


class OperationOut(BaseModel):
    name: str
    area: str
    is_active: bool


# MARK: - Coordinator


class RequesterOut(BaseModel):
    id: str
    kind: str
    full_name: str
    phone: str
    email: str
    wants_text_updates: bool
    language: str
    emergency_contact: EmergencyContactOut


class EventOut(BaseModel):
    actor: str
    kind: str
    detail: str
    at: datetime

    @field_serializer("at")
    def ser_dates(self, v: datetime) -> Optional[str]:
        return iso(v)


class CoordinatorRequestOut(RequestOut):
    seq: int
    assigned_team: Optional[str]
    coordinator_notes: str
    cancelled_at: Optional[datetime]
    requester: RequesterOut

    @field_serializer("cancelled_at")
    def ser_cancelled(self, v: Optional[datetime]) -> Optional[str]:
        return iso(v)


class CoordinatorRequestDetailOut(CoordinatorRequestOut):
    events: List[EventOut]


class CoordinatorRequestList(BaseModel):
    items: List[CoordinatorRequestOut]
    total: int
    limit: int
    offset: int
    # Pass back as `updated_since` to fetch only what changed.
    server_time: str


class CoordinatorPatch(BaseModel):
    """Every field optional. Send `severity: null` to clear a score."""

    severity: Optional[int] = Field(default=None, ge=1, le=4)
    stage: Optional[Stage] = None
    reference: Optional[str] = Field(default=None, max_length=32)
    team_distance_miles: Optional[float] = Field(default=None, ge=0)
    assigned_team: Optional[str] = Field(default=None, max_length=200)
    coordinator_notes: Optional[str] = Field(default=None, max_length=8000)


class OperationIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    area: str = Field(default="", max_length=200)
    is_active: bool = True


class StatsOut(BaseModel):
    total: int
    open: int
    cancelled: int
    unscored_open: int
    by_stage: Dict[str, int]
    by_need: Dict[str, int]
    by_severity: Dict[str, int]
