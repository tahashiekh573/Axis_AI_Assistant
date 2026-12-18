from __future__ import annotations

import re
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import current_user, internal_service
from app.auth.security import AuthContext, hash_password, issue_token, revoke_session, verify_password
from app.core.clock import clock_info
from app.core.config import get_settings
from app.core.errors import AuthError, ConflictError, ForbiddenError, ValidationFailed
from app.database.session import get_db
from app.models.entities import User
from app.retrieval.documents import ingest_document
from app.security.audit import audit, audit_independent
from app.security.rate_limit import limiter

router = APIRouter(prefix="/auth", tags=["auth"])

# Verified against when the username is unknown, so response time does not reveal valid usernames.
_DUMMY_HASH = hash_password("timing-equaliser-not-a-real-password")


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,31}$")
# Usernames that could be confused with the seeded demo accounts or system roles.
RESERVED_USERNAMES = {"admin", "root", "system", "support", "user-a", "user-b", "user_a", "user_b"}
# Company documents shared with every account. The seeded files carry "Owner: user_a"; private
# documents of other users (for example private_user_b.txt) are never copied.
COMPANY_DOCUMENT_OWNER = "user_a"


class RegisterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")  # no role, id or owner can be supplied by the client
    display_name: str = Field(min_length=2, max_length=80)
    username: str = Field(min_length=3, max_length=32)
    password: str = Field(min_length=8, max_length=256)


def _company_documents() -> list[Path]:
    policy_dir = Path(get_settings().assessment_dir) / "sample_data" / "policies"
    docs = []
    for path in sorted(policy_dir.glob("*.txt")):
        text = path.read_text(encoding="utf-8")
        owner = next((ln.split(":", 1)[1].strip() for ln in text.splitlines() if ln.lower().startswith("owner:")), None)
        if owner == COMPANY_DOCUMENT_OWNER:
            docs.append(path)
    return docs


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


@router.post("/login", summary="Sign in with a synthetic demo account")
def login(body: LoginRequest, request: Request, db: Session = Depends(get_db, scope="function")):
    ip = _client_ip(request)
    settings = get_settings()
    limiter.check(f"login:{ip}:{body.username.lower()}", settings.login_rate_limit_per_minute)
    user = db.scalar(select(User).where(User.username == body.username.strip().lower()))
    if user is None:
        verify_password(_DUMMY_HASH, body.password)
        audit_independent(owner_id=None, actor=body.username[:64], action="login", outcome="failure", ip=ip,
                          details={"reason": "unknown_user"})
        raise AuthError("Invalid username or password.", code="INVALID_CREDENTIALS")
    if not user.password_hash or not verify_password(user.password_hash, body.password):
        audit_independent(owner_id=user.id, action="login", outcome="failure", ip=ip,
                          details={"reason": "bad_password"})
        raise AuthError("Invalid username or password.", code="INVALID_CREDENTIALS")
    token, expires = issue_token(db, user, user_agent=request.headers.get("user-agent"), ip=ip)
    audit(db, owner_id=user.id, action="login", ip=ip)
    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_at": expires.isoformat(),
        "user": {"id": user.id, "username": user.username, "display_name": user.display_name, "role": user.role},
    }


@router.post("/register", status_code=201, summary="Create an account (member role) and sign in")
def register(body: RegisterRequest, request: Request, db: Session = Depends(get_db, scope="function")):
    settings = get_settings()
    if not settings.allow_registration:
        raise ForbiddenError("Registration is disabled.", code="REGISTRATION_DISABLED")
    ip = _client_ip(request)
    limiter.check(f"register:{ip}", settings.register_rate_limit_per_minute)
    username = body.username.strip().lower()
    display_name = " ".join(body.display_name.split())
    if not USERNAME_RE.match(username):
        raise ValidationFailed("Username: 3-32 characters, lowercase letters, digits, '.', '_' or '-'.",
                               code="INVALID_USERNAME")
    if username in RESERVED_USERNAMES:
        raise ConflictError("This username is not available.", code="USERNAME_TAKEN")
    if len(display_name) < 2:
        raise ValidationFailed("Enter your name.", code="INVALID_NAME")
    if body.password.strip().lower() in {username, display_name.lower()} or len(set(body.password)) < 4:
        raise ValidationFailed("Choose a stronger password (at least 8 characters, not your name).", code="WEAK_PASSWORD")
    if db.scalar(select(User.id).where(User.username == username)) is not None:
        raise ConflictError("This username is already taken.", code="USERNAME_TAKEN")

    user = _create_account(db, username=username, display_name=display_name, password_hash=hash_password(body.password))
    return _session_response(db, user, request, action="register")


def _create_account(db: Session, *, username: str, display_name: str, password_hash: str | None = None,
                    email: str | None = None, oauth_provider: str | None = None, oauth_subject: str | None = None) -> User:
    user = User(id=f"u_{uuid.uuid4().hex[:16]}", username=username, display_name=display_name, role="member",
                password_hash=password_hash, email=email, oauth_provider=oauth_provider, oauth_subject=oauth_subject)
    db.add(user)
    db.flush()
    # Every account gets its own copy of the shared company policies (owner-scoped like all data).
    for path in _company_documents():
        ingest_document(db, user.id, path.name, path.read_text(encoding="utf-8"), trusted_seed=True)
    return user


def _session_response(db: Session, user: User, request: Request, *, action: str, details: dict | None = None) -> dict:
    ip = _client_ip(request)
    token, expires = issue_token(db, user, user_agent=request.headers.get("user-agent"), ip=ip)
    audit(db, owner_id=user.id, action=action, ip=ip, **({"details": details} if details else {}))
    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_at": expires.isoformat(),
        "user": {"id": user.id, "username": user.username, "display_name": user.display_name, "role": user.role},
    }


def _unique_username(db: Session, email: str | None, name: str) -> str:
    base = (email.split("@", 1)[0] if email else name).lower()
    base = re.sub(r"[^a-z0-9._-]", "", base.replace(" ", "."))[:24].strip("._-") or "user"
    if len(base) < 3:
        base = f"{base}user"
    candidate = base
    while candidate in RESERVED_USERNAMES or db.scalar(select(User.id).where(User.username == candidate)) is not None:
        candidate = f"{base}-{uuid.uuid4().hex[:4]}"
    return candidate


class OAuthIdentity(BaseModel):
    """Claims of an ID token that the Next.js server has already validated (issuer, audience, expiry, nonce)."""
    model_config = ConfigDict(extra="forbid")
    provider: str = Field(pattern="^(google|microsoft)$")
    subject: str = Field(min_length=1, max_length=255)
    email: str | None = Field(default=None, max_length=320)
    name: str | None = Field(default=None, max_length=120)


@router.post("/oauth", summary="Sign in or sign up with a verified Google/Microsoft identity (Next.js server only)",
             dependencies=[Depends(internal_service)])
def oauth_sign_in(body: OAuthIdentity, request: Request, db: Session = Depends(get_db, scope="function")):
    """Identity = (provider, subject). Never matched by e-mail, so no account can be taken over through another
    provider or a recycled address. Only the Next.js server (internal token) may call this endpoint."""
    settings = get_settings()
    user = db.scalar(select(User).where(User.oauth_provider == body.provider, User.oauth_subject == body.subject))
    created = False
    if user is None:
        if not settings.allow_registration:
            raise ForbiddenError("Registration is disabled.", code="REGISTRATION_DISABLED")
        display_name = " ".join((body.name or (body.email or "").split("@")[0] or "New user").split())[:80]
        user = _create_account(db, username=_unique_username(db, body.email, display_name), display_name=display_name,
                               email=body.email, oauth_provider=body.provider, oauth_subject=body.subject)
        created = True
    return _session_response(db, user, request, action="oauth_register" if created else "oauth_login",
                             details={"provider": body.provider})


@router.post("/logout", summary="Revoke the current session")
def logout(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    revoke_session(db, user.session_id)
    audit(db, owner_id=user.user_id, action="logout")
    return {"ok": True}


@router.get("/me", summary="Current user and application clock")
def me(user: AuthContext = Depends(current_user)):
    return {
        "user": {"id": user.user_id, "username": user.username, "display_name": user.display_name,
                 "role": user.role},
        "clock": clock_info(),
        "dev_tools_enabled": get_settings().dev_tools_enabled,
    }
