"""Tool gateway for read-only and memory tools called by the assistant.

Each call is authenticated, schema-validated (unknown fields rejected),
rate-limited, executed against the caller's own data and logged in
``tool_executions``. Write tools are *not* here: they go through
``/action-plans/stage`` so they can be approval-gated.
"""

from __future__ import annotations

import time
import uuid
from datetime import date, datetime
from typing import Any, Callable

from fastapi import APIRouter, Depends
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.auth.deps import current_user
from app.auth.security import AuthContext
from app.core.config import get_settings
from app.core.errors import AppError, NotFoundError, ValidationFailed
from app.database.session import get_db, session_factory
from app.memory import preferences as prefs
from app.models.entities import ToolExecution
from app.repositories.owned import get_owned
from app.models.entities import Contact
from app.security.audit import audit
from app.security.rate_limit import limiter
from app.services import calendar as cal
from app.services.contacts import search_contacts
from app.tools import schemas as s

router = APIRouter(prefix="/tools", tags=["assistant tools"])


def _search_contacts(db: Session, user: AuthContext, a: s.SearchContactsArgs) -> dict:
    return search_contacts(db, user.user_id, a.query, a.limit)


def _availability(db: Session, user: AuthContext, a: s.CheckAvailabilityArgs) -> dict:
    types = [get_owned(db, Contact, cid, user.user_id, "contact").contact_type for cid in a.attendee_contact_ids]
    meeting_type = a.meeting_type or cal.meeting_type_for(types)
    return cal.availability(db, user.user_id, date.fromisoformat(a.date), a.duration_minutes, meeting_type)


def _get_prefs(db: Session, user: AuthContext, a: s.GetPreferencesArgs) -> dict:
    rows = prefs.active_preferences(db, user.user_id, [a.category] if a.category else None)
    return {"preferences": [prefs.pref_dict(p) for p in rows],
            "supported_keys": {k: v[1] for k, v in prefs.KNOWN_KEYS.items()}}


def _save_pref(db: Session, user: AuthContext, a: s.SavePreferenceArgs) -> dict:
    result = prefs.save_preference(db, user.user_id, a.key, a.value, a.source_message)
    audit(db, owner_id=user.user_id, action="preference_saved", resource_type="preference",
          resource_id=result["preference"]["id"], details={"key": a.key, "status": result["status"], "via": "assistant"})
    return result


def _delete_pref(db: Session, user: AuthContext, a: s.DeletePreferenceArgs) -> dict:
    result = prefs.delete_preference(db, user.user_id, key=a.key, preference_id=a.preference_id)
    audit(db, owner_id=user.user_id, action="preference_deleted", resource_type="preference",
          resource_id=result["preference"]["id"], details={"via": "assistant"})
    return result


TOOLS: dict[str, tuple[type, Callable[[Session, AuthContext, Any], dict]]] = {
    "search_contacts": (s.SearchContactsArgs, _search_contacts),
    "check_calendar_availability": (s.CheckAvailabilityArgs, _availability),
    "get_preferences": (s.GetPreferencesArgs, _get_prefs),
    "save_preference": (s.SavePreferenceArgs, _save_pref),
    "update_preference": (s.UpdatePreferenceArgs, _save_pref),
    "delete_preference": (s.DeletePreferenceArgs, _delete_pref),
}


def _log(user_id: str, tool: str, args: dict, status: str, result: Any, err: AppError | None, ms: int) -> None:
    db = session_factory()()
    try:
        db.add(ToolExecution(id=uuid.uuid4(), owner_id=user_id, tool=tool, args=args, status=status,
                             result=result if status == "succeeded" else None,
                             error_code=err.code if err else None, error_message=err.message if err else None,
                             latency_ms=ms, finished_at=datetime.now().astimezone()))
        db.commit()
    finally:
        db.close()


@router.post("/{tool_name}", summary="Run a read-only or memory tool for the authenticated user")
def run_tool(tool_name: str, args: dict, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    if tool_name not in TOOLS:
        raise NotFoundError(f"Unknown tool '{tool_name}'.", code="UNKNOWN_TOOL")
    limiter.check(f"tools:{user.user_id}", get_settings().tool_rate_limit_per_minute)
    schema, fn = TOOLS[tool_name]
    t0 = time.perf_counter()
    try:
        try:
            parsed = schema.model_validate(args)
        except ValidationError as exc:
            raise ValidationFailed(f"Invalid arguments for {tool_name}: "
                                   + "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors()[:5]),
                                   code="INVALID_TOOL_ARGUMENTS") from exc
        result = fn(db, user, parsed)
    except AppError as exc:
        _log(user.user_id, tool_name, args, "failed", None, exc, int((time.perf_counter() - t0) * 1000))
        raise
    _log(user.user_id, tool_name, args, "succeeded", result, None, int((time.perf_counter() - t0) * 1000))
    return result
