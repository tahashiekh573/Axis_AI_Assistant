"""Password hashing (Argon2id) and JWT session tokens.

A token is only accepted if (1) its HS256 signature and expiry verify, and
(2) the session row it references exists, belongs to the token subject, is not
expired and has not been revoked (logout). The user identity used everywhere in
the API comes from this verified session — never from request bodies, chat
text or model tool arguments.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import AuthError
from app.models.entities import User, UserSession

_hasher = PasswordHasher()  # argon2-cffi defaults to Argon2id (RFC 9106 low-memory profile)
_ALGORITHM = "HS256"
_ISSUER = "axis-assistant-api"
_AUDIENCE = "axis-assistant"


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


@dataclass(frozen=True)
class AuthContext:
    user_id: str
    username: str
    display_name: str
    role: str
    session_id: uuid.UUID

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"


def issue_token(db: Session, user: User, *, user_agent: str | None, ip: str | None) -> tuple[str, datetime]:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    expires = now + timedelta(minutes=settings.jwt_ttl_minutes)
    session = UserSession(
        id=uuid.uuid4(), user_id=user.id, expires_at=expires, user_agent=(user_agent or "")[:200], ip_address=ip
    )
    db.add(session)
    db.flush()
    token = jwt.encode(
        {
            "sub": user.id,
            "sid": str(session.id),
            "iat": int(now.timestamp()),
            "exp": int(expires.timestamp()),
            "iss": _ISSUER,
            "aud": _AUDIENCE,
        },
        settings.jwt_secret,
        algorithm=_ALGORITHM,
    )
    return token, expires


def decode_token(token: str) -> dict:
    settings = get_settings()
    try:
        return jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=[_ALGORITHM],  # pinned: rejects "none" and algorithm confusion
            audience=_AUDIENCE,
            issuer=_ISSUER,
            options={"require": ["exp", "sub", "sid", "iat"]},
        )
    except jwt.ExpiredSignatureError as exc:
        raise AuthError("Your session has expired. Please sign in again.", code="TOKEN_EXPIRED") from exc
    except jwt.PyJWTError as exc:
        raise AuthError("Invalid authentication token.", code="INVALID_TOKEN") from exc


def authenticate_token(db: Session, token: str) -> AuthContext:
    claims = decode_token(token)
    try:
        sid = uuid.UUID(claims["sid"])
    except (ValueError, KeyError) as exc:
        raise AuthError("Invalid authentication token.", code="INVALID_TOKEN") from exc
    session = db.get(UserSession, sid)
    now = datetime.now(timezone.utc)
    if session is None or session.user_id != claims["sub"]:
        raise AuthError("Invalid authentication token.", code="INVALID_TOKEN")
    if session.revoked_at is not None:
        raise AuthError("This session has been signed out.", code="SESSION_REVOKED")
    if session.expires_at <= now:
        raise AuthError("Your session has expired. Please sign in again.", code="TOKEN_EXPIRED")
    user = db.get(User, claims["sub"])
    if user is None:
        raise AuthError("Invalid authentication token.", code="INVALID_TOKEN")
    return AuthContext(
        user_id=user.id, username=user.username, display_name=user.display_name, role=user.role, session_id=sid
    )


def revoke_session(db: Session, session_id: uuid.UUID) -> None:
    session = db.get(UserSession, session_id)
    if session is not None and session.revoked_at is None:
        session.revoked_at = datetime.now(timezone.utc)
