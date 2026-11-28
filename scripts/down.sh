#!/usr/bin/env bash
# scripts/down.sh            stop and remove the containers (data in ./data is kept)
# scripts/down.sh worker     stop just that service
set -euo pipefail
. "$(dirname "$0")/lib/stack.sh"
# Always include the mock profile so the mock LLM is stopped too.
if [ "$#" -gt 0 ]; then docker compose --profile mock stop "$@"; else docker compose --profile mock down --remove-orphans; fi
