"""Audit logging.

Security-relevant events (denied access, failed logins) are written in their own
transaction so they persist even when the request itself is rolled back.
Details must never contain secrets or another user's private data.
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.orm import Session

from app.database.session import session_factory
from app.models.entities import AuditLog
from app.security.redact import redact

log = logging.getLogger("axis.audit")


def audit(
    db: Session,
    *,
    owner_id: str | None,
    action: str,
    outcome: str = "success",
    resource_type: str | None = None,
    resource_id: str | None = None,
    details: dict[str, Any] | None = None,
    actor: str | None = None,
    ip: str | None = None,
) -> None:
    db.add(
        AuditLog(
            owner_id=owner_id,
            actor=actor or (owner_id or "anonymous"),
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            outcome=outcome,
            details=redact(details or {}),
            ip_address=ip,
        )
    )


def audit_independent(**kwargs: Any) -> None:
    """Write an audit row in a separate transaction (survives request rollback)."""
    db = session_factory()()
    try:
        audit(db, **kwargs)
        db.commit()
    except Exception:  # pragma: no cover - audit failure must not break the request path
        db.rollback()
        log.exception("audit write failed for action=%s", kwargs.get("action"))
    finally:
        db.close()
