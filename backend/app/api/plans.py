"""Action plans and approvals.

Approval, rejection, editing and retry are *user* operations reached only from
the UI. The assistant's tool layer can stage, revise and cancel draft/pending
plans, but no tool exists that approves — and approval is bound to the exact
plan version and payload hash shown to the user.
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import current_user
from app.auth.security import AuthContext
from app.core.errors import ConflictError
from app.database.session import get_db
from app.models.entities import ActionPlan, IdempotencyRecord
from app.repositories.owned import get_owned
from app.services import plans as svc
from app.tools.schemas import ApproveRequest, FinalizeRequest, RetryRequest, ReviseRequest, StageRequest

router = APIRouter(prefix="/action-plans", tags=["action plans"])


class EditStep(BaseModel):
    model_config = ConfigDict(extra="forbid")
    changes: dict


def _idempotent(db: Session, user: AuthContext, key: str | None, scope: str, payload: dict, fn):
    """Replay the stored response for a repeated Idempotency-Key (e.g. a double-clicked Approve)."""
    if not key:
        return fn()
    full_key = f"http:{scope}:{key[:100]}"
    request_hash = svc.sha256(svc.canonical(payload))
    rec = db.get(IdempotencyRecord, (user.user_id, full_key))
    if rec is not None:
        if rec.request_hash != request_hash:
            raise ConflictError("This Idempotency-Key was already used for a different request.",
                                code="IDEMPOTENCY_KEY_REUSED")
        return JSONResponse(status_code=rec.status_code or 200, content={**rec.response, "idempotent_replay": True})
    result = fn()
    db.add(IdempotencyRecord(owner_id=user.user_id, key=full_key, request_hash=request_hash, response=result,
                             status_code=200))
    db.flush()
    return result


@router.get("", summary="List your action plans")
def list_plans(conversation_id: str | None = None, user: AuthContext = Depends(current_user),
               db: Session = Depends(get_db, scope="function")):
    stmt = select(ActionPlan).where(ActionPlan.owner_id == user.user_id, ActionPlan.status != "DRAFT")
    if conversation_id:
        try:
            stmt = stmt.where(ActionPlan.conversation_id == uuid.UUID(conversation_id))
        except ValueError:
            return {"plans": []}
    plans = db.scalars(stmt.order_by(ActionPlan.created_at.desc()).limit(100)).all()
    return {"plans": [svc.plan_dict(db, p) for p in plans]}


@router.get("/{plan_id}")
def get_plan(plan_id: str, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return svc.plan_dict(db, get_owned(db, ActionPlan, plan_id, user.user_id, "action_plan"))


@router.post("/stage", summary="(assistant) Stage a write action into this turn's plan")
def stage(body: StageRequest, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return svc.stage_step(db, user, body.conversation_id, body.turn_id, body.tool, body.args)


@router.post("/finalize", summary="(assistant) Close the turn: request approval or execute safe actions")
def finalize(body: FinalizeRequest, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return svc.finalize_turn(db, user, body.conversation_id, body.turn_id)


@router.post("/{plan_id}/revise", summary="(assistant) Change a step; creates a new version needing approval")
def revise(plan_id: str, body: ReviseRequest, user: AuthContext = Depends(current_user),
           db: Session = Depends(get_db, scope="function")):
    return svc.revise_step(db, user, plan_id, body.step_ref, body.changes, actor="assistant",
                           conversation_id=body.conversation_id)


@router.patch("/{plan_id}/steps/{step_ref}", summary="(user) Edit a step; requires re-approval")
def edit_step(plan_id: str, step_ref: str, body: EditStep, user: AuthContext = Depends(current_user),
              db: Session = Depends(get_db, scope="function")):
    return svc.revise_step(db, user, plan_id, step_ref, body.changes, actor="user")


@router.post("/{plan_id}/approve", summary="(user) Approve this exact version and execute")
def approve(plan_id: str, body: ApproveRequest, idempotency_key: str | None = Header(default=None),
            user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return _idempotent(db, user, idempotency_key, f"approve:{plan_id}", body.model_dump(),
                       lambda: svc.approve_plan(db, user, plan_id, body.version, body.payload_hash))


@router.post("/{plan_id}/reject", summary="(user) Reject a pending plan")
def reject(plan_id: str, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return svc.reject_plan(db, user, plan_id)


@router.post("/{plan_id}/cancel", summary="Cancel a draft or pending plan")
def cancel(plan_id: str, conversation_id: str | None = None, user: AuthContext = Depends(current_user),
           db: Session = Depends(get_db, scope="function")):
    return svc.cancel_plan(db, user, plan_id, conversation_id)


@router.post("/{plan_id}/retry", summary="(user) Retry failed/blocked steps only")
def retry(plan_id: str, body: RetryRequest, idempotency_key: str | None = Header(default=None),
          user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return _idempotent(db, user, idempotency_key, f"retry:{plan_id}", body.model_dump(),
                       lambda: svc.retry_plan(db, user, plan_id, body.step_ref))
