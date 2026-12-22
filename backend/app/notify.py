"""Outbound texts and emails.

With Twilio or SMTP configured, messages go out for real. Without them, they
are written to the server log, which is what you want on a laptop. Sending
never raises into a request: a failed text must not fail someone's ask for help.
"""

from __future__ import annotations

import base64
import json
import logging
import smtplib
import urllib.parse
import urllib.request
from email.message import EmailMessage

from .config import settings

log = logging.getLogger("aidflow.notify")


def send_sms(to: str, body: str) -> bool:
    if not settings.sms_configured:
        log.info("SMS (not sent, no provider) to %s: %s", to, body)
        return False
    url = (
        "https://api.twilio.com/2010-04-01/Accounts/"
        f"{settings.twilio_account_sid}/Messages.json"
    )
    data = urllib.parse.urlencode({"To": to, "From": settings.twilio_from, "Body": body}).encode()
    auth = base64.b64encode(
        f"{settings.twilio_account_sid}:{settings.twilio_auth_token}".encode()
    ).decode()
    req = urllib.request.Request(url, data=data, headers={"Authorization": f"Basic {auth}"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            json.load(resp)
        return True
    except Exception:  # noqa: BLE001
        log.exception("SMS to %s failed", to)
        return False


def send_email(to: str, subject: str, body: str) -> bool:
    if not settings.email_configured:
        log.info("Email (not sent, no provider) to %s: %s / %s", to, subject, body)
        return False
    msg = EmailMessage()
    msg["From"] = settings.smtp_from
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(body)
    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as smtp:
            smtp.starttls()
            if settings.smtp_user:
                smtp.login(settings.smtp_user, settings.smtp_password or "")
            smtp.send_message(msg)
        return True
    except Exception:  # noqa: BLE001
        log.exception("Email to %s failed", to)
        return False


STAGE_TEXTS = {
    "assigned": "AidFlow: a volunteer team has been assigned to your request{ref}.",
    "help_on_the_way": "AidFlow: help is on the way for your request{ref}.",
    "done": "AidFlow: your request{ref} has been marked done. If you still need help, open the app or call 911.",
}


def stage_text(stage: str, reference: str | None) -> str | None:
    template = STAGE_TEXTS.get(stage)
    if template is None:
        return None
    return template.format(ref=f" {reference}" if reference else "")
