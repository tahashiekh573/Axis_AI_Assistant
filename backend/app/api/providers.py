"""AI provider settings, usage metrics and connection-check results.

The API keys themselves live only in the Next.js server environment; this
service stores the *selected* provider, usage counters and verification
results. Usage and check results are written by the Next.js server using the
internal service token, so a browser cannot fabricate a "verified" status.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.auth.deps import current_user, internal_service, require_admin
from app.auth.security import AuthContext
from app.database.session import get_db
from app.models.entities import AppSetting, ProviderConnectionCheck, ProviderUsageEvent
from app.security.audit import audit
from app.security.redact import redact_text

router = APIRouter(prefix="/providers", tags=["AI providers"])

PROVIDERS = ("gemini", "openai", "mock")


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    active_provider: str = Field(pattern="^(gemini|openai|mock)$")


class UsageEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str = Field(pattern="^(gemini|openai|mock)$")
    model: str = Field(max_length=100)
    kind: str = Field(pattern="^(chat|vision|embedding|connection_test|experiment)$")
    ok: bool
    error_code: str | None = Field(default=None, max_length=60)
    error_message: str | None = Field(default=None, max_length=500)
    input_tokens: int | None = None
    output_tokens: int | None = None
    latency_ms: int | None = None
    fallback_from: str | None = Field(default=None, max_length=20)
    user_id: str | None = Field(default=None, max_length=40)


class ConnectionCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str = Field(pattern="^(gemini|openai)$")
    status: str = Field(pattern="^(verified|failed|rate_limited|quota_unavailable|invalid_key)$")
    chat_model: str | None = Field(default=None, max_length=100)
    embedding_model: str | None = Field(default=None, max_length=100)
    detail: str | None = Field(default=None, max_length=500)
    latency_ms: int | None = None
    checked_by: str | None = Field(default=None, max_length=40)


@router.get("/settings")
def get_provider_settings(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    row = db.get(AppSetting, "active_provider")
    return {"active_provider": row.value if row else None,
            "updated_by": row.updated_by if row else None,
            "updated_at": row.updated_at.isoformat() if row else None}


@router.put("/settings", summary="(admin) Select the active chat provider")
def put_provider_settings(body: SettingsUpdate, user: AuthContext = Depends(require_admin),
                          db: Session = Depends(get_db, scope="function")):
    row = db.get(AppSetting, "active_provider")
    old = row.value if row else None
    if row is None:
        row = AppSetting(key="active_provider", value=body.active_provider, updated_by=user.user_id)
        db.add(row)
    else:
        row.value, row.updated_by = body.active_provider, user.user_id
    audit(db, owner_id=user.user_id, action="provider_switched", resource_type="app_setting",
          resource_id="active_provider", details={"from": old, "to": body.active_provider})
    db.flush()
    return {"active_provider": body.active_provider}


@router.get("/settings/internal", dependencies=[Depends(internal_service)], include_in_schema=False)
def internal_settings(db: Session = Depends(get_db, scope="function")):
    row = db.get(AppSetting, "active_provider")
    return {"active_provider": row.value if row else None}


@router.post("/usage", dependencies=[Depends(internal_service)], include_in_schema=False)
def record_usage(body: UsageEvent, db: Session = Depends(get_db, scope="function")):
    data = body.model_dump()
    if data.get("error_message"):
        data["error_message"] = redact_text(data["error_message"])
    db.add(ProviderUsageEvent(**data))
    return {"ok": True}


@router.post("/connection-checks", dependencies=[Depends(internal_service)], include_in_schema=False)
def record_check(body: ConnectionCheck, db: Session = Depends(get_db, scope="function")):
    data = body.model_dump()
    if data.get("detail"):
        data["detail"] = redact_text(data["detail"])
    db.add(ProviderConnectionCheck(**data))
    return {"ok": True}


@router.get("/status", summary="Usage totals, recent errors and latest connection check per provider")
def provider_status(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    totals = db.execute(
        select(ProviderUsageEvent.provider, ProviderUsageEvent.kind, func.count(),
               func.sum(case((ProviderUsageEvent.ok.is_(False), 1), else_=0)),
               func.coalesce(func.sum(ProviderUsageEvent.input_tokens), 0),
               func.coalesce(func.sum(ProviderUsageEvent.output_tokens), 0),
               func.avg(ProviderUsageEvent.latency_ms))
        .group_by(ProviderUsageEvent.provider, ProviderUsageEvent.kind)
    ).all()
    out: dict = {p: {"usage": [], "recent_errors": [], "last_check": None} for p in PROVIDERS}
    for provider, kind, n, errors, tin, tout, avg_ms in totals:
        out.setdefault(provider, {"usage": [], "recent_errors": [], "last_check": None})["usage"].append({
            "kind": kind, "requests": n, "errors": int(errors or 0), "input_tokens": int(tin), "output_tokens": int(tout),
            "avg_latency_ms": round(float(avg_ms)) if avg_ms is not None else None})
    for provider in PROVIDERS:
        errs = db.scalars(select(ProviderUsageEvent).where(ProviderUsageEvent.provider == provider,
                                                           ProviderUsageEvent.ok.is_(False))
                          .order_by(ProviderUsageEvent.created_at.desc()).limit(5)).all()
        out[provider]["recent_errors"] = [{"kind": e.kind, "code": e.error_code, "message": e.error_message,
                                           "at": e.created_at.isoformat()} for e in errs]
        chk = db.scalar(select(ProviderConnectionCheck).where(ProviderConnectionCheck.provider == provider)
                        .order_by(ProviderConnectionCheck.checked_at.desc()).limit(1))
        if chk:
            out[provider]["last_check"] = {"status": chk.status, "chat_model": chk.chat_model,
                                           "embedding_model": chk.embedding_model, "detail": chk.detail,
                                           "latency_ms": chk.latency_ms, "checked_at": chk.checked_at.isoformat()}
    return {"providers": out}
