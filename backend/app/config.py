"""Settings, read from the environment and an optional `backend/.env` file.

Nothing here has a production secret baked in. `run.sh` writes a `.env` with a
freshly generated coordinator key the first time it runs.
"""

from __future__ import annotations

import hashlib
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional

BACKEND_DIR = Path(__file__).resolve().parent.parent


def _load_dotenv(path: Path) -> None:
    """Minimal KEY=VALUE loader. Real environment variables win."""
    if not path.exists():
        return
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


def _flag(name: str, default: bool = False) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _optional(name: str) -> Optional[str]:
    value = os.environ.get(name, "").strip()
    return value or None


def _list(name: str, default: str = "") -> List[str]:
    return [v.strip() for v in os.environ.get(name, default).split(",") if v.strip()]


def _first(*names: str) -> Optional[str]:
    """The first of these that is set. Vercel's Supabase integration has its
    own names for some of the values."""
    return next((v for v in map(_optional, names) if v), None)


DEFAULT_SECRET = "dev-only-secret-change-me"


@dataclass
class Settings:
    database_url: str
    photo_dir: Path
    coordinator_key: Optional[str]
    secret: str
    dev_mode: bool
    demo_email: Optional[str]
    demo_code: Optional[str]
    cors_origins: List[str]
    max_photo_bytes: int = 10 * 1024 * 1024
    otp_ttl_minutes: int = 10
    otp_max_attempts: int = 5
    otp_max_per_window: int = 5

    apple_bundle_id: str = "com.aidflow.AidFlow"

    twilio_account_sid: Optional[str] = None
    twilio_auth_token: Optional[str] = None
    twilio_from: Optional[str] = None

    smtp_host: Optional[str] = None
    smtp_port: int = 587
    smtp_user: Optional[str] = None
    smtp_password: Optional[str] = None
    smtp_from: Optional[str] = None

    # Multiplies every per-address limit in app/limits.py.
    limit_scale: float = 1.0
    # The most sign-in texts to send in a day, across everyone.
    max_code_texts_per_day: int = 500
    # Country codes sign-in texts may go to. Fraud rings run up bills by
    # requesting codes for numbers abroad.
    sms_country_codes: List[str] = field(default_factory=lambda: ["+1"])

    # Who to text or email when a request looks critical.
    alert_phones: List[str] = field(default_factory=list)
    alert_emails: List[str] = field(default_factory=list)

    # True on Vercel: nothing on disk or in memory lasts between requests, and
    # work left for after the response may never run.
    serverless: bool = False
    # Where photos go when there's no lasting disk.
    supabase_url: Optional[str] = None
    supabase_key: Optional[str] = None
    photo_bucket: str = "aidflow-photos"
    # Lets the first coordinator account be created over the internet.
    setup_code: Optional[str] = None

    extra: dict = field(default_factory=dict)

    @property
    def sms_configured(self) -> bool:
        return bool(self.twilio_account_sid and self.twilio_auth_token and self.twilio_from)

    @property
    def email_configured(self) -> bool:
        return bool(self.smtp_host and self.smtp_from)


def load_settings() -> Settings:
    _load_dotenv(BACKEND_DIR / ".env")
    data_dir = BACKEND_DIR / "data"
    serverless = _flag("VERCEL")
    database_url = _first("DATABASE_URL", "POSTGRES_URL") or f"sqlite:///{data_dir / 'aidflow.sqlite3'}"
    secret = _optional("AIDFLOW_SECRET")
    if secret is None and serverless:
        # One less thing to set up. The database address holds a password, so
        # this is just as private, and the same for every copy of the function.
        secret = hashlib.sha256(f"aidflow:{database_url}".encode()).hexdigest()
    return Settings(
        database_url=database_url,
        photo_dir=Path(os.environ.get("AIDFLOW_PHOTO_DIR", str(data_dir / "photos"))),
        coordinator_key=_optional("AIDFLOW_COORDINATOR_KEY"),
        secret=secret or DEFAULT_SECRET,
        dev_mode=_flag("AIDFLOW_DEV_MODE") and not serverless,
        demo_email=(_optional("AIDFLOW_DEMO_EMAIL") or "").lower() or None,
        demo_code=_optional("AIDFLOW_DEMO_CODE"),
        cors_origins=_list("AIDFLOW_CORS_ORIGINS"),
        apple_bundle_id=os.environ.get("AIDFLOW_APPLE_BUNDLE_ID", "com.aidflow.AidFlow"),
        twilio_account_sid=_optional("TWILIO_ACCOUNT_SID"),
        twilio_auth_token=_optional("TWILIO_AUTH_TOKEN"),
        twilio_from=_optional("TWILIO_FROM"),
        smtp_host=_optional("SMTP_HOST"),
        smtp_port=int(_optional("SMTP_PORT") or 587),
        smtp_user=_optional("SMTP_USER"),
        smtp_password=_optional("SMTP_PASSWORD"),
        smtp_from=_optional("SMTP_FROM"),
        limit_scale=float(_optional("AIDFLOW_LIMIT_SCALE") or 1),
        max_code_texts_per_day=int(_optional("AIDFLOW_MAX_CODE_TEXTS_PER_DAY") or 500),
        sms_country_codes=_list("AIDFLOW_SMS_COUNTRY_CODES") or ["+1"],
        alert_phones=_list("AIDFLOW_ALERT_PHONES"),
        alert_emails=_list("AIDFLOW_ALERT_EMAILS"),
        serverless=serverless,
        supabase_url=(_first("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL") or "").rstrip("/") or None,
        supabase_key=_first("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"),
        photo_bucket=_optional("AIDFLOW_PHOTO_BUCKET") or "aidflow-photos",
        setup_code=_optional("AIDFLOW_SETUP_CODE"),
    )


settings = load_settings()
