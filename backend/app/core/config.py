"""Application settings.

Values come from environment variables. For local (non-Docker) development the
repository-root ``.env`` file is read as well, so there is a single place for
secrets. Nothing in this module ever logs or returns secret values.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT = BACKEND_DIR.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(REPO_ROOT / ".env"), str(BACKEND_DIR / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "development"
    app_timezone: str = "Asia/Karachi"
    demo_mode: bool = True
    ai_provider: str = "gemini"  # initial active chat provider written at seed time
    reference_now: str = "2030-04-15T09:00:00+05:00"

    database_url: str = "postgresql+psycopg://axis:axis_local_dev@localhost:5432/axis_assistant"

    jwt_secret: str = Field(default="", repr=False)
    jwt_ttl_minutes: int = 480
    internal_api_token: str = Field(default="", repr=False)

    frontend_origin: str = "http://localhost:3000"

    # Synthetic demo credentials (development only; never real passwords). No built-in default:
    # they must come from the environment (.env), otherwise seeding refuses to run.
    demo_user_a_password: str = Field(default="", repr=False)
    demo_user_b_password: str = Field(default="", repr=False)

    assessment_dir: str = str(REPO_ROOT / "AI_Engineering_Assessment")

    login_rate_limit_per_minute: int = 10
    # Self-service sign-up. New accounts are ordinary members with their own isolated data.
    allow_registration: bool = True
    register_rate_limit_per_minute: int = 5
    tool_rate_limit_per_minute: int = 240

    @property
    def is_production(self) -> bool:
        return self.app_env.lower() == "production"

    @property
    def dev_tools_enabled(self) -> bool:
        """Failure injection and reset endpoints exist only outside production."""
        return (not self.is_production) and self.demo_mode


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    if not settings.jwt_secret or len(settings.jwt_secret) < 32:
        raise RuntimeError(
            "JWT_SECRET is missing or shorter than 32 characters. "
            "Set it in the repository-root .env file (see .env.example)."
        )
    return settings
