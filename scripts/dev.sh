#!/usr/bin/env bash
# Runs the whole stack for local development:
#   Postgres + Redis (docker) -> build -> migrate -> seed users + sample documents -> API, worker, web (Vite).
# Open http://localhost:5173 and sign in as creator@example.com / reviewer@example.com / reader@example.com
# (password: SEED_USER_PASSWORD from .env). Ctrl-C stops everything.
#
# With no OPENAI_API_KEY in .env it starts a free local mock of the OpenAI API, so extraction works offline.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Missing .env: copy .env.example to .env and fill it in" >&2; exit 1; }
set -a; . ./.env; set +a

if command -v pnpm >/dev/null 2>&1; then PNPM=(pnpm); else PNPM=(npx --yes pnpm@9.15.0); fi

# The Docker app containers (api/worker) and this script would both consume the same queue and database.
if [ "${ALLOW_SHARED_STACK:-0}" != 1 ] && docker compose ps --status running --services 2>/dev/null | grep -qE '^(api|worker)$'; then
  echo "The Docker stack (api/worker containers) is running and shares this script's Postgres and Redis." >&2
  echo "Stop it first with scripts/down.sh (or set ALLOW_SHARED_STACK=1 to ignore this)." >&2
  exit 1
fi

echo "==> Starting Postgres and Redis"
docker compose up -d postgres redis >/dev/null
for svc in postgres redis; do
  until [ "$(docker compose ps --format '{{.Health}}' "$svc")" = "healthy" ]; do sleep 1; done
done

echo "==> Building and migrating"
"${PNPM[@]}" install --frozen-lockfile >/dev/null
"${PNPM[@]}" turbo run build >/dev/null
(cd backend/packages/db && "${PNPM[@]}" exec prisma migrate deploy >/dev/null)
"${PNPM[@]}" --filter @app/db seed

# The browser talks to the Vite dev server, which proxies /api to the API: one origin, first-party cookies.
export PORT=3000
export COOKIE_PATH_PREFIX=/api
export STORAGE_PUBLIC_BASE_URL=http://localhost:5173/api
export ALLOWED_ORIGINS=http://localhost:5173

trap 'kill 0 2>/dev/null || true' EXIT INT TERM

if [ -z "${OPENAI_API_KEY:-}" ]; then
  echo "==> No OPENAI_API_KEY set: using the local mock LLM (answers are produced by simple rules)"
  PORT=4010 node tests/mock-llm/dist/cli.js >/dev/null 2>&1 &
  sleep 2
  export LLM_PROVIDER=openai OPENAI_API_KEY=mock OPENAI_MODEL=mock OPENAI_BASE_URL=http://127.0.0.1:4010/v1
fi

echo "==> Starting API, worker and web"
node backend/api/dist/main.js &
node backend/worker/dist/main.js &
until curl -s -o /dev/null "http://localhost:3000/auth/me"; do sleep 1; done
node backend/api/dist/seed.js >/dev/null
echo "==> Ready: http://localhost:5173"
"${PNPM[@]}" --filter web dev
