#!/usr/bin/env bash
# Interrupts the RUNNING docker stack mid-extraction and checks that it recovers:
#   1. worker killed (SIGKILL)        2. worker restarted (docker compose restart)
#   3. Redis flushed + worker killed  4. Redis container restarted
# Each scenario uploads a test document ("[chaos] ..."), interrupts it while it is being extracted, and expects it
# to end up extracted exactly once. The test documents are deleted afterwards. Needs `scripts/up.sh` running.
# NOTE: uses whatever LLM .env configures; with a real key that is a few cheap calls.
set -uo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
export DOCKER_UID="${DOCKER_UID:-$(id -u)}" DOCKER_GID="${DOCKER_GID:-$(id -g)}"
BASE="${PUBLIC_URL:-http://localhost:8080}"; API="$BASE/api"; JAR="$(mktemp)"; FAILED=0
db() { docker compose exec -T postgres psql -U "${POSTGRES_USER:-app}" -d "${POSTGRES_DB:-app}" -Atc "$1"; }
ok() { echo "  PASS  $1"; }; bad() { echo "  FAIL  $1"; FAILED=1; }

curl -s -c "$JAR" -o /dev/null -X POST "$API/auth/login" -H 'content-type: application/json' -H "Origin: $BASE" \
  -d "{\"email\":\"creator@example.com\",\"password\":\"$SEED_USER_PASSWORD\"}" || { echo "Cannot sign in at $BASE. Is the stack up?"; exit 2; }

upload() { # prints the new version id
  local id; id=$(curl -s -b "$JAR" -H "Origin: $BASE" -F type=invoice -F "title=[chaos] $1" -F "file=@fixtures/documents/invoice-001.pdf;type=application/pdf" "$API/documents" | sed -E 's/.*"versionId":"([^"]+)".*/\1/')
  echo "$id"
}
status() { db "select status from document_versions where id='$1'"; }
wait_for() { # version status timeout_seconds
  local end=$((SECONDS + $3)); while [ $SECONDS -lt $end ]; do [ "$(status "$1")" = "$2" ] && return 0; sleep 0.2; done; return 1
}
healthy_values() { db "select count(*) from extracted_values where version_id='$1'"; }
check_done() { # version
  wait_for "$1" extracted 120 && ok "extracted" || { bad "never reached 'extracted' (stuck at $(status "$1"))"; return; }
  local n; n=$(healthy_values "$1"); [ "$n" = 5 ] && ok "exactly 5 values, no duplicates" || bad "expected 5 values, found $n"
  [ "$(db "select status from extraction_jobs where version_id='$1'")" = succeeded ] && ok "job succeeded" || bad "job not succeeded"
}
begin() { echo; echo "== $1"; }

begin "1. worker killed (SIGKILL) mid-extraction"
V=$(upload "kill"); wait_for "$V" extracting 30 && ok "extraction started" || bad "extraction did not start"
docker compose kill worker >/dev/null 2>&1; ok "worker killed while status is '$(status "$V")'"
docker compose up -d worker >/dev/null 2>&1; echo "  (worker restarted; recovery waits for the old lease to expire: up to ${EXTRACTION_LEASE_SECONDS:-30}s)"; check_done "$V"

begin "2. docker compose restart worker mid-extraction"
V=$(upload "restart"); wait_for "$V" extracting 30 && ok "extraction started" || bad "extraction did not start"
docker compose restart worker >/dev/null 2>&1; check_done "$V"

begin "3. FLUSHALL on Redis + worker killed mid-extraction"
V=$(upload "flush+kill"); wait_for "$V" extracting 30 && ok "extraction started" || bad "extraction did not start"
docker compose exec -T redis redis-cli flushall >/dev/null; docker compose kill worker >/dev/null 2>&1; ok "Redis flushed and worker killed"
docker compose up -d worker >/dev/null 2>&1; check_done "$V"

begin "4. Redis container restarted mid-extraction"
V=$(upload "redis-restart"); wait_for "$V" extracting 30 && ok "extraction started" || bad "extraction did not start"
docker compose restart redis >/dev/null 2>&1; check_done "$V"

begin "cleanup"
# Test documents are recognised by their title, so this also removes leftovers from an interrupted earlier run.
db "create temp table doomed as select d.id as doc, v.id as ver from documents d join document_versions v on v.document_id = d.id where d.title like '[chaos] %';
    update documents set live_version_id = null, latest_version_id = null where id in (select doc from doomed);
    delete from reviews where version_id in (select ver from doomed);
    delete from extracted_values where version_id in (select ver from doomed);
    delete from extraction_runs where version_id in (select ver from doomed);
    delete from extraction_jobs where version_id in (select ver from doomed);
    delete from document_versions where id in (select ver from doomed);
    delete from documents where id in (select doc from doomed);" >/dev/null
[ "$(db "select count(*) from documents where title like '[chaos] %'")" = 0 ] && ok "test documents removed" || bad "test documents are still there"
rm -f "$JAR"
echo; [ "$FAILED" = 0 ] && echo "ALL SCENARIOS PASSED" || { echo "SOME SCENARIOS FAILED"; exit 1; }
