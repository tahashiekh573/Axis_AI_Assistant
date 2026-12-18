"""FastAPI dependencies for authentication and service-to-service calls."""

from __future__ import annotations

import hmac

from fastapi import Depends, Header, Request
from sqlalchemy.orm import Session

from app.auth.security import AuthContext, authenticate_token
from app.core.config import get_settings
from app.core.errors import AuthError, ForbiddenError, NotFoundError
from app.database.session import get_db


def _bearer(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise AuthError("Authentication required.", code="UNAUTHENTICATED")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise AuthError("Authentication required.", code="UNAUTHENTICATED")
    return token


def current_user(
    request: Request,
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db, scope="function"),
) -> AuthContext:
    ctx = authenticate_token(db, _bearer(authorization))
    request.state.user_id = ctx.user_id
    return ctx


def require_admin(user: AuthContext = Depends(current_user)) -> AuthContext:
    if not user.is_admin:
        raise ForbiddenError("Only an administrator can change this setting.", code="ADMIN_REQUIRED")
    return user


def internal_service(x_internal_token: str | None = Header(default=None)) -> None:
    """Service-to-service auth for the Next.js server (usage metrics, re-indexing)."""
    expected = get_settings().internal_api_token
    if not expected or not x_internal_token or not hmac.compare_digest(expected, x_internal_token):
        raise AuthError("Internal service authentication failed.", code="INTERNAL_AUTH_FAILED")


def dev_tools_enabled() -> None:
    if not get_settings().dev_tools_enabled:
        # Report as not found so production does not even reveal the endpoint exists.
        raise NotFoundError("Not found.")
