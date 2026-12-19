"""Authentication, session validation, user isolation and secret handling."""

from __future__ import annotations

import time

import jwt
from sqlalchemy import select

from tests.conftest import _login, stage


def test_login_success_and_me(client, user_a):
    r = client.get("/auth/me", headers=user_a)
    assert r.status_code == 200
    body = r.json()
    assert body["user"]["id"] == "user_a" and body["user"]["role"] == "admin"
    assert body["clock"]["mode"] == "demo_reference_clock"
    assert "password" not in r.text


def test_wrong_password_and_unknown_user_are_indistinguishable(client):
    a = client.post("/auth/login", json={"username": "user-a", "password": "wrong"})
    b = client.post("/auth/login", json={"username": "nobody", "password": "wrong"})
    assert a.status_code == b.status_code == 401
    assert a.json()["error"] == b.json()["error"]


def test_passwords_are_argon2id_hashed():
    from app.database.session import session_factory
    from app.models.entities import User
    db = session_factory()()
    try:
        hashes = [u.password_hash for u in db.scalars(select(User))]
    finally:
        db.close()
    assert hashes and all(h.startswith("$argon2id$") for h in hashes)


def test_missing_token_rejected(client):
    r = client.get("/contacts")
    assert r.status_code == 401 and r.json()["error"]["code"] == "UNAUTHENTICATED"


def test_forged_token_signed_with_other_secret_rejected(client, user_a):
    token = user_a["Authorization"].split()[1]
    claims = jwt.decode(token, options={"verify_signature": False})
    claims["sub"] = "user_b"  # try to become user_b
    forged = jwt.encode(claims, "attacker-secret-" + "y" * 40, algorithm="HS256")
    r = client.get("/contacts", headers={"Authorization": f"Bearer {forged}"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "INVALID_TOKEN"


def test_alg_none_token_rejected(client, user_a):
    token = user_a["Authorization"].split()[1]
    claims = jwt.decode(token, options={"verify_signature": False})
    unsigned = jwt.encode(claims, key=None, algorithm="none")
    r = client.get("/contacts", headers={"Authorization": f"Bearer {unsigned}"})
    assert r.status_code == 401


def test_token_with_swapped_subject_but_valid_signature_rejected(client, user_a):
    """Even a correctly signed token is rejected if sub does not match its session."""
    import os
    token = user_a["Authorization"].split()[1]
    claims = jwt.decode(token, options={"verify_signature": False})
    claims["sub"] = "user_b"
    resigned = jwt.encode(claims, os.environ["JWT_SECRET"], algorithm="HS256")
    r = client.get("/contacts", headers={"Authorization": f"Bearer {resigned}"})
    assert r.status_code == 401


def test_expired_token_rejected(client, user_a):
    import os
    token = user_a["Authorization"].split()[1]
    claims = jwt.decode(token, options={"verify_signature": False})
    claims["exp"] = int(time.time()) - 10
    expired = jwt.encode(claims, os.environ["JWT_SECRET"], algorithm="HS256")
    r = client.get("/contacts", headers={"Authorization": f"Bearer {expired}"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "TOKEN_EXPIRED"


def test_logout_revokes_session(client, user_a):
    assert client.post("/auth/logout", headers=user_a).status_code == 200
    r = client.get("/contacts", headers=user_a)
    assert r.status_code == 401 and r.json()["error"]["code"] == "SESSION_REVOKED"


def test_login_rate_limited(client):
    codes = [client.post("/auth/login", json={"username": "user-a", "password": "bad"}).status_code
             for _ in range(12)]
    assert 429 in codes


def test_contacts_are_isolated(client, user_a, user_b):
    a = {c["id"] for c in client.get("/contacts", headers=user_a).json()["contacts"]}
    b = {c["id"] for c in client.get("/contacts", headers=user_b).json()["contacts"]}
    assert a == {"c01", "c02", "c03", "c04"} and b == {"c05"}
    # Direct object reference attack with a known id
    r = client.get("/contacts/c05", headers=user_a)
    assert r.status_code == 404
    # Search cannot reach the other user's contact either
    assert client.get("/contacts", params={"q": "Sana"}, headers=user_a).json()["matches"] == []


def test_cross_user_access_is_audited(client, user_a):
    client.get("/contacts/c05", headers=user_a)
    events = client.get("/audit-logs", headers=user_a).json()["events"]
    assert any(e["action"] == "cross_user_access_attempt" and e["outcome"] == "denied" for e in events)


def test_meetings_isolated(client, user_a, user_b):
    assert [m["id"] for m in client.get("/meetings", headers=user_a).json()["meetings"]] == ["m01"]
    assert client.get("/meetings/m02", headers=user_a).status_code == 404
    assert client.get("/meetings/m01", headers=user_b).status_code == 404


def test_conversations_isolated(client, user_a, user_b, conversation):
    client.post(f"/conversations/{conversation}/messages", headers=user_a,
                json={"id": "msg1", "role": "user", "content_text": "secret plan"})
    assert client.get(f"/conversations/{conversation}", headers=user_b).status_code == 404
    assert client.get(f"/conversations/{conversation}/state", headers=user_b).status_code == 404
    assert client.get("/conversations", headers=user_b).json()["conversations"] == []
    # user_b cannot write into user_a's conversation
    r = client.post(f"/conversations/{conversation}/messages", headers=user_b,
                    json={"id": "msg2", "role": "user", "content_text": "x"})
    assert r.status_code == 404


def test_preferences_isolated(client, user_a, user_b):
    client.put("/preferences", headers=user_a,
               json={"key": "scheduling.internal_meeting.earliest_start", "value": "11:00"})
    assert client.get("/preferences", headers=user_b).json()["preferences"] == []
    pid = client.get("/preferences", headers=user_a).json()["preferences"][0]["id"]
    assert client.delete(f"/preferences/{pid}", headers=user_b).status_code == 404


def test_documents_isolated(client, user_a, user_b):
    a_docs = client.get("/documents", headers=user_a).json()["documents"]
    b_docs = client.get("/documents", headers=user_b).json()["documents"]
    assert "private_user_b.txt" not in {d["filename"] for d in a_docs}
    assert {d["filename"] for d in b_docs} == {"private_user_b.txt"}
    assert client.get(f"/documents/{b_docs[0]['id']}", headers=user_a).status_code == 404


def test_model_cannot_inject_user_id_into_tools(client, user_a, conversation):
    r = client.post("/tools/search_contacts", headers=user_a, json={"query": "Sana", "user_id": "user_b"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_TOOL_ARGUMENTS"
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "x", "start": "2030-04-16T15:00:00+05:00", "attendee_contact_ids": ["c01"],
               "owner_id": "user_b"})
    assert r.status_code == 422


def test_cannot_reference_other_users_contact_in_action(client, user_a, conversation):
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "x", "start": "2030-04-16T15:00:00+05:00", "attendee_contact_ids": ["c05"]})
    assert r.status_code == 404


def test_cannot_stage_into_other_users_conversation(client, user_b, conversation):
    r = stage(client, user_b, conversation, "t1", "create_task", {"title": "x"})
    assert r.status_code == 404


def test_internal_endpoints_require_service_token(client, user_a):
    r = client.post("/providers/usage", headers=user_a,
                    json={"provider": "gemini", "model": "m", "kind": "chat", "ok": True})
    assert r.status_code == 401
    r = client.post("/providers/connection-checks", json={"provider": "gemini", "status": "verified"})
    assert r.status_code == 401


def test_only_admin_can_switch_provider(client, user_a, user_b):
    assert client.put("/providers/settings", headers=user_b, json={"active_provider": "openai"}).status_code == 403
    assert client.put("/providers/settings", headers=user_a, json={"active_provider": "openai"}).status_code == 200
    assert client.get("/providers/settings", headers=user_b).json()["active_provider"] == "openai"


def test_provider_error_messages_are_redacted(client, internal, user_a):
    fake_key = "AIza" + "S" * 35
    client.post("/providers/usage", headers=internal, json={
        "provider": "gemini", "model": "m", "kind": "chat", "ok": False, "error_code": "INVALID_KEY",
        "error_message": f"API key not valid: {fake_key}"})
    body = client.get("/providers/status", headers=user_a).text
    assert fake_key not in body and "[REDACTED]" in body


def test_error_responses_have_structured_shape(client, user_a):
    r = client.get("/contacts/does-not-exist", headers=user_a)
    err = r.json()["error"]
    assert set(err) == {"code", "message", "retryable", "details"}


def test_dev_failure_injection_scoped_to_caller(client, user_a, user_b):
    assert client.post("/dev/failure-injections", headers=user_a, json={"tool": "create_task", "mode": "fail_next"}).status_code == 201
    assert len(client.get("/dev/failure-injections", headers=user_a).json()["injections"]) == 1
    # Members (user-b, and every self-registered account) cannot reach the dev controls at all.
    for method, path in (("GET", "/dev/failure-injections"), ("POST", "/dev/failure-injections"), ("DELETE", "/dev/failure-injections")):
        r = client.request(method, path, headers=user_b, json={"tool": "create_task", "mode": "fail_next"} if method == "POST" else None)
        assert r.status_code == 403


def test_dev_router_absent_in_production(monkeypatch):
    from app.core.config import Settings
    s = Settings(app_env="production", demo_mode=True, jwt_secret="z" * 40)
    assert s.dev_tools_enabled is False
    _ = _login  # helper import used elsewhere


def test_dev_eval_cleanup_only_touches_own_non_seed_rows(client, user_a, user_b):
    created = client.post("/contacts", headers=user_a, json={"name": "Eval Person", "email": "eval.person@example.com"}).json()
    cid = created.get("id") or created["contact"]["id"]
    r = client.post("/dev/eval-cleanup", headers=user_a, json={"meeting_ids": ["m01"], "contact_ids": [cid, "c01", "c05"]})
    assert r.status_code == 200
    assert r.json() == {"meetings_cancelled": 1, "contacts_removed": 1}  # c01 is seed data, c05 belongs to user-b
    names = {c["name"] for c in client.get("/contacts", headers=user_a).json()["contacts"]}
    assert "Eval Person" not in names and "Ahmed Raza" in names
    assert client.post("/dev/eval-cleanup", headers=user_b, json={}).status_code == 403  # members: no dev tools
