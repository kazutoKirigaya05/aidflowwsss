"""Command-line admin, for a server you can't open in a browser on itself.

    .venv/bin/python -m app.manage create-coordinator --email you@example.org --name "Your Name"
    .venv/bin/python -m app.manage rescore-photos [--all]

create-coordinator asks for the password without echoing it. rescore-photos
scores photos the current damage model hasn't (all of them, with --all).
"""

from __future__ import annotations

import argparse
import getpass
import sys

from sqlalchemy import select

from .db import SessionLocal, init_db
from .models import Coordinator
from .security import hash_password, normalize_email


def create_coordinator(email: str, name: str) -> int:
    init_db()
    address = normalize_email(email)
    if address is None:
        print("That isn't an email address.", file=sys.stderr)
        return 1
    password = getpass.getpass("Password (at least 10 characters): ")
    if len(password) < 10 or password != getpass.getpass("Again: "):
        print("The passwords were too short or didn't match. Nothing was changed.", file=sys.stderr)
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
    rs = sub.add_parser("rescore-photos", help="Score photos with the damage model.")
    rs.add_argument("--all", action="store_true", help="Rescore every photo, not just unscored ones.")
    args = parser.parse_args()
    if args.command == "create-coordinator":
        return create_coordinator(args.email, args.name)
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
