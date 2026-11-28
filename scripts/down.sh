#!/usr/bin/env bash
# scripts/down.sh            stop and remove the containers (data in ./data is kept)
# scripts/down.sh worker     stop just that service
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && { set -a; . ./.env; set +a; }
export DOCKER_UID="${DOCKER_UID:-$(id -u)}" DOCKER_GID="${DOCKER_GID:-$(id -g)}"
if [ "$#" -gt 0 ]; then docker compose --profile mock stop "$@"; else docker compose --profile mock down --remove-orphans; fi
