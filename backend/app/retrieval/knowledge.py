"""Vector storage and retrieval with strict embedding-space separation.

An *embedding space* is the triple (provider, model, dimensions). Vectors from
different spaces are never compared: every query filters on the exact space of
the query vector, and the owner filter is applied inside the SQL query, before
any content leaves the database.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import and_, func, select, text
from sqlalchemy.orm import Session, aliased

from app.core.errors import ValidationFailed
from app.models.entities import Document, DocumentChunk
from app.security.injection import find_instruction_like_text

INDEXED_DIMENSIONS = {256, 768, 1536}
MAX_DIMENSIONS = 3072


def _space_filter(provider: str, model: str, dims: int):
    return and_(
        DocumentChunk.embedding_provider == provider,
        DocumentChunk.embedding_model == model,
        DocumentChunk.embedding_dimensions == dims,
    )


def validate_space(provider: str, model: str, dims: int) -> None:
    if provider not in ("gemini", "openai", "mock"):
        raise ValidationFailed("Unknown embedding provider.", code="INVALID_EMBEDDING_SPACE")
    if not model or len(model) > 100:
        raise ValidationFailed("Invalid embedding model.", code="INVALID_EMBEDDING_SPACE")
    if not 1 <= dims <= MAX_DIMENSIONS:
        raise ValidationFailed("Invalid embedding dimensions.", code="INVALID_EMBEDDING_SPACE")


def pending_chunks(db: Session, provider: str, model: str, dims: int, owner_id: str | None = None,
                   limit: int = 200) -> list[dict[str, Any]]:
    """Text chunks that have no embedding yet in the given space."""
    validate_space(provider, model, dims)
    emb = aliased(DocumentChunk)
    stmt = (
        select(DocumentChunk, Document)
        .join(Document, Document.id == DocumentChunk.document_id)
        .where(DocumentChunk.embedding.is_(None))
        .where(
            ~select(emb.id)
            .where(emb.document_id == DocumentChunk.document_id, emb.chunk_index == DocumentChunk.chunk_index,
                   emb.embedding_provider == provider, emb.embedding_model == model,
                   emb.embedding_dimensions == dims)
            .exists()
        )
        .order_by(Document.created_at, DocumentChunk.chunk_index)
        .limit(limit)
    )
    if owner_id:
        stmt = stmt.where(DocumentChunk.owner_id == owner_id)
    out = []
    for chunk, doc in db.execute(stmt).all():
        out.append({
            "chunk_id": str(chunk.id),
            # Title and version are embedded with the text so retrieval can tell versions apart.
            "embedding_text": f"{doc.title} (version {doc.version}, {doc.status})\n{chunk.content}",
        })
    return out


def store_embeddings(db: Session, provider: str, model: str, dims: int,
                     items: list[dict[str, Any]], owner_id: str | None = None) -> int:
    validate_space(provider, model, dims)
    stored = 0
    for item in items:
        vector = item["embedding"]
        if len(vector) != dims:
            raise ValidationFailed(
                f"Embedding has {len(vector)} dimensions; expected {dims}.", code="EMBEDDING_DIMENSION_MISMATCH"
            )
        source = db.get(DocumentChunk, uuid.UUID(item["chunk_id"]))
        if source is None or source.embedding is not None:
            continue
        if owner_id and source.owner_id != owner_id:
            continue  # never write into another user's index
        exists = db.scalar(
            select(func.count()).select_from(DocumentChunk).where(
                DocumentChunk.document_id == source.document_id, DocumentChunk.chunk_index == source.chunk_index,
                _space_filter(provider, model, dims),
            )
        )
        if exists:
            continue
        db.add(DocumentChunk(
            id=uuid.uuid4(), document_id=source.document_id, owner_id=source.owner_id,
            document_version=source.document_version, chunk_index=source.chunk_index, content=source.content,
            embedding_provider=provider, embedding_model=model, embedding_dimensions=dims, embedding=vector,
        ))
        stored += 1
    db.flush()
    return stored


def index_status(db: Session, owner_id: str, provider: str, model: str, dims: int) -> dict[str, Any]:
    total = db.scalar(select(func.count()).select_from(DocumentChunk).where(
        DocumentChunk.owner_id == owner_id, DocumentChunk.embedding.is_(None)))
    embedded = db.scalar(select(func.count()).select_from(DocumentChunk).where(
        DocumentChunk.owner_id == owner_id, _space_filter(provider, model, dims)))
    other_spaces = db.execute(
        select(DocumentChunk.embedding_provider, DocumentChunk.embedding_model, DocumentChunk.embedding_dimensions,
               func.count())
        .where(DocumentChunk.owner_id == owner_id, DocumentChunk.embedding.is_not(None))
        .group_by(DocumentChunk.embedding_provider, DocumentChunk.embedding_model, DocumentChunk.embedding_dimensions)
    ).all()
    return {
        "space": {"provider": provider, "model": model, "dimensions": dims},
        "text_chunks": total or 0,
        "embedded_chunks": embedded or 0,
        "complete": (total or 0) > 0 and embedded == total,
        "all_spaces": [
            {"provider": p, "model": m, "dimensions": d, "chunks": c} for p, m, d, c in other_spaces
        ],
    }


def search(db: Session, owner_id: str, *, provider: str, model: str, dims: int, query_embedding: list[float],
           top_k: int = 5, include_superseded: bool = False) -> dict[str, Any]:
    validate_space(provider, model, dims)
    if len(query_embedding) != dims:
        raise ValidationFailed("Query embedding dimensions do not match the embedding space.",
                               code="EMBEDDING_DIMENSION_MISMATCH")
    top_k = max(1, min(top_k, 10))
    status = index_status(db, owner_id, provider, model, dims)
    if status["text_chunks"] == 0:
        return {"results": [], "index": status, "note": "You have no documents in the knowledge base."}
    if status["embedded_chunks"] == 0:
        return {"results": [], "index": status, "error_code": "INDEX_MISSING",
                "note": "Your documents are not indexed for the current embedding model yet. "
                        "Re-index them on the Knowledge Base page."}

    # The cast to vector(N) matches the partial HNSW expression index for N in INDEXED_DIMENSIONS.
    vec_type = f"vector({int(dims)})"
    sql = text(f"""
        SELECT c.id, c.chunk_index, c.content, d.id AS document_id, d.title, d.filename, d.version, d.status,
               d.effective_date, 1 - ((c.embedding::{vec_type}) <=> CAST(:q AS {vec_type})) AS score
        FROM document_chunks c
        JOIN documents d ON d.id = c.document_id AND d.owner_id = c.owner_id
        WHERE c.owner_id = :owner
          AND c.embedding_provider = :provider AND c.embedding_model = :model AND c.embedding_dimensions = :dims
          AND (:include_superseded OR d.status = 'active')
        ORDER BY (c.embedding::{vec_type}) <=> CAST(:q AS {vec_type})
        LIMIT :k
    """)
    rows = db.execute(sql, {
        "q": str(list(map(float, query_embedding))), "owner": owner_id, "provider": provider, "model": model,
        "dims": dims, "include_superseded": include_superseded, "k": top_k,
    }).mappings().all()

    hidden_superseded = 0
    if not include_superseded:
        hidden_superseded = db.scalar(
            select(func.count(func.distinct(Document.id))).where(
                Document.owner_id == owner_id, Document.status == "superseded")
        ) or 0

    results = []
    for r in rows:
        flags = find_instruction_like_text(r["content"])
        results.append({
            "citation": f"[{r['filename']} v{r['version']} §{r['chunk_index'] + 1}]",
            "document_id": str(r["document_id"]),
            "document_title": r["title"],
            "filename": r["filename"],
            "version": r["version"],
            "status": r["status"],
            "effective_date": r["effective_date"].isoformat() if r["effective_date"] else None,
            "excerpt": r["content"],
            "score": round(float(r["score"]), 4),
            "untrusted_content": True,
            "instruction_like_text": flags,
        })
    return {"results": results, "index": status, "superseded_documents_hidden": hidden_superseded}
