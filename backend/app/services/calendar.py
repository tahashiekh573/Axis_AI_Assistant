"""Calendar availability and scheduling-rule enforcement.

Constraint sources, in order of authority:
1. Active company policy rules (mandatory; cannot be overridden by the user).
2. The user's saved preferences (enforced by default; an explicit one-off
   override is allowed and recorded on the action).
3. Defaults (30 minutes, business day 09:00-17:00).
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.clock import app_tz, business_now, to_local_iso
from app.core.errors import ValidationFailed
from app.memory.preferences import active_map
from app.models.entities import Contact, Meeting, MeetingAttendee
from app.retrieval.documents import active_policy_rules

DEFAULT_DURATION = 30
DAY_START = time(9, 0)
DAY_END = time(17, 0)
SLOT_STEP_MINUTES = 30


def meeting_dict(db: Session, m: Meeting) -> dict[str, Any]:
    attendees = db.execute(
        select(Contact.id, Contact.name, Contact.email, Contact.contact_type)
        .join(MeetingAttendee, MeetingAttendee.contact_id == Contact.id)
        .where(MeetingAttendee.meeting_id == m.id, MeetingAttendee.owner_id == m.owner_id)
    ).all()
    return {
        "id": m.id,
        "title": m.title,
        "start": to_local_iso(m.start_at),
        "end": to_local_iso(m.end_at),
        "duration_minutes": int((m.end_at - m.start_at).total_seconds() // 60),
        "meeting_type": m.meeting_type,
        "status": m.status,
        "description": m.description,
        "version": m.version,
        "attendees": [{"id": a.id, "name": a.name, "email": a.email, "type": a.contact_type} for a in attendees],
    }


def meeting_type_for(contact_types: list[str]) -> str:
    return "external" if "external" in contact_types else "internal"


def effective_constraints(db: Session, owner_id: str, meeting_type: str) -> dict[str, Any]:
    prefs = active_map(db, owner_id)
    c: dict[str, Any] = {"meeting_type": meeting_type, "sources": []}
    for rule in active_policy_rules(db, owner_id, f"{meeting_type}_meeting"):
        src = {"kind": "policy", **rule["source"], "rule": rule["rule_type"]}
        if rule["rule_type"] == "default_duration_minutes":
            c["policy_default_duration"] = rule["value"]["minutes"]
        elif rule["rule_type"] == "start_window":
            c["policy_start_window"] = (rule["value"]["from"], rule["value"]["to"])
        elif rule["rule_type"] == "weekdays_only":
            c["policy_weekdays_only"] = True
        c["sources"].append(src)
    prefix = f"scheduling.{meeting_type}_meeting"
    for key, label in (("earliest_start", "pref_earliest_start"), ("latest_end", "pref_latest_end"),
                       ("default_duration_minutes", "pref_default_duration")):
        if f"{prefix}.{key}" in prefs:
            c[label] = prefs[f"{prefix}.{key}"]
            c["sources"].append({"kind": "preference", "key": f"{prefix}.{key}", "value": prefs[f"{prefix}.{key}"]})
    return c


def default_duration(constraints: dict[str, Any]) -> tuple[int, str]:
    if "pref_default_duration" in constraints:
        return int(constraints["pref_default_duration"]), "your saved preference"
    if "policy_default_duration" in constraints:
        return int(constraints["policy_default_duration"]), "company policy"
    return DEFAULT_DURATION, "system default"


def _hm(value: str) -> time:
    return time.fromisoformat(value)


def check_rules(start: datetime, end: datetime, constraints: dict[str, Any], *, override_preference: bool = False,
                now: datetime | None = None) -> list[dict[str, Any]]:
    """Return rule violations (empty list = allowed)."""
    violations: list[dict[str, Any]] = []
    local_start = start.astimezone(app_tz())
    local_end = end.astimezone(app_tz())
    now = now or business_now()
    if start <= now:
        violations.append({"code": "START_IN_PAST", "severity": "blocking",
                           "message": f"{to_local_iso(start)} is not in the future (now is {to_local_iso(now)})."})
    if local_start.date() != local_end.date():
        violations.append({"code": "SPANS_MIDNIGHT", "severity": "blocking",
                           "message": "Meetings must start and end on the same day."})
    if constraints.get("policy_weekdays_only") and local_start.weekday() >= 5:
        violations.append({"code": "POLICY_VIOLATION", "severity": "blocking", "rule": "weekdays_only",
                           "message": "Company policy: external meetings must be on weekdays."})
    window = constraints.get("policy_start_window")
    if window and not (_hm(window[0]) <= local_start.time() <= _hm(window[1])):
        violations.append({"code": "POLICY_VIOLATION", "severity": "blocking", "rule": "start_window",
                           "message": f"Company policy: {constraints['meeting_type']} meetings must start between "
                                      f"{window[0]} and {window[1]} local time."})
    if not override_preference:
        if "pref_earliest_start" in constraints and local_start.time() < _hm(constraints["pref_earliest_start"]):
            violations.append({"code": "PREFERENCE_VIOLATION", "severity": "overridable",
                               "message": f"Your preference: {constraints['meeting_type']} meetings should not start "
                                          f"before {constraints['pref_earliest_start']}."})
        if "pref_latest_end" in constraints and local_end.time() > _hm(constraints["pref_latest_end"]):
            violations.append({"code": "PREFERENCE_VIOLATION", "severity": "overridable",
                               "message": f"Your preference: {constraints['meeting_type']} meetings should end by "
                                          f"{constraints['pref_latest_end']}."})
    return violations


def conflicts(db: Session, owner_id: str, start: datetime, end: datetime,
              exclude_meeting_id: str | None = None) -> list[dict[str, Any]]:
    stmt = select(Meeting).where(
        Meeting.owner_id == owner_id, Meeting.status == "scheduled", Meeting.start_at < end, Meeting.end_at > start
    )
    if exclude_meeting_id:
        stmt = stmt.where(Meeting.id != exclude_meeting_id)
    return [{"meeting_id": m.id, "title": m.title, "start": to_local_iso(m.start_at), "end": to_local_iso(m.end_at)}
            for m in db.scalars(stmt)]


def validate_meeting_slot(db: Session, owner_id: str, start: datetime, end: datetime, meeting_type: str, *,
                          override_preference: bool = False, exclude_meeting_id: str | None = None) -> dict[str, Any]:
    constraints = effective_constraints(db, owner_id, meeting_type)
    violations = check_rules(start, end, constraints, override_preference=override_preference)
    busy = conflicts(db, owner_id, start, end, exclude_meeting_id)
    if busy:
        violations.append({"code": "CALENDAR_CONFLICT", "severity": "blocking",
                           "message": "This time overlaps an existing meeting: " +
                                      "; ".join(f"{b['title']} ({b['start']} - {b['end']})" for b in busy),
                           "conflicts": busy})
    return {"violations": violations, "constraints": constraints}


def availability(db: Session, owner_id: str, day: date, duration_minutes: int | None, meeting_type: str,
                 max_slots: int = 8) -> dict[str, Any]:
    tz = app_tz()
    constraints = effective_constraints(db, owner_id, meeting_type)
    duration, duration_source = (duration_minutes, "requested") if duration_minutes else default_duration(constraints)
    if not 5 <= duration <= 480:
        raise ValidationFailed("Duration must be between 5 and 480 minutes.", code="INVALID_DURATION")
    day_start = datetime.combine(day, DAY_START, tz)
    day_end = datetime.combine(day, DAY_END, tz)
    busy = conflicts(db, owner_id, day_start, day_end)
    slots = []
    cursor = day_start
    while cursor + timedelta(minutes=duration) <= day_end and len(slots) < max_slots:
        end = cursor + timedelta(minutes=duration)
        if not check_rules(cursor, end, constraints) and not conflicts(db, owner_id, cursor, end):
            slots.append({"start": to_local_iso(cursor), "end": to_local_iso(end)})
        cursor += timedelta(minutes=SLOT_STEP_MINUTES)
    return {
        "date": day.isoformat(),
        "weekday": day.strftime("%A"),
        "timezone": str(tz),
        "meeting_type": meeting_type,
        "duration_minutes": duration,
        "duration_source": duration_source,
        "busy": busy,
        "free_slots": slots,
        "constraints_applied": constraints["sources"],
        "note": "Availability reflects only your own stored calendar; attendee calendars are not available.",
    }
