"""Direct (user-initiated) REST resources: contacts, calendar, tasks, reminders, drafts, audit log."""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import current_user
from app.auth.security import AuthContext
from app.core.clock import to_local_iso
from app.core.errors import ValidationFailed
from app.database.session import get_db
from app.models.entities import AuditLog, Contact, EmailDraft, Meeting, Reminder, Task, ToolExecution
from app.repositories.owned import get_owned
from app.security.audit import audit
from app.services import calendar as cal
from app.services.contacts import contact_dict, create_contact, find_duplicates, search_contacts

router = APIRouter(tags=["resources"])


class ContactCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=120)
    email: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    company: str | None = Field(default=None, max_length=120)
    title: str | None = Field(default=None, max_length=120)
    website: str | None = Field(default=None, max_length=200)
    contact_type: str = Field(default="external", pattern="^(internal|external)$")


class DraftUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subject: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = Field(default=None, min_length=1, max_length=5000)


@router.get("/contacts", summary="List or search your contacts")
def list_contacts(q: str | None = Query(default=None, max_length=120), user: AuthContext = Depends(current_user),
                  db: Session = Depends(get_db, scope="function")):
    if q:
        return search_contacts(db, user.user_id, q, limit=25)
    rows = db.scalars(select(Contact).where(Contact.owner_id == user.user_id).order_by(Contact.name)).all()
    return {"contacts": [contact_dict(c) for c in rows]}


@router.get("/contacts/{contact_id}")
def get_contact(contact_id: str, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return contact_dict(get_owned(db, Contact, contact_id, user.user_id, "contact"))


@router.post("/contacts", status_code=201, summary="Create a contact directly (user action)")
def post_contact(body: ContactCreate, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    c = create_contact(db, user.user_id, name=body.name, email=body.email, phone=body.phone, company=body.company,
                       title=body.title, website=body.website, contact_type=body.contact_type, source="manual")
    audit(db, owner_id=user.user_id, action="contact_created", resource_type="contact", resource_id=c.id)
    return contact_dict(c)


@router.get("/contacts-duplicates", summary="Check for duplicate contacts")
def duplicates(name: str | None = None, email: str | None = None, user: AuthContext = Depends(current_user),
               db: Session = Depends(get_db, scope="function")):
    return {"duplicates": find_duplicates(db, user.user_id, name, email)}


@router.get("/meetings", summary="List your meetings")
def list_meetings(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    rows = db.scalars(select(Meeting).where(Meeting.owner_id == user.user_id).order_by(Meeting.start_at)).all()
    return {"meetings": [cal.meeting_dict(db, m) for m in rows]}


@router.get("/meetings/{meeting_id}")
def get_meeting(meeting_id: str, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return cal.meeting_dict(db, get_owned(db, Meeting, meeting_id, user.user_id, "meeting"))


@router.get("/calendar/availability", summary="Free/busy for one day from stored meetings")
def availability(day: date = Query(alias="date"), duration_minutes: int | None = Query(default=None, ge=5, le=480),
                 meeting_type: str = Query(default="internal", pattern="^(internal|external)$"),
                 user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return cal.availability(db, user.user_id, day, duration_minutes, meeting_type)


@router.get("/tasks")
def list_tasks(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    rows = db.scalars(select(Task).where(Task.owner_id == user.user_id).order_by(Task.created_at.desc())).all()
    return {"tasks": [{"id": t.id, "title": t.title, "notes": t.notes, "due_at": to_local_iso(t.due_at),
                       "status": t.status, "created_at": t.created_at.isoformat()} for t in rows]}


@router.get("/reminders")
def list_reminders(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    rows = db.scalars(select(Reminder).where(Reminder.owner_id == user.user_id).order_by(Reminder.remind_at)).all()
    return {"reminders": [{"id": r.id, "title": r.title, "remind_at": to_local_iso(r.remind_at),
                           "meeting_id": r.meeting_id, "contact_id": r.contact_id, "status": r.status}
                          for r in rows]}


def _draft(d: EmailDraft) -> dict:
    return {"id": d.id, "to_contact_id": d.to_contact_id, "to_email": d.to_email, "subject": d.subject,
            "body": d.body, "related_meeting_id": d.related_meeting_id, "status": d.status, "sent": False,
            "created_at": d.created_at.isoformat(), "updated_at": d.updated_at.isoformat()}


@router.get("/drafts", summary="List email drafts (drafts are never sent)")
def list_drafts(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    rows = db.scalars(select(EmailDraft).where(EmailDraft.owner_id == user.user_id)
                      .order_by(EmailDraft.created_at.desc())).all()
    return {"drafts": [_draft(d) for d in rows]}


@router.patch("/drafts/{draft_id}", summary="Edit a draft")
def edit_draft(draft_id: str, body: DraftUpdate, user: AuthContext = Depends(current_user),
               db: Session = Depends(get_db, scope="function")):
    d = get_owned(db, EmailDraft, draft_id, user.user_id, "email_draft")
    if body.subject is None and body.body is None:
        raise ValidationFailed("Nothing to update.")
    if body.subject is not None:
        d.subject = body.subject
    if body.body is not None:
        d.body = body.body
    audit(db, owner_id=user.user_id, action="draft_edited", resource_type="email_draft", resource_id=d.id)
    db.flush()
    return _draft(d)


@router.get("/audit-logs", summary="Your own audit trail")
def audit_logs(limit: int = Query(default=100, ge=1, le=500), user: AuthContext = Depends(current_user),
               db: Session = Depends(get_db, scope="function")):
    rows = db.scalars(select(AuditLog).where(AuditLog.owner_id == user.user_id)
                      .order_by(AuditLog.created_at.desc()).limit(limit)).all()
    return {"events": [{"id": r.id, "action": r.action, "outcome": r.outcome, "resource_type": r.resource_type,
                        "resource_id": r.resource_id, "details": r.details, "created_at": r.created_at.isoformat()}
                       for r in rows]}


@router.get("/tool-executions", summary="Your tool execution log")
def tool_executions(limit: int = Query(default=100, ge=1, le=500), user: AuthContext = Depends(current_user),
                    db: Session = Depends(get_db, scope="function")):
    rows = db.scalars(select(ToolExecution).where(ToolExecution.owner_id == user.user_id)
                      .order_by(ToolExecution.started_at.desc()).limit(limit)).all()
    return {"executions": [{"id": str(r.id), "tool": r.tool, "attempt": r.attempt, "status": r.status,
                            "error_code": r.error_code, "error_message": r.error_message, "latency_ms": r.latency_ms,
                            "started_at": r.started_at.isoformat()} for r in rows]}
