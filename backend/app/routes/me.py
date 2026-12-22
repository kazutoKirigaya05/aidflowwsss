"""The signed-in person's own profile."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import photos as storage
from ..db import get_db
from ..models import AidRequest, User
from ..schemas import ChangePhoneIn, ProfileOut, ProfilePatch
from ..security import current_user, normalize_email, normalize_phone
from ..serialize import profile_out
from .auth import consume_challenge

router = APIRouter(prefix="/v1/me", tags=["me"])


@router.get("", response_model=ProfileOut)
def get_me(user: User = Depends(current_user)) -> ProfileOut:
    return profile_out(user)


@router.patch("", response_model=ProfileOut)
def patch_me(
    body: ProfilePatch,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> ProfileOut:
    sent = body.model_fields_set
    if "full_name" in sent and body.full_name is not None:
        user.full_name = body.full_name.strip()
    if "wants_text_updates" in sent and body.wants_text_updates is not None:
        user.wants_text_updates = body.wants_text_updates
    if "language" in sent and body.language is not None:
        user.language = body.language
    if "emergency_contact" in sent and body.emergency_contact is not None:
        user.emergency_contact_name = body.emergency_contact.name.strip()
        user.emergency_contact_phone = body.emergency_contact.phone.strip()
    if "email" in sent and body.email is not None:
        raw = body.email.strip()
        if not raw:
            user.email, user.email_verified = None, False
        else:
            email = normalize_email(raw)
            if email is None:
                raise HTTPException(
                    422,
                    "Enter an email address like name@example.com.",
                )
            if email != user.email:
                taken = db.scalar(select(User).where(User.email == email, User.id != user.id))
                if taken is not None:
                    raise HTTPException(
                        status.HTTP_409_CONFLICT, "That email is already on another account."
                    )
                user.email, user.email_verified = email, False
    db.commit()
    return profile_out(user)


@router.post("/phone", response_model=ProfileOut)
def change_phone(
    body: ChangePhoneIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> ProfileOut:
    """Proves a new number with a code started with purpose `change_phone`."""
    challenge = consume_challenge(db, body.challenge_id, body.code, "change_phone")
    if challenge.channel != "phone":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That code was not for a phone number.")
    phone = normalize_phone(challenge.destination)
    taken = db.scalar(select(User).where(User.phone == phone, User.id != user.id))
    if taken is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "That number is already on another account.")
    user.phone = phone
    if user.kind == "guest":
        user.kind = "account"
    db.commit()
    return profile_out(user)


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
def delete_me(user: User = Depends(current_user), db: Session = Depends(get_db)) -> None:
    """Deletes the account, its requests and their photos."""
    for request in db.scalars(select(AidRequest).where(AidRequest.user_id == user.id)):
        for photo in request.photos:
            storage.delete(photo.storage_key)
    db.delete(user)
    db.commit()
