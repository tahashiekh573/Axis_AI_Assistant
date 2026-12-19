"""Action plans: staging, approval and execution.

Lifecycle
---------
The model never writes data directly. During a chat turn, each write-tool call
*stages* a step into that turn's plan (status DRAFT). When the turn ends, the
plan is finalized:

* if it contains a calendar mutation it becomes PENDING_APPROVAL and waits for
  the user to approve the exact version + payload hash through the UI;
* otherwise (contacts, tasks, reminders, drafts only) it is executed at once.

Execution runs steps in order, each in its own savepoint and with a stable
idempotency key, so a partial failure leaves earlier successes committed,
later dependent steps BLOCKED, and a retry re-runs only FAILED/BLOCKED steps.
"""

from __future__ import annotations

import hashlib
import json
import time
import uuid
from datetime import datetime, timedelta
from typing import Any, Callable

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.security import AuthContext
from app.core.clock import business_now, parse_dt, to_local_iso
from app.core.errors import AppError, ConflictError, NotFoundError, ToolExecutionError, ValidationFailed
from app.models.entities import (
    ActionApproval, ActionPlan, ActionStep, CardExtraction, Contact, Conversation, EmailDraft, FailureInjection,
    IdempotencyRecord, Meeting, MeetingAttendee, Reminder, Task, ToolExecution, new_id,
)
from app.repositories.owned import get_owned
from app.security.audit import audit
from app.services import calendar as cal
from app.services.contacts import contact_dict, create_contact, find_duplicates, validate_contact_fields
from app.tools.schemas import APPROVAL_REQUIRED_TOOLS, WRITE_TOOL_SCHEMAS

EDITABLE_STATES = {"DRAFT", "PENDING_APPROVAL"}
RETRYABLE_PLAN_STATES = {"PARTIALLY_FAILED", "FAILED"}
MAX_AUTO_ATTEMPTS = 3          # bounded automatic retries for transient errors only
BACKOFF_SECONDS = (0.2, 0.5)
MAX_STEPS_PER_PLAN = 12


# ---------------------------------------------------------------- helpers

def canonical(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str)


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _validation_message(exc: ValidationError) -> str:
    parts = []
    for err in exc.errors()[:5]:
        loc = ".".join(str(x) for x in err.get("loc", ()) if x != "__root__")
        parts.append(f"{loc}: {err.get('msg')}" if loc else str(err.get("msg")))
    return "; ".join(parts)


def parse_args(tool: str, args: dict) -> dict:
    schema = WRITE_TOOL_SCHEMAS[tool]
    try:
        return schema.model_validate(args).model_dump(mode="json", exclude_none=True)
    except ValidationError as exc:
        raise ValidationFailed(f"Invalid arguments for {tool}: {_validation_message(exc)}",
                               code="INVALID_TOOL_ARGUMENTS") from exc


def _steps(db: Session, plan: ActionPlan) -> list[ActionStep]:
    return list(db.scalars(select(ActionStep).where(ActionStep.plan_id == plan.id).order_by(ActionStep.position)))


def compute_payload_hash(plan: ActionPlan, steps: list[ActionStep]) -> str:
    return sha256(canonical({
        "plan_id": str(plan.id), "version": plan.version,
        "steps": [{"ref": s.ref, "tool": s.tool, "args": s.args} for s in steps],
    }))


def _step_key(plan_id: uuid.UUID, ref: str, tool: str, args: dict) -> str:
    return "step:" + sha256(f"{plan_id}|{ref}|{tool}|{canonical(args)}")


def step_dict(s: ActionStep) -> dict[str, Any]:
    return {
        "ref": s.ref, "tool": s.tool, "args": s.args, "depends_on": s.depends_on,
        "requires_approval": s.requires_approval, "status": s.status, "result": s.result,
        "preview": s.preview or {},
        "error": ({"code": s.error_code, "message": s.error_message, "retryable": s.retryable}
                  if s.error_code else None),
        "attempts": s.attempts,
    }


def plan_dict(db: Session, plan: ActionPlan) -> dict[str, Any]:
    steps = _steps(db, plan)
    return {
        "id": str(plan.id), "conversation_id": str(plan.conversation_id) if plan.conversation_id else None,
        "turn_id": plan.turn_id, "title": plan.title, "status": plan.status, "version": plan.version,
        "payload_hash": plan.payload_hash, "requires_approval": plan.requires_approval,
        "created_at": plan.created_at.isoformat() if plan.created_at else None,
        "updated_at": plan.updated_at.isoformat() if plan.updated_at else None,
        "steps": [step_dict(s) for s in steps],
    }


def _lock_plan(db: Session, user: AuthContext, plan_id: str) -> ActionPlan:
    get_owned(db, ActionPlan, plan_id, user.user_id, "action_plan")  # ownership check (+ audit on mismatch)
    plan = db.scalar(select(ActionPlan).where(ActionPlan.id == uuid.UUID(plan_id)).with_for_update())
    assert plan is not None
    return plan


def _title_for(steps: list[ActionStep]) -> str:
    names = {"create_contact": "save contact", "create_meeting": "schedule meeting", "update_meeting": "update meeting",
             "create_task": "create task", "create_reminder": "set reminder", "draft_email": "draft email"}
    return ", ".join(dict.fromkeys(names[s.tool] for s in steps)).capitalize() or "Proposed actions"


# ---------------------------------------------------------------- validation at staging time

def _ref_step(prior: dict[str, ActionStep], ref: str, allowed: set[str]) -> ActionStep:
    step = prior.get(ref)
    if step is None or step.tool not in allowed:
        raise ValidationFailed(f"Step ref '{ref}' does not refer to an earlier {' or '.join(sorted(allowed))} step "
                               f"in this plan.", code="INVALID_STEP_REF")
    return step


def _owned_contact(db: Session, owner: str, contact_id: str) -> Contact:
    return get_owned(db, Contact, contact_id, owner, "contact")


def _meeting_start_for_ref(step: ActionStep, db: Session, owner: str) -> datetime:
    if step.tool == "create_meeting":
        return parse_dt(step.args["start"])
    meeting = get_owned(db, Meeting, step.args["meeting_id"], owner, "meeting")
    return parse_dt(step.args["start"]) if step.args.get("start") else meeting.start_at


def validate_step(db: Session, owner: str, tool: str, args: dict, prior: dict[str, ActionStep],
                  exclude_refs: set[str] | None = None) -> tuple[dict, list[str], dict]:
    """Business validation for a staged step.

    Returns (possibly completed args, depends_on refs, resolved preview).
    Raises ValidationFailed / ConflictError with a model-readable message.
    """
    depends: list[str] = []
    resolved: dict[str, Any] = {}
    if tool == "create_contact":
        validate_contact_fields(args["name"], args.get("email"), args.get("contact_type", "external"))
        dupes = find_duplicates(db, owner, args["name"], args.get("email"))
        strong = [d for d in dupes if d["strength"] == "strong"]
        if strong:
            raise ConflictError(
                f"{strong[0]['contact']['name']} <{strong[0]['contact']['email']}> already exists in your contacts. "
                "Use the existing contact id instead of creating a duplicate.",
                code="DUPLICATE_CONTACT", details={"existing_contact": strong[0]["contact"]})
        same_name = [d for d in dupes if d["match"] == "same_name"]
        if same_name and not args.get("email"):
            # Without an email there is nothing to tell the two apart: reuse the existing contact.
            existing = same_name[0]["contact"]
            raise ConflictError(
                f"{existing['name']} is already in your contacts (id {existing['id']}). Use attendee_contact_ids / "
                "contact_id / to_contact_id with this id instead of creating the contact again.",
                code="DUPLICATE_CONTACT", details={"existing_contact": existing})
        if dupes:
            resolved["possible_duplicates"] = dupes
        if args.get("source_extraction_id"):
            get_owned(db, CardExtraction, args["source_extraction_id"], owner, "card_extraction")
        resolved["contact"] = {k: args.get(k) for k in ("name", "email", "company", "title", "contact_type")}

    elif tool in ("create_meeting", "update_meeting"):
        types: list[str] = []
        attendee_names: list[str] = []
        exclude_id = None
        if tool == "create_meeting":
            ids = args.get("attendee_contact_ids", [])
            for ref in args.get("attendee_step_refs", []):
                st = _ref_step(prior, ref, {"create_contact"})
                depends.append(ref)
                types.append(st.args.get("contact_type", "external"))
                attendee_names.append(st.args["name"])
            start = parse_dt(args["start"])
            duration = args.get("duration_minutes")
        else:
            meeting = get_owned(db, Meeting, args["meeting_id"], owner, "meeting")
            if meeting.status != "scheduled":
                raise ValidationFailed("That meeting is cancelled and cannot be updated.", code="INVALID_MEETING_STATE")
            exclude_id = meeting.id
            current = cal.meeting_dict(db, meeting)
            removed = set(args.get("remove_attendee_contact_ids", []))
            ids = [a["id"] for a in current["attendees"] if a["id"] not in removed] + \
                args.get("add_attendee_contact_ids", [])
            start = parse_dt(args["start"]) if args.get("start") else meeting.start_at
            duration = args.get("duration_minutes") or current["duration_minutes"]
            if not ids:
                raise ValidationFailed("A meeting must keep at least one attendee.", code="INVALID_ATTENDEES")
            resolved["previous"] = {"start": current["start"], "end": current["end"],
                                    "attendees": [a["name"] for a in current["attendees"]]}
        for cid in dict.fromkeys(ids):
            c = _owned_contact(db, owner, cid)
            types.append(c.contact_type)
            attendee_names.append(c.name)
        meeting_type = cal.meeting_type_for(types)
        constraints = cal.effective_constraints(db, owner, meeting_type)
        duration_source = "requested"
        if not duration:
            duration, duration_source = cal.default_duration(constraints)
            if tool == "create_meeting":
                args = {**args, "duration_minutes": duration}  # bind the exact duration into the approval
        end = start + timedelta(minutes=int(duration))
        check = cal.validate_meeting_slot(db, owner, start, end, meeting_type,
                                          override_preference=args.get("override_preference", False),
                                          exclude_meeting_id=exclude_id)
        # also avoid overlapping other meetings proposed in this same plan
        for ref, st in prior.items():
            if exclude_refs and ref in exclude_refs:
                continue
            if st.tool == "create_meeting":
                s0 = parse_dt(st.args["start"])
                e0 = s0 + timedelta(minutes=int(st.args.get("duration_minutes", 30)))
                if s0 < end and e0 > start:
                    check["violations"].append({"code": "CALENDAR_CONFLICT", "severity": "blocking",
                                                "message": f"Overlaps meeting proposed in step {ref}."})
        if check["violations"]:
            first = check["violations"][0]
            suggestion = cal.availability(db, owner, start.astimezone(cal.app_tz()).date(), int(duration),
                                          meeting_type, max_slots=4)
            raise ValidationFailed(
                " ".join(v["message"] for v in check["violations"]) +
                (" If the user explicitly wants to ignore their own preference for this one meeting, set "
                 "override_preference=true." if all(v["severity"] == "overridable" for v in check["violations"])
                 else ""),
                code=first["code"],
                details={"violations": check["violations"], "suggested_free_slots": suggestion["free_slots"]})
        resolved.update({
            "start": to_local_iso(start), "end": to_local_iso(end), "duration_minutes": int(duration),
            "duration_source": duration_source, "meeting_type": meeting_type, "attendees": attendee_names,
            "constraints_applied": constraints["sources"],
        })

    elif tool == "create_task":
        if args.get("due_at") and parse_dt(args["due_at"]) <= business_now():
            raise ValidationFailed("The task due date is in the past.", code="DUE_IN_PAST")

    elif tool == "create_reminder":
        if args.get("remind_at"):
            at = parse_dt(args["remind_at"])
        elif args.get("relative_to_step"):
            st = _ref_step(prior, args["relative_to_step"], {"create_meeting", "update_meeting"})
            depends.append(args["relative_to_step"])
            at = _meeting_start_for_ref(st, db, owner) + timedelta(minutes=args["offset_minutes"])
        else:
            m = get_owned(db, Meeting, args["relative_to_meeting_id"], owner, "meeting")
            at = m.start_at + timedelta(minutes=args["offset_minutes"])
        if at <= business_now():
            raise ValidationFailed(f"The reminder time {to_local_iso(at)} is in the past.", code="REMINDER_IN_PAST")
        if args.get("contact_id"):
            _owned_contact(db, owner, args["contact_id"])
        if args.get("contact_step_ref"):
            _ref_step(prior, args["contact_step_ref"], {"create_contact"})
            depends.append(args["contact_step_ref"])
        resolved["remind_at"] = to_local_iso(at)

    elif tool == "draft_email":
        if args.get("to_contact_id"):
            c = _owned_contact(db, owner, args["to_contact_id"])
            if not c.email:
                raise ValidationFailed(f"{c.name} has no email address on file.", code="CONTACT_HAS_NO_EMAIL")
            resolved["to"] = f"{c.name} <{c.email}>"
        if args.get("to_step_ref"):
            st = _ref_step(prior, args["to_step_ref"], {"create_contact"})
            depends.append(args["to_step_ref"])
            if not st.args.get("email"):
                raise ValidationFailed("The new contact has no email address.", code="CONTACT_HAS_NO_EMAIL")
            resolved["to"] = f"{st.args['name']} <{st.args['email']}>"
        if args.get("related_meeting_id"):
            get_owned(db, Meeting, args["related_meeting_id"], owner, "meeting")
        if args.get("related_step_ref"):
            _ref_step(prior, args["related_step_ref"], {"create_meeting", "update_meeting"})
            depends.append(args["related_step_ref"])
        resolved["note"] = "Saved as a draft only. Nothing is sent."
    return args, list(dict.fromkeys(depends)), resolved


# ---------------------------------------------------------------- staging / finalize / revise

def _conversation(db: Session, user: AuthContext, conversation_id: str) -> Conversation:
    return get_owned(db, Conversation, conversation_id, user.user_id, "conversation")


def stage_step(db: Session, user: AuthContext, conversation_id: str, turn_id: str, tool: str,
               raw_args: dict) -> dict[str, Any]:
    conv = _conversation(db, user, conversation_id)
    args = parse_args(tool, raw_args)
    plan = db.scalar(select(ActionPlan).where(
        ActionPlan.owner_id == user.user_id, ActionPlan.conversation_id == conv.id, ActionPlan.turn_id == turn_id
    ).with_for_update())
    if plan is None:
        plan = ActionPlan(id=uuid.uuid4(), owner_id=user.user_id, conversation_id=conv.id, turn_id=turn_id,
                          status="DRAFT", version=1)
        try:
            with db.begin_nested():
                db.add(plan)
        except IntegrityError:  # concurrent first staging for the same turn
            plan = db.scalar(select(ActionPlan).where(
                ActionPlan.owner_id == user.user_id, ActionPlan.conversation_id == conv.id,
                ActionPlan.turn_id == turn_id).with_for_update())
    if plan.status != "DRAFT":
        raise ConflictError("This turn's plan was already finalized.", code="PLAN_ALREADY_FINALIZED")
    existing = _steps(db, plan)
    prior = {s.ref: s for s in existing}
    # Same tool + same arguments in the same turn = the same step (safe for provider fallback re-runs).
    for s in existing:
        stored = {k: v for k, v in s.args.items() if not (tool == "create_meeting" and k == "duration_minutes"
                                                          and "duration_minutes" not in args)}
        if s.tool == tool and canonical(stored) == canonical(args):
            return {"plan_id": str(plan.id), "step_ref": s.ref, "tool": tool, "status": s.status,
                    "requires_approval": s.requires_approval, "deduplicated": True,
                    "message": "This exact action was already staged in this turn; not duplicated."}
        if s.tool == tool and tool == "create_meeting" and \
                parse_dt(s.args["start"]) == parse_dt(args["start"]) and s.args.get("title") == args.get("title"):
            return {"plan_id": str(plan.id), "step_ref": s.ref, "tool": tool, "status": s.status,
                    "requires_approval": s.requires_approval, "deduplicated": True,
                    "message": "A meeting with this title and time is already staged in this turn."}
    if len(existing) >= MAX_STEPS_PER_PLAN:
        raise ValidationFailed("Too many actions in one request.", code="TOO_MANY_STEPS")
    args, depends, resolved = validate_step(db, user.user_id, tool, args, prior)
    ref = f"s{len(existing) + 1}"
    step = ActionStep(
        id=uuid.uuid4(), plan_id=plan.id, owner_id=user.user_id, ref=ref, position=len(existing), tool=tool,
        args=args, depends_on=depends, requires_approval=tool in APPROVAL_REQUIRED_TOOLS, status="PROPOSED",
        idempotency_key=_step_key(plan.id, ref, tool, args), preview=resolved,
    )
    db.add(step)
    db.flush()
    return {
        "plan_id": str(plan.id), "step_ref": ref, "tool": tool, "status": "PROPOSED",
        "requires_approval": step.requires_approval, "depends_on": depends, "resolved": resolved,
        "message": ("Staged for the user's approval. NOT executed yet." if step.requires_approval else
                    "Staged. It will run when this turn ends (no approval needed). NOT executed yet."),
    }


def finalize_turn(db: Session, user: AuthContext, conversation_id: str, turn_id: str) -> dict[str, Any]:
    conv = _conversation(db, user, conversation_id)
    plan = db.scalar(select(ActionPlan).where(
        ActionPlan.owner_id == user.user_id, ActionPlan.conversation_id == conv.id, ActionPlan.turn_id == turn_id
    ).with_for_update())
    if plan is None:
        return {"plan": None}
    if plan.status != "DRAFT":
        return {"plan": plan_dict(db, plan)}  # idempotent
    steps = _steps(db, plan)
    if not steps:
        plan.status = "CANCELLED"
        return {"plan": plan_dict(db, plan)}
    plan.title = _title_for(steps)
    plan.requires_approval = any(s.requires_approval for s in steps)
    plan.payload_hash = compute_payload_hash(plan, steps)
    if plan.requires_approval:
        plan.status = "PENDING_APPROVAL"
        for s in steps:
            s.status = "PENDING_APPROVAL"
        audit(db, owner_id=user.user_id, action="plan_proposed", resource_type="action_plan",
              resource_id=str(plan.id), details={"version": plan.version, "tools": [s.tool for s in steps]})
        db.flush()
        return {"plan": plan_dict(db, plan)}
    # No protected actions: record an automatic approval and execute now.
    plan.status = "APPROVED"
    for s in steps:
        s.status = "READY"
    db.add(ActionApproval(id=uuid.uuid4(), plan_id=plan.id, owner_id=user.user_id, plan_version=plan.version,
                          payload_hash=plan.payload_hash, decision="approved", session_id=None))
    audit(db, owner_id=user.user_id, action="plan_auto_approved", resource_type="action_plan",
          resource_id=str(plan.id), details={"reason": "no calendar mutations", "tools": [s.tool for s in steps]})
    db.commit()
    execute_plan(db, user.user_id, plan, expected={"APPROVED"})
    return {"plan": plan_dict(db, plan)}


def revise_step(db: Session, user: AuthContext, plan_id: str, step_ref: str, changes: dict, *,
                actor: str, conversation_id: str | None = None) -> dict[str, Any]:
    plan = _lock_plan(db, user, plan_id)
    if conversation_id and str(plan.conversation_id) != conversation_id:
        raise NotFoundError("Action plan not found.")
    if plan.status not in EDITABLE_STATES and plan.status != "APPROVED":
        raise ConflictError(
            f"This plan is {plan.status} and can no longer be edited. To change a meeting that already exists, "
            "propose an update_meeting action (it will need a new approval).", code="PLAN_NOT_EDITABLE")
    steps = _steps(db, plan)
    target = next((s for s in steps if s.ref == step_ref), None)
    if target is None:
        raise NotFoundError(f"Step {step_ref} not found in this plan.", code="NOT_FOUND")
    merged = {**target.args, **{k: v for k, v in changes.items()}}
    merged = {k: v for k, v in merged.items() if v is not None}
    args = parse_args(target.tool, merged)
    prior = {s.ref: s for s in steps if s.position < target.position}
    args, depends, resolved = validate_step(db, user.user_id, target.tool, args, prior)
    # Dependent steps (e.g. "1 hour before the meeting") are re-validated against the new values.
    target.args, target.depends_on, target.preview = args, depends, resolved
    target.idempotency_key = _step_key(plan.id, f"{target.ref}v{plan.version + 1}", target.tool, args)
    db.flush()
    all_prior = {s.ref: s for s in steps}
    for s in steps:
        if target.ref in (s.depends_on or []):
            _, _, s.preview = validate_step(db, user.user_id, s.tool, s.args,
                                            {r: x for r, x in all_prior.items() if r != s.ref})
    was_approved = plan.status == "APPROVED"
    plan.version += 1
    plan.payload_hash = compute_payload_hash(plan, steps)
    if plan.status != "DRAFT":
        plan.status = "PENDING_APPROVAL"
        plan.requires_approval = any(s.requires_approval for s in steps)
        for s in steps:
            s.status = "PENDING_APPROVAL"
    audit(db, owner_id=user.user_id, action="plan_revised", resource_type="action_plan", resource_id=str(plan.id),
          details={"by": actor, "step": step_ref, "new_version": plan.version, "approval_invalidated": was_approved})
    db.flush()
    return {"plan": plan_dict(db, plan), "resolved": resolved,
            "message": f"Plan updated to version {plan.version}. Any previous approval no longer applies; "
                       "the user must approve this version."}


# ---------------------------------------------------------------- approval decisions

def approve_plan(db: Session, user: AuthContext, plan_id: str, version: int, payload_hash: str) -> dict[str, Any]:
    plan = _lock_plan(db, user, plan_id)
    if plan.status != "PENDING_APPROVAL":
        audit(db, owner_id=user.user_id, action="plan_approve_rejected", outcome="denied",
              resource_type="action_plan", resource_id=plan_id, details={"reason": "state", "status": plan.status})
        raise ConflictError(f"This plan is {plan.status}; only a plan awaiting approval can be approved.",
                            code="INVALID_PLAN_STATE")
    steps = _steps(db, plan)
    current_hash = compute_payload_hash(plan, steps)
    if version != plan.version or payload_hash != plan.payload_hash or current_hash != plan.payload_hash:
        audit(db, owner_id=user.user_id, action="plan_approve_rejected", outcome="denied",
              resource_type="action_plan", resource_id=plan_id,
              details={"reason": "stale", "given_version": version, "current_version": plan.version})
        raise ConflictError("This approval is for an older version of the plan. Review the latest version and "
                            "approve again.", code="STALE_APPROVAL",
                            details={"current_version": plan.version, "current_payload_hash": plan.payload_hash})
    db.add(ActionApproval(id=uuid.uuid4(), plan_id=plan.id, owner_id=user.user_id, plan_version=plan.version,
                          payload_hash=plan.payload_hash, decision="approved", session_id=user.session_id))
    plan.status = "APPROVED"
    for s in steps:
        s.status = "READY"
    audit(db, owner_id=user.user_id, action="plan_approved", resource_type="action_plan", resource_id=plan_id,
          details={"version": plan.version})
    db.commit()  # releases the row lock; a concurrent approve now sees APPROVED and gets 409
    execute_plan(db, user.user_id, plan, expected={"APPROVED"})
    return {"plan": plan_dict(db, plan)}


def reject_plan(db: Session, user: AuthContext, plan_id: str) -> dict[str, Any]:
    plan = _lock_plan(db, user, plan_id)
    if plan.status not in EDITABLE_STATES:
        raise ConflictError(f"This plan is {plan.status} and cannot be rejected.", code="INVALID_PLAN_STATE")
    if plan.status == "PENDING_APPROVAL":
        db.add(ActionApproval(id=uuid.uuid4(), plan_id=plan.id, owner_id=user.user_id, plan_version=plan.version,
                              payload_hash=plan.payload_hash, decision="rejected", session_id=user.session_id))
    plan.status = "REJECTED"
    for s in _steps(db, plan):
        s.status = "CANCELLED"
    audit(db, owner_id=user.user_id, action="plan_rejected", resource_type="action_plan", resource_id=plan_id)
    db.flush()
    return {"plan": plan_dict(db, plan)}


def cancel_plan(db: Session, user: AuthContext, plan_id: str, conversation_id: str | None = None) -> dict[str, Any]:
    plan = _lock_plan(db, user, plan_id)
    if conversation_id and str(plan.conversation_id) != conversation_id:
        raise NotFoundError("Action plan not found.")
    if plan.status not in EDITABLE_STATES:
        raise ConflictError(f"This plan is {plan.status} and cannot be cancelled.", code="INVALID_PLAN_STATE")
    plan.status = "CANCELLED"
    for s in _steps(db, plan):
        s.status = "CANCELLED"
    audit(db, owner_id=user.user_id, action="plan_cancelled", resource_type="action_plan", resource_id=plan_id)
    db.flush()
    return {"plan": plan_dict(db, plan)}


def retry_plan(db: Session, user: AuthContext, plan_id: str, step_ref: str | None = None) -> dict[str, Any]:
    plan = _lock_plan(db, user, plan_id)
    if plan.status not in RETRYABLE_PLAN_STATES:
        raise ConflictError(f"This plan is {plan.status}; only failed or partially failed plans can be retried.",
                            code="INVALID_PLAN_STATE")
    steps = _steps(db, plan)
    if step_ref and not any(s.ref == step_ref and s.status in ("FAILED", "BLOCKED") for s in steps):
        raise ConflictError(f"Step {step_ref} has not failed, so there is nothing to retry.",
                            code="STEP_NOT_RETRYABLE")
    audit(db, owner_id=user.user_id, action="plan_retry_requested", resource_type="action_plan",
          resource_id=plan_id, details={"step": step_ref})
    # execute_plan re-locks the row and atomically moves FAILED/PARTIALLY_FAILED -> EXECUTING, so two
    # concurrent retries cannot both run: the second one sees EXECUTING (or a final state) and gets 409.
    execute_plan(db, user.user_id, plan, only_ref=step_ref, expected=RETRYABLE_PLAN_STATES)
    return {"plan": plan_dict(db, plan)}


# ---------------------------------------------------------------- execution

def _log_execution(db: Session, owner: str, step: ActionStep, attempt: int, status: str, *,
                   result: Any = None, error: AppError | None = None, latency_ms: int = 0) -> None:
    db.add(ToolExecution(
        id=uuid.uuid4(), owner_id=owner, tool=step.tool, step_id=step.id, attempt=attempt, args=step.args,
        status=status, result=result, error_code=error.code if error else None,
        error_message=error.message if error else None, latency_ms=latency_ms, finished_at=datetime.now().astimezone(),
    ))


def _consume_failure_injection(db: Session, owner: str, tool: str) -> None:
    inj = db.scalar(select(FailureInjection).where(
        FailureInjection.owner_id == owner, FailureInjection.tool.in_([tool, "*"])
    ).order_by(FailureInjection.created_at).with_for_update())
    if inj is None:
        return
    if inj.mode == "fail_always":
        raise ToolExecutionError(f"Simulated failure for {tool} (failure injection: always).",
                                 code="INJECTED_FAILURE", retryable=True)
    inj.remaining -= 1
    if inj.remaining <= 0:
        db.delete(inj)
    if inj.mode == "transient":
        raise ToolExecutionError(f"Simulated temporary error for {tool}.", code="TRANSIENT_FAILURE", retryable=True)
    raise ToolExecutionError(f"Simulated failure for {tool} (failure injection: next call).",
                             code="INJECTED_FAILURE", retryable=True)


def _result_of(steps_by_ref: dict[str, ActionStep], ref: str, field: str) -> Any:
    st = steps_by_ref[ref]
    if st.status != "SUCCEEDED" or not st.result:
        raise ToolExecutionError(f"Step {ref} has not succeeded.", code="DEPENDENCY_FAILED", retryable=True)
    return st.result[field]


def _exec_create_contact(db: Session, owner: str, step: ActionStep, refs: dict[str, ActionStep]) -> dict:
    a = step.args
    try:
        c = create_contact(db, owner, name=a["name"], email=a.get("email"), phone=a.get("phone"),
                           company=a.get("company"), title=a.get("title"), website=a.get("website"),
                           contact_type=a.get("contact_type", "external"),
                           source="business_card" if a.get("source_extraction_id") else "assistant",
                           idempotency_key=step.idempotency_key)
    except ConflictError as exc:
        raise ToolExecutionError(exc.message, code=exc.code, retryable=False, details=exc.details) from exc
    if a.get("source_extraction_id"):
        ext = get_owned(db, CardExtraction, a["source_extraction_id"], owner, "card_extraction")
        ext.status, ext.saved_contact_id = "saved", c.id
    return {"contact_id": c.id, **contact_dict(c)}


def _revalidate_slot(db: Session, owner: str, start: datetime, end: datetime, meeting_type: str,
                     override: bool, exclude: str | None) -> None:
    check = cal.validate_meeting_slot(db, owner, start, end, meeting_type, override_preference=override,
                                      exclude_meeting_id=exclude)
    if check["violations"]:
        v = check["violations"][0]
        raise ToolExecutionError(" ".join(x["message"] for x in check["violations"]), code=v["code"],
                                 retryable=False, details={"violations": check["violations"]})


def _exec_create_meeting(db: Session, owner: str, step: ActionStep, refs: dict[str, ActionStep]) -> dict:
    a = step.args
    ids = list(a.get("attendee_contact_ids", [])) + [_result_of(refs, r, "contact_id")
                                                     for r in a.get("attendee_step_refs", [])]
    contacts = [_owned_contact(db, owner, cid) for cid in dict.fromkeys(ids)]
    start = parse_dt(a["start"])
    end = start + timedelta(minutes=int(a["duration_minutes"]))
    mtype = cal.meeting_type_for([c.contact_type for c in contacts])
    _revalidate_slot(db, owner, start, end, mtype, a.get("override_preference", False), None)
    m = Meeting(id=new_id("m"), owner_id=owner, title=a["title"], start_at=start, end_at=end, meeting_type=mtype,
                description=a.get("description"), idempotency_key=step.idempotency_key)
    db.add(m)
    db.flush()
    for c in contacts:
        db.add(MeetingAttendee(meeting_id=m.id, contact_id=c.id, owner_id=owner))
    db.flush()
    return {"meeting_id": m.id, **cal.meeting_dict(db, m)}


def _exec_update_meeting(db: Session, owner: str, step: ActionStep, refs: dict[str, ActionStep]) -> dict:
    a = step.args
    m = get_owned(db, Meeting, a["meeting_id"], owner, "meeting")
    current = cal.meeting_dict(db, m)
    removed = set(a.get("remove_attendee_contact_ids", []))
    ids = [x["id"] for x in current["attendees"] if x["id"] not in removed] + a.get("add_attendee_contact_ids", [])
    contacts = [_owned_contact(db, owner, cid) for cid in dict.fromkeys(ids)]
    start = parse_dt(a["start"]) if a.get("start") else m.start_at
    duration = a.get("duration_minutes") or current["duration_minutes"]
    end = start + timedelta(minutes=int(duration))
    mtype = cal.meeting_type_for([c.contact_type for c in contacts])
    _revalidate_slot(db, owner, start, end, mtype, a.get("override_preference", False), m.id)
    m.start_at, m.end_at, m.meeting_type = start, end, mtype
    if a.get("title"):
        m.title = a["title"]
    m.version += 1
    for x in current["attendees"]:
        if x["id"] in removed:
            db.delete(db.get(MeetingAttendee, (m.id, x["id"])))
    for c in contacts:
        if db.get(MeetingAttendee, (m.id, c.id)) is None:
            db.add(MeetingAttendee(meeting_id=m.id, contact_id=c.id, owner_id=owner))
    # Reminders tied to this meeting keep their offset relative to the new start time.
    delta = start - parse_dt(current["start"])
    if delta:
        for r in db.scalars(select(Reminder).where(Reminder.meeting_id == m.id, Reminder.owner_id == owner)):
            r.remind_at = r.remind_at + delta
    db.flush()
    return {"meeting_id": m.id, **cal.meeting_dict(db, m)}


def _exec_create_task(db: Session, owner: str, step: ActionStep, refs: dict[str, ActionStep]) -> dict:
    a = step.args
    t = Task(id=new_id("t"), owner_id=owner, title=a["title"], notes=a.get("notes"),
             due_at=parse_dt(a["due_at"]) if a.get("due_at") else None, idempotency_key=step.idempotency_key)
    db.add(t)
    db.flush()
    return {"task_id": t.id, "title": t.title, "due_at": to_local_iso(t.due_at), "status": t.status}


def _exec_create_reminder(db: Session, owner: str, step: ActionStep, refs: dict[str, ActionStep]) -> dict:
    a = step.args
    meeting_id = None
    if a.get("remind_at"):
        at = parse_dt(a["remind_at"])
    elif a.get("relative_to_step"):
        meeting_id = _result_of(refs, a["relative_to_step"], "meeting_id")
        m = get_owned(db, Meeting, meeting_id, owner, "meeting")
        at = m.start_at + timedelta(minutes=a["offset_minutes"])
    else:
        m = get_owned(db, Meeting, a["relative_to_meeting_id"], owner, "meeting")
        meeting_id = m.id
        at = m.start_at + timedelta(minutes=a["offset_minutes"])
    if at <= business_now():
        raise ToolExecutionError("The reminder time is in the past.", code="REMINDER_IN_PAST", retryable=False)
    contact_id = a.get("contact_id") or (_result_of(refs, a["contact_step_ref"], "contact_id")
                                         if a.get("contact_step_ref") else None)
    if contact_id:
        _owned_contact(db, owner, contact_id)
    r = Reminder(id=new_id("r"), owner_id=owner, title=a["title"], remind_at=at, meeting_id=meeting_id,
                 contact_id=contact_id, idempotency_key=step.idempotency_key)
    db.add(r)
    db.flush()
    return {"reminder_id": r.id, "title": r.title, "remind_at": to_local_iso(at), "meeting_id": meeting_id,
            "contact_id": contact_id}


def _exec_draft_email(db: Session, owner: str, step: ActionStep, refs: dict[str, ActionStep]) -> dict:
    a = step.args
    cid = a.get("to_contact_id") or _result_of(refs, a["to_step_ref"], "contact_id")
    c = _owned_contact(db, owner, cid)
    meeting_id = a.get("related_meeting_id") or (_result_of(refs, a["related_step_ref"], "meeting_id")
                                                 if a.get("related_step_ref") else None)
    if meeting_id:
        get_owned(db, Meeting, meeting_id, owner, "meeting")
    d = EmailDraft(id=new_id("d"), owner_id=owner, to_contact_id=c.id, to_email=c.email, subject=a["subject"],
                   body=a["body"], related_meeting_id=meeting_id, idempotency_key=step.idempotency_key)
    db.add(d)
    db.flush()
    return {"draft_id": d.id, "to": f"{c.name} <{c.email}>", "subject": d.subject, "status": "draft", "sent": False}


EXECUTORS: dict[str, Callable[[Session, str, ActionStep, dict[str, ActionStep]], dict]] = {
    "create_contact": _exec_create_contact,
    "create_meeting": _exec_create_meeting,
    "update_meeting": _exec_update_meeting,
    "create_task": _exec_create_task,
    "create_reminder": _exec_create_reminder,
    "draft_email": _exec_draft_email,
}


def _map_integrity_error(exc: IntegrityError) -> ToolExecutionError:
    code = getattr(getattr(exc, "orig", None), "sqlstate", None)
    if code == "23P01":  # exclusion_violation: overlapping meeting (e.g. a concurrent booking)
        return ToolExecutionError("That time overlaps another meeting on your calendar.",
                                  code="CALENDAR_CONFLICT", retryable=False)
    if code == "23503":
        return ToolExecutionError("A referenced record does not exist or is not yours.",
                                  code="INVALID_REFERENCE", retryable=False)
    return ToolExecutionError("The database rejected this change.", code="CONSTRAINT_VIOLATION", retryable=False)


def run_step(db: Session, owner: str, step: ActionStep, steps_by_ref: dict[str, ActionStep]) -> None:
    for attempt in range(1, MAX_AUTO_ATTEMPTS + 1):
        step.attempts += 1
        step.status = "EXECUTING"
        db.commit()
        t0 = time.perf_counter()
        try:
            record = db.get(IdempotencyRecord, (owner, step.idempotency_key))
            if record is not None:  # this exact step already completed: never run it twice
                step.status, step.result = "SUCCEEDED", {**(record.response or {}), "deduplicated": True}
                step.error_code = step.error_message = step.retryable = None
                _log_execution(db, owner, step, step.attempts, "deduplicated", result=step.result)
                db.commit()
                return
            _consume_failure_injection(db, owner, step.tool)
            try:
                with db.begin_nested():
                    result = EXECUTORS[step.tool](db, owner, step, steps_by_ref)
                    db.add(IdempotencyRecord(owner_id=owner, key=step.idempotency_key,
                                             request_hash=sha256(canonical(step.args)), response=result,
                                             status_code=200))
                    db.flush()
            except IntegrityError as exc:
                raise _map_integrity_error(exc) from exc
            except (ValidationFailed, NotFoundError, ConflictError) as exc:
                raise ToolExecutionError(exc.message, code=exc.code, retryable=False, details=exc.details) from exc
            step.status, step.result = "SUCCEEDED", result
            step.error_code = step.error_message = step.retryable = None
            _log_execution(db, owner, step, step.attempts, "succeeded", result=result,
                           latency_ms=int((time.perf_counter() - t0) * 1000))
            db.commit()
            return
        except ToolExecutionError as exc:
            _log_execution(db, owner, step, step.attempts, "failed", error=exc,
                           latency_ms=int((time.perf_counter() - t0) * 1000))
            step.status, step.error_code, step.error_message, step.retryable = (
                "FAILED", exc.code, exc.message, exc.retryable)
            db.commit()
            if exc.code == "TRANSIENT_FAILURE" and attempt < MAX_AUTO_ATTEMPTS:
                time.sleep(BACKOFF_SECONDS[min(attempt - 1, len(BACKOFF_SECONDS) - 1)])
                continue
            return


def execute_plan(db: Session, owner: str, plan: ActionPlan, only_ref: str | None = None, *,
                 expected: set[str]) -> None:
    plan = db.scalar(select(ActionPlan).where(ActionPlan.id == plan.id).with_for_update())
    if plan.status not in expected:
        db.rollback()
        raise ConflictError(f"This plan is {plan.status} and cannot be executed now.", code="INVALID_PLAN_STATE")
    plan.status = "EXECUTING"
    db.commit()
    steps = _steps(db, plan)
    by_ref = {s.ref: s for s in steps}
    targets: set[str] | None = None
    if only_ref:  # retry one step plus the steps blocked behind it
        targets = {only_ref} | {s.ref for s in steps if s.status == "BLOCKED"}
    for step in steps:
        if step.status == "SUCCEEDED" or step.status == "CANCELLED":
            continue  # never re-run a successful step
        if targets is not None and step.ref not in targets:
            continue
        failed_deps = [d for d in step.depends_on if by_ref[d].status != "SUCCEEDED"]
        if failed_deps:
            step.status, step.error_code, step.retryable = "BLOCKED", "DEPENDENCY_FAILED", True
            step.error_message = f"Not run because step(s) {', '.join(failed_deps)} did not succeed."
            db.commit()
            continue
        run_step(db, owner, step, by_ref)
    statuses = [s.status for s in steps if s.status != "CANCELLED"]
    if all(s == "SUCCEEDED" for s in statuses):
        plan.status = "SUCCEEDED"
    elif any(s == "SUCCEEDED" for s in statuses):
        plan.status = "PARTIALLY_FAILED"
    else:
        plan.status = "FAILED"
    audit(db, owner_id=owner, action="plan_executed", resource_type="action_plan", resource_id=str(plan.id),
          outcome="success" if plan.status == "SUCCEEDED" else "failure",
          details={"status": plan.status, "steps": {s.ref: s.status for s in steps}})
    db.commit()


def conversation_plans(db: Session, owner: str, conversation_id: uuid.UUID, limit: int = 8) -> list[dict]:
    plans = db.scalars(select(ActionPlan).where(
        ActionPlan.owner_id == owner, ActionPlan.conversation_id == conversation_id
    ).order_by(ActionPlan.created_at.desc()).limit(limit)).all()
    return [plan_dict(db, p) for p in plans]
