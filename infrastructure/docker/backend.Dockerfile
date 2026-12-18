# FastAPI backend. Build context: repository root.
FROM python:3.11-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app/backend

COPY backend/pyproject.toml backend/requirements.lock.txt ./
# Install the runtime dependencies pinned to the versions verified locally (lock file used as constraints).
RUN mkdir app && touch app/__init__.py \
 && pip install -c requirements.lock.txt . \
 && rm -rf app

COPY backend/ ./
# Read-only copy of the original assessment data (seed users, contacts, policies).
COPY AI_Engineering_Assessment/ /app/AI_Engineering_Assessment/

RUN useradd --create-home --uid 10001 app && chown -R app /app
USER app
EXPOSE 8000
# Apply migrations, seed synthetic data idempotently (no reset), then serve.
CMD ["sh", "-c", "python -m scripts.seed && exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers"]
