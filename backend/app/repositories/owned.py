"""Owner-scoped data access.

All reads of private records go through :func:`get_owned`. A record owned by
another user is reported exactly like a missing record (404, same message) so
IDs cannot be used to probe other users' data, and the attempt is audited.
"""

from __future__ import annotations

import uuid
from typing import TypeVar

from sqlalchemy.orm import Session

from app.core.errors import NotFoundError
from app.security.audit import audit_independent

T = TypeVar("T")


def _coerce_id(model, raw_id: str):
    pk_type = model.__table__.primary_key.columns.values()[0].type.python_type
    if pk_type is uuid.UUID:
        try:
            return uuid.UUID(str(raw_id))
        except ValueError:
            return None
    return str(raw_id)


def get_owned(db: Session, model: type[T], raw_id: str, owner_id: str, resource_type: str) -> T:
    key = _coerce_id(model, raw_id)
    obj = db.get(model, key) if key is not None else None
    if obj is None:
        raise NotFoundError(f"{resource_type.replace('_', ' ').capitalize()} not found.", code="NOT_FOUND")
    if getattr(obj, "owner_id") != owner_id:
        audit_independent(
            owner_id=owner_id,
            action="cross_user_access_attempt",
            outcome="denied",
            resource_type=resource_type,
            resource_id=str(raw_id),
        )
        raise NotFoundError(f"{resource_type.replace('_', ' ').capitalize()} not found.", code="NOT_FOUND")
    return obj
