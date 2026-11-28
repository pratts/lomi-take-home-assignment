#!/usr/bin/env bash
# Sourced by up.sh, down.sh and chaos-docker.sh so every `docker compose` call sees identical settings.
# (If they differed, restarting one service would recreate it with different environment than it started with.)
#
# Provides: the .env values, DOCKER_UID/DOCKER_GID, `dc` (docker compose with the right profile), WEB_URL, USING_MOCK.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT" || exit 1
[ -f .env ] || { echo "Missing .env: copy .env.example to .env and fill it in" >&2; exit 1; }
set -a; . ./.env; set +a

# Containers run as you, so files they create under ./data are yours (not root's).
export DOCKER_UID="$(id -u)" DOCKER_GID="$(id -g)"
mkdir -p data/uploads data/logs data/postgres

STACK_PROFILE=()
USING_MOCK=0
if [ "${LLM_PROVIDER:-openai}" = "openai" ] && [ -z "${OPENAI_API_KEY:-}" ]; then
  USING_MOCK=1
  STACK_PROFILE=(--profile mock)
  export OPENAI_API_KEY=mock OPENAI_MODEL=mock OPENAI_BASE_URL=http://mock-llm:4010/v1
fi

WEB_URL="${PUBLIC_URL:-http://localhost:${WEB_PORT:-8080}}"

dc() { docker compose ${STACK_PROFILE[@]+"${STACK_PROFILE[@]}"} "$@"; }

# Two stacks (e.g. scripts/dev.sh on the host and this Docker one) would share the same Postgres and Redis ports,
# so their workers would compete for the same queue and results become confusing. Refuse unless asked to.
guard_no_host_stack() {
  [ "${ALLOW_SHARED_STACK:-0}" = 1 ] && return 0
  local pid cmd
  for pid in $(lsof -nP -iTCP:"${API_PORT:-3000}" -sTCP:LISTEN -t 2>/dev/null | sort -u); do
    cmd="$(ps -o comm= -p "$pid" 2>/dev/null || true)"
    case "$cmd" in
      *docker*|*Docker*|*vpnkit*|*com.docke*|*rootlesskit*) ;;  # our own containers' published port
      *) echo "A process outside Docker ($cmd, pid $pid) is already listening on port ${API_PORT:-3000}: probably scripts/dev.sh." >&2
         echo "It shares this stack's database and queue ports, so both would compete for the same jobs. Stop it first (Ctrl-C in its terminal)," >&2
         echo "or choose other ports in .env (POSTGRES_PORT, REDIS_PORT, API_PORT, WEB_PORT), or set ALLOW_SHARED_STACK=1 to ignore this." >&2
         return 1 ;;
    esac
  done
}
