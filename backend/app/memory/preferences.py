"""Persistent preference memory.

Design
------
* Preferences are structured ``key -> value`` records per user, not chat history.
  Known scheduling keys are validated and *enforced* by the business layer
  (see ``services/calendar.py``); other keys are free-text notes.
* Conflict resolution: the latest explicit statement for a key wins. The older
  record is deactivated and linked via ``superseded_by`` (history is kept), and
  the caller is told what changed so the assistant can confirm it with the user.
* Cross-key contradictions (e.g. earliest start after latest end) are rejected
  with ``PREFERENCE_CONFLICT`` instead of being silently stored.
* Only ``permanent`` preferences are stored. One-off instructions ("make this
  one 45 minutes") belong in the action arguments, not in memory.
"""

from __future__ import annotations

import re
import uuid
from datetime import time
from typing import Any, Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFoundError, ValidationFailed
from app.models.entities import UserPreference

_TIME_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def _parse_time(value: Any) -> str:
    if isinstance(value, str):
        m = _TIME_RE.match(value.strip())
        if m:
            return f"{int(m.group(1)):02d}:{m.group(2)}"
    raise ValidationFailed(f"'{value}' is not a valid 24-hour time (HH:MM).", code="INVALID_PREFERENCE_VALUE")


def _parse_minutes(value: Any) -> int:
    try:
        minutes = int(value)
    except (TypeError, ValueError) as exc:
        raise ValidationFailed(f"'{value}' is not a number of minutes.", code="INVALID_PREFERENCE_VALUE") from exc
    if not 5 <= minutes <= 480:
        raise ValidationFailed("Durations must be between 5 and 480 minutes.", code="INVALID_PREFERENCE_VALUE")
    return minutes


def _parse_text(value: Any) -> str:
    text = str(value).strip()
    if not text or len(text) > 500:
        raise ValidationFailed("Preference text must be 1-500 characters.", code="INVALID_PREFERENCE_VALUE")
    return text


KNOWN_KEYS: dict[str, tuple[Callable[[Any], Any], str]] = {
    "scheduling.internal_meeting.earliest_start": (_parse_time, "Internal meetings must not start before this time"),
    "scheduling.internal_meeting.latest_end": (_parse_time, "Internal meetings must end by this time"),
    "scheduling.internal_meeting.default_duration_minutes": (_parse_minutes, "Default internal meeting length"),
    "scheduling.external_meeting.earliest_start": (_parse_time, "External meetings must not start before this time"),
    "scheduling.external_meeting.default_duration_minutes": (_parse_minutes, "Default external meeting length"),
    "reminders.default_lead_minutes": (_parse_minutes, "Default reminder lead time before meetings"),
    "communication.email_tone": (_parse_text, "Preferred tone for drafted emails"),
    "communication.email_signature": (_parse_text, "Signature for drafted emails"),
}
_FREE_PREFIXES = ("general.", "custom.")


def pref_dict(p: UserPreference) -> dict[str, Any]:
    return {
        "id": str(p.id),
        "category": p.category,
        "key": p.key,
        "value": p.value,
        "scope": p.scope,
        "active": p.active,
        "source_message": p.source_message,
        "description": KNOWN_KEYS.get(p.key, (None, "Free-form preference"))[1],
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
        "superseded_by": str(p.superseded_by) if p.superseded_by else None,
    }


def normalize_key_value(key: str, value: Any) -> tuple[str, Any]:
    key = key.strip().lower()
    if key in KNOWN_KEYS:
        return key, KNOWN_KEYS[key][0](value)
    if key.startswith(_FREE_PREFIXES) and re.match(r"^[a-z0-9_]+(\.[a-z0-9_]+)+$", key):
        return key, _parse_text(value)
    raise ValidationFailed(
        f"Unknown preference key '{key}'. Use one of the supported keys or a 'general.*' key for free-form notes.",
        code="UNKNOWN_PREFERENCE_KEY",
        details={"supported_keys": sorted(KNOWN_KEYS)},
    )


def active_preferences(db: Session, owner_id: str, categories: list[str] | None = None) -> list[UserPreference]:
    stmt = select(UserPreference).where(UserPreference.owner_id == owner_id, UserPreference.active.is_(True))
    if categories:
        stmt = stmt.where(UserPreference.category.in_(categories))
    return list(db.scalars(stmt.order_by(UserPreference.key)))


def active_map(db: Session, owner_id: str) -> dict[str, Any]:
    return {p.key: p.value for p in active_preferences(db, owner_id)}


def _check_cross_key_conflicts(current: dict[str, Any], key: str, value: Any) -> None:
    merged = {**current, key: value}
    for prefix in ("scheduling.internal_meeting",):
        start, end = merged.get(f"{prefix}.earliest_start"), merged.get(f"{prefix}.latest_end")
        if start and end and time.fromisoformat(start) >= time.fromisoformat(end):
            raise ValidationFailed(
                f"This conflicts with another saved preference: meetings cannot start no earlier than {start} "
                f"and also end by {end}. Please tell me which one to keep.",
                code="PREFERENCE_CONFLICT",
                details={"earliest_start": start, "latest_end": end},
            )


def save_preference(
    db: Session, owner_id: str, key: str, value: Any, source_message: str | None = None
) -> dict[str, Any]:
    key, value = normalize_key_value(key, value)
    current = active_map(db, owner_id)
    _check_cross_key_conflicts(current, key, value)
    existing = db.scalar(
        select(UserPreference)
        .where(UserPreference.owner_id == owner_id, UserPreference.key == key, UserPreference.active.is_(True))
        .with_for_update()
    )
    if existing is not None and existing.value == value:
        return {"status": "unchanged", "preference": pref_dict(existing)}
    new = UserPreference(
        id=uuid.uuid4(),
        owner_id=owner_id,
        category=key.split(".", 1)[0],
        key=key,
        value=value,
        scope="permanent",
        source_message=(source_message or "")[:1000] or None,
        active=True,
    )
    previous_value = None
    if existing is not None:
        previous_value = existing.value
        existing.active = False
        db.flush()  # release the partial-unique slot before inserting the new active row
    db.add(new)
    db.flush()
    if existing is not None:
        existing.superseded_by = new.id
    return {
        "status": "updated" if existing is not None else "created",
        "previous_value": previous_value,
        "preference": pref_dict(new),
    }


def delete_preference(db: Session, owner_id: str, *, key: str | None = None, preference_id: str | None = None) -> dict:
    stmt = select(UserPreference).where(UserPreference.owner_id == owner_id, UserPreference.active.is_(True))
    if preference_id:
        try:
            stmt = stmt.where(UserPreference.id == uuid.UUID(preference_id))
        except ValueError as exc:
            raise NotFoundError("Preference not found.") from exc
    elif key:
        stmt = stmt.where(UserPreference.key == key.strip().lower())
    else:
        raise ValidationFailed("Provide a preference key or id to remove.")
    pref = db.scalar(stmt)
    if pref is None:
        raise NotFoundError("No active preference matched.", code="NOT_FOUND")
    pref.active = False
    db.flush()
    return {"status": "deleted", "preference": pref_dict(pref)}
