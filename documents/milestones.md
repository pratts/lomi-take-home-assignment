# Milestones and tasks

**All milestones are complete.** Each was built, tested and committed in order; each left the system working. The reasoning behind the design is in [technical-draft.md](technical-draft.md); what was deliberately left out is in the README and [future-tasks.md](future-tasks.md).

| | Milestone | What it added |
|---|---|---|
| M0 | Foundations | monorepo, Postgres and Redis in Docker, logging, scripts |
| M1 | Data layer and auth | schema, users, cookie auth, roles, audit log |
| M2 | Ingestion and storage | local/S3 storage, signed-URL and multipart uploads, seeding |
| M3 | Extraction pipeline | worker, PDF parsing, OpenAI/Claude, evidence validation, gaps, retry |
| M4 | Resilience | leases, recovery sweeper, per-document ordering, chaos tests |
| M5 | Review API and UI | read and review endpoints, OpenAPI contract, React app |
| M6 | Docker, versions, carry-over | the whole stack in `docker compose`, carry-over of reviews |
| M7 | Docs, e2e, hardening | README, deployment guide, real-browser tests, setup in about a minute |

## M0. Foundations
- [x] pnpm workspace + Turborepo (`backend/*`, `frontend/*`), `turbo.json` with real `build`, `test`, `lint` pipelines
- [x] Shared tsconfig / eslint / prettier in `backend/packages/config`
- [x] Boundary lint rule: `frontend/web` cannot import `backend/*`
- [x] `docker-compose.yml` skeleton: Postgres and Redis as separate containers, healthchecks, volumes under `data/`
- [x] `data/postgres`, `data/uploads`, `data/logs` with `.gitkeep`; `.gitignore`; `.env.example`
- [x] Shared pino logger writing to stdout and `data/logs/<service>.log`
- [x] `scripts/up.sh [service...]` and `scripts/down.sh`
- Done when: infra starts via compose, `turbo run build test lint` is green.

## M1. Data layer and auth
- [x] Prisma schema and initial migration (section 9 of the technical draft)
- [x] Argon2 password hashing; `documents/scripts/create-user.ts`; seed one user per role
- [x] `/auth/login`, `/auth/refresh` (rotation + reuse detection), `/auth/logout`, `/auth/me`
- [x] `AuthCookieService`, JWT strategy (cookie only), roles guard, Origin guard
- [x] Audit-log interceptor
- Tests: role matrix, expired/tampered token, refresh reuse, missing role, Origin mismatch.

## M2. Ingestion and storage
- [x] `StorageAdapter` with local (HMAC-signed PUT) and S3 drivers
- [x] Upload verification class (size, `%PDF` magic, sha256)
- [x] Signed-URL flow: `POST /uploads`, `POST /documents/:id/uploads`, `PUT` to the URL, `POST /versions/:id/complete`
- [x] Multipart `POST /documents` and `POST /documents/:id/versions` sharing the same verification
- [x] Transactional version + job row + enqueue; expiry sweep for abandoned uploads
- [x] Seed version 1 of each fixture document through the adapter
- Tests: wrong type, oversize, size mismatch, expired signature, adapter contract test on both drivers.

## M3. Extraction pipeline
- [x] Worker app, `PdfTextExtractor` (`unpdf`), text normalizer
- [x] `LlmProvider` interface, OpenAI adapter (default), Claude adapter
- [x] `EvidenceValidator`; gaps with reasons
- [x] Store `parsed_text`, `extraction_runs` (prompt, raw response)
- [x] Status transitions `queued -> extracting -> extracted | failed`; retry endpoint (`POST /versions/:id/retry`, reviewer+)
- Tests (fake LLM in CI): hallucinated evidence becomes a gap, LLM error becomes `failed`, double run creates no duplicates.

## M4. Resilience
- [x] Job leases and recovery sweeper (boot + interval)
- [x] Per-document serial execution
- [x] Chaos suite (`tests/e2e`, `pnpm e2e`): real API + worker processes, mock LLM; `FLUSHALL`, `SIGKILL`, real `docker compose restart redis`, LLM outage + retry, crash loop, ordering
- [x] Shared `@app/queue` publisher; lease heartbeat; stale-queue-entry replacement; BullMQ lock/stall tuning
- Tests: expired lease reset, missing-in-Redis re-enqueue. The same scenarios were later run against the Docker containers (`scripts/chaos-docker.sh`, M6/M7).

## M5. Review API and UI
- [x] `GET /documents`, `GET /documents/:id`, `POST /values/:id/review`, `GET /documents/:id/progress`, version history
- [x] `openapi.json` generation; web types generated from it
- [x] React app: login, document list (status, version, progress), detail (value beside quote, highlight), approve/correct (value + optional note), gaps with reasons
- [x] `scripts/dev.sh`: one command for infra, migrate, seed, API, worker, web (mock LLM when no key)
- [x] Role-based components; 403 page with "Go home"; API client handling 401 (refresh + retry), 403, 404, 409, 5xx
- [x] Polling via TanStack Query while documents are queued/extracting
- Tests: review authorization per role, UI role gating.

- Pulled forward from M6 because reviewing needs it: a version goes live when its last value is reviewed (`documents.live_version_id`). M6 still owns carry-over and the "changed value" UI.
- The real-browser (Playwright) smoke test came in M7.

## M6. Docker, versions and carry-over
**Top priority, done first: `docker compose up` runs the whole system (moved up from M7).**
- [x] Dockerfile per service: `docker/api.Dockerfile`, `docker/worker.Dockerfile`, `docker/migrate.Dockerfile`, `docker/web.Dockerfile` (nginx serving the SPA and proxying `/api`)
- [x] `docker-compose.yml`: postgres, redis, migrate (migrations + demo users), seed (version 1 of the sample documents), api, worker, web; healthchecks, `depends_on` ordering, restart policies, bind mounts under `data/`
- [x] `GET /health` (public) for container health checks
- [x] Optional free mock LLM profile (`mock-llm` service; `scripts/up.sh` enables it when no API key is set)
- [x] `scripts/up.sh [service...]` / `scripts/down.sh` for the whole stack or single services
- [x] Verified on the real stack: `scripts/chaos-docker.sh` (worker kill, `docker compose restart worker`, `FLUSHALL` + kill, Redis container restart) and the revised-invoice scenario with a real model. M7 repeated the restart scenarios in isolation, after a second stack on the same machine turned out to have been sharing the queue and database.

Then versions and carry-over:
- [x] Evidence normalization and hashing; `CarryOverPlanner` (+ previous-version loader, identical-text copy)
- [x] Identical-text path (no LLM, copy as carried over, still reviewed)
- [x] Live-pointer rules (live only when fully reviewed) - basic rule already in M5; this adds the carry-over cases
- [x] Queue a version arriving mid-extraction (done in M4; verify end to end)
- [x] UI: carried-over vs pending, previous value and review beside changed values
- Done when: uploading `invoice-001.v2.pdf` leaves exactly the changed fields pending.

- Decisions: gaps are never carried over (nothing to compare; "confirmed missing" may no longer be true). Identical-text versions skip the model but still need review (auto-approve is a future setting, see `future-tasks.md`).

## M7. Docs, e2e, hardening
- [x] New root README (run it, what to click, architecture, layout, data model, Redis/Postgres line, versions, decisions, tests, cuts, 10,000 documents); the brief moved to `documents/assignment-brief.md`
- [x] `tests/e2e` cross-service suite (built in M4/M6); Playwright smoke test in real Chromium (`tests/ui`, 10 journeys)
- [x] One Dockerfile per service and one-command `docker compose up` (built in M6). M7 rebuilt everything from a clean copy with `--no-cache`, on isolated ports, and checked a plain `docker compose up`
- [x] Deployment guide (`documents/deployment.md`, written but not run against a platform); the nginx upstream and DNS server became settings so the same image runs outside Compose
- [x] Hardening found while testing: configurable host ports; one shared script (`scripts/lib/stack.sh`) so every compose call has identical settings; a guard against running two stacks on the same ports
- [x] Setup in about a minute: `scripts/up.sh` creates `.env` with random secrets on the first run (nothing to edit), and the three backend images share one build stage. Measured from a clean copy: 78 s from nothing to the three sample documents extracted (52 s cold build, 26 s start), with Docker's base images already downloaded
- [x] Documentation pass: every document re-read against the code; stale statements fixed; commands run to confirm they work
- Not done: CI pipeline, live deployment, S3 and Claude verified against real services.
