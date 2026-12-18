"""Conversations, messages and the structured per-conversation state."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError
from app.auth.deps import current_user
from app.auth.security import AuthContext
from app.core.clock import clock_info
from app.database.session import get_db
from app.models.entities import CardExtraction, Conversation, Message
from app.repositories.owned import get_owned
from app.services.plans import conversation_plans
from app.vision.cards import extraction_dict

router = APIRouter(prefix="/conversations", tags=["conversations"])


class ConversationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: uuid.UUID | None = None
    title: str | None = Field(default=None, max_length=120)


class MessageWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=100)
    role: str = Field(pattern="^(user|assistant)$")
    content_text: str = Field(default="", max_length=20000)
    parts: list[Any] = Field(default_factory=list)
    provider: str | None = Field(default=None, max_length=40)
    model: str | None = Field(default=None, max_length=100)
    usage: dict[str, Any] | None = None


def _conv(c: Conversation, count: int | None = None) -> dict:
    return {"id": str(c.id), "title": c.title, "created_at": c.created_at.isoformat(),
            "updated_at": c.updated_at.isoformat(), "message_count": count}


def _msg(m: Message) -> dict:
    return {"id": m.id, "role": m.role, "content_text": m.content_text, "parts": m.parts, "provider": m.provider,
            "model": m.model, "usage": m.usage, "created_at": m.created_at.isoformat()}


@router.get("", summary="List your conversations")
def list_conversations(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    counts = dict(db.execute(select(Message.conversation_id, func.count()).where(Message.owner_id == user.user_id)
                             .group_by(Message.conversation_id)).all())
    rows = db.scalars(select(Conversation).where(Conversation.owner_id == user.user_id)
                      .order_by(Conversation.updated_at.desc())).all()
    return {"conversations": [_conv(c, counts.get(c.id, 0)) for c in rows]}


@router.post("", status_code=201, summary="Create a conversation (idempotent on id)")
def create_conversation(body: ConversationCreate, user: AuthContext = Depends(current_user),
                        db: Session = Depends(get_db, scope="function")):
    if body.id is not None:
        existing = db.get(Conversation, body.id)
        if existing is not None:
            get_owned(db, Conversation, str(body.id), user.user_id, "conversation")  # 404 if someone else's
            return _conv(existing)
    c = Conversation(id=body.id or uuid.uuid4(), owner_id=user.user_id, title=body.title or "New conversation")
    db.add(c)
    db.flush()
    return _conv(c, 0)


@router.get("/{conversation_id}", summary="A conversation with its messages")
def get_conversation(conversation_id: str, limit: int = Query(default=200, ge=1, le=500),
                     user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    c = get_owned(db, Conversation, conversation_id, user.user_id, "conversation")
    msgs = db.scalars(select(Message).where(Message.conversation_id == c.id, Message.owner_id == user.user_id)
                      .order_by(Message.created_at).limit(limit)).all()
    return {**_conv(c, len(msgs)), "messages": [_msg(m) for m in msgs]}


@router.delete("/{conversation_id}")
def delete_conversation(conversation_id: str, user: AuthContext = Depends(current_user),
                        db: Session = Depends(get_db, scope="function")):
    c = get_owned(db, Conversation, conversation_id, user.user_id, "conversation")
    db.execute(delete(Message).where(Message.conversation_id == c.id))
    db.delete(c)
    return {"ok": True}


@router.post("/{conversation_id}/messages", summary="Persist a chat message (upsert by id)")
def save_message(conversation_id: str, body: MessageWrite, user: AuthContext = Depends(current_user),
                 db: Session = Depends(get_db, scope="function")):
    c = get_owned(db, Conversation, conversation_id, user.user_id, "conversation")
    m = db.get(Message, body.id)
    if m is not None and m.owner_id != user.user_id:
        get_owned(db, Message, body.id, user.user_id, "message")  # audited 404
    if m is not None and m.conversation_id != c.id:
        # Never move or overwrite a message that belongs to another conversation.
        raise ConflictError("A message with this id already exists in another conversation.", code="MESSAGE_ID_CONFLICT")
    if m is None:
        m = Message(id=body.id, conversation_id=c.id, owner_id=user.user_id, role=body.role)
        db.add(m)
    m.content_text, m.parts, m.provider, m.model, m.usage = (body.content_text, body.parts, body.provider,
                                                             body.model, body.usage)
    if c.title == "New conversation" and body.role == "user" and body.content_text.strip():
        c.title = body.content_text.strip()[:60]
    c.updated_at = func.now()
    db.flush()
    return _msg(m)


@router.get("/{conversation_id}/state", summary="Structured state used to build the model context")
def conversation_state(conversation_id: str, recent: int = Query(default=12, ge=0, le=40),
                       extraction_ids: list[str] = Query(default=[]),
                       user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    c = get_owned(db, Conversation, conversation_id, user.user_id, "conversation")
    msgs = db.scalars(select(Message).where(Message.conversation_id == c.id, Message.owner_id == user.user_id)
                      .order_by(Message.created_at.desc()).limit(recent)).all()
    extractions = []
    for eid in extraction_ids[:3]:
        extractions.append(extraction_dict(get_owned(db, CardExtraction, eid, user.user_id, "card_extraction")))
    total = db.scalar(select(func.count()).select_from(Message).where(Message.conversation_id == c.id))
    return {
        "conversation": _conv(c, total),
        "clock": clock_info(),
        "plans": conversation_plans(db, user.user_id, c.id),
        "recent_messages": [_msg(m) for m in reversed(msgs)],
        "omitted_message_count": max(0, (total or 0) - len(msgs)),
        "card_extractions": extractions,
    }
