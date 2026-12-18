"""Injectable application clock.

In assessment demo mode the "business now" is frozen at ``REFERENCE_NOW`` from
seed_data.json (2030-04-15 09:00 Asia/Karachi) so date-relative requests such as
"tomorrow" are reproducible. Audit/created timestamps always use real time.
Tests can override the clock with :func:`set_clock_override`.
"""

from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from app.core.config import get_settings

_override: datetime | None = None


def app_tz() -> ZoneInfo:
    return ZoneInfo(get_settings().app_timezone)


def set_clock_override(value: datetime | None) -> None:
    global _override
    _override = value


def business_now() -> datetime:
    """The time used for scheduling semantics (past/future checks, 'tomorrow')."""
    if _override is not None:
        return _override
    settings = get_settings()
    if settings.demo_mode and settings.reference_now:
        return datetime.fromisoformat(settings.reference_now)
    return datetime.now(timezone.utc).astimezone(app_tz())


def clock_info() -> dict:
    s = get_settings()
    now = business_now()
    return {
        "mode": "demo_reference_clock" if (s.demo_mode and _override is None) else "real_time",
        "now": now.astimezone(app_tz()).isoformat(),
        "weekday": now.astimezone(app_tz()).strftime("%A"),
        "timezone": s.app_timezone,
    }


def to_local_iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(app_tz()).isoformat()


def parse_dt(value: str) -> datetime:
    """Parse an ISO-8601 timestamp. Naive values are interpreted in the app timezone."""
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=app_tz())
    return dt
