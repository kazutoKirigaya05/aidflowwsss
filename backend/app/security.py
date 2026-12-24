"""Bearer tokens for requesters, a shared key for coordinators, one-time codes."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from typing import Optional

from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db, utcnow
from .models import AuthToken, User


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def hash_code(challenge_id: str, code: str) -> str:
    return hmac.new(
        settings.secret.encode(), f"{challenge_id}:{code}".encode(), hashlib.sha256
    ).hexdigest()


def new_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def issue_token(db: Session, user: User) -> str:
    token = secrets.token_urlsafe(32)
    db.add(AuthToken(user_id=user.id, token_hash=hash_token(token)))
    return token


LOCAL_HOSTS = {"127.0.0.1", "::1"}
# Headers a reverse proxy adds. A request carrying them came from elsewhere,
# even though the proxy itself connects from this machine.
PROXY_HEADERS = ("x-forwarded-for", "x-real-ip", "forwarded")


def is_local(request: Request) -> bool:
    """True only for a program on this computer: the socket's own address, not
    anything a client could claim in a header."""
    host = request.client.host if request.client else ""
    return not settings.serverless and host in LOCAL_HOSTS and not any(h in request.headers for h in PROXY_HEADERS)


# MARK: - Normalising contact details


def normalize_phone(raw: str) -> Optional[str]:
    """E.164. A bare ten-digit number is taken as US, where AidFlow runs."""
    digits = re.sub(r"\D", "", raw or "")
    if raw.strip().startswith("+") and 8 <= len(digits) <= 15:
        return f"+{digits}"
    if len(digits) == 10:
        return f"+1{digits}"
    if len(digits) == 11 and digits.startswith("1"):
        return f"+{digits}"
    return None


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def normalize_email(raw: str) -> Optional[str]:
    value = (raw or "").strip().lower()
    return value if EMAIL_RE.match(value) else None


def mask(channel: str, destination: str) -> str:
    if channel == "phone":
        return f"••• {destination[-4:]}"
    name, _, domain = destination.partition("@")
    return f"{name[:1]}•••@{domain}"


# MARK: - Dependencies


def _bearer(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    scheme, _, value = authorization.partition(" ")
    if scheme.lower() != "bearer" or not value:
        return None
    return value.strip()


def optional_user(
    authorization: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
) -> Optional[User]:
    token = _bearer(authorization)
    if not token:
        return None
    row = db.scalar(
        select(AuthToken).where(
            AuthToken.token_hash == hash_token(token), AuthToken.revoked.is_(False)
        )
    )
    if row is None:
        return None
    row.last_used_at = utcnow()
    db.commit()
    return row.user


def current_user(user: Optional[User] = Depends(optional_user)) -> User:
    if user is None:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            "Sign in again to continue.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


# MARK: - Coordinators


PBKDF2_ITERATIONS = 600_000  # OWASP's recommendation for PBKDF2-HMAC-SHA256


def hash_password(password: str, iterations: int = PBKDF2_ITERATIONS) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)
    return f"pbkdf2_sha256${iterations}${salt.hex()}${digest.hex()}"


def check_password(password: str, stored: str) -> bool:
    try:
        scheme, iterations, salt, digest = stored.split("$")
        if scheme != "pbkdf2_sha256":
            return False
        candidate = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(iterations))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(candidate.hex(), digest)


def coordinator_from_token(db: Session, token: str):
    from .models import CoordinatorToken

    row = db.scalar(
        select(CoordinatorToken).where(
            CoordinatorToken.token_hash == hash_token(token), CoordinatorToken.revoked.is_(False)
        )
    )
    if row is None or row.expires_at < utcnow() or not row.coordinator.is_active:
        return None
    return row.coordinator


class CoordinatorAccess:
    """Who is acting on the dashboard: a signed-in coordinator, or a script
    holding the shared coordinator key (no person attached)."""

    def __init__(self, coordinator=None):
        self.coordinator = coordinator

    @property
    def id(self) -> Optional[str]:
        return self.coordinator.id if self.coordinator else None

    @property
    def initials(self) -> str:
        return self.coordinator.initials if self.coordinator else "Key"


def require_coordinator(
    authorization: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
) -> CoordinatorAccess:
    token = _bearer(authorization)
    key = settings.coordinator_key
    if token and key and hmac.compare_digest(token, key):
        return CoordinatorAccess()
    if token:
        coordinator = coordinator_from_token(db, token)
        if coordinator is not None:
            now = utcnow()
            if coordinator.last_seen_at is None or (now - coordinator.last_seen_at).total_seconds() > 60:
                coordinator.last_seen_at = now
                db.commit()
            return CoordinatorAccess(coordinator)
    raise HTTPException(
        status.HTTP_401_UNAUTHORIZED,
        "Sign in to continue.",
        headers={"WWW-Authenticate": "Bearer"},
    )
