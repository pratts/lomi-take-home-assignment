# Technical design (as built)

This is the deep dive behind the [README](../README.md): how the system is put together and **why**. The README is the place to start; read this when you want the reasoning, the exact rules, or the limits.

The assignment itself is in [assignment-brief.md](assignment-brief.md). Task history is in [milestones.md](milestones.md); ideas not built are in [future-tasks.md](future-tasks.md); deploying is in [deployment.md](deployment.md).

**Contents:** [1 Principles](#1-principles) · [2 Stack](#2-stack) · [3 Repository layout](#3-repository-layout) · [4 Roles and authentication](#4-roles-and-authentication) · [5 The API](#5-the-api) · [6 Storage and uploads](#6-storage-and-uploads) · [7 Extraction](#7-extraction) · [8 Versions and carry-over](#8-versions-and-carry-over) · [9 Database](#9-database) · [10 Docker](#10-docker) · [11 Frontend](#11-frontend) · [12 Configuration](#12-configuration) · [13 Known limits](#13-known-limits)

---

## 1. Principles

1. **Postgres is the system of record.** Redis only tells workers "look at this"; it can be wiped at any moment without losing data.
2. **One job per class.** The upload service verifies uploads; reading the PDF is a different class; calling the model is another. Small pieces are testable and replaceable.
3. **Failure is a state, not an exception.** Anything that goes wrong leaves a visible, retryable state with a reason, never a stuck or silently lost document.
4. **Never trust the model.** A value is kept only if the passage it quotes really appears in the document.
5. **Everything is auditable.** Reviews and runs are append-only; the extracted value is never edited.
6. **Tests live with the thing they test.** Each package tests itself; cross-service behaviour is tested from outside, in `tests/`.

## 2. Stack

| Concern | Choice | Notes |
|---|---|---|
| Monorepo | pnpm workspaces + Turborepo | `build`, `lint`, `test` run through `turbo.json` |
| API | NestJS (TypeScript) | guards for authentication and roles |
| Worker | NestJS application context + BullMQ | a separate process; scale it by running more |
| Database | Postgres 16 + Prisma | migrations are Prisma's |
| Queue | BullMQ on Redis | no RabbitMQ or Kafka |
| PDF text | `unpdf` | behind a `PdfTextExtractor` interface; no Python needed for text PDFs |
| LLM | `LlmProvider` interface: OpenAI (default) and Claude | structured output; chosen by `LLM_PROVIDER` |
| Files | `StorageAdapter`: local disk or S3 | chosen by `STORAGE_DRIVER` |
| Auth | `@nestjs/jwt`; access + refresh tokens in httpOnly cookies | no sign-up; users come from a script |
| Frontend | React + Vite + TanStack Query + React Router | a static bundle behind nginx |
| Tests | Vitest (unit and integration, against real Postgres and Redis), Playwright (real browser), `tests/e2e` (real processes) | |
| Logs | pino, to stdout and `data/logs/<service>.log` | |

**Why React and not Next.js:** all state lives on the server, there is nothing to render server-side, and a static bundle is the simplest thing to deploy independently of the API.

## 3. Repository layout

```
backend/
  api/                 NestJS REST API (also holds the generated openapi.json)
  worker/              extraction worker and recovery sweeper
  packages/
    contracts/         zod schemas and types shared by api and worker
    db/                Prisma schema, migrations, seed, the "go live" rule
    storage/           local and S3 drivers, signed upload URLs
    queue/             publishing extraction jobs
    logger/            pino setup
    config/            shared tsconfig
frontend/web/          React SPA
tests/
  e2e/                 real API + worker processes against real Postgres/Redis, mock LLM
  ui/                  Playwright against the running stack
  mock-llm/            the free rule-based stand-in for the OpenAI API
docker/                one Dockerfile per service + the nginx template
documents/             these documents + scripts/create-user
scripts/               up, down, dev, chaos-docker (+ lib/)
data/                  postgres, uploads, logs (bind-mounted)
```

**Frontend and backend are isolated.** `frontend/web` never imports from `backend/`. The web app learns the API's shape from the generated `backend/api/openapi.json` and builds its own types from it (`pnpm --filter web generate:api`). An ESLint `no-restricted-imports` rule fails the build on a cross-boundary import. `contracts` is shared only by `api` and `worker`.

## 4. Roles and authentication

**Roles** are hierarchical: **creator** can upload, review and read; **reviewer** can review and read; **read-only** can read. The role comes from the JWT, never from the request. A guard checks it on every endpoint (routes are *deny by default*: an authenticated route without a declared minimum role returns 403), and the UI also hides what would be refused.

**Cookies.** `POST /auth/login` checks the argon2 password hash and sets two httpOnly, `SameSite=Strict` cookies (`Secure` when `COOKIE_SECURE=true`, which is how it must run over HTTPS):

- access token, about 15 minutes, `Path=/`;
- refresh token, about 7 days, `Path=<COOKIE_PATH_PREFIX>/auth` (for example `/api/auth` behind the proxy), so the browser sends it only to the auth endpoints. The prefix must equal the path the browser sees.

Refresh tokens are stored hashed, rotate on every use, and belong to a family: reusing an old one revokes the whole family. `GET /auth/me` returns the user and role; the UI never decodes a token.

**CSRF:** `SameSite=Strict`, plus a guard that rejects any state-changing request carrying an `Origin` that is not in `ALLOWED_ORIGINS`.

**Users:** there is no sign-up. The `migrate` step creates one demo user per role. Add real users from your machine:

```sh
pnpm install                                   # once
( set -a; . ./.env; CREATE_USER_PASSWORD='a-long-password' \
  pnpm --filter @app/scripts create-user --email you@example.com --role reviewer )
```

**One browser origin.** `*.vercel.app` and `*.up.railway.app` are different sites, so a browser calling an API on another site would not send `SameSite=Strict` cookies (and third-party-cookie blocking breaks `SameSite=None`). The web app and `/api` must therefore appear under one origin: nginx proxies `/api` to the API in Docker; on Vercel use a rewrite; or put both under one parent domain. See [deployment.md](deployment.md).

## 5. The API

The contract is a set of zod schemas in `@app/contracts`; `backend/api/openapi.json` is generated from them when the API is built, and committed. Tests fail if the file is stale, if a route is undocumented, or if a route's documented minimum role differs from the one the controller enforces.

| Endpoint | Minimum role | Purpose |
|---|---|---|
| `POST /auth/login`, `/auth/refresh`, `/auth/logout` | public | session |
| `GET /auth/me` | read-only | who am I |
| `GET /health` | public | liveness + database reachability |
| `GET /documents?limit&offset` | read-only | list with current version, status, progress, live version number |
| `GET /documents/:id` | read-only | document, its current version's values, all versions |
| `GET /documents/:id/versions`, `GET /documents/:id/progress[?version=n]` | read-only | history; pending / approved / corrected / carried-over counts |
| `GET /versions/:id`, `GET /versions/:id/text` | read-only | any version with its reviews; the parsed text the evidence offsets refer to |
| `POST /uploads`, `POST /documents/:id/uploads`, `POST /versions/:id/complete` | creator | the signed-URL upload (section 6) |
| `POST /documents`, `POST /documents/:id/versions` | creator | multipart upload through the API (the brief's shape) |
| `POST /values/:id/review` | reviewer | `{action:"approve"}` or `{action:"correct", value, note?}` |
| `POST /versions/:id/retry` | reviewer | re-queue a failed extraction |

**Review rules**

- The status users see is derived: an upload problem (`awaiting_upload`, `rejected`) comes first, otherwise the extraction status (`queued`, `extracting`, `extracted`, `failed`).
- Reviews are **append-only and per value**. The newest one is effective; the extracted value is never changed. A correction is checked against the field type (ISO date, plain number) and must differ from the extracted value. Repeating the same decision by the same reviewer adds nothing.
- **Gaps are reviewable**: approving confirms the value is really absent; correcting fills it in. Otherwise a version with a gap could never be fully reviewed.
- **Only the latest version of a document can be reviewed** (409 otherwise). Older versions stay readable, with their reviews.
- **Going live:** when the last value of the latest version has a review, `documents.live_version_id` moves to it. An already-live version stays live if re-reviewed. Reviews of one version are serialised with a row lock, so two final reviews at the same moment cannot both think the other is still missing.

## 6. Storage and uploads

`StorageAdapter` offers `createUploadTarget({key, sizeBytes, ttlSeconds})`, `put`, `head`, `read` and `delete`.

**Signed-URL upload (what the browser uses): file bytes never pass through the API.**

1. `POST /uploads` (new document) or `POST /documents/:id/uploads` (new version) with the filename and size. The API records the version as `awaiting_upload` with an expiry and returns `{documentId, versionId, versionNo, upload:{url, method, headers, expiresAt}}`.
2. The browser `PUT`s the file to `upload.url`. The URL accepts only a body of exactly the declared size.
3. `POST /versions/:id/complete`. The API checks the stored object (it exists, the size matches, it starts with `%PDF-` and has `%%EOF`), records its sha256, marks the version `verified`, and **in one transaction** creates the job row and updates `latest_version_id`. Only then does it tell Redis. Calling `complete` again does nothing (`alreadyCompleted: true`). A failed check marks the version `rejected` and deletes the object.
4. A sweeper in the API rejects versions stuck in `awaiting_upload` past their expiry.

The multipart endpoints do the same checks and end in the same transaction, so a version gets exactly one job either way.

**Drivers.** `s3` makes a real presigned `PUT` (the bucket needs a CORS rule allowing `PUT` from the web origin). `local` imitates it: the API serves `PUT /storage/upload/<key>?exp&size&sig`, where `sig` is an HMAC over the key, expiry and size. In Docker the services share `./data/uploads`.

**Deployment constraint:** on platforms where services cannot share a disk (Railway volumes attach to one service), the API and worker cannot share local files, so a deployment must use `STORAGE_DRIVER=s3`.

## 7. Extraction

### Who owns what: Redis vs Postgres

- **Postgres holds all state:** documents, versions, values, reviews, the audit log, `extraction_jobs` (status, attempts, lease) and `extraction_runs` (prompt, raw reply, error).
- **Redis holds only BullMQ messages** (job id `extract-<versionId>`; BullMQ forbids `:` in ids). Losing them loses nothing.
- **Enqueue:** the version and job row are committed in one transaction, then the API publishes. If the publish fails, the job simply stays `queued` in Postgres.

### Claiming, leases and recovery

- **Claim:** one atomic `UPDATE ... WHERE status='queued' OR (status='running' AND lease_until < now()) RETURNING`. Of any number of workers or duplicate deliveries, exactly one wins; it sets the version to `extracting`.
- **Lease:** the winner holds a lease (`EXTRACTION_LEASE_SECONDS`, default 30) and renews it every third of that while healthy, so a slow LLM call is not mistaken for a crash. A dead worker stops renewing. The Postgres lease is the authority; BullMQ's own lock and stall timers are kept short (`QUEUE_LOCK_DURATION_MS`, `QUEUE_STALLED_INTERVAL_MS`) only so a dead worker's leftover queue entry clears in seconds.
- **Recovery sweeper** (in every worker; on boot and every `SWEEP_INTERVAL_MS`, default 30 s). Postgres wins whenever the two disagree:
  1. *A worker died mid-job* (`running`, lease expired): the job and version return to `queued` and the job is republished, replacing the dead worker's stale queue entry (BullMQ would otherwise drop the publish as a duplicate id). After `MAX_EXTRACTION_ATTEMPTS` (3) the version is marked `failed` ("worker stopped responding"), so a crash loop ends in a visible, retryable state.
  2. *Redis lost the message* (`FLUSHALL`, restart, failed publish): every `queued` job of a verified upload older than `REQUEUE_GRACE_SECONDS` (10) is published again. The grace stops the sweeper racing an API that is still mid-publish.

  Every step is a conditional update or an idempotent publish, so several sweepers can run at once.
- **Order within a document:** the claim refuses a version while an earlier version of the same document is `queued` or `extracting`, because carry-over needs the earlier values to be final. A refused job stays `queued`; when a version finishes, the worker publishes the next one, and the sweeper covers a lost wake-up. A *failed* earlier version does not block later ones.
- **Idempotent write:** `ExtractionWriter.complete` flips `extracting → extracted`, inserts the values, carried reviews and live pointer, all in one transaction, and only if the version is still `extracting`. `UNIQUE(version_id, field)` is a second line of defence. A stale worker can neither duplicate values nor overwrite a finished version.

### The pipeline

`ExtractionOrchestrator` runs: claim → read file → parse text → store `parsed_text` → (copy if identical, else) build prompt → call the model → parse reply → validate evidence → save. Each step is its own class (`JobClaimer`, `PdfTextExtractor`, `PromptBuilder`, `LlmProvider`, `parseLlmResponse`, `EvidenceValidator`, `ExtractionWriter`).

- **Parsing** stores the text on the version first, so validation and the review UI always use *that version's* text. A file with no text, an unreadable PDF, or text over `MAX_PARSED_TEXT_CHARS` fails the version with a reason (scanned PDFs are not OCR'd).
- **Prompt:** the document is wrapped in `<document>` tags, declared untrusted data, and cannot close its own tag. The model returns one entry per field: `value`, a verbatim `evidence` quote, or null plus a `reason`. Both providers use structured output; Claude uses `output_config.format` (not forced tool use) and sends no sampling parameters; OpenAI sends `temperature` only when `LLM_TEMPERATURE` is set (`.env.example` sets 0).
- **Validation (the hallucination defence):** the quote must occur in the version's parsed text after normalisation (Unicode folded, typographic quotes and dashes folded, whitespace collapsed, case kept; stray `.,;:` at the very edges of a quote are ignored, everything inside must match). The stored evidence is the document's own wording, with `evidence_start/end` offsets for highlighting. A value becomes a **gap** (value null, with a reason) when the model gave no value or no evidence, the quote is not in the document, the value is not in the declared format, or a number's digits are not in the quote. Nothing is guessed. Extra or duplicate model entries are ignored; missing ones become gaps.
- **Every attempt is recorded** in `extraction_runs` (prompt, raw reply, error); API keys are redacted from stored errors.
- **Failure is a state:** any error marks the version and job `failed` with the reason; `POST /versions/:id/retry` re-queues it (409 for anything not failed).

**Prompt lessons from real runs (`gpt-4o-mini`).** The first prompt left 7 of 16 sample fields as gaps and picked the *Bill To* company as vendor. What fixed it: a short per-field description (`FIELD_HINTS`); saying that reformatting a *value* is fine while quotes stay verbatim (it had refused `$1,985`); a worked example of a figure inside a sentence; a rule that text values are never reformatted (it had turned `INV-2025-0847` into `2025-0847`); and temperature 0. This is three small documents, not a benchmark.

## 8. Versions and carry-over

- Versions are never deleted. `documents.live_version_id` is the live one; `latest_version_id` is the newest verified upload.
- **Live = fully reviewed.** A version goes live when every value has a review (approved, corrected or carried over). One shared function, `markLiveIfFullyReviewed` in `@app/db`, is used by the API after each review and by the worker when everything carries over. A newer live version is never replaced by an older one.
- **Compared with:** the most recent earlier version of the same document that finished extracting (failed ones are skipped).
- **"Same evidence" means the same hash.** `evidence_hash` is the SHA-256 of the *normalised* quote. A document whose text shifted, was re-wrapped, or gained unrelated sentences gives the same hash for an untouched quote; an edited word, number or capital letter does not.
- **Per field** (`CarryOverPlanner`, a pure function): if the value *and* the evidence hash equal the previous version's and that value had a review, the review is copied as `carried_over`. The same reviewer is credited, `carried_from_review_id` points at the original, and a correction and its note come along. Otherwise the value is `pending`. Either way `prev_value_id` links to the previous value, so the UI can show what it was and how it had been reviewed.
- **Gaps are never carried.** With no evidence there is nothing to compare, and "confirmed missing" may no longer be true.
- **Identical text** (equal normalised text hash, so only layout changed): the model is not called. The previous values are copied (offsets recomputed for the new layout) and **still go through review**, which was a product decision; keeping their reviews is a one-flag change (`carryReviews`) for a future auto-approve setting. An `extraction_runs` row records that no model was used.
- All of it (values, carried reviews, live pointer) is written in the transaction that marks the version `extracted`, so a crash cannot leave a version half-carried.
- **A version uploaded during extraction** is queued and runs after the previous one (section 7). If the previous one was never reviewed there is nothing to carry: everything is pending, still linked to the previous values.

## 9. Database

```
documents ──< document_versions ──< extracted_values ──< reviews
users ──< refresh_tokens        document_versions ──< extraction_jobs, extraction_runs
audit_log (append-only)
```

- `users(id, email, password_hash, role)`; `refresh_tokens(user_id, family_id, token_hash, expires_at, revoked_at)`
- `documents(id, type, title, live_version_id, latest_version_id, created_by)`
- `document_versions(document_id, version_no, filename, file_key, size_bytes, sha256, upload_status, upload_expires_at, parsed_text, text_hash, status, error, uploaded_by)`: never deleted
- `extracted_values(version_id, field, value, evidence, evidence_hash, evidence_start, evidence_end, is_gap, gap_reason, prev_value_id)`: **immutable**; `UNIQUE(version_id, field)`
- `reviews(version_id, value_id, reviewer_id, action, corrected_value, note, carried_from_review_id, created_at)`: **append-only**; a composite foreign key guarantees the value belongs to `version_id`; the newest row per value is the effective review
- `extraction_jobs(version_id, status, attempts, lease_until, error)`; `extraction_runs(version_id, provider, model, prompt, raw_response, error)`
- `audit_log(actor_id, action, entity, entity_id, payload, at)`

Two reviewers may act on the same value; the newest review wins and the history is kept. There is no locking between reviewers.

## 10. Docker

`scripts/up.sh` (or `docker compose up`) starts everything; data lives in `./data`.

| Service | Built from | Role |
|---|---|---|
| `postgres`, `redis` | official images | system of record; queue |
| `migrate` | `docker/migrate.Dockerfile` | one-shot: `prisma migrate deploy` + demo users |
| `seed` | `docker/api.Dockerfile` | one-shot: version 1 of the sample documents (idempotent) |
| `api` | `docker/api.Dockerfile` | REST API on :3000, health check `GET /health` |
| `worker` | `docker/worker.Dockerfile` | extraction; `stop_grace_period: 30s` so a restart lets an in-flight job finish |
| `web` | `docker/web.Dockerfile` | nginx on :8080: serves the SPA, proxies `/api` |
| `mock-llm` | `docker/mock-llm.Dockerfile` | optional (`--profile mock`): free rule-based stand-in for the OpenAI API |

- **One Dockerfile per service**, multi-stage. The three backend images (`api`, `worker`, `migrate`) deliberately share an identical build stage, so Docker builds it once. Start-up order uses `depends_on` with health checks and `service_completed_successfully`.
- **One origin:** nginx proxies `/api/` to the API through Docker's DNS using a variable in `proxy_pass`, so the API can be restarted without restarting nginx. The upstream and DNS server are the `API_UPSTREAM` and `DNS_RESOLVER` variables of the web image, so the same image runs elsewhere. The API runs with `COOKIE_PATH_PREFIX=/api` and `STORAGE_PUBLIC_BASE_URL=<PUBLIC_URL>/api`.
- **`scripts/up.sh [service...]`** creates `.env` with random secrets on the first run, runs the containers as your user (so `./data` stays yours), and starts the mock LLM when `.env` has no `OPENAI_API_KEY`. `scripts/down.sh` stops. `scripts/chaos-docker.sh` kills and restarts workers and Redis mid-extraction and checks recovery. All three share `scripts/lib/stack.sh` so every `docker compose` call sees identical settings.
- **Ports** are configurable (`WEB_PORT`, `API_PORT`, `POSTGRES_PORT`, `REDIS_PORT`). `up.sh` and `dev.sh` refuse to run against ports another kind of stack is using, because two stacks sharing one database and queue would compete for the same jobs.
- Raw `docker compose up` (without the script) runs the containers as uid/gid 1000, which is fine on Docker Desktop and most Linux hosts.

## 11. Frontend

React 18, Vite, TanStack Query, React Router, in `frontend/web`. It calls `/api` (Vite proxy in dev, nginx in production), so cookies stay first-party.

- **Session:** `GET /auth/me` on load. On a 401 the client refreshes once (parallel requests share one refresh) and replays the request; if the refresh fails the session is over and the user goes to sign-in. 401s from login/refresh/logout are never retried.
- **Errors:** 403, 404 and server/network errors show a full-page message with a **"Go to home page"** button (plus "Try again" for server errors). 400/409/422 on an action show inline on the card. The upload page is not even rendered for non-creators.
- **Roles in the UI** (`auth/roles.ts`): creator: upload, new version, review, retry; reviewer: review, retry; read-only: read. The server enforces the same rules.
- **Live updates:** polling every 3 s, only while some document is queued, extracting or uploading; idle screens do not poll (they refetch on window focus). A status change takes seconds and matters to whoever has the page open, so streaming would add a connection type for little gain.
- **List:** sorted by what needs a human (to review, failed, processing, done) with a summary strip, so the first screen answers "what needs my attention?".
- **Detail:** values split into *Needs review*, *Carried over from the previous version* and *Reviewed*, each beside its exact quote; selecting one highlights the quote in the source text using the stored offsets; gaps show their reason; a correction shows the original struck through; changed values show what they were and how they were reviewed; older versions are read-only; a one-line summary says what the new version inherited.
- **Dev server:** `scripts/dev.sh` runs the API, worker and Vite on your machine. Because the browser reaches the API under `/api`, the script starts the API with `COOKIE_PATH_PREFIX=/api` and `STORAGE_PUBLIC_BASE_URL=http://localhost:5173/api`.

## 12. Configuration

`.env.example` lists every setting with comments; this is the map. `scripts/up.sh` creates `.env` from it with random secrets.

| Group | Variables |
|---|---|
| Database / Redis | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `DATABASE_URL`, `REDIS_URL` |
| Auth | `JWT_SECRET`, `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL`, `COOKIE_SAMESITE`, `COOKIE_SECURE`, `COOKIE_DOMAIN`, `COOKIE_PATH_PREFIX`, `ALLOWED_ORIGINS`, `SEED_USER_PASSWORD` |
| Storage | `STORAGE_DRIVER`, `STORAGE_LOCAL_DIR`, `STORAGE_SIGNING_SECRET` (local driver only), `STORAGE_PUBLIC_BASE_URL`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `MAX_UPLOAD_BYTES`, `UPLOAD_URL_TTL_SECONDS`, `UPLOAD_SWEEP_INTERVAL_MS` |
| LLM | `LLM_PROVIDER`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_BASE_URL`, `LLM_TEMPERATURE`, `LLM_TIMEOUT_MS`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` |
| Worker | `WORKER_CONCURRENCY`, `EXTRACTION_LEASE_SECONDS`, `SWEEP_INTERVAL_MS`, `MAX_EXTRACTION_ATTEMPTS`, `REQUEUE_GRACE_SECONDS`, `QUEUE_LOCK_DURATION_MS`, `QUEUE_STALLED_INTERVAL_MS`, `MAX_PARSED_TEXT_CHARS` |
| Docker | `WEB_PORT`, `API_PORT`, `POSTGRES_PORT`, `REDIS_PORT`, `PUBLIC_URL`, `MOCK_LLM_DELAY_MS`; web image: `API_UPSTREAM`, `DNS_RESOLVER` |
| Tests | `TEST_DATABASE_URL`, `TEST_REDIS_URL` |
| Misc | `LOG_DIR`, `LOG_LEVEL`, `FIXTURES_DIR` |

Relative paths in `.env` (`./data/uploads`, `./fixtures`) are relative to the repository root; the containers use absolute paths.

## 13. Known limits

**By design / left out**
- No live deployment, CI pipeline or Terraform. The deployment guide has not been run against Railway or Vercel.
- The S3 driver and the Claude adapter are tested with fakes and offline signing only. The OpenAI path has been run live, on the three sample documents.
- No login rate limiting or lockout, no sign-up, no OCR, and no locking between concurrent reviewers.
- `parsed_text` lives in Postgres, and the list endpoint is offset-paginated (the UI loads up to 200 documents); both are fine for a take-home and are the first things to change at scale (see the README).

**Things to know when running it**
- Integration tests need Postgres and Redis (`scripts/up.sh postgres redis`) and the `TEST_*` variables from `.env`. Each package creates and uses its own database (`app_test_api`, `app_test_worker`) and Redis DB, so packages can run in parallel. They skip themselves when `TEST_DATABASE_URL` is unset.
- The chaos suite (`pnpm e2e`) runs `FLUSHALL` on the Redis at `TEST_REDIS_URL`, wiping every database there. Point it at the compose Redis, not one you care about.
- The worker needs Node 22.12 or newer (it `require`s the ESM-only `unpdf`), which the images provide.
- With a real `OPENAI_API_KEY`, running the stack, `scripts/dev.sh` or the chaos scripts makes real (cheap, paid) calls. With none, the mock LLM answers by simple rules and is not a quality reference.
- If a worker freezes (rather than dies) past its lease, another may re-claim; the idempotent write still prevents duplicates or a stale overwrite, at the cost of a second model call.
- LLM quotes can differ from the PDF text in whitespace or ligatures; matching is done on normalised text and the original span is stored.
