from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import current_user
from app.auth.security import AuthContext
from app.database.session import get_db
from app.memory.preferences import KNOWN_KEYS, active_preferences, delete_preference, pref_dict, save_preference
from app.models.entities import UserPreference
from app.security.audit import audit

router = APIRouter(prefix="/preferences", tags=["memory"])


class PreferenceWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(min_length=3, max_length=100)
    value: str | int
    source_message: str | None = Field(default=None, max_length=1000)


@router.get("", summary="Active preferences (optionally with history)")
def list_preferences(include_history: bool = False, user: AuthContext = Depends(current_user),
                     db: Session = Depends(get_db, scope="function")):
    if include_history:
        rows = db.scalars(select(UserPreference).where(UserPreference.owner_id == user.user_id)
                          .order_by(UserPreference.key, UserPreference.created_at.desc())).all()
    else:
        rows = active_preferences(db, user.user_id)
    return {
        "preferences": [pref_dict(p) for p in rows],
        "supported_keys": {k: v[1] for k, v in KNOWN_KEYS.items()},
    }


@router.put("", summary="Create or update a preference (latest value wins)")
def put_preference(body: PreferenceWrite, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    result = save_preference(db, user.user_id, body.key, body.value, body.source_message or "Set from memory UI")
    audit(db, owner_id=user.user_id, action="preference_saved", resource_type="preference",
          resource_id=result["preference"]["id"], details={"key": body.key, "status": result["status"], "via": "ui"})
    return result


@router.delete("/{preference_id}", summary="Remove a preference")
def remove_preference(preference_id: str, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    result = delete_preference(db, user.user_id, preference_id=preference_id)
    audit(db, owner_id=user.user_id, action="preference_deleted", resource_type="preference",
          resource_id=preference_id, details={"via": "ui"})
    return result
