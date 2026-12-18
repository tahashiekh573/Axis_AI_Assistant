"""Documents and knowledge retrieval.

The query embedding is produced by the Next.js server with the configured
embedding provider; this API only ever compares it with vectors from the same
(provider, model, dimensions) space and the caller's own documents.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, Query, UploadFile
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.deps import current_user, internal_service
from app.auth.security import AuthContext
from app.core.errors import ValidationFailed
from app.database.session import get_db
from app.models.entities import Document, DocumentChunk
from app.repositories.owned import get_owned
from app.retrieval import knowledge as kb
from app.retrieval.documents import MAX_DOCUMENT_BYTES, document_dict, ingest_document
from app.security.audit import audit

router = APIRouter(tags=["knowledge"])

ALLOWED_DOC_TYPES = {"text/plain", "text/markdown", "application/octet-stream"}


class Space(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str = Field(max_length=20)
    model: str = Field(max_length=100)
    dimensions: int = Field(ge=1, le=kb.MAX_DIMENSIONS)


class SearchRequest(Space):
    query_embedding: list[float]
    query_text: str | None = Field(default=None, max_length=1000)
    top_k: int = Field(default=5, ge=1, le=10)
    include_superseded: bool = False


class EmbeddingItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chunk_id: str
    embedding: list[float]


class StoreEmbeddings(Space):
    items: list[EmbeddingItem] = Field(max_length=500)


@router.get("/documents", summary="Your documents")
def list_documents(user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    counts = dict(db.execute(select(DocumentChunk.document_id, func.count()).where(
        DocumentChunk.owner_id == user.user_id, DocumentChunk.embedding.is_(None)).group_by(
        DocumentChunk.document_id)).all())
    rows = db.scalars(select(Document).where(Document.owner_id == user.user_id)
                      .order_by(Document.title, Document.version.desc())).all()
    return {"documents": [document_dict(d, counts.get(d.id, 0)) for d in rows]}


@router.get("/documents/{document_id}")
def get_document(document_id: str, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    d = get_owned(db, Document, document_id, user.user_id, "document")
    return {**document_dict(d), "content": d.content}


@router.post("/documents", status_code=201, summary="Upload a .txt/.md document (owned by you)")
async def upload_document(file: UploadFile = File(...), user: AuthContext = Depends(current_user),
                          db: Session = Depends(get_db, scope="function")):
    name = file.filename or "document.txt"
    if not name.lower().endswith((".txt", ".md")) or (file.content_type or "") not in ALLOWED_DOC_TYPES:
        raise ValidationFailed("Only .txt and .md text documents are accepted.", code="UNSUPPORTED_MEDIA_TYPE")
    data = await file.read(MAX_DOCUMENT_BYTES + 1)
    if len(data) > MAX_DOCUMENT_BYTES:
        raise ValidationFailed("Document is larger than the 200 KB limit.", code="DOCUMENT_TOO_LARGE")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValidationFailed("Document must be UTF-8 text.", code="INVALID_ENCODING") from exc
    if "\x00" in text:
        raise ValidationFailed("Binary content is not allowed.", code="INVALID_ENCODING")
    result = ingest_document(db, user.user_id, name, text)
    audit(db, owner_id=user.user_id, action="document_uploaded", resource_type="document",
          resource_id=result["document"]["id"], details={"status": result["status"]})
    return result


@router.get("/knowledge/index-status", summary="How many of your chunks are embedded in a space")
def index_status(provider: str, model: str, dimensions: int = Query(ge=1, le=kb.MAX_DIMENSIONS),
                 user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return kb.index_status(db, user.user_id, provider, model, dimensions)


@router.get("/knowledge/pending-chunks", summary="Your chunks still missing an embedding in a space")
def pending(provider: str, model: str, dimensions: int = Query(ge=1, le=kb.MAX_DIMENSIONS),
            user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return {"chunks": kb.pending_chunks(db, provider, model, dimensions, owner_id=user.user_id)}


@router.post("/knowledge/embeddings", summary="Store embeddings for your own chunks")
def store(body: StoreEmbeddings, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    n = kb.store_embeddings(db, body.provider, body.model, body.dimensions,
                            [i.model_dump() for i in body.items], owner_id=user.user_id)
    return {"stored": n}


@router.post("/knowledge/search", summary="Vector search over your own documents")
def search(body: SearchRequest, user: AuthContext = Depends(current_user), db: Session = Depends(get_db, scope="function")):
    return kb.search(db, user.user_id, provider=body.provider, model=body.model, dims=body.dimensions,
                     query_embedding=body.query_embedding, top_k=body.top_k,
                     include_superseded=body.include_superseded)


# ---- internal (Next.js server / seed CLI only) ----

@router.get("/internal/knowledge/pending-chunks", dependencies=[Depends(internal_service)], include_in_schema=False)
def internal_pending(provider: str, model: str, dimensions: int = Query(ge=1, le=kb.MAX_DIMENSIONS),
                     db: Session = Depends(get_db, scope="function")):
    return {"chunks": kb.pending_chunks(db, provider, model, dimensions)}


@router.post("/internal/knowledge/embeddings", dependencies=[Depends(internal_service)], include_in_schema=False)
def internal_store(body: StoreEmbeddings, db: Session = Depends(get_db, scope="function")):
    return {"stored": kb.store_embeddings(db, body.provider, body.model, body.dimensions,
                                          [i.model_dump() for i in body.items])}
