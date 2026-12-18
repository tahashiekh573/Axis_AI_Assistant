from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import current_user
from app.auth.security import AuthContext
from app.core.errors import ConflictError
from app.database.session import get_db
from app.models.entities import CardExtraction
from app.repositories.owned import get_owned
from app.security.audit import audit
from app.services.contacts import contact_dict, create_contact
from app.vision.cards import apply_corrections, create_extraction, extraction_dict

router = APIRouter(prefix="/card-extractions", tags=["image extraction"])


class ExtractionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fields: dict[str, Any]
    provider: str = Field(max_length=40)
    model: str = Field(max_length=100)
    image_sha256: str = Field(min_length=64, max_length=64)
    image_mime: str = Field(max_length=40)
    image_bytes: int = Field(ge=1)


class Corrections(BaseModel):
    model_config = ConfigDict(extra="forbid")
    corrections: dict[str, str | None]


class SaveContact(BaseModel):
    model_config = ConfigDict(extra="forbid")
    contact_type: str = Field(default="external", pattern="^(internal|external)$")


@router.post("", status_code=201, summary="Store a model extraction after server-side validation")
def create(body: ExtractionCreate, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    e = create_extraction(db, user.user_id, raw_fields=body.fields, provider=body.provider, model=body.model,
                          image_sha256=body.image_sha256, image_mime=body.image_mime, image_bytes=body.image_bytes)
    audit(db, owner_id=user.user_id, action="card_extracted", resource_type="card_extraction", resource_id=str(e.id),
          details={"provider": body.provider, "model": body.model})
    return extraction_dict(e)


@router.get("")
def list_extractions(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    rows = db.scalars(select(CardExtraction).where(CardExtraction.owner_id == user.user_id)
                      .order_by(CardExtraction.created_at.desc()).limit(50)).all()
    return {"extractions": [extraction_dict(e) for e in rows]}


@router.get("/{extraction_id}")
def get_extraction(extraction_id: str, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return extraction_dict(get_owned(db, CardExtraction, extraction_id, user.user_id, "card_extraction"))


@router.patch("/{extraction_id}", summary="User review: correct extracted fields")
def correct(extraction_id: str, body: Corrections, user: AuthContext = Depends(current_user),
            db: Session = Depends(get_db, scope="function")):
    e = get_owned(db, CardExtraction, extraction_id, user.user_id, "card_extraction")
    if e.status == "saved":
        raise ConflictError("This card was already saved as a contact.", code="ALREADY_SAVED")
    apply_corrections(db, user.user_id, e, body.corrections)
    return extraction_dict(e)


@router.post("/{extraction_id}/save-contact", summary="User action: save the reviewed card as a contact")
def save_contact(extraction_id: str, body: SaveContact, user: AuthContext = Depends(current_user),
                 db: Session = Depends(get_db, scope="function")):
    e = get_owned(db, CardExtraction, extraction_id, user.user_id, "card_extraction")
    if e.status == "saved":
        raise ConflictError("This card was already saved as a contact.", code="ALREADY_SAVED",
                            details={"contact_id": e.saved_contact_id})
    f = e.fields
    c = create_contact(db, user.user_id, name=f["full_name"]["value"] or "", email=f["email"]["value"],
                       phone=f["phone"]["value"], company=f["company"]["value"], title=f["job_title"]["value"],
                       website=f["website"]["value"], contact_type=body.contact_type, source="business_card",
                       idempotency_key=f"card:{e.id}")
    e.status, e.saved_contact_id = "saved", c.id
    audit(db, owner_id=user.user_id, action="contact_created", resource_type="contact", resource_id=c.id,
          details={"from_card": str(e.id)})
    return {"contact": contact_dict(c), "extraction": extraction_dict(e)}
