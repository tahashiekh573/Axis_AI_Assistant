"""Axis AI Assistant - FastAPI business execution layer."""

from __future__ import annotations

import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.api import auth, cards, conversations, dev, knowledge, memory, plans, providers, resources, tools
from app.core.clock import clock_info
from app.core.config import get_settings
from app.core.errors import AppError
from app.database.session import get_engine
from app.security.redact import redact_text

log = logging.getLogger("axis")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Axis AI Assistant API",
        version="1.0.0",
        description=(
            "Authoritative business layer for the Axis AI Assistant. All endpoints except /health and "
            "/auth/login require `Authorization: Bearer <token>`. The acting user is always derived from the "
            "verified session, never from request bodies or model output."
        ),
        docs_url=None if settings.is_production else "/docs",
        redoc_url=None,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.frontend_origin],
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
    )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(AppError)
    async def app_error(_: Request, exc: AppError):
        return JSONResponse(status_code=exc.status_code, content=exc.to_dict())

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError):
        details = [{"loc": [str(x) for x in e.get("loc", [])], "msg": e.get("msg")} for e in exc.errors()[:10]]
        return JSONResponse(status_code=422, content={"error": {
            "code": "VALIDATION_FAILED", "message": "The request was not valid.", "retryable": False,
            "details": {"errors": details}}})

    @app.exception_handler(Exception)
    async def unhandled(_: Request, exc: Exception):
        log.error("unhandled error: %s", redact_text(repr(exc)))
        return JSONResponse(status_code=500, content={"error": {
            "code": "INTERNAL_ERROR", "message": "Something went wrong on the server. Nothing was changed by this "
                                                 "request unless reported otherwise.", "retryable": True,
            "details": {}}})

    @app.get("/health", tags=["health"])
    def health():
        db_ok = True
        try:
            with get_engine().connect() as conn:
                conn.execute(text("SELECT 1"))
        except Exception:  # pragma: no cover
            db_ok = False
        return JSONResponse(status_code=200 if db_ok else 503, content={
            "status": "ok" if db_ok else "degraded", "database": "ok" if db_ok else "unavailable",
            "clock": clock_info(), "dev_tools_enabled": settings.dev_tools_enabled})

    for r in (auth.router, resources.router, memory.router, conversations.router, plans.router, tools.router,
              knowledge.router, cards.router, providers.router):
        app.include_router(r)
    if settings.dev_tools_enabled:
        app.include_router(dev.router)
    return app


app = create_app()
