"""Outbound texts and emails.

With Twilio or SMTP configured, messages go out for real. Without them, dev mode
writes them to the server log, which is what you want on a laptop; otherwise the
log only says one wasn't sent, since messages can hold sign-in codes. Sending
never raises into a request: a failed text must not fail someone's ask for help.
"""

from __future__ import annotations

import base64
import json
import logging
import smtplib
import ssl
import urllib.parse
import urllib.request
from email.message import EmailMessage

from fastapi import BackgroundTasks

from .config import settings
from .limits import window

log = logging.getLogger("aidflow.notify")


def send_sms(to: str, body: str) -> bool:
    if not settings.sms_configured:
        log.info("SMS (not sent, no provider) to %s: %s", to, body if settings.dev_mode else "(hidden)")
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
        log.info("Email (not sent, no provider) to %s: %s / %s", to, subject,
                 body if settings.dev_mode else "(hidden)")
        return False
    msg = EmailMessage()
    msg["From"] = settings.smtp_from
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(body)
    try:
        tls = ssl.create_default_context()
        # Port 465 is encrypted from the first byte; others upgrade first.
        implicit = settings.smtp_port == 465
        with (
            smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=10, context=tls) if implicit
            else smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10)
        ) as smtp:
            if not implicit:
                smtp.starttls(context=tls)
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


def alert_critical(reference: str, need: str, town: str) -> None:
    """Tells whoever is on call that a request looks critical, for when nobody
    has the dashboard open. No personal details: these go to lock screens."""
    if not (settings.alert_phones or settings.alert_emails):
        return
    # Caps the bill if someone floods the queue.
    if not window.take("critical-alert", 20, 60 * 60):
        log.warning("Not sending an alert for %s: 20 already went out this hour.", reference)
        return
    text = f"AidFlow: {reference} looks critical. {need}{f' in {town}' if town else ''}. Open the dashboard to review it."
    for phone in settings.alert_phones:
        send_sms(phone, text)
    for email in settings.alert_emails:
        send_email(email, f"{reference} looks critical", text)


def later(background: BackgroundTasks, send: Callable[..., object], *args: object) -> None:
    """Runs `send` after the response, or before it on Vercel, where a function
    may stop as soon as it has answered."""
    if settings.serverless:
        send(*args)
    else:
        background.add_task(send, *args)
