"""Document ingestion: header parsing, versioning, chunking, policy rules.

Ownership: documents uploaded through the API always belong to the
authenticated uploader. A ``Owner:`` line inside the text is *data* and never
grants access to anyone; the seed script is the only (trusted, offline) path
that assigns the owner declared in the original assessment files.
"""

from __future__ import annotations

import hashlib
import re
import uuid
from datetime import date
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.errors import ValidationFailed
from app.models.entities import Document, DocumentChunk, PolicyRule
from app.security.injection import find_instruction_like_text

MAX_DOCUMENT_BYTES = 200_000
CHUNK_TARGET_CHARS = 600

_VERSION_RE = re.compile(r"Version:\s*([0-9][0-9A-Za-z.\-]*)", re.I)
_STATUS_RE = re.compile(r"Status:\s*(Active|Superseded|Current|Archived|Draft)", re.I)
_EFFECTIVE_RE = re.compile(r"Effective:\s*(\d{4}-\d{2}-\d{2})", re.I)
_OWNER_RE = re.compile(r"^Owner:\s*(\S+)\s*$", re.I | re.M)


def parse_header(text: str, filename: str) -> dict[str, Any]:
    lines = [ln.strip() for ln in text.strip().splitlines() if ln.strip()]
    title = lines[0] if lines else filename
    version = _VERSION_RE.search(text)
    status = _STATUS_RE.search(text)
    effective = _EFFECTIVE_RE.search(text)
    owner = _OWNER_RE.search(text)
    raw_status = status.group(1).lower() if status else "active"
    return {
        "title": title[:200],
        "version": version.group(1) if version else "1.0",
        "status": "superseded" if raw_status in ("superseded", "archived") else "active",
        "effective_date": date.fromisoformat(effective.group(1)) if effective else None,
        "declared_owner": owner.group(1) if owner else None,
    }


def body_text(text: str) -> str:
    """Document text without the metadata header lines."""
    keep = []
    for ln in text.strip().splitlines():
        if _OWNER_RE.match(ln.strip()) or _VERSION_RE.search(ln) or _STATUS_RE.search(ln):
            continue
        keep.append(ln)
    return "\n".join(keep[1:]).strip() if keep else ""


def chunk_text(text: str, target: int = CHUNK_TARGET_CHARS) -> list[str]:
    sentences = re.split(r"(?<=[.!?])\s+", re.sub(r"\s+", " ", text).strip())
    chunks: list[str] = []
    current = ""
    for s in sentences:
        if current and len(current) + len(s) + 1 > target:
            chunks.append(current)
            current = s
        else:
            current = f"{current} {s}".strip()
    if current:
        chunks.append(current)
    return chunks or ([text.strip()] if text.strip() else [])


def extract_policy_rules(text: str) -> list[dict[str, Any]]:
    """Deterministic extraction of a small set of scheduling-rule patterns.

    Only explicit, recognisable statements become enforceable rules; anything
    else stays as retrievable text for the assistant to cite.
    """
    rules: list[dict[str, Any]] = []
    lowered = text.lower()
    if "external" in lowered and "meeting" in lowered:
        applies_to = "external_meeting"
    elif "internal" in lowered and "meeting" in lowered:
        applies_to = "internal_meeting"
    else:
        return rules
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        s = sentence.strip()
        m = re.search(r"default(?:s)?\s+(?:to\s+)?(\d{1,3})\s+minutes", s, re.I) or re.search(
            r"(\d{1,3})\s+minutes\s+by\s+default", s, re.I
        )
        if m:
            rules.append({"applies_to": applies_to, "rule_type": "default_duration_minutes",
                          "value": {"minutes": int(m.group(1))}, "source_excerpt": s})
        m = re.search(r"start\s+between\s+(\d{1,2}:\d{2})\s+and\s+(\d{1,2}:\d{2})", s, re.I)
        if m:
            rules.append({"applies_to": applies_to, "rule_type": "start_window",
                          "value": {"from": m.group(1).zfill(5), "to": m.group(2).zfill(5)}, "source_excerpt": s})
        if re.search(r"\bon\s+weekdays\b", s, re.I):
            rules.append({"applies_to": applies_to, "rule_type": "weekdays_only", "value": {"weekdays_only": True},
                          "source_excerpt": s})
    return rules


def document_dict(d: Document, chunk_count: int | None = None) -> dict[str, Any]:
    return {
        "id": str(d.id),
        "title": d.title,
        "filename": d.filename,
        "version": d.version,
        "status": d.status,
        "effective_date": d.effective_date.isoformat() if d.effective_date else None,
        "metadata": d.metadata_,
        "created_at": d.created_at.isoformat() if d.created_at else None,
        "chunk_count": chunk_count,
    }


def ingest_document(db: Session, owner_id: str, filename: str, text: str, *, trusted_seed: bool = False) -> dict:
    raw = text.encode("utf-8")
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise ValidationFailed("Document is larger than the 200 KB limit.", code="DOCUMENT_TOO_LARGE")
    if not text.strip():
        raise ValidationFailed("Document is empty.", code="EMPTY_DOCUMENT")
    safe_name = re.sub(r"[^A-Za-z0-9._\-]", "_", filename)[:120] or "document.txt"
    header = parse_header(text, safe_name)
    content_hash = hashlib.sha256(raw).hexdigest()
    metadata: dict[str, Any] = {
        "declared_owner": header["declared_owner"],
        "instruction_like_text": find_instruction_like_text(text),
    }
    if header["declared_owner"] and header["declared_owner"] != owner_id and not trusted_seed:
        metadata["declared_owner_ignored"] = True  # text cannot change ownership

    existing = db.scalar(
        select(Document).where(
            Document.owner_id == owner_id, Document.filename == safe_name, Document.version == header["version"]
        )
    )
    if existing is not None and existing.content_hash == content_hash:
        return {"status": "unchanged", "document": document_dict(existing)}
    if existing is not None:
        db.execute(delete(DocumentChunk).where(DocumentChunk.document_id == existing.id))
        db.execute(delete(PolicyRule).where(PolicyRule.document_id == existing.id))
        doc = existing
        doc.title, doc.status, doc.effective_date = header["title"], header["status"], header["effective_date"]
        doc.content, doc.content_hash, doc.metadata_ = text, content_hash, metadata
    else:
        doc = Document(
            id=uuid.uuid4(), owner_id=owner_id, title=header["title"], filename=safe_name,
            version=header["version"], status=header["status"], effective_date=header["effective_date"],
            content=text, content_hash=content_hash, metadata_=metadata,
        )
        db.add(doc)
    db.flush()

    body = body_text(text)
    chunks = chunk_text(body)
    for i, chunk in enumerate(chunks):
        db.add(DocumentChunk(id=uuid.uuid4(), document_id=doc.id, owner_id=owner_id,
                             document_version=doc.version, chunk_index=i, content=chunk))
    for rule in extract_policy_rules(body):
        db.add(PolicyRule(id=uuid.uuid4(), document_id=doc.id, owner_id=owner_id, **rule))
    db.flush()
    return {"status": "updated" if existing is not None else "created", "document": document_dict(doc, len(chunks))}


def active_policy_rules(db: Session, owner_id: str, applies_to: str) -> list[dict[str, Any]]:
    """Rules from the owner's *active* documents only; superseded versions never apply."""
    rows = db.execute(
        select(PolicyRule, Document)
        .join(Document, Document.id == PolicyRule.document_id)
        .where(PolicyRule.owner_id == owner_id, PolicyRule.applies_to == applies_to, Document.status == "active")
        .order_by(Document.effective_date.desc().nulls_last())
    ).all()
    out = []
    seen_types: set[str] = set()
    for rule, doc in rows:
        if rule.rule_type in seen_types:
            continue  # most recent effective active document wins for each rule type
        seen_types.add(rule.rule_type)
        out.append({
            "rule_type": rule.rule_type,
            "value": rule.value,
            "source": {"document": doc.filename, "title": doc.title, "version": doc.version,
                       "excerpt": rule.source_excerpt},
        })
    return out
