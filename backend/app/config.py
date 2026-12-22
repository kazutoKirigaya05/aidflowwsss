"""Settings, read from the environment and an optional `backend/.env` file.

Nothing here has a production secret baked in. `run.sh` writes a `.env` with a
freshly generated coordinator key the first time it runs.
"""

from __future__ import annotations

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
    origins = os.environ.get("AIDFLOW_CORS_ORIGINS", "*")
    return Settings(
        database_url=os.environ.get(
            "DATABASE_URL", f"sqlite:///{data_dir / 'aidflow.sqlite3'}"
        ),
        photo_dir=Path(os.environ.get("AIDFLOW_PHOTO_DIR", str(data_dir / "photos"))),
        coordinator_key=_optional("AIDFLOW_COORDINATOR_KEY"),
        secret=os.environ.get("AIDFLOW_SECRET", "dev-only-secret-change-me"),
        dev_mode=_flag("AIDFLOW_DEV_MODE"),
        demo_email=(_optional("AIDFLOW_DEMO_EMAIL") or "").lower() or None,
        demo_code=_optional("AIDFLOW_DEMO_CODE"),
        cors_origins=[o.strip() for o in origins.split(",") if o.strip()],
        apple_bundle_id=os.environ.get("AIDFLOW_APPLE_BUNDLE_ID", "com.aidflow.AidFlow"),
        twilio_account_sid=_optional("TWILIO_ACCOUNT_SID"),
        twilio_auth_token=_optional("TWILIO_AUTH_TOKEN"),
        twilio_from=_optional("TWILIO_FROM"),
        smtp_host=_optional("SMTP_HOST"),
        smtp_port=int(os.environ.get("SMTP_PORT", "587")),
        smtp_user=_optional("SMTP_USER"),
        smtp_password=_optional("SMTP_PASSWORD"),
        smtp_from=_optional("SMTP_FROM"),
    )


settings = load_settings()
