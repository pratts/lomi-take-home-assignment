#!/usr/bin/env bash
# Starts the stack in Docker.
#   scripts/up.sh                 everything
#   scripts/up.sh redis postgres  just those services (their dependencies start too)
#   scripts/up.sh worker          one service
# Services: postgres redis migrate seed api worker web (and mock-llm when there is no API key).
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Missing .env: copy .env.example to .env and fill it in" >&2; exit 1; }
set -a; . ./.env; set +a

# Containers run as you, so files they create under ./data are yours (not root's).
export DOCKER_UID="$(id -u)" DOCKER_GID="$(id -g)"
mkdir -p data/uploads data/logs data/postgres

profile=()
if [ "${LLM_PROVIDER:-openai}" = "openai" ] && [ -z "${OPENAI_API_KEY:-}" ]; then
  echo "No OPENAI_API_KEY in .env: starting the free local mock LLM (answers come from simple rules, not a model)."
  profile=(--profile mock)
  export OPENAI_API_KEY=mock OPENAI_MODEL=mock OPENAI_BASE_URL=http://mock-llm:4010/v1
fi

docker compose ${profile[@]+"${profile[@]}"} up -d --build "$@"

# Only wait for the whole stack when it was the whole stack that was asked for.
if [ "$#" -eq 0 ] || printf '%s\n' "$@" | grep -qx web; then
  echo "Waiting for the web app..."
  for _ in $(seq 1 90); do
    [ "$(docker compose ps --format '{{.Health}}' web 2>/dev/null)" = "healthy" ] && break
    sleep 1
  done
  docker compose ${profile[@]+"${profile[@]}"} ps
  echo
  echo "Open ${PUBLIC_URL:-http://localhost:8080}  (sign in: creator@example.com / reviewer@example.com / reader@example.com, password = SEED_USER_PASSWORD in .env)"
else
  docker compose ${profile[@]+"${profile[@]}"} ps
fi
