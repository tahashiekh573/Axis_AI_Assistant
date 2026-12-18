"""Seed (and optionally reset) the synthetic assessment data.

    python -m scripts.seed            # migrate + insert missing seed data (idempotent)
    python -m scripts.seed --reset    # wipe ALL application data, then seed

Reads the original, unmodified files from AI_Engineering_Assessment/:
seed_data.json (users, contacts, calendars) and sample_data/policies/*.txt.
Policy documents are imported for the owner declared in each file — this
trusted offline script is the only path that honours a declared owner.
Demo passwords are synthetic values from .env (DEMO_USER_*_PASSWORD).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import text

from app.auth.security import hash_password
from app.core.config import BACKEND_DIR, get_settings
from app.core.clock import parse_dt
from app.database.session import session_factory
from app.models.entities import AppSetting, Contact, Meeting, User
from app.retrieval.documents import ingest_document
from app.services.contacts import normalize_email, normalize_name

APP_TABLES = [
    "provider_connection_checks", "provider_usage_events", "app_settings", "audit_logs", "failure_injections",
    "idempotency_records", "tool_executions", "action_approvals", "action_steps", "action_plans",
    "card_extractions", "policy_rules", "document_chunks", "documents", "email_drafts", "reminders", "tasks",
    "meeting_attendees", "meetings", "user_preferences", "messages", "conversations", "contacts", "user_sessions",
    "users",
]


def migrate(database_url: str | None = None) -> None:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    if database_url:
        cfg.attributes["database_url"] = database_url
    command.upgrade(cfg, "head")


def reset(db) -> None:
    db.execute(text(f"TRUNCATE {', '.join(APP_TABLES)} RESTART IDENTITY CASCADE"))
    db.commit()


def seed(db, assessment_dir: Path) -> dict:
    settings = get_settings()
    data = json.loads((assessment_dir / "sample_data" / "seed_data.json").read_text(encoding="utf-8"))
    passwords = {"user_a": settings.demo_user_a_password, "user_b": settings.demo_user_b_password}
    if not all(passwords.values()):
        raise SystemExit("DEMO_USER_A_PASSWORD and DEMO_USER_B_PASSWORD must be set in .env before seeding.")
    roles = {"user_a": "admin", "user_b": "member"}  # user_a may switch the AI provider in Settings
    counts = {"users": 0, "contacts": 0, "meetings": 0, "documents": 0}
    for u in data["users"]:
        if db.get(User, u["id"]) is None:
            db.add(User(id=u["id"], username=u["id"].replace("_", "-"), display_name=u["name"],
                        role=roles.get(u["id"], "member"), password_hash=hash_password(passwords[u["id"]])))
            counts["users"] += 1
        db.flush()
        for c in u["contacts"]:
            if db.get(Contact, c["id"]) is None:
                db.add(Contact(id=c["id"], owner_id=u["id"], name=c["name"], name_normalized=normalize_name(c["name"]),
                               email=c["email"], email_normalized=normalize_email(c["email"]),
                               contact_type=c["type"], source="seed"))
                counts["contacts"] += 1
        db.flush()
        for m in u["calendar"]:
            if db.get(Meeting, m["id"]) is None:
                db.add(Meeting(id=m["id"], owner_id=u["id"], title=m["title"], start_at=parse_dt(m["start"]),
                               end_at=parse_dt(m["end"]), meeting_type="internal", source="seed"))
                counts["meetings"] += 1
        db.flush()
    # The seed calendar entries have no attendee list in seed_data.json; none are invented.
    policy_dir = assessment_dir / "sample_data" / "policies"
    for path in sorted(policy_dir.glob("*.txt")):
        content = path.read_text(encoding="utf-8")
        owner = next((ln.split(":", 1)[1].strip() for ln in content.splitlines() if ln.lower().startswith("owner:")),
                     None)
        if owner not in {u["id"] for u in data["users"]}:
            print(f"  skipped {path.name}: no valid Owner line", file=sys.stderr)
            continue
        result = ingest_document(db, owner, path.name, content, trusted_seed=True)
        if result["status"] != "unchanged":
            counts["documents"] += 1
    if db.get(AppSetting, "active_provider") is None:
        db.add(AppSetting(key="active_provider", value=settings.ai_provider))
    db.commit()
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--reset", action="store_true", help="delete all application data before seeding")
    parser.add_argument("--no-migrate", action="store_true")
    args = parser.parse_args()
    settings = get_settings()
    if args.reset and settings.is_production:
        sys.exit("Refusing to reset data with APP_ENV=production.")
    if not args.no_migrate:
        migrate()
    db = session_factory()()
    try:
        if args.reset:
            reset(db)
            print("Reset: all application data deleted.")
        counts = seed(db, Path(settings.assessment_dir))
        print(f"Seeded: {counts}")
        print("Demo logins: user-a / DEMO_USER_A_PASSWORD (Amina Test, admin), "
              "user-b / DEMO_USER_B_PASSWORD (Bilal Test). Passwords are in your .env file.")
        print("Next: build the knowledge-base embeddings with `npm run kb:index` in frontend/.")
    finally:
        db.close()


if __name__ == "__main__":
    main()
