#!/usr/bin/env bash
# Starts the stack in Docker.
#   scripts/up.sh                 everything
#   scripts/up.sh redis postgres  just those services (their dependencies start too)
#   scripts/up.sh worker          one service
# Services: postgres redis migrate seed api worker web (and mock-llm when there is no API key).
set -euo pipefail
. "$(dirname "$0")/lib/stack.sh"

guard_no_host_stack

[ "$USING_MOCK" = 1 ] && echo "No OPENAI_API_KEY in .env: starting the free local mock LLM (answers come from simple rules, not a model)."

dc up -d --build "$@"

# Only wait for the whole stack when it was the whole stack that was asked for.
if [ "$#" -eq 0 ] || printf '%s\n' "$@" | grep -qx web; then
  echo "Waiting for the web app..."
  for _ in $(seq 1 90); do
    [ "$(dc ps --format '{{.Health}}' web 2>/dev/null)" = "healthy" ] && break
    sleep 1
  done
  dc ps
  echo
  echo "Open $WEB_URL  (sign in: creator@example.com / reviewer@example.com / reader@example.com, password = SEED_USER_PASSWORD in .env)"
else
  dc ps
fi
