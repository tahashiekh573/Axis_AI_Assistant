#!/usr/bin/env bash
# Axis AI Assistant launcher "agent" for Git Bash / macOS / Linux.
# Usage: ./agent.sh [start|stop|restart|status|logs [service]|index] [--build] [--open]
# Never deletes data: "stop" uses `docker compose down` WITHOUT -v.
set -euo pipefail
cd "$(dirname "$0")"
cmd="${1:-start}"; shift || true
build=0; open=0; service=""
for a in "$@"; do
  case "$a" in --build) build=1 ;; --open) open=1 ;; *) service="$a" ;; esac
done
export COMPOSE_BAKE=false

start() {
  [ -f .env ] || { echo "!! .env not found: cp .env.example .env and fill it in (README section 6)"; exit 1; }
  docker info >/dev/null 2>&1 || { echo "!! Docker is not running. Start Docker Desktop first."; exit 1; }
  [ "$build" = 1 ] && { echo "==> Building images"; docker compose build; }
  echo "==> Starting db, backend, frontend"
  docker compose up -d
  echo "==> Waiting for all services to become healthy"
  for _ in $(seq 1 90); do
    n=$(docker compose ps --format '{{.Health}}' | grep -c '^healthy$' || true)
    if [ "$n" -ge 3 ]; then
      printf '\n  Axis AI Assistant is running\n  App        http://localhost:3000\n  API docs   http://localhost:8000/docs\n  Database   127.0.0.1:5432\n  Login      user-a / amina123   (or user-b / bilal123)\n  Stop with  ./agent.sh stop\n\n'
      if [ "$open" = 1 ]; then (command -v start >/dev/null && start http://localhost:3000) || (command -v xdg-open >/dev/null && xdg-open http://localhost:3000) || open http://localhost:3000 || true; fi
      return 0
    fi
    sleep 2
  done
  echo "!! Not all services became healthy"; docker compose ps; exit 1
}

case "$cmd" in
  start) start ;;
  stop) docker compose down ;;
  restart) docker compose down; start ;;
  status) docker compose ps ;;
  logs) docker compose logs -f --tail 100 ${service:+"$service"} ;;
  index) (cd frontend && { [ -d node_modules ] || npm ci; } && npm run kb:index) ;;
  *) sed -n '2,4p' "$0" ;;
esac
