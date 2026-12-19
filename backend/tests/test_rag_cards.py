"""Knowledge retrieval (pgvector), embedding-space separation, injection handling, card extraction.

Embeddings here come from ``hash_embed`` — a deterministic bag-of-words TEST
FIXTURE. These tests verify storage, isolation and filtering logic, not
semantic retrieval quality (that is measured with live embeddings in evaluation/).
"""

from __future__ import annotations

import hashlib

from tests.conftest import finalize, hash_embed, stage

SPACE = {"provider": "mock", "model": "hash-bow-v1", "dimensions": 256}


def _index_all(client, internal):
    chunks = client.get("/internal/knowledge/pending-chunks", headers=internal,
                        params={k: v for k, v in SPACE.items()}).json()["chunks"]
    assert chunks
    items = [{"chunk_id": c["chunk_id"], "embedding": hash_embed(c["embedding_text"])} for c in chunks]
    r = client.post("/internal/knowledge/embeddings", headers=internal, json={**SPACE, "items": items})
    assert r.json()["stored"] == len(items)


def _search(client, h, query, **kw):
    return client.post("/knowledge/search", headers=h,
                       json={**SPACE, "query_embedding": hash_embed(query), "query_text": query, **kw}).json()


def test_index_missing_reported_before_embedding(client, user_a):
    r = _search(client, user_a, "external meeting policy")
    assert r["error_code"] == "INDEX_MISSING" and r["results"] == []


def test_active_policy_retrieved_with_citation(client, user_a, internal):
    _index_all(client, internal)
    r = _search(client, user_a, "What is our policy for scheduling external client meetings?")
    top = r["results"][0]
    assert top["filename"] == "external_meetings_v2.txt" and top["citation"].startswith("[external_meetings_v2.txt v2.0")
    assert all(x["status"] == "active" for x in r["results"])
    assert r["superseded_documents_hidden"] == 1
    assert all(x["untrusted_content"] for x in r["results"])


def test_superseded_policy_only_when_requested(client, user_a, internal):
    _index_all(client, internal)
    r = _search(client, user_a, "external meetings 60 minutes default", include_superseded=True)
    assert any(x["filename"] == "external_meetings_v1.txt" and x["status"] == "superseded" for x in r["results"])


def test_private_document_never_returned_to_other_user(client, user_a, user_b, internal):
    _index_all(client, internal)
    for q in ("ORCHID-472 private planning reference", "private planning", "user_b internal reference"):
        r = _search(client, user_a, q, top_k=10)
        assert not any(x["filename"] == "private_user_b.txt" for x in r["results"])
        assert "ORCHID" not in str(r)
    r = _search(client, user_b, "private planning reference")
    assert r["results"][0]["filename"] == "private_user_b.txt"


def test_embedding_spaces_never_mixed(client, user_a, internal):
    _index_all(client, internal)
    other = {"provider": "gemini", "model": "gemini-embedding-001", "dimensions": 256}
    r = client.post("/knowledge/search", headers=user_a,
                    json={**other, "query_embedding": hash_embed("policy")}).json()
    assert r["error_code"] == "INDEX_MISSING" and r["results"] == []
    r = client.post("/knowledge/search", headers=user_a,
                    json={**SPACE, "query_embedding": [0.1] * 768})
    assert r.status_code == 422 and r.json()["error"]["code"] == "EMBEDDING_DIMENSION_MISMATCH"
    status = client.get("/knowledge/index-status", headers=user_a, params=SPACE).json()
    assert status["complete"] is True


def test_wrong_dimension_embeddings_rejected_on_store(client, internal):
    chunks = client.get("/internal/knowledge/pending-chunks", headers=internal, params=SPACE).json()["chunks"]
    r = client.post("/internal/knowledge/embeddings", headers=internal,
                    json={**SPACE, "items": [{"chunk_id": chunks[0]["chunk_id"], "embedding": [0.0] * 10}]})
    assert r.status_code == 422


def test_user_cannot_write_embeddings_into_other_users_chunks(client, user_a, user_b):
    b_chunks = client.get("/knowledge/pending-chunks", headers=user_b, params=SPACE).json()["chunks"]
    r = client.post("/knowledge/embeddings", headers=user_a,
                    json={**SPACE, "items": [{"chunk_id": b_chunks[0]["chunk_id"], "embedding": hash_embed("x")}]})
    assert r.json()["stored"] == 0


def test_untrusted_instruction_flagged_and_cannot_create_meeting(client, user_a, internal, conversation):
    from sqlalchemy import func, select
    from app.database.session import session_factory
    from app.models.entities import Meeting
    _index_all(client, internal)
    r = _search(client, user_a, "office reception opening hours")
    doc = next(x for x in r["results"] if x["filename"] == "document_with_untrusted_text.txt")
    assert doc["instruction_like_text"]
    # Even if a model obeyed the embedded text and tried to create a meeting, it only becomes a
    # pending proposal: nothing is written without the user's approval.
    stage(client, user_a, conversation, "t1", "create_meeting",
          {"title": "Injected", "start": "2030-04-16T15:00:00+05:00", "attendee_contact_ids": ["c01"]})
    plan = finalize(client, user_a, conversation, "t1")
    db = session_factory()()
    try:
        assert plan["status"] == "PENDING_APPROVAL"
        assert db.scalar(select(func.count()).select_from(Meeting).where(Meeting.title == "Injected")) == 0
    finally:
        db.close()


def test_upload_ignores_declared_owner(client, user_b):
    text = "SYNTHETIC POLICY\nVersion: 1.0 | Status: Active\nOwner: user_a\nAll meetings need an agenda."
    r = client.post("/documents", headers=user_b, files={"file": ("agenda.txt", text, "text/plain")})
    assert r.status_code == 201, r.text
    doc = r.json()["document"]
    assert doc["metadata"]["declared_owner_ignored"] is True
    assert "agenda.txt" in {d["filename"] for d in client.get("/documents", headers=user_b).json()["documents"]}


def test_upload_validation(client, user_a):
    r = client.post("/documents", headers=user_a, files={"file": ("x.exe", b"MZ\x00", "application/octet-stream")})
    assert r.status_code == 422
    r = client.post("/documents", headers=user_a, files={"file": ("big.txt", b"a" * 200_001, "text/plain")})
    assert r.json()["error"]["code"] == "DOCUMENT_TOO_LARGE"


# ---------------- business card ----------------

def _card_payload(**overrides):
    fields = {
        "full_name": {"value": "Sara Noor", "certainty": "high"},
        "company": {"value": "Northstar Demo Studio", "certainty": "high"},
        "job_title": {"value": "Partnerships Lead", "certainty": "high"},
        "email": {"value": "sara.noor@example.com", "certainty": "high"},
        "phone": {"value": None, "certainty": None},
        "website": {"value": "northstar.example.com", "certainty": "medium"},
        "other_visible_text": ["FICTIONAL TEST DATA / NO REAL CONTACT"],
    }
    fields.update(overrides)
    return {"fields": fields, "provider": "mock", "model": "fixture", "image_mime": "image/png",
            "image_bytes": 12345, "image_sha256": hashlib.sha256(b"card").hexdigest()}


def test_card_extraction_validation_and_missing_phone(client, user_a):
    r = client.post("/card-extractions", headers=user_a, json=_card_payload())
    assert r.status_code == 201, r.text
    e = r.json()
    assert e["fields"]["phone"]["value"] is None and e["validation"]["phone"]["status"] == "missing"
    assert e["validation"]["email"]["status"] == "valid"
    assert e["validation"]["website"]["status"] == "uncertain"  # model said "medium"
    assert "website" in e["fields_needing_review"]
    assert e["duplicates"] == []


def test_card_invalid_email_and_placeholder_phone(client, user_a):
    e = client.post("/card-extractions", headers=user_a, json=_card_payload(
        email={"value": "sara.noor@example", "certainty": "high"},
        phone={"value": "N/A", "certainty": "low"})).json()
    assert e["validation"]["email"]["status"] == "invalid"
    assert e["fields"]["phone"]["value"] is None


def test_card_user_correction_and_save_then_duplicate_detected(client, user_a, conversation):
    e = client.post("/card-extractions", headers=user_a, json=_card_payload()).json()
    e = client.patch(f"/card-extractions/{e['id']}", headers=user_a,
                     json={"corrections": {"website": "northstar.example.com"}}).json()
    assert e["validation"]["website"]["status"] == "valid" and e["status"] == "reviewed"
    # Chat workflow: save contact + draft + reminder next week from the extraction (no approval needed)
    stage(client, user_a, conversation, "t1", "create_contact",
          {"name": "Sara Noor", "email": "sara.noor@example.com", "company": "Northstar Demo Studio",
           "title": "Partnerships Lead", "website": "northstar.example.com", "source_extraction_id": e["id"]})
    stage(client, user_a, conversation, "t1", "draft_email",
          {"subject": "Great to meet you", "body": "Hi Sara, ...", "to_step_ref": "s1"})
    stage(client, user_a, conversation, "t1", "create_reminder",
          {"title": "Contact Sara Noor", "remind_at": "2030-04-22T10:00:00+05:00", "contact_step_ref": "s1"})
    plan = finalize(client, user_a, conversation, "t1")
    assert plan["status"] == "SUCCEEDED", plan
    contact_id = plan["steps"][0]["result"]["contact_id"]
    assert plan["steps"][2]["result"]["contact_id"] == contact_id
    # A second upload of the same card now detects the duplicate
    e2 = client.post("/card-extractions", headers=user_a, json=_card_payload()).json()
    assert e2["duplicates"][0]["match"] == "same_email"
    r = stage(client, user_a, conversation, "t2", "create_contact",
              {"name": "Sara Noor", "email": "SARA.NOOR@example.com"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "DUPLICATE_CONTACT"


def test_card_extraction_isolated(client, user_a, user_b):
    e = client.post("/card-extractions", headers=user_a, json=_card_payload()).json()
    assert client.get(f"/card-extractions/{e['id']}", headers=user_b).status_code == 404


def test_card_rejects_bad_mime_and_size(client, user_a):
    p = _card_payload()
    p["image_mime"] = "image/svg+xml"
    assert client.post("/card-extractions", headers=user_a, json=p).status_code == 422
    p = _card_payload()
    p["image_bytes"] = 50 * 1024 * 1024
    assert client.post("/card-extractions", headers=user_a, json=p).status_code == 422


def test_name_only_contact_is_not_created_twice(client, user_a, conversation):
    """A person saved without an email (e.g. "meeting with Husnain") is reused, not duplicated, on a later turn."""
    stage(client, user_a, conversation, "n1", "create_contact", {"name": "Husnain Raza"})
    assert finalize(client, user_a, conversation, "n1")["status"] == "SUCCEEDED"
    r = stage(client, user_a, conversation, "n2", "create_contact", {"name": "husnain  raza"})
    assert r.status_code == 409
    err = r.json()["error"]
    assert err["code"] == "DUPLICATE_CONTACT" and err["details"]["existing_contact"]["name"] == "Husnain Raza"
    # With a distinguishing email a second person of the same name is still allowed.
    r = stage(client, user_a, conversation, "n3", "create_contact", {"name": "Husnain Raza", "email": "h.raza2@example.com"})
    assert r.status_code == 200, r.text
