#!/usr/bin/env bash
# Usage: scripts/down.sh [service...]   (no args = stop whole stack, data is kept)
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$#" -gt 0 ]; then docker compose stop "$@"; else docker compose down; fi
