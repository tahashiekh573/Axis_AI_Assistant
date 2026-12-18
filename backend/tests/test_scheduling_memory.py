"""Calendar availability, preferences (memory) and policy-rule enforcement."""

from __future__ import annotations

from tests.conftest import TOMORROW_14, finalize, stage


def test_contact_search_detects_ambiguous_ahmed(client, user_a):
    r = client.post("/tools/search_contacts", headers=user_a, json={"query": "Ahmed"}).json()
    assert r["ambiguous"] is True and {m["id"] for m in r["matches"]} == {"c01", "c02"}
    r = client.post("/tools/search_contacts", headers=user_a, json={"query": "Ahmed Khan"}).json()
    assert r["ambiguous"] is False and [m["id"] for m in r["matches"]] == ["c02"]
    r = client.post("/tools/search_contacts", headers=user_a, json={"query": "the development team"}).json()
    assert [m["id"] for m in r["matches"]] == ["c04"]
    r = client.post("/tools/search_contacts", headers=user_a, json={"query": "Zainab"}).json()
    assert r["matches"] == []


def test_availability_uses_stored_meetings(client, user_a):
    r = client.post("/tools/check_calendar_availability", headers=user_a,
                    json={"date": "2030-04-16", "attendee_contact_ids": ["c01"]}).json()
    assert r["busy"][0]["title"] == "Engineering sync"
    starts = [s["start"] for s in r["free_slots"]]
    assert "2030-04-16T14:00:00+05:00" not in starts and "2030-04-16T09:00:00+05:00" in starts


def test_calendar_conflict_rejected_at_staging(client, user_a, conversation):
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "x", "start": TOMORROW_14, "attendee_contact_ids": ["c01"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "CALENDAR_CONFLICT"
    assert r.json()["error"]["details"]["suggested_free_slots"]


def test_past_meeting_rejected(client, user_a, conversation):
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "x", "start": "2030-04-15T08:00:00+05:00", "attendee_contact_ids": ["c01"]})
    assert r.json()["error"]["code"] == "START_IN_PAST"


def test_internal_preferences_enforced_and_default_duration(client, user_a, conversation):
    """Session 1 sets preferences; session 2 (new login) schedules with the dev team."""
    from tests.conftest import _login
    client.post("/tools/save_preference", headers=user_a,
                json={"key": "scheduling.internal_meeting.earliest_start", "value": "11:00",
                      "source_message": "Never schedule my internal meetings before 11 AM"})
    client.post("/tools/save_preference", headers=user_a,
                json={"key": "scheduling.internal_meeting.default_duration_minutes", "value": 30})
    session2 = _login(client, "user-a", "amina-test-pass")
    avail = client.post("/tools/check_calendar_availability", headers=session2,
                        json={"date": "2030-04-16", "attendee_contact_ids": ["c04"]}).json()
    assert avail["free_slots"][0]["start"] == "2030-04-16T11:00:00+05:00"
    assert avail["duration_minutes"] == 30 and avail["duration_source"] == "your saved preference"
    r = stage(client, session2, conversation, "t1", "create_meeting",
              {"title": "Dev team", "start": "2030-04-16T10:00:00+05:00", "attendee_contact_ids": ["c04"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "PREFERENCE_VIOLATION"
    r = stage(client, session2, conversation, "t1", "create_meeting",
              {"title": "Dev team", "start": "2030-04-16T11:00:00+05:00", "attendee_contact_ids": ["c04"]})
    assert r.status_code == 200 and r.json()["resolved"]["duration_minutes"] == 30


def test_explicit_one_off_override_of_preference(client, user_a, conversation):
    client.post("/tools/save_preference", headers=user_a,
                json={"key": "scheduling.internal_meeting.earliest_start", "value": "11:00"})
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "Early", "start": "2030-04-16T10:00:00+05:00", "attendee_contact_ids": ["c04"],
               "override_preference": True})
    assert r.status_code == 200
    # the override did not change the stored preference
    prefs = client.get("/preferences", headers=user_a).json()["preferences"]
    assert prefs[0]["value"] == "11:00"


def test_preference_update_conflict_and_history(client, user_a):
    r1 = client.post("/tools/save_preference", headers=user_a,
                     json={"key": "scheduling.internal_meeting.earliest_start", "value": "11:00"}).json()
    assert r1["status"] == "created"
    r2 = client.post("/tools/save_preference", headers=user_a,
                     json={"key": "scheduling.internal_meeting.earliest_start", "value": "10:30"}).json()
    assert r2["status"] == "updated" and r2["previous_value"] == "11:00"
    r3 = client.post("/tools/save_preference", headers=user_a,
                     json={"key": "scheduling.internal_meeting.earliest_start", "value": "10:30"}).json()
    assert r3["status"] == "unchanged"
    active = client.get("/preferences", headers=user_a).json()["preferences"]
    assert len(active) == 1 and active[0]["value"] == "10:30"
    history = client.get("/preferences", params={"include_history": True}, headers=user_a).json()["preferences"]
    assert len(history) == 2 and any(not p["active"] and p["superseded_by"] for p in history)


def test_contradictory_preferences_rejected(client, user_a):
    client.post("/tools/save_preference", headers=user_a,
                json={"key": "scheduling.internal_meeting.earliest_start", "value": "11:00"})
    r = client.post("/tools/save_preference", headers=user_a,
                    json={"key": "scheduling.internal_meeting.latest_end", "value": "10:00"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "PREFERENCE_CONFLICT"


def test_preference_delete_and_invalid_values(client, user_a):
    client.post("/tools/save_preference", headers=user_a,
                json={"key": "scheduling.internal_meeting.default_duration_minutes", "value": 30})
    r = client.post("/tools/delete_preference", headers=user_a,
                    json={"key": "scheduling.internal_meeting.default_duration_minutes"})
    assert r.json()["status"] == "deleted"
    assert client.get("/preferences", headers=user_a).json()["preferences"] == []
    r = client.post("/tools/save_preference", headers=user_a,
                    json={"key": "scheduling.internal_meeting.earliest_start", "value": "25:99"})
    assert r.json()["error"]["code"] == "INVALID_PREFERENCE_VALUE"
    r = client.post("/tools/save_preference", headers=user_a, json={"key": "ignore.all", "value": "x"})
    assert r.json()["error"]["code"] == "UNKNOWN_PREFERENCE_KEY"


def test_preferences_persist_across_process_restart(client, user_a):
    """Simulate a restart by disposing the engine and creating a brand-new app instance."""
    client.post("/tools/save_preference", headers=user_a,
                json={"key": "scheduling.internal_meeting.earliest_start", "value": "11:00"})
    from app.database import session as dbs
    dbs.get_engine().dispose()
    dbs._engine = None
    dbs._SessionLocal = None
    from fastapi.testclient import TestClient
    from app.main import create_app
    fresh = TestClient(create_app())
    r = fresh.post("/auth/login", json={"username": "user-a", "password": "amina-test-pass"})
    h = {"Authorization": f"Bearer {r.json()['access_token']}"}
    assert fresh.get("/preferences", headers=h).json()["preferences"][0]["value"] == "11:00"


def test_external_policy_enforced_from_active_version_only(client, user_a, conversation):
    # Ahmed Khan is external. Policy v2 (active): 30 min default, start 10:00-16:00 weekdays.
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "Client", "start": "2030-04-16T09:00:00+05:00", "attendee_contact_ids": ["c02"]})
    assert r.json()["error"]["code"] == "POLICY_VIOLATION"
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "Client", "start": "2030-04-20T11:00:00+05:00", "attendee_contact_ids": ["c02"]})
    assert r.json()["error"]["code"] == "POLICY_VIOLATION" and "weekdays" in r.json()["error"]["message"]
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "Client", "start": "2030-04-16T11:00:00+05:00", "attendee_contact_ids": ["c02"]})
    resolved = r.json()["resolved"]
    # v1 (superseded) said 60 minutes; only the active v2 default of 30 applies.
    assert resolved["duration_minutes"] == 30 and resolved["duration_source"] == "company policy"
    assert resolved["meeting_type"] == "external"
    assert any(s.get("document") == "external_meetings_v2.txt" for s in resolved["constraints_applied"])
    assert not any(s.get("document") == "external_meetings_v1.txt" for s in resolved["constraints_applied"])


def test_policy_cannot_be_overridden_by_preference_flag(client, user_a, conversation):
    r = stage(client, user_a, conversation, "t1", "create_meeting",
              {"title": "Client", "start": "2030-04-16T09:00:00+05:00", "attendee_contact_ids": ["c02"],
               "override_preference": True})
    assert r.json()["error"]["code"] == "POLICY_VIOLATION"


def test_reminder_in_past_rejected(client, user_a, conversation):
    r = stage(client, user_a, conversation, "t1", "create_reminder",
              {"title": "x", "remind_at": "2030-04-14T09:00:00+05:00"})
    assert r.json()["error"]["code"] == "REMINDER_IN_PAST"


def test_invalid_reminder_combination_rejected(client, user_a, conversation):
    r = stage(client, user_a, conversation, "t1", "create_reminder",
              {"title": "x", "remind_at": "2030-04-20T09:00:00+05:00", "relative_to_step": "s1",
               "offset_minutes": -60})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_TOOL_ARGUMENTS"


def test_draft_is_never_sent(client, user_a, conversation):
    stage(client, user_a, conversation, "t1", "draft_email",
          {"subject": "Hello", "body": "Draft body", "to_contact_id": "c02"})
    plan = finalize(client, user_a, conversation, "t1")
    assert plan["status"] == "SUCCEEDED"
    d = client.get("/drafts", headers=user_a).json()["drafts"][0]
    assert d["status"] == "draft" and d["sent"] is False and d["to_email"] == "ahmed.khan@example.com"
