"""Structured application errors.

Every error leaving the API has the shape::

    {"error": {"code": "...", "message": "...", "retryable": false, "details": {...}}}

Messages are written for end users and never contain secrets, stack traces or
other users' data.
"""

from __future__ import annotations

from typing import Any


class AppError(Exception):
    status_code = 400
    code = "BAD_REQUEST"
    retryable = False

    def __init__(
        self,
        message: str,
        *,
        code: str | None = None,
        status_code: int | None = None,
        retryable: bool | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        if code:
            self.code = code
        if status_code:
            self.status_code = status_code
        if retryable is not None:
            self.retryable = retryable
        self.details = details or {}

    def to_dict(self) -> dict[str, Any]:
        return {
            "error": {
                "code": self.code,
                "message": self.message,
                "retryable": self.retryable,
                "details": self.details,
            }
        }


class NotFoundError(AppError):
    status_code = 404
    code = "NOT_FOUND"


class AuthError(AppError):
    status_code = 401
    code = "UNAUTHENTICATED"


class ForbiddenError(AppError):
    status_code = 403
    code = "FORBIDDEN"


class ValidationFailed(AppError):
    status_code = 422
    code = "VALIDATION_FAILED"


class ConflictError(AppError):
    status_code = 409
    code = "CONFLICT"


class RateLimitedError(AppError):
    status_code = 429
    code = "RATE_LIMITED"
    retryable = True


class ToolExecutionError(AppError):
    """Raised inside step execution. ``retryable`` decides whether retry is offered."""

    status_code = 500
    code = "TOOL_FAILED"
