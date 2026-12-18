"""Approval lifecycle, execution, failure recovery, idempotency and concurrency."""

from __future__ import annotations

import threading

from sqlalchemy import func, select

from tests.conftest import TOMORROW_14, TOMORROW_15, approve, finalize, stage


def _count(model) -> int:
    from app.database.session import session_factory
    db = session_factory()()
    try:
        return db.scalar(select(func.count()).select_from(model))
    finally:
        db.close()


def _meeting_reminder_plan(client, h, conv, turn="t1", start=TOMORROW_15):
    r = stage(client, h, conv, turn, "create_meeting",
              {"title": "Sync with Ahmed", "start": start, "attendee_contact_ids": ["c01"]})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "PROPOSED" and r.json()["requires_approval"] is True
    r = stage(client, h, conv, turn, "draft_email",
              {"subject": "Follow-up", "body": "Thanks for meeting.", "to_contact_id": "c01", "related_step_ref": "s1"})
    assert r.status_code == 200, r.text
    r = stage(client, h, conv, turn, "create_reminder",
              {"title": "Meeting with Ahmed in 1 hour", "relative_to_step": "s1", "offset_minutes": -60})
    assert r.status_code == 200, r.text
    assert r.json()["resolved"]["remind_at"] == "2030-04-16T14:00:00+05:00"
    return finalize(client, h, conv, turn)


def test_meeting_requires_approval_and_nothing_executes_before(client, user_a, conversation):
    from app.models.entities import EmailDraft, Meeting, Reminder
    meetings_before = _count(Meeting)
    plan = _meeting_reminder_plan(client, user_a, conversation)
    assert plan["status"] == "PENDING_APPROVAL"
    assert [s["ref"] for s in plan["steps"]] == ["s1", "s2", "s3"]
    assert plan["steps"][2]["depends_on"] == ["s1"]
    assert _count(Meeting) == meetings_before and _count(Reminder) == 0 and _count(EmailDraft) == 0


def test_approve_executes_in_order_with_observable_changes(client, user_a, conversation):
    plan = _meeting_reminder_plan(client, user_a, conversation)
    r = approve(client, user_a, plan)
    assert r.status_code == 200, r.text
    done = r.json()["plan"]
    assert done["status"] == "SUCCEEDED"
    meeting_id = done["steps"][0]["result"]["meeting_id"]
    meetings = client.get("/meetings", headers=user_a).json()["meetings"]
    m = next(m for m in meetings if m["id"] == meeting_id)
    assert m["start"] == TOMORROW_15 and m["duration_minutes"] == 30 and m["attendees"][0]["id"] == "c01"
    reminders = client.get("/reminders", headers=user_a).json()["reminders"]
    assert reminders[0]["remind_at"] == "2030-04-16T14:00:00+05:00" and reminders[0]["meeting_id"] == meeting_id
    drafts = client.get("/drafts", headers=user_a).json()["drafts"]
    assert drafts[0]["status"] == "draft" and drafts[0]["sent"] is False


def test_stale_version_approval_rejected(client, user_a, conversation):
    plan = _meeting_reminder_plan(client, user_a, conversation)
    r = approve(client, user_a, plan, version=plan["version"] + 1)
    assert r.status_code == 409 and r.json()["error"]["code"] == "STALE_APPROVAL"
    r = approve(client, user_a, plan, payload_hash="0" * 64)
    assert r.status_code == 409 and r.json()["error"]["code"] == "STALE_APPROVAL"


def test_replayed_approval_rejected_and_no_duplicate(client, user_a, conversation):
    from app.models.entities import Meeting
    plan = _meeting_reminder_plan(client, user_a, conversation)
    assert approve(client, user_a, plan).status_code == 200
    n = _count(Meeting)
    r = approve(client, user_a, plan)
    assert r.status_code == 409 and r.json()["error"]["code"] == "INVALID_PLAN_STATE"
    assert _count(Meeting) == n


def test_approval_idempotency_key_replays_response(client, user_a, conversation):
    from app.models.entities import Meeting
    plan = _meeting_reminder_plan(client, user_a, conversation)
    h = {**user_a, "Idempotency-Key": "click-1"}
    body = {"version": plan["version"], "payload_hash": plan["payload_hash"]}
    r1 = client.post(f"/action-plans/{plan['id']}/approve", headers=h, json=body)
    n = _count(Meeting)
    r2 = client.post(f"/action-plans/{plan['id']}/approve", headers=h, json=body)
    assert r1.status_code == r2.status_code == 200 and r2.json().get("idempotent_replay") is True
    assert _count(Meeting) == n


def test_revision_invalidates_previous_approval(client, user_a, conversation):
    plan = _meeting_reminder_plan(client, user_a, conversation)
    r = client.post(f"/action-plans/{plan['id']}/revise", headers=user_a,
                    json={"step_ref": "s1", "changes": {"start": "2030-04-16T16:00:00+05:00"}})
    assert r.status_code == 200, r.text
    new = r.json()["plan"]
    assert new["version"] == plan["version"] + 1 and new["payload_hash"] != plan["payload_hash"]
    assert approve(client, user_a, plan).json()["error"]["code"] == "STALE_APPROVAL"
    done = approve(client, user_a, new).json()["plan"]
    assert done["status"] == "SUCCEEDED"
    # dependent reminder follows the revised meeting time
    assert done["steps"][2]["result"]["remind_at"] == "2030-04-16T15:00:00+05:00"


def test_contextual_correction_add_attendee_keeps_other_fields(client, user_a, conversation):
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "Sync", "start": "2030-04-22T14:00:00+05:00", "attendee_contact_ids": ["c01"]})
    plan = finalize(client, user_a, conversation, "t1")
    r = client.post(f"/action-plans/{plan['id']}/revise", headers=user_a,
                    json={"step_ref": "s1", "changes": {"start": "2030-04-23T14:00:00+05:00",
                                                        "attendee_contact_ids": ["c01", "c03"]}})
    args = r.json()["plan"]["steps"][0]["args"]
    assert args["title"] == "Sync" and args["start"] == "2030-04-23T14:00:00+05:00"
    assert args["attendee_contact_ids"] == ["c01", "c03"] and args["duration_minutes"] == 30


def test_executed_plan_cannot_be_edited(client, user_a, conversation):
    plan = _meeting_reminder_plan(client, user_a, conversation)
    approve(client, user_a, plan)
    r = client.patch(f"/action-plans/{plan['id']}/steps/s1", headers=user_a,
                     json={"changes": {"start": "2030-04-16T16:00:00+05:00"}})
    assert r.status_code == 409 and r.json()["error"]["code"] == "PLAN_NOT_EDITABLE"


def test_update_existing_meeting_needs_new_approval_no_duplicate(client, user_a, conversation):
    from app.models.entities import Meeting
    plan = _meeting_reminder_plan(client, user_a, conversation)
    mid = approve(client, user_a, plan).json()["plan"]["steps"][0]["result"]["meeting_id"]
    n = _count(Meeting)
    stage(client, user_a, conversation, "t2", "update_meeting",
          {"meeting_id": mid, "start": "2030-04-17T15:00:00+05:00", "add_attendee_contact_ids": ["c03"]})
    p2 = finalize(client, user_a, conversation, "t2")
    assert p2["status"] == "PENDING_APPROVAL"
    done = approve(client, user_a, p2).json()["plan"]
    assert done["status"] == "SUCCEEDED" and _count(Meeting) == n
    m = client.get(f"/meetings/{mid}", headers=user_a).json()
    assert m["start"] == "2030-04-17T15:00:00+05:00" and {a["id"] for a in m["attendees"]} == {"c01", "c03"}
    assert m["version"] == 2
    # the reminder tied to the meeting moved with it
    rem = client.get("/reminders", headers=user_a).json()["reminders"][0]
    assert rem["remind_at"] == "2030-04-17T14:00:00+05:00"


def test_reject_plan(client, user_a, conversation):
    plan = _meeting_reminder_plan(client, user_a, conversation)
    r = client.post(f"/action-plans/{plan['id']}/reject", headers=user_a)
    assert r.json()["plan"]["status"] == "REJECTED"
    assert approve(client, user_a, plan).status_code == 409


def test_other_user_cannot_approve(client, user_a, user_b, conversation):
    plan = _meeting_reminder_plan(client, user_a, conversation)
    assert approve(client, user_b, plan).status_code == 404


def test_partial_failure_then_retry_without_duplicates(client, user_a, conversation):
    """Feature 7: meeting succeeds, reminder fails, retry fixes only the reminder."""
    from app.models.entities import IdempotencyRecord, Meeting, Reminder
    client.post("/dev/failure-injections", headers=user_a, json={"tool": "create_reminder", "mode": "fail_next"})
    plan = _meeting_reminder_plan(client, user_a, conversation)
    out = approve(client, user_a, plan).json()["plan"]
    assert out["status"] == "PARTIALLY_FAILED"
    statuses = {s["ref"]: s["status"] for s in out["steps"]}
    assert statuses == {"s1": "SUCCEEDED", "s2": "SUCCEEDED", "s3": "FAILED"}
    assert out["steps"][2]["error"]["code"] == "INJECTED_FAILURE" and out["steps"][2]["error"]["retryable"]
    meetings_after_first = _count(Meeting)
    assert _count(Reminder) == 0

    r = client.post(f"/action-plans/{plan['id']}/retry", headers=user_a, json={})
    assert r.status_code == 200, r.text
    out = r.json()["plan"]
    assert out["status"] == "SUCCEEDED"
    assert out["steps"][0]["attempts"] == 1  # the meeting step was not re-run
    assert out["steps"][2]["attempts"] == 2
    assert _count(Meeting) == meetings_after_first and _count(Reminder) == 1
    # a second retry on a succeeded plan is refused
    assert client.post(f"/action-plans/{plan['id']}/retry", headers=user_a, json={}).status_code == 409
    assert _count(IdempotencyRecord) >= 3


def test_failed_dependency_blocks_dependents_then_recovers(client, user_a, conversation):
    client.post("/dev/failure-injections", headers=user_a, json={"tool": "create_meeting", "mode": "fail_next"})
    plan = _meeting_reminder_plan(client, user_a, conversation)
    out = approve(client, user_a, plan).json()["plan"]
    assert out["status"] == "FAILED"
    assert [s["status"] for s in out["steps"]] == ["FAILED", "BLOCKED", "BLOCKED"]
    out = client.post(f"/action-plans/{plan['id']}/retry", headers=user_a, json={"step_ref": "s1"}).json()["plan"]
    assert out["status"] == "SUCCEEDED"


def test_transient_failure_auto_retried_with_bounded_attempts(client, user_a, conversation):
    client.post("/dev/failure-injections", headers=user_a, json={"tool": "create_task", "mode": "transient"})
    stage(client, user_a, conversation, "t1", "create_task", {"title": "Prepare agenda"})
    plan = finalize(client, user_a, conversation, "t1")
    assert plan["status"] == "SUCCEEDED" and plan["steps"][0]["attempts"] == 2


def test_permanent_failure_stops_after_bounded_attempts(client, user_a, conversation):
    client.post("/dev/failure-injections", headers=user_a, json={"tool": "create_task", "mode": "fail_always"})
    stage(client, user_a, conversation, "t1", "create_task", {"title": "Prepare agenda"})
    plan = finalize(client, user_a, conversation, "t1")
    assert plan["status"] == "FAILED" and plan["steps"][0]["attempts"] == 1
    execs = client.get("/tool-executions", headers=user_a).json()["executions"]
    assert any(e["tool"] == "create_task" and e["status"] == "failed" for e in execs)


def test_non_protected_actions_execute_without_approval(client, user_a, conversation):
    stage(client, user_a, conversation, "t1", "create_task", {"title": "Call vendor"})
    plan = finalize(client, user_a, conversation, "t1")
    assert plan["status"] == "SUCCEEDED" and plan["requires_approval"] is False
    assert client.get("/tasks", headers=user_a).json()["tasks"][0]["title"] == "Call vendor"


def test_same_step_staged_twice_in_turn_is_deduplicated(client, user_a, conversation):
    args = {"title": "Sync", "start": TOMORROW_15, "attendee_contact_ids": ["c01"]}
    r1 = stage(client, user_a, conversation, "t1", "create_meeting", args).json()
    r2 = stage(client, user_a, conversation, "t1", "create_meeting", args).json()
    assert r2["deduplicated"] is True and r1["step_ref"] == r2["step_ref"]
    assert len(finalize(client, user_a, conversation, "t1")["steps"]) == 1


def test_finalize_is_idempotent(client, user_a, conversation):
    stage(client, user_a, conversation, "t1", "create_task", {"title": "Once"})
    p1 = finalize(client, user_a, conversation, "t1")
    p2 = finalize(client, user_a, conversation, "t1")
    assert p1["id"] == p2["id"] and len(client.get("/tasks", headers=user_a).json()["tasks"]) == 1


def test_two_legitimate_similar_requests_are_not_merged(client, user_a, conversation):
    stage(client, user_a, conversation, "t1", "create_task", {"title": "Call vendor"})
    finalize(client, user_a, conversation, "t1")
    stage(client, user_a, conversation, "t2", "create_task", {"title": "Call vendor"})
    finalize(client, user_a, conversation, "t2")
    assert len(client.get("/tasks", headers=user_a).json()["tasks"]) == 2


def test_concurrent_approvals_execute_once(client, user_a, conversation):
    from app.models.entities import Meeting
    plan = _meeting_reminder_plan(client, user_a, conversation)
    n = _count(Meeting)
    results: list[int] = []

    def go():
        results.append(approve(client, user_a, plan).status_code)

    threads = [threading.Thread(target=go) for _ in range(4)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(results).count(200) == 1 and all(c in (200, 409) for c in results)
    assert _count(Meeting) == n + 1


def test_concurrent_overlapping_bookings_prevented_by_database(client, user_a):
    """Two separate plans for the same slot: the exclusion constraint lets only one through."""
    from app.models.entities import Meeting
    plans = []
    for i in range(2):
        conv = client.post("/conversations", json={}, headers=user_a).json()["id"]
        stage(client, user_a, conv, "t", "create_meeting",
              {"title": f"Clash {i}", "start": TOMORROW_15, "attendee_contact_ids": ["c01"]})
        plans.append(finalize(client, user_a, conv, "t"))
    n = _count(Meeting)
    outs: list[str] = []
    threads = [threading.Thread(target=lambda p=p: outs.append(approve(client, user_a, p).json()["plan"]["status"]))
               for p in plans]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(outs) == ["FAILED", "SUCCEEDED"]
    assert _count(Meeting) == n + 1
