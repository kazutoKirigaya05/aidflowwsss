"""Command-line admin, for a server you can't open in a browser on itself.

    .venv/bin/python -m app.manage create-coordinator --email you@example.org --name "Your Name"
    .venv/bin/python -m app.manage reset-password --email you@example.org
    .venv/bin/python -m app.manage check [--email you@example.org] [--phone 317-555-0100]
    .venv/bin/python -m app.manage backup --to backups [--keep 14]
    .venv/bin/python -m app.manage restore backups/aidflow-....sqlite3.gz
    .venv/bin/python -m app.manage rescore-photos [--all]
    .venv/bin/python -m app.manage convert-model resnet50_medic.pth

create-coordinator and reset-password ask for the password without echoing it.
check says what still needs setting up before launch, and sends a test message
if you give it an address or number. rescore-photos scores photos the current
damage model hasn't (all of them, with --all).
"""

from __future__ import annotations

import argparse
import getpass
import sqlite3
import sys
from pathlib import Path

from sqlalchemy import select

from .db import SessionLocal, init_db
from .models import Coordinator, CoordinatorToken
from .security import hash_password, normalize_email, normalize_phone


def ask_password() -> str | None:
    password = getpass.getpass("Password (at least 10 characters): ")
    if len(password) < 10 or password != getpass.getpass("Again: "):
        print("The passwords were too short or didn't match. Nothing was changed.", file=sys.stderr)
        return None
    return password


def reset_password(email: str) -> int:
    init_db()
    with SessionLocal() as db:
        c = db.scalar(select(Coordinator).where(Coordinator.email == (normalize_email(email) or "")))
        if c is None:
            print("There's no coordinator with that email.", file=sys.stderr)
            return 1
        password = ask_password()
        if password is None:
            return 1
        c.password_hash = hash_password(password)
        for t in db.scalars(select(CoordinatorToken).where(CoordinatorToken.coordinator_id == c.id)):
            t.revoked = True
        db.commit()
    print(f"Password changed for {c.email}. They're signed out everywhere.")
    return 0


def check(email: str | None, phone: str | None) -> int:
    """What still needs setting up before real people use this server."""
    from . import notify
    from .config import DEFAULT_SECRET, settings

    problems = 0

    def line(ok: bool, good: str, bad: str) -> None:
        nonlocal problems
        problems += not ok
        print(f"  {'ok  ' if ok else 'FIX '} {good if ok else bad}")

    line(not settings.dev_mode, "Dev mode is off.", "Dev mode is on. Set AIDFLOW_DEV_MODE=0.")
    line(settings.secret != DEFAULT_SECRET, "AIDFLOW_SECRET is set.", "Set AIDFLOW_SECRET to a long random string.")
    line("*" not in settings.cors_origins, "Other websites can't call the API.",
         "AIDFLOW_CORS_ORIGINS=* lets any website call the API. Leave it empty.")
    line(settings.email_configured, "Email is set up.", "Email isn't set up, so Forgot password can't work. Set SMTP_*.")
    line(settings.sms_configured, "Texts are set up.", "Texts aren't set up, so phone sign-in can't work. Set TWILIO_*.")
    if not (settings.alert_phones or settings.alert_emails):
        print("  note Nobody is texted or emailed about critical requests. See AIDFLOW_ALERT_PHONES.")
    if email:
        address = normalize_email(email)
        line(bool(address) and notify.send_email(address, "AidFlow test", "Email from AidFlow works."),
             f"Sent a test email to {address}.", f"Couldn't send a test email to {email}. The reason is above.")
    if phone:
        number = normalize_phone(phone)
        line(bool(number) and notify.send_sms(number, "Texts from AidFlow work."),
             f"Sent a test text to {number}.", f"Couldn't send a test text to {phone}. The reason is above.")
    return 1 if problems else 0


def create_coordinator(email: str, name: str) -> int:
    init_db()
    address = normalize_email(email)
    if address is None:
        print("That isn't an email address.", file=sys.stderr)
        return 1
    password = ask_password()
    if password is None:
        return 1
    with SessionLocal() as db:
        if db.scalar(select(Coordinator).where(Coordinator.email == address)):
            print("There's already a coordinator with that email.", file=sys.stderr)
            return 1
        db.add(Coordinator(email=address, full_name=name.strip(), password_hash=hash_password(password)))
        db.commit()
    print(f"{name} can now sign in with {address}.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(prog="python -m app.manage")
    sub = parser.add_subparsers(dest="command", required=True)
    cc = sub.add_parser("create-coordinator", help="Add a coordinator who can sign in to the dashboard.")
    cc.add_argument("--email", required=True)
    cc.add_argument("--name", required=True)
    rp = sub.add_parser("reset-password", help="Set a coordinator's password.")
    rp.add_argument("--email", required=True)
    ck = sub.add_parser("check", help="Say what still needs setting up before launch.")
    ck.add_argument("--email", help="Send a test email here.")
    ck.add_argument("--phone", help="Send a test text here.")
    bk = sub.add_parser("backup", help="Back up the database and photos.")
    bk.add_argument("--to", type=Path, required=True)
    bk.add_argument("--keep", type=int, default=14, help="How many database copies to keep.")
    rt = sub.add_parser("restore", help="Put a backup in place. Stop the server first.")
    rt.add_argument("file", type=Path)
    cm = sub.add_parser("convert-model", help="Make the small photo model that fits on Vercel.")
    cm.add_argument("file", type=Path, help="Your trained resnet50_medic.pth")
    rs = sub.add_parser("rescore-photos", help="Score photos with the damage model.")
    rs.add_argument("--all", action="store_true", help="Rescore every photo, not just unscored ones.")
    args = parser.parse_args()
    if args.command == "create-coordinator":
        return create_coordinator(args.email, args.name)
    if args.command == "reset-password":
        return reset_password(args.email)
    if args.command == "convert-model":
        from .convert_model import convert
        from .vision import ONNX_PATH

        worst = convert(args.file, ONNX_PATH)
        print(f"Wrote {ONNX_PATH}. Answers match the original to within {worst:.2%}.")
        return 0
    if args.command == "check":
        return check(args.email, args.phone)
    if args.command in ("backup", "restore"):
        from . import backup

        try:
            if args.command == "backup":
                print(f"Backed up to {backup.backup(args.to, args.keep)}")
            else:
                aside = backup.restore(args.file)
                print(f"Restored {args.file.name}." + (f" The old database is at {aside}." if aside else ""))
        except (RuntimeError, OSError, sqlite3.DatabaseError) as e:
            print(e, file=sys.stderr)
            return 1
        return 0
    if args.command == "rescore-photos":
        from .scoring import rescore

        init_db()
        try:
            n = rescore(all_photos=args.all)
        except RuntimeError as e:
            print(e, file=sys.stderr)
            return 1
        print(f"Scored {n} photo{'s' if n != 1 else ''}.")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
