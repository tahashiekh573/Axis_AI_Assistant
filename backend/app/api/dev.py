"""Development-only controls: failure injection and synthetic-data reset.

Registered only when APP_ENV != production and DEMO_MODE=true. A user can only
inject failures into their *own* tool executions.
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.auth.deps import current_user, dev_tools_enabled, require_admin
from app.auth.security import AuthContext
from app.database.session import get_db
from app.models.entities import Contact, FailureInjection, Meeting
from app.security.audit import audit

# Development only (absent in production) and admin only: with self-service registration, ordinary members
# must not reach testing controls. Injections still affect only the admin's own executions.
router = APIRouter(prefix="/dev", tags=["development only"], dependencies=[Depends(dev_tools_enabled), Depends(require_admin)])

INJECTABLE = {"create_contact", "create_meeting", "update_meeting", "create_task", "create_reminder", "draft_email", "*"}


class InjectionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: str = Field(max_length=40)
    mode: str = Field(pattern="^(fail_next|fail_always|transient)$")
    count: int = Field(default=1, ge=1, le=10)


@router.get("/failure-injections")
def list_injections(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    rows = db.scalars(select(FailureInjection).where(FailureInjection.owner_id == user.user_id)
                      .order_by(FailureInjection.created_at)).all()
    return {"injections": [{"id": str(r.id), "tool": r.tool, "mode": r.mode, "remaining": r.remaining}
                           for r in rows], "injectable_tools": sorted(INJECTABLE)}


@router.post("/failure-injections", status_code=201)
def create_injection(body: InjectionCreate, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    if body.tool not in INJECTABLE:
        from app.core.errors import ValidationFailed
        raise ValidationFailed(f"Tool must be one of {sorted(INJECTABLE)}.")
    inj = FailureInjection(id=uuid.uuid4(), owner_id=user.user_id, tool=body.tool, mode=body.mode,
                           remaining=body.count)
    db.add(inj)
    audit(db, owner_id=user.user_id, action="failure_injection_set", details=body.model_dump())
    db.flush()
    return {"id": str(inj.id), "tool": inj.tool, "mode": inj.mode, "remaining": inj.remaining}


@router.delete("/failure-injections")
def clear_injections(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    db.execute(delete(FailureInjection).where(FailureInjection.owner_id == user.user_id))
    return {"ok": True}


class EvalCleanup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    meeting_ids: list[str] = Field(default_factory=list, max_length=200)
    contact_ids: list[str] = Field(default_factory=list, max_length=200)


@router.post("/eval-cleanup", summary="(evaluation) Undo what a test case created: cancel meetings, remove contacts")
def eval_cleanup(body: EvalCleanup, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    """Lets the evaluation runner leave the account as it found it, so repeated runs do not collide.

    Owner-scoped: ids that belong to someone else are ignored. Seeded contacts are never removed.
    """
    cancelled = 0
    for m in db.scalars(select(Meeting).where(Meeting.owner_id == user.user_id, Meeting.id.in_(body.meeting_ids))):
        if m.status != "cancelled":
            m.status = "cancelled"
            cancelled += 1
    removed = 0
    for c in db.scalars(select(Contact).where(Contact.owner_id == user.user_id, Contact.id.in_(body.contact_ids),
                                              Contact.source != "seed")):
        db.delete(c)
        removed += 1
    audit(db, owner_id=user.user_id, action="eval_cleanup", details={"meetings_cancelled": cancelled, "contacts_removed": removed})
    db.flush()
    return {"meetings_cancelled": cancelled, "contacts_removed": removed}
