"""Regressions found during live smoke testing (2026-12-17)."""

from fastapi.routing import APIRoute

from app.database.session import get_db
from app.main import app


def _walk(dep):
    yield dep
    for d in dep.dependencies:
        yield from _walk(d)


def test_database_session_commits_before_the_response_is_sent():
    # FastAPI's default scope for yield-dependencies ("request") runs the code after `yield`
    # AFTER the response is sent: clients could see success before the commit (or despite a
    # failed commit) and read stale data immediately afterwards.
    offenders = []
    for route in app.routes:
        if isinstance(route, APIRoute):
            for dep in _walk(route.dependant):
                if dep.call is get_db and dep.scope != "function":
                    offenders.append(f"{route.methods} {route.path}")
    assert not offenders, offenders


def test_message_id_cannot_overwrite_a_message_in_another_conversation(client, user_a, conversation):
    other = client.post("/conversations", json={"title": "second"}, headers=user_a).json()["id"]
    body = {"id": "m-same", "role": "user", "content_text": "original"}
    assert client.post(f"/conversations/{conversation}/messages", json=body, headers=user_a).status_code == 200
    r = client.post(f"/conversations/{other}/messages", json={**body, "content_text": "overwrite"}, headers=user_a)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "MESSAGE_ID_CONFLICT"
    msgs = client.get(f"/conversations/{conversation}", headers=user_a).json()["messages"]
    assert [m["content_text"] for m in msgs] == ["original"]


def test_step_preview_shows_resolved_attendees_and_times(client, user_a, conversation):
    from tests.conftest import TOMORROW_15  # noqa: PLC0415

    r = client.post("/action-plans/stage", headers=user_a, json={
        "conversation_id": conversation, "turn_id": "t1", "tool": "create_meeting",
        "args": {"title": "Preview", "start": TOMORROW_15, "attendee_contact_ids": ["c02"]}})
    assert r.status_code == 200, r.text
    plan = client.post("/action-plans/finalize", headers=user_a,
                       json={"conversation_id": conversation, "turn_id": "t1"}).json()["plan"]
    preview = plan["steps"][0]["preview"]
    assert preview["attendees"] == ["Ahmed Khan"]
    assert preview["meeting_type"] == "external"
    assert preview["duration_minutes"] == 30  # active policy v2, not superseded v1 (60)
