# Milestones and Tasks

Each milestone is independently testable and deployable. Order matters. M0-M5 alone are a complete, demoable submission; later items are deliberate cuts if time runs out.

Mark tasks `[x]` as they are completed.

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
- [x] Argon2 password hashing; `documents/scripts/create-user`; seed one user per role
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
- Tests: expired lease reset, missing-in-Redis re-enqueue.

- Still to do for the Docker variant (M7): run the same scenarios with `docker compose restart worker` once the app images exist.

## M5. Review API and UI
- [ ] `GET /documents`, `GET /documents/:id`, `POST /values/:id/review`, `GET /documents/:id/progress`, version history
- [ ] `openapi.json` generation; web types generated from it
- [ ] React app: login, document list (status, version, progress), detail (value beside quote, highlight), approve/correct (value + optional note), gaps with reasons
- [ ] Role-based components; 403 page with "Go home"; API client handling 401 (refresh + retry), 403, 404, 409, 5xx
- [ ] Polling via TanStack Query while documents are queued/extracting
- Tests: review authorization per role, UI role gating.

## M6. Versions and carry-over
- [ ] Evidence normalization and hashing; `CarryOverService`
- [ ] Identical-text path (no LLM, copy as carried over, still reviewed)
- [ ] Live-pointer rules (live only when fully reviewed)
- [ ] Queue a version arriving mid-extraction
- [ ] UI: carried-over vs pending, previous value and review beside changed values
- Done when: uploading `invoice-001.v2.pdf` leaves exactly the two changed fields pending.

## M7. Docs, e2e, hardening
- [ ] New root README (description, deployment, code structure, DB structure, milestones, risks); move the brief to `documents/assignment-brief.md`
- [ ] `tests/e2e` cross-service suite; Playwright smoke test
- [ ] Dockerfile per service; one-command `docker compose up` runs migrations and seeds
- [ ] Deployment notes (Railway + Vercel or Railway), "what changes at 10,000 documents"
- Cut first if short on time: S3 adapter polish, Playwright, Claude adapter.
