"""Pytest fixtures: a real PostgreSQL+pgvector test database, reset and re-seeded per test.

The test database (TEST_DATABASE_URL, default ``<db>_test``) is created on the
same server if it does not exist. Tests never touch the development database.
"""

from __future__ import annotations

import os
import re
from datetime import datetime
from pathlib import Path

import psycopg
import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]


def _load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    path = REPO_ROOT / ".env"
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
            if m:
                env[m.group(1)] = m.group(2)
    return env


_env = _load_env()
_base_url = os.environ.get("DATABASE_URL") or _env.get("DATABASE_URL", "")
TEST_URL = os.environ.get("TEST_DATABASE_URL") or _env.get("TEST_DATABASE_URL") or (_base_url + "_test")
os.environ["DATABASE_URL"] = TEST_URL
os.environ.setdefault("JWT_SECRET", _env.get("JWT_SECRET") or "test-secret-" + "x" * 40)
os.environ.setdefault("INTERNAL_API_TOKEN", _env.get("INTERNAL_API_TOKEN") or "test-internal-token")
os.environ["DEMO_MODE"] = "true"
os.environ["APP_ENV"] = "test"
os.environ["DEMO_USER_A_PASSWORD"] = "amina-test-pass"
os.environ["DEMO_USER_B_PASSWORD"] = "bilal-test-pass"


def _ensure_database(url: str) -> None:
    m = re.match(r"postgresql\+psycopg://([^:]+):([^@]+)@([^:/]+):?(\d+)?/(.+)$", url)
    assert m, "TEST_DATABASE_URL must look like postgresql+psycopg://user:pass@host:port/db"
    user, pw, host, port, name = m.groups()
    with psycopg.connect(user=user, password=pw, host=host, port=port or 5432, dbname="postgres",
                         autocommit=True) as conn:
        if not conn.execute("SELECT 1 FROM pg_database WHERE datname=%s", (name,)).fetchone():
            conn.execute(f'CREATE DATABASE "{name}"')


@pytest.fixture(scope="session", autouse=True)
def _database():
    _ensure_database(TEST_URL)
    from scripts.seed import migrate
    migrate(TEST_URL)
    yield


@pytest.fixture(autouse=True)
def fresh_data(_database):
    from app.core.clock import set_clock_override
    from app.core.config import get_settings
    from app.database.session import session_factory
    from app.security.rate_limit import limiter
    from scripts.seed import reset, seed

    set_clock_override(None)
    limiter.reset()
    db = session_factory()()
    try:
        reset(db)
        seed(db, Path(get_settings().assessment_dir))
    finally:
        db.close()
    yield
    set_clock_override(None)


@pytest.fixture
def client():
    from fastapi.testclient import TestClient
    from app.main import app
    return TestClient(app)


def _login(client, username: str, password: str) -> dict[str, str]:
    r = client.post("/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
def user_a(client):
    return _login(client, "user-a", "amina-test-pass")


@pytest.fixture
def user_b(client):
    return _login(client, "user-b", "bilal-test-pass")


@pytest.fixture
def conversation(client, user_a):
    r = client.post("/conversations", json={"title": "test"}, headers=user_a)
    assert r.status_code == 201
    return r.json()["id"]


@pytest.fixture
def internal():
    return {"X-Internal-Token": os.environ["INTERNAL_API_TOKEN"]}


# ---- helpers shared by tests ----

def stage(client, headers, conv, turn, tool, args):
    return client.post("/action-plans/stage", headers=headers,
                       json={"conversation_id": conv, "turn_id": turn, "tool": tool, "args": args})


def finalize(client, headers, conv, turn):
    r = client.post("/action-plans/finalize", headers=headers, json={"conversation_id": conv, "turn_id": turn})
    assert r.status_code == 200, r.text
    return r.json()["plan"]


def approve(client, headers, plan, **overrides):
    body = {"version": plan["version"], "payload_hash": plan["payload_hash"], **overrides}
    return client.post(f"/action-plans/{plan['id']}/approve", headers=headers, json=body)


def hash_embed(text: str, dims: int = 256) -> list[float]:
    """Deterministic bag-of-words test embedding (TEST FIXTURE, not a semantic model)."""
    import hashlib
    import math
    v = [0.0] * dims
    for tok in re.findall(r"[a-z0-9]+", text.lower()):
        h = int(hashlib.sha256(tok.encode()).hexdigest(), 16)
        v[h % dims] += 1.0 if (h >> 8) % 2 else -1.0
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


TOMORROW_14 = "2030-04-16T14:00:00+05:00"  # overlaps the seeded "Engineering sync"
TOMORROW_15 = "2030-04-16T15:00:00+05:00"
REFERENCE_NOW = datetime.fromisoformat("2030-04-15T09:00:00+05:00")
