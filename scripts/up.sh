#!/usr/bin/env bash
# Usage: scripts/up.sh [service...]   (no args = whole stack)
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Missing .env - copy .env.example to .env first" >&2; exit 1; }
docker compose up -d --build "$@"
docker compose ps
