#!/usr/bin/env bash
# Makes sure .env exists (creating it with random secrets on the first run) and loads it.
# Sourced by scripts/lib/stack.sh (Docker) and scripts/dev.sh (host processes).
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT" || exit 1

# First run: create .env with fresh random secrets, so there is nothing to edit.
# (Everything the app needs is in it; add OPENAI_API_KEY + OPENAI_MODEL later for real extraction.)
if [ ! -f .env ]; then
  if [ -d data/postgres/pgdata ]; then
    echo "There is a database in data/postgres but no .env, so its password is unknown." >&2
    echo "Restore your .env, or delete data/postgres/pgdata to start from scratch." >&2
    exit 1
  fi
  rand() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }   # 2*N hex characters
  db_password="$(rand 12)"; demo_password="$(rand 6)"
  sed -e "s#^POSTGRES_PASSWORD=.*#POSTGRES_PASSWORD=$db_password#" \
      -e "s#app:change-me@#app:$db_password@#g" \
      -e "s#^JWT_SECRET=.*#JWT_SECRET=$(rand 32)#" \
      -e "s#^STORAGE_SIGNING_SECRET=.*#STORAGE_SIGNING_SECRET=$(rand 32)#" \
      -e "s#^SEED_USER_PASSWORD=.*#SEED_USER_PASSWORD=$demo_password#" \
      .env.example > .env
  echo "Created .env with fresh random secrets. Demo users' password: $demo_password  (kept in .env as SEED_USER_PASSWORD)"
fi
set -a; . ./.env; set +a
