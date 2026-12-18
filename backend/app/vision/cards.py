"""Business-card extraction records: deterministic validation and duplicate checks.

The vision model call happens in the Next.js server (Vercel AI SDK structured
output). This module never trusts the model's output: every field is
re-validated here, missing fields stay null (no invented phone numbers), and the
model's self-reported certainty is stored as an *uncalibrated label*, not as a
probability.
"""

from __future__ import annotations

import re
import uuid
from typing import Any

from sqlalchemy.orm import Session

from app.core.errors import ValidationFailed
from app.models.entities import CardExtraction
from app.services.contacts import find_duplicates

FIELDS = ("full_name", "company", "job_title", "email", "phone", "website")
ALLOWED_MIME = {"image/png", "image/jpeg", "image/webp"}
MAX_IMAGE_BYTES = 5 * 1024 * 1024
_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")
_URL_RE = re.compile(r"^(https?://)?([A-Za-z0-9\-]+\.)+[A-Za-z]{2,}(/[^\s]*)?$")
_PHONE_RE = re.compile(r"^\+?[0-9 ()\-.]{7,20}$")


def _clean(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() in {"null", "none", "n/a", "unknown", "not visible", "-"}:
        return None
    return text[:200]


def validate_fields(raw: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    fields: dict[str, Any] = {}
    validation: dict[str, Any] = {}
    for name in FIELDS:
        entry = raw.get(name) or {}
        if not isinstance(entry, dict):
            entry = {"value": entry}
        value = _clean(entry.get("value"))
        certainty = entry.get("certainty") if entry.get("certainty") in ("high", "medium", "low") else None
        fields[name] = {"value": value, "model_reported_certainty": certainty,
                        "evidence": _clean(entry.get("evidence"))}
        if value is None:
            validation[name] = {"status": "missing", "message": "Not visible on the card."}
            continue
        status, message = "valid", None
        if name == "email" and not _EMAIL_RE.match(value):
            status, message = "invalid", "Not a valid email address format."
        elif name == "website" and not _URL_RE.match(value):
            status, message = "invalid", "Not a valid website format."
        elif name == "phone" and not (_PHONE_RE.match(value) and 7 <= len(re.sub(r"\D", "", value)) <= 15):
            status, message = "invalid", "Not a valid phone number format."
        if status == "valid" and certainty in ("low", "medium"):
            status, message = "uncertain", "The model reported this reading as uncertain; please confirm it."
        validation[name] = {"status": status, "message": message}
    others = raw.get("other_visible_text")
    fields["other_visible_text"] = [str(x)[:200] for x in others][:10] if isinstance(others, list) else []
    return fields, validation


def extraction_dict(e: CardExtraction) -> dict[str, Any]:
    needs_review = [k for k, v in (e.validation or {}).items() if v["status"] in ("uncertain", "invalid")]
    return {
        "id": str(e.id), "provider": e.provider, "model": e.model, "status": e.status,
        "fields": e.fields, "validation": e.validation, "duplicates": e.duplicates,
        "fields_needing_review": needs_review, "saved_contact_id": e.saved_contact_id,
        "image": {"sha256": e.image_sha256, "mime": e.image_mime, "bytes": e.image_bytes},
        "certainty_note": "model_reported_certainty is the model's own label and is not a calibrated probability.",
        "created_at": e.created_at.isoformat() if e.created_at else None,
    }


def create_extraction(db: Session, owner_id: str, *, raw_fields: dict[str, Any], provider: str, model: str,
                      image_sha256: str, image_mime: str, image_bytes: int) -> CardExtraction:
    if image_mime not in ALLOWED_MIME:
        raise ValidationFailed("Unsupported image type.", code="UNSUPPORTED_MEDIA_TYPE")
    if not 0 < image_bytes <= MAX_IMAGE_BYTES:
        raise ValidationFailed("Image is empty or larger than 5 MB.", code="IMAGE_TOO_LARGE")
    if not re.fullmatch(r"[0-9a-f]{64}", image_sha256):
        raise ValidationFailed("Invalid image hash.", code="INVALID_IMAGE_HASH")
    fields, validation = validate_fields(raw_fields)
    dupes = find_duplicates(db, owner_id, fields["full_name"]["value"], fields["email"]["value"])
    e = CardExtraction(id=uuid.uuid4(), owner_id=owner_id, image_sha256=image_sha256, image_mime=image_mime,
                       image_bytes=image_bytes, provider=provider[:40], model=model[:100], fields=fields,
                       validation=validation, duplicates=dupes, status="needs_review")
    db.add(e)
    db.flush()
    return e


def apply_corrections(db: Session, owner_id: str, e: CardExtraction, corrections: dict[str, str | None]) -> None:
    raw = {k: {"value": v.get("value"), "certainty": v.get("model_reported_certainty"), "evidence": v.get("evidence")}
           for k, v in e.fields.items() if k in FIELDS}
    for name, value in corrections.items():
        if name not in FIELDS:
            raise ValidationFailed(f"Unknown field '{name}'.", code="INVALID_FIELD")
        raw[name] = {"value": value, "certainty": "high", "evidence": "corrected by user"}
    raw["other_visible_text"] = e.fields.get("other_visible_text", [])
    fields, validation = validate_fields(raw)
    for name in corrections:
        fields[name]["model_reported_certainty"] = None
        fields[name]["user_verified"] = True
    e.fields, e.validation = fields, validation
    e.duplicates = find_duplicates(db, owner_id, fields["full_name"]["value"], fields["email"]["value"])
    e.status = "reviewed"
    db.flush()
