"""Validated argument schemas for every assistant tool.

All schemas forbid unknown fields, so a model cannot smuggle in ``user_id``,
``owner_id``, ``approved`` or similar. The acting user is always taken from the
authenticated session.
"""

from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.clock import parse_dt

REF_PATTERN = r"^s\d{1,2}$"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


def _iso(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        parse_dt(value)
    except ValueError as exc:
        raise ValueError(f"'{value}' is not an ISO-8601 date-time such as 2030-04-16T14:00:00+05:00") from exc
    return value


# ---------------- read-only / memory tools ----------------

class SearchContactsArgs(Strict):
    query: str = Field(min_length=1, max_length=120)
    limit: int = Field(default=10, ge=1, le=25)


class CheckAvailabilityArgs(Strict):
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$", description="Local date YYYY-MM-DD")
    duration_minutes: int | None = Field(default=None, ge=5, le=480)
    attendee_contact_ids: list[str] = Field(default_factory=list, max_length=20)
    meeting_type: Literal["internal", "external"] | None = None


class GetPreferencesArgs(Strict):
    category: str | None = Field(default=None, max_length=40)


class SavePreferenceArgs(Strict):
    key: str = Field(min_length=3, max_length=100)
    value: str | int = Field(description="Value as text, e.g. '11:00' or 30")
    source_message: str | None = Field(default=None, max_length=1000)


class UpdatePreferenceArgs(SavePreferenceArgs):
    pass


class DeletePreferenceArgs(Strict):
    key: str | None = Field(default=None, max_length=100)
    preference_id: str | None = Field(default=None, max_length=64)


# ---------------- write tools (staged into approval-gated plans) ----------------

class CreateContactArgs(Strict):
    name: str = Field(min_length=1, max_length=120)
    email: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    company: str | None = Field(default=None, max_length=120)
    title: str | None = Field(default=None, max_length=120)
    website: str | None = Field(default=None, max_length=200)
    contact_type: Literal["internal", "external"] = "external"
    source_extraction_id: str | None = Field(default=None, max_length=64)


class CreateMeetingArgs(Strict):
    title: str = Field(min_length=1, max_length=200)
    start: str = Field(description="ISO-8601 local start time with offset")
    duration_minutes: int | None = Field(default=None, ge=5, le=480)
    attendee_contact_ids: list[str] = Field(default_factory=list, max_length=20)
    attendee_step_refs: list[str] = Field(default_factory=list, max_length=5)
    description: str | None = Field(default=None, max_length=2000)
    override_preference: bool = False

    @field_validator("start")
    @classmethod
    def _v_start(cls, v: str | None) -> str | None:
        return _iso(v)

    @model_validator(mode="after")
    def _attendees(self):
        if not self.attendee_contact_ids and not self.attendee_step_refs:
            raise ValueError("A meeting needs at least one attendee (contact id or a create_contact step ref).")
        for ref in self.attendee_step_refs:
            if not re.match(REF_PATTERN, ref):
                raise ValueError(f"Invalid step ref '{ref}'.")
        return self


class UpdateMeetingArgs(Strict):
    meeting_id: str = Field(min_length=1, max_length=64)
    title: str | None = Field(default=None, max_length=200)
    start: str | None = None
    duration_minutes: int | None = Field(default=None, ge=5, le=480)
    add_attendee_contact_ids: list[str] = Field(default_factory=list, max_length=20)
    remove_attendee_contact_ids: list[str] = Field(default_factory=list, max_length=20)
    override_preference: bool = False

    @field_validator("start")
    @classmethod
    def _v_start(cls, v: str | None) -> str | None:
        return _iso(v)

    @model_validator(mode="after")
    def _has_change(self):
        if not any([self.title, self.start, self.duration_minutes, self.add_attendee_contact_ids,
                    self.remove_attendee_contact_ids]):
            raise ValueError("update_meeting needs at least one change.")
        return self


class CreateTaskArgs(Strict):
    title: str = Field(min_length=1, max_length=200)
    due_at: str | None = None
    notes: str | None = Field(default=None, max_length=2000)

    @field_validator("due_at")
    @classmethod
    def _v_due_at(cls, v: str | None) -> str | None:
        return _iso(v)


class CreateReminderArgs(Strict):
    title: str = Field(min_length=1, max_length=200)
    remind_at: str | None = None
    relative_to_step: str | None = Field(default=None, pattern=REF_PATTERN)
    relative_to_meeting_id: str | None = Field(default=None, max_length=64)
    offset_minutes: int | None = Field(default=None, ge=-10080, le=10080,
                                       description="Minutes relative to the meeting start; -60 = one hour before")
    contact_id: str | None = Field(default=None, max_length=64)
    contact_step_ref: str | None = Field(default=None, pattern=REF_PATTERN)

    @field_validator("remind_at")
    @classmethod
    def _v_remind_at(cls, v: str | None) -> str | None:
        return _iso(v)

    @model_validator(mode="after")
    def _one_time_source(self):
        sources = [self.remind_at, self.relative_to_step, self.relative_to_meeting_id]
        if sum(s is not None for s in sources) != 1:
            raise ValueError("Give exactly one of remind_at, relative_to_step or relative_to_meeting_id.")
        if (self.relative_to_step or self.relative_to_meeting_id) and self.offset_minutes is None:
            raise ValueError("offset_minutes is required for a reminder relative to a meeting.")
        return self


class DraftEmailArgs(Strict):
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=5000)
    to_contact_id: str | None = Field(default=None, max_length=64)
    to_step_ref: str | None = Field(default=None, pattern=REF_PATTERN)
    related_meeting_id: str | None = Field(default=None, max_length=64)
    related_step_ref: str | None = Field(default=None, pattern=REF_PATTERN)

    @model_validator(mode="after")
    def _recipient(self):
        if not self.to_contact_id and not self.to_step_ref:
            raise ValueError("A draft needs a recipient: to_contact_id or to_step_ref.")
        return self


WRITE_TOOL_SCHEMAS: dict[str, type[Strict]] = {
    "create_contact": CreateContactArgs,
    "create_meeting": CreateMeetingArgs,
    "update_meeting": UpdateMeetingArgs,
    "create_task": CreateTaskArgs,
    "create_reminder": CreateReminderArgs,
    "draft_email": DraftEmailArgs,
}

# Calendar mutations need explicit user approval. Email is only ever drafted.
APPROVAL_REQUIRED_TOOLS = {"create_meeting", "update_meeting"}


class StageRequest(Strict):
    conversation_id: str
    turn_id: str = Field(min_length=1, max_length=100)
    tool: Literal["create_contact", "create_meeting", "update_meeting", "create_task", "create_reminder",
                  "draft_email"]
    args: dict


class FinalizeRequest(Strict):
    conversation_id: str
    turn_id: str = Field(min_length=1, max_length=100)


class ReviseRequest(Strict):
    step_ref: str = Field(pattern=REF_PATTERN)
    changes: dict
    conversation_id: str | None = None


class ApproveRequest(Strict):
    version: int
    payload_hash: str = Field(min_length=64, max_length=64)


class RetryRequest(Strict):
    step_ref: str | None = Field(default=None, pattern=REF_PATTERN)
