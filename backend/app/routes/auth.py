"""Sign-in by one-time code (phone or email), Sign in with Apple, and guests.

There is no separate "sign up" call: verifying a code finds the account for
that number or creates it, so nobody hits a dead end for picking the wrong
button. Sign-up just sends profile fields along with the code.
"""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import notify
from ..config import settings
from ..db import get_db, utcnow
from ..limits import limit
from ..models import AidRequest, AuthToken, OtpChallenge, User
from ..schemas import (
    AppleSignInIn,
    AuthStartIn,
    AuthStartOut,
    AuthVerifyIn,
    ProfileFields,
    SessionOut,
)
from ..security import (
    current_user,
    hash_code,
    hash_token,
    is_local,
    issue_token,
    mask,
    new_code,
    normalize_email,
    normalize_phone,
    optional_user,
)
from ..serialize import profile_out

log = logging.getLogger("aidflow.auth")
router = APIRouter(prefix="/v1/auth", tags=["auth"])


def normalize(channel: str, destination: str) -> str:
    value = normalize_phone(destination) if channel == "phone" else normalize_email(destination)
    if value is None:
        detail = (
            "Enter a phone number with its area code."
            if channel == "phone"
            else "Enter an email address like name@example.com."
        )
        raise HTTPException(422, detail)
    return value


@router.post("/start", response_model=AuthStartOut)
def start(body: AuthStartIn, http: Request, db: Session = Depends(get_db)) -> AuthStartOut:
    destination = normalize(body.channel, body.destination)
    if body.channel == "phone" and not destination.startswith(tuple(settings.sms_country_codes)):
        raise HTTPException(422, "We can't text that country. Use an email address, or ask for help without an account.")
    limit(http, "code", "Too many codes requested from this connection. You can still ask for help without an "
                        "account. If you're in danger, call 911.")

    window_start = utcnow() - timedelta(minutes=10)
    recent = db.scalar(
        select(func.count())
        .select_from(OtpChallenge)
        .where(OtpChallenge.destination == destination, OtpChallenge.created_at >= window_start)
    )
    if recent >= settings.otp_max_per_window:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Too many codes requested. Wait a few minutes and try again.",
        )

    if body.channel == "phone" and settings.sms_configured:
        today = db.scalar(
            select(func.count()).select_from(OtpChallenge)
            .where(OtpChallenge.channel == "phone", OtpChallenge.created_at >= utcnow() - timedelta(days=1))
        )
        if today >= settings.max_code_texts_per_day:
            log.error("Sign-in texts are paused: %s already sent in 24 hours.", today)
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "We can't text codes right now. Use an email address, or ask for help without an account.",
            )

    # A fixed code for one demo account, so a recording shows no code on
    # screen. Development servers only.
    demo = bool(
        settings.dev_mode and settings.demo_code and settings.demo_email
        and body.channel == "email" and destination == settings.demo_email
    )
    code = settings.demo_code if demo else new_code()
    challenge = OtpChallenge(
        channel=body.channel,
        destination=destination,
        purpose=body.purpose,
        code_hash="",
        expires_at=utcnow() + timedelta(minutes=settings.otp_ttl_minutes),
    )
    db.add(challenge)
    db.flush()
    challenge.code_hash = hash_code(challenge.id, code)
    db.commit()

    message = f"Your AidFlow code is {code}. It expires in {settings.otp_ttl_minutes} minutes."
    if demo:
        delivered = True
    elif body.channel == "phone":
        delivered = notify.send_sms(destination, message)
    else:
        delivered = notify.send_email(destination, "Your AidFlow code", message)

    if not delivered and not settings.dev_mode:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "We couldn't send a code right now. If you need help, call 911.",
        )

    return AuthStartOut(
        challenge_id=challenge.id,
        channel=body.channel,
        sent_to=mask(body.channel, destination),
        # Only to a program on this same computer, like the iOS simulator. A
        # phone on the Wi-Fi has to be given the code from the server's log.
        dev_code=code if (settings.dev_mode and not delivered and is_local(http)) else None,
    )


def consume_challenge(db: Session, challenge_id: str, code: str, purpose: str) -> OtpChallenge:
    challenge = db.get(OtpChallenge, challenge_id)
    if challenge is None or challenge.purpose != purpose:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That code has expired. Ask for a new one.")
    if challenge.consumed_at is not None or challenge.expires_at < utcnow():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That code has expired. Ask for a new one.")
    if challenge.attempts >= settings.otp_max_attempts:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, "Too many tries. Ask for a new code."
        )
    if challenge.code_hash != hash_code(challenge.id, code.strip()):
        challenge.attempts += 1
        db.commit()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That code didn't match. Check it and try again.")
    challenge.consumed_at = utcnow()
    return challenge


def adopt_guest(db: Session, guest: Optional[User], account: User) -> None:
    """A guest who then signs in keeps the requests they already sent."""
    if guest is None or guest.kind != "guest" or guest.id == account.id:
        return
    for request in db.scalars(select(AidRequest).where(AidRequest.user_id == guest.id)):
        request.user_id = account.id
    if not account.full_name and guest.full_name:
        account.full_name = guest.full_name
    db.flush()
    # Reload the guest so its now-empty request list is what the delete sees.
    db.expire(guest)
    db.delete(guest)


def apply_profile(db: Session, user: User, fields: Optional[ProfileFields]) -> None:
    if fields is None:
        return
    if fields.full_name is not None and fields.full_name.strip():
        user.full_name = fields.full_name.strip()
    if fields.wants_text_updates is not None:
        user.wants_text_updates = fields.wants_text_updates
    if fields.language is not None:
        user.language = fields.language
    if fields.email is not None and fields.email.strip() and not user.email:
        email = normalize_email(fields.email)
        if email and db.scalar(select(User).where(User.email == email)) is None:
            user.email = email
            user.email_verified = False


@router.post("/verify", response_model=SessionOut)
def verify(
    body: AuthVerifyIn,
    db: Session = Depends(get_db),
    signed_in: Optional[User] = Depends(optional_user),
) -> SessionOut:
    challenge = consume_challenge(db, body.challenge_id, body.code, "sign_in")

    if challenge.channel == "phone":
        user = db.scalar(select(User).where(User.phone == challenge.destination))
    else:
        user = db.scalar(
            select(User).where(User.email == challenge.destination, User.email_verified.is_(True))
        )
        if user is None:
            # Someone else typed this address unproven. Proving it wins.
            squatter = db.scalar(select(User).where(User.email == challenge.destination))
            if squatter is not None:
                squatter.email = None
                db.flush()

    if user is None and signed_in is not None and signed_in.kind == "guest":
        # Turn the guest into the account, keeping its requests in place.
        user = signed_in
        user.kind = "account"
    elif user is None:
        user = User(kind="account")
        db.add(user)
    else:
        adopt_guest(db, signed_in, user)

    if challenge.channel == "phone":
        user.phone = challenge.destination
    else:
        user.email = challenge.destination
        user.email_verified = True

    apply_profile(db, user, body.profile)
    db.flush()
    token = issue_token(db, user)
    db.commit()
    return SessionOut(token=token, profile=profile_out(user))


@router.post("/guest", response_model=SessionOut)
def guest(http: Request, db: Session = Depends(get_db)) -> SessionOut:
    limit(http, "guest", "Too many people have started from this connection in the last hour. "
                         "Try again in a few minutes. If you're in danger, call 911.")
    user = User(kind="guest")
    db.add(user)
    db.flush()
    token = issue_token(db, user)
    db.commit()
    return SessionOut(token=token, profile=profile_out(user))


@router.post("/apple", response_model=SessionOut)
def apple(
    body: AppleSignInIn,
    db: Session = Depends(get_db),
    signed_in: Optional[User] = Depends(optional_user),
) -> SessionOut:
    import jwt

    try:
        jwks = jwt.PyJWKClient("https://appleid.apple.com/auth/keys")
        key = jwks.get_signing_key_from_jwt(body.identity_token)
        claims = jwt.decode(
            body.identity_token,
            key.key,
            algorithms=["RS256"],
            audience=settings.apple_bundle_id,
            issuer="https://appleid.apple.com",
        )
    except Exception:  # noqa: BLE001
        log.exception("Apple token rejected")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in with Apple didn't work. Try again.")

    sub = claims["sub"]
    user = db.scalar(select(User).where(User.apple_sub == sub))
    if user is None and signed_in is not None and signed_in.kind == "guest":
        user = signed_in
        user.kind = "account"
    elif user is None:
        user = User(kind="account")
        db.add(user)
    else:
        adopt_guest(db, signed_in, user)
    user.apple_sub = sub

    email = normalize_email(claims.get("email") or body.email or "")
    if email and not user.email and db.scalar(select(User).where(User.email == email)) is None:
        user.email = email
        user.email_verified = bool(claims.get("email_verified") in (True, "true"))
    if body.full_name and not user.full_name:
        user.full_name = body.full_name.strip()

    db.flush()
    token = issue_token(db, user)
    db.commit()
    return SessionOut(token=token, profile=profile_out(user))


@router.post("/signout", status_code=status.HTTP_204_NO_CONTENT)
def signout(
    authorization: Optional[str] = Header(default=None),
    _: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> None:
    token = (authorization or "").partition(" ")[2].strip()
    row = db.scalar(select(AuthToken).where(AuthToken.token_hash == hash_token(token)))
    if row is not None:
        row.revoked = True
        db.commit()
