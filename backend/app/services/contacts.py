"""Contacts: search with ambiguity detection, duplicate detection, creation."""

from __future__ import annotations

import re
import unicodedata
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, ValidationFailed
from app.models.entities import Contact, new_id

_STOPWORDS = {"the", "a", "an", "with", "and", "my", "mr", "ms", "mrs", "dr", "team's"}
_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")


def normalize_name(name: str) -> str:
    text = unicodedata.normalize("NFKC", name).lower()
    text = re.sub(r"[^\w\s@.\-]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def normalize_email(email: str | None) -> str | None:
    if not email:
        return None
    return email.strip().lower() or None


def contact_dict(c: Contact) -> dict[str, Any]:
    return {
        "id": c.id,
        "name": c.name,
        "email": c.email,
        "phone": c.phone,
        "company": c.company,
        "title": c.title,
        "website": c.website,
        "type": c.contact_type,
        "source": c.source,
    }


def _tokens(query: str) -> list[str]:
    return [t for t in normalize_name(query).split() if t not in _STOPWORDS and len(t) >= 2]


def search_contacts(db: Session, owner_id: str, query: str, limit: int = 10) -> dict[str, Any]:
    tokens = _tokens(query)
    if not tokens:
        return {"query": query, "matches": [], "ambiguous": False, "exact_match": False}
    clauses = []
    for t in tokens:
        clauses.append(Contact.name_normalized.ilike(f"%{t}%"))
        clauses.append(Contact.email_normalized.ilike(f"%{t}%"))
    candidates = db.scalars(select(Contact).where(Contact.owner_id == owner_id, or_(*clauses))).all()

    scored: list[tuple[int, Contact]] = []
    for c in candidates:
        name_tokens = c.name_normalized.split()
        score = 0
        for t in tokens:
            if any(nt.startswith(t) for nt in name_tokens) or (c.email_normalized and t in c.email_normalized):
                score += 1
        if score:
            scored.append((score, c))
    if not scored:
        return {"query": query, "matches": [], "ambiguous": False, "exact_match": False}
    best = max(s for s, _ in scored)
    top = sorted((c for s, c in scored if s == best), key=lambda c: c.name)[:limit]
    norm_query = " ".join(tokens)
    exact = [c for c in top if c.name_normalized == norm_query]
    if exact:
        top = exact
    return {
        "query": query,
        "matches": [contact_dict(c) for c in top],
        # More than one equally good match and none is an exact full-name match:
        # the assistant must ask the user which one they mean.
        "ambiguous": len(top) > 1,
        "exact_match": bool(exact),
    }


def find_duplicates(db: Session, owner_id: str, name: str | None, email: str | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    email_n = normalize_email(email)
    if email_n:
        for c in db.scalars(select(Contact).where(Contact.owner_id == owner_id, Contact.email_normalized == email_n)):
            out.append({"contact": contact_dict(c), "match": "same_email", "strength": "strong"})
            seen.add(c.id)
    if name:
        name_n = normalize_name(name)
        for c in db.scalars(select(Contact).where(Contact.owner_id == owner_id, Contact.name_normalized == name_n)):
            if c.id not in seen:
                out.append({"contact": contact_dict(c), "match": "same_name", "strength": "possible"})
                seen.add(c.id)
    return out


def validate_contact_fields(name: str, email: str | None, contact_type: str) -> None:
    if not name or not name.strip():
        raise ValidationFailed("A contact needs a name.", code="INVALID_CONTACT")
    if email and not _EMAIL_RE.match(email.strip()):
        raise ValidationFailed(f"'{email}' is not a valid email address.", code="INVALID_EMAIL")
    if contact_type not in ("internal", "external"):
        raise ValidationFailed("Contact type must be internal or external.", code="INVALID_CONTACT")


def create_contact(
    db: Session,
    owner_id: str,
    *,
    name: str,
    email: str | None = None,
    phone: str | None = None,
    company: str | None = None,
    title: str | None = None,
    website: str | None = None,
    contact_type: str = "external",
    source: str = "manual",
    idempotency_key: str | None = None,
    contact_id: str | None = None,
) -> Contact:
    validate_contact_fields(name, email, contact_type)
    dupes = [d for d in find_duplicates(db, owner_id, None, email)]
    if dupes:
        raise ConflictError(
            f"A contact with the email {email} already exists ({dupes[0]['contact']['name']}).",
            code="DUPLICATE_CONTACT",
            details={"existing_contact_id": dupes[0]["contact"]["id"]},
        )
    contact = Contact(
        id=contact_id or new_id("c"),
        owner_id=owner_id,
        name=name.strip(),
        name_normalized=normalize_name(name),
        email=email.strip() if email else None,
        email_normalized=normalize_email(email),
        phone=phone,
        company=company,
        title=title,
        website=website,
        contact_type=contact_type,
        source=source,
        idempotency_key=idempotency_key,
    )
    db.add(contact)
    db.flush()
    return contact
