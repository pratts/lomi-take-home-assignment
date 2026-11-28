# Document review: PDF in, LLM extraction, human review, versions

Upload a PDF (invoice, lease, market report). An LLM extracts a fixed set of fields, **each with the exact passage it came from**. A reviewer checks every value against its quote and approves or corrects it. When a revised document arrives, only the values whose evidence changed need review again.

The assignment brief is in [`documents/assignment-brief.md`](documents/assignment-brief.md); design notes and the reasoning behind each choice are in [`documents/technical-draft.md`](documents/technical-draft.md).

- [Run it](#run-it) · [What to click first](#what-to-click-first) · [How it works](#how-it-works) · [Repository layout](#repository-layout) · [Data model](#data-model)
- [Extraction: what lives in Redis, what lives in Postgres](#extraction-what-lives-in-redis-what-lives-in-postgres) · [Versions and carry-over](#versions-and-carry-over)
- [Decisions the brief left open](#decisions-the-brief-left-open) · [Tests](#tests) · [Deployment](#deployment) · [What I cut, and what next](#what-i-cut-and-what-next) · [At 10,000 documents](#at-10000-documents)

## Run it

You need Docker (with Compose). Nothing else.

```sh
cp .env.example .env
# edit .env: set POSTGRES_PASSWORD, JWT_SECRET, STORAGE_SIGNING_SECRET, SEED_USER_PASSWORD
#   (JWT_SECRET and STORAGE_SIGNING_SECRET need 32+ characters, e.g. `openssl rand -hex 24`)
# optional: OPENAI_API_KEY and OPENAI_MODEL for real extraction

scripts/up.sh          # builds the images and starts everything, then prints the URL
```

Open **http://localhost:8080**. `docker compose up` works too when `OPENAI_API_KEY` and `OPENAI_MODEL` are set; `scripts/up.sh` additionally runs the containers as your user (so `./data` stays yours) and, **when there is no API key, starts a free local mock LLM** whose answers come from simple rules, not a model. The mock is for clicking around without a key; it is not a quality reference.

It starts, in order: Postgres and Redis; a one-shot `migrate` (migrations + demo users); `api`, `worker`, `web`; and a one-shot `seed` that uploads version 1 of the three sample documents from `fixtures/` (extraction begins at once).

| Command | Does |
|---|---|
| `scripts/up.sh [service...]` | start everything, or just the named services (`redis`, `postgres`, `worker`, ...) |
| `scripts/down.sh [service...]` | stop and remove (data in `./data` is kept) |
| `scripts/dev.sh` | run API, worker and Vite on your machine (hot reload) with only Postgres/Redis in Docker |
| `scripts/chaos-docker.sh` | kill and restart the worker and Redis mid-extraction and check that it recovers |

Host ports are 8080 (web), 3000 (API), 5433 (Postgres), 6380 (Redis); change them with `WEB_PORT`, `API_PORT`, `POSTGRES_PORT`, `REDIS_PORT` in `.env` if something else uses them. Don't run `scripts/dev.sh` and the Docker stack at the same time: they share the database and queue ports, and the scripts will refuse to.

Demo users (password = `SEED_USER_PASSWORD`): `creator@example.com`, `reviewer@example.com`, `reader@example.com`. Add more with `documents/scripts/create-user.ts` (there is no sign-up).

## What to click first

1. Sign in as **reviewer**. The list is sorted by what needs a human: the three sample documents are at the top under "to review".
2. Open the **invoice**. Each value sits beside the exact quote it came from; click a value and the quote lights up in the source text on the right. Approve the values, **Correct** one (the original stays visible beside your correction), and when the last one is reviewed the version goes **live**.
3. Sign in as **creator**, open the invoice, **Upload new version**, choose `fixtures/documents/invoice-001.v2.pdf`. The page says *"Compared with v1: 2 changed, 3 carried over"*. Sign in as reviewer again: only `due_date` and `total_amount` need review, each showing what it was and how it had been reviewed. Review them and v2 replaces v1 as live; v1 stays readable.
4. Sign in as **reader** (read-only): you can read everything and review nothing; opening `/upload` shows an access error with a button home.
5. Try breaking it: `docker compose restart worker` or `docker compose kill worker` while a document is extracting, or `FLUSHALL` in Redis. Nothing is lost; the document finishes or is visibly retryable.

## How it works

```
 browser ──► web (nginx :8080) ──/api──► api (NestJS :3000) ──► Postgres  (system of record)
                                             │                    ▲
                                             └──► Redis (BullMQ) ─┤        files: local disk or S3
                                                      │           │        (browser uploads straight to storage
                                                      ▼           │         via a signed URL; bytes skip the API)
                                                   worker ────────┘──► LLM (OpenAI or Claude)
```

1. **Upload.** The browser asks the API for a signed URL, `PUT`s the PDF straight to storage, then calls `complete`. The API verifies the bytes (it is a PDF, the declared size, the trailer), writes the version and a job row in **one transaction**, and only then tells Redis. `POST /documents` (multipart) exists too, as the brief describes. The upload never waits for the model.
2. **Extract.** The worker claims the job, parses the PDF, stores the parsed text on the version, asks the model for the type's fields (structured output), and **validates every quote against that version's text**. A value whose quote is not in the document becomes a *gap* (value null, with a reason), never a guess.
3. **Review.** A reviewer approves or corrects each value. Reviews are append-only; the extracted value is never edited.
4. **Re-extract.** A new version is compared with the previous one; unchanged values keep their review.

Roles (from the JWT, enforced on every endpoint and mirrored in the UI): **creator** can upload, review and read; **reviewer** can review and read; **read-only** can read. Auth is an httpOnly access cookie plus a rotating refresh cookie; the browser sees one origin (nginx proxies `/api`), so there is no CORS and CSRF is handled by `SameSite=Strict` plus an `Origin` check.

## Repository layout

```
backend/
  api/            NestJS REST API: auth, uploads, reads, reviews, health  (+ openapi.json, generated)
  worker/         NestJS BullMQ consumer: parse, LLM, validate, carry over, recover
  packages/
    contracts/    zod schemas and types shared by api and worker (the API contract)
    db/           Prisma schema, migrations, seed, the "go live" rule
    storage/      local-disk and S3 drivers behind one interface (signed upload URLs)
    queue/        publishing extraction jobs (shared by api and worker)
    logger/       pino to stdout and data/logs
frontend/web/     React + Vite SPA. Imports NOTHING from backend/: it only reads backend/api/openapi.json
tests/
  e2e/            real API + worker processes, mock LLM: restarts, kills, FLUSHALL, versions
  ui/             Playwright (real Chromium) against the running stack
  mock-llm/       the free rule-based stand-in for the OpenAI API
docker/           one Dockerfile per service + the nginx template
documents/        design notes, milestones, deployment, the original brief, create-user script
scripts/          up / down / dev / chaos-docker
data/             postgres, uploads, logs (bind-mounted by compose)
```

**Why this split.** The brief asks for Turborepo with pipelines that do something and leaves the boundaries to me. `backend` and `frontend` are separate trees that can be built, tested and deployed independently (a lint rule fails the build if the frontend imports backend code; the only link is the generated `openapi.json`, from which the web app generates its types). `contracts` is shared by `api` and `worker` so the two services cannot disagree about a shape. Each service has its own unit tests; cross-service behaviour lives in `tests/`. `turbo run build lint test` runs the lot.

## Data model

```
documents ──< document_versions ──< extracted_values ──< reviews
   │  live_version_id ─► a version             │  prev_value_id ─► the same field in the previous version
   │  latest_version_id ─► a version           └─ UNIQUE (version_id, field)
   └─ type, title                          document_versions ──< extraction_jobs, extraction_runs
users ──< refresh_tokens       audit_log (append-only)
```

| Table | Holds | Why it is shaped this way |
|---|---|---|
| `documents` | one logical document; `live_version_id`, `latest_version_id` | "live" and "newest" are different things: a version is live only once fully reviewed |
| `document_versions` | file key, size, sha256, `parsed_text`, `text_hash`, `upload_status`, `status` | never deleted; carries the text its own evidence offsets refer to, so v1's review UI still works after v2 exists |
| `extracted_values` | field, value, **evidence**, offsets, `evidence_hash`, gap + reason, `prev_value_id` | **immutable** after extraction; `UNIQUE(version_id, field)` makes a second run harmless |
| `reviews` | value, **version**, reviewer, `approved / corrected / carried_over`, corrected value, note, `carried_from_review_id` | append-only; the newest row per value is the effective review; composite FK guarantees the value belongs to `version_id`; carry-over is just another review row with a pointer to its origin |
| `extraction_jobs` | status, attempts, **lease**, error | the durable record of work; Redis is only told about it |
| `extraction_runs` | full prompt, raw reply, provider, model, error per attempt | so any extraction can be debugged |
| `audit_log` | who did what | logins, uploads, reviews, retries |

## Extraction: what lives in Redis, what lives in Postgres

**The line:** Redis *coordinates* work; everything that must survive (jobs, values, reviews, outcomes a user can see) is in Postgres. Redis can be wiped at any moment without losing a byte of data.

- **Enqueue.** The version, its job row and the "verified" flag are written in one Postgres transaction. Then the API publishes to Redis. If that publish fails, the job stays `queued` in Postgres.
- **Claim.** One atomic `UPDATE ... WHERE status='queued' OR (running AND lease expired) RETURNING`: of any number of workers (or duplicate deliveries), exactly one wins. The winner holds a **lease** (30 s) and renews it while healthy.
- **Write.** Values, carried-over reviews, the `extracted` status and the live pointer are saved in **one transaction**, guarded by "the version must still be `extracting`", with `UNIQUE(version_id, field)` behind it. Running the same version twice, by any route, cannot duplicate values.
- **Heal.** Every worker runs a sweeper (boot + every 30 s): a `running` job whose lease expired (worker died) goes back to the queue, and after 3 lost attempts becomes **visibly failed and retryable**; every `queued` job missing from Redis (FLUSHALL, restart, failed publish) is published again. It also replaces the dead worker's stale queue entry, which BullMQ would otherwise drop as a duplicate.
- **Failure is a state.** An LLM or parse error marks the version and job `failed` with the reason; `POST /versions/:id/retry` re-queues it.

| What goes wrong | What happens |
|---|---|
| Worker killed / `docker compose restart worker` mid-extraction | lease expires (≤30 s), a worker re-claims, finishes; no duplicates |
| `FLUSHALL` or Redis restart | sweeper republishes every queued job from Postgres |
| Worker keeps dying on one document | after 3 attempts: `failed`, "worker stopped responding", retry button |
| LLM outage / malformed reply | `failed` with the reason; retry when ready |
| API crashes between the DB write and the publish | job is `queued` in Postgres; sweeper publishes it |
| Same version extracted twice (retry, impatient click, recovery) | the second claim is refused or its write is a no-op |

These are exercised, not just described: `tests/e2e` and `scripts/chaos-docker.sh` do each of them against real processes and containers.

## Versions and carry-over

- A value's review is **kept** when the extracted value is the same **and** the evidence it came from is the same. "Same evidence" compares a hash of the *normalized* quote (Unicode folded, typographic quotes/dashes folded, whitespace and line breaks collapsed, case kept). So a document whose text merely shifted, re-wrapped, or gained unrelated sentences keeps its reviews; an edited word, number or capitalisation does not.
- A changed value goes back to **pending** and keeps a link to the previous version's value, so the UI shows *"It was 2025-10-14 (approved by …)"* beside it. Nothing from the old version is deleted.
- **Gaps are never carried.** With no evidence there is nothing to compare, and "confirmed missing" may no longer be true.
- **Identical text** (only layout changed): the model is skipped, the values are copied, and they **still go through review** (auto-approving them is a planned setting, not built).
- A version goes **live** the moment its last value has a review; if everything carried over, that is immediately. Only the latest version can be reviewed.
- **A version uploaded while the previous one is still extracting** is queued and runs after it (per-document ordering is enforced in the claim), so the comparison always sees final values.

## Decisions the brief left open

| Decision | Choice | Why |
|---|---|---|
| Correction: replace or annotation | **Annotation**: a review row beside the untouched value; the effective value is derived | the model's output stays auditable; "what it said / what a human decided" are both always visible |
| New version while the previous is extracting | **Queue it**, strictly in order per document | carry-over needs the previous values to be final; rejecting loses work, superseding discards a half-reviewed history |
| What "unchanged" means | value equal **and** hash of normalized evidence equal | robust to layout shifts, strict about content (see above) |
| Where to parse | once, stored per version (`parsed_text`) | validation and highlighting always use *that version's* text |
| Live updates | **polling**, every 3 s, only while something is queued/extracting | a status change takes seconds and matters to whoever has the page open; SSE would add a long-lived connection type for little gain |
| Frontend | **React + Vite**, not Next | all state is server-side, there is no SSR need, and a static bundle behind nginx is simplest to deploy independently |
| Auth | httpOnly cookies, same-origin via nginx | tokens are never readable by page scripts; no CORS |
| Reviews belong to | the value, with `version_id` on every row | per-value decisions, cheap "all reviews of this version" |
| Gaps | reviewable (confirm missing / fill in); never carried | otherwise a version with a gap could never go live |
| LLM | provider interface; **OpenAI default** (`LLM_PROVIDER`), Claude adapter included; structured output; temperature 0 | the brief asks for both |
| Files | `local` and `s3` drivers behind one interface; uploads via signed URL | the same code works locally and deployed |

## Tests

```sh
pnpm install
pnpm turbo run build lint test     # unit + integration, every package (needs Postgres and Redis for the integration tests: docker compose up -d postgres redis)
pnpm e2e                           # real API + worker processes: restarts, SIGKILL, FLUSHALL, versions (mock LLM)
pnpm ui                            # Playwright/Chromium against the running stack (scripts/up.sh with no API key; first: pnpm --filter @app/ui-smoke install:browser)
scripts/chaos-docker.sh            # kill/restart worker and Redis in the real containers
```

I tested what is most likely to break: the evidence validator (hallucinated, paraphrased, mis-formatted values), the claim/lease/sweeper logic and the idempotent write, upload verification and signed URLs, role checks on every route, the carry-over rules, and the review screen's states. A test fails if `openapi.json` is stale, if a route is undocumented, or if its documented role differs from the one enforced. The integration tests use real Postgres and Redis, not mocks.

## Deployment

Not deployed (no live link). `documents/deployment.md` has the steps for Railway (all services) or Railway + Vercel. The constraints that matter: services that don't share a disk **must use `STORAGE_DRIVER=s3`**; the browser must see the web app and `/api` as **one origin** (cookies); `COOKIE_SECURE=true` over HTTPS.

## What I cut, and what next

Cut deliberately:
- **No live deployment, CI pipeline, or Terraform.** The images and compose file are the deliverable; the deployment doc is untested against Railway.
- **S3 and Claude paths are verified only with fakes/offline signing**, not against a real bucket or a live Claude call. OpenAI was run live (see below).
- **No login rate limiting, no user management or sign-up, no concurrent-reviewer locking** (two reviewers can both act; the last review wins and the history is kept).
- **No OCR** (a scanned PDF fails visibly with "no extractable text").
- Auto-approve for identical documents; carrying a "confirmed missing" gap when the text around it is provably unchanged; comparing against the last *live* version rather than the previous one.

Quality note: I ran `gpt-4o-mini` live. My first prompt left 7 of 16 fields as gaps and picked the *Bill To* company as vendor; per-field hints, a rule that reformatting a value is fine but quotes are verbatim, a worked example, and temperature 0 fixed it on the samples (15 of 16 fields correct, the 16th genuinely absent). That is three small documents, not a benchmark; re-check quality when changing model or document types.

## At 10,000 documents

- **List/search:** keyset pagination and server-side filters ("needs review") with indexes; today it is offset-based and the UI sorts one page.
- **Progress counts** are computed per request with a lateral join; at scale keep per-version counters updated in the review transaction.
- **`parsed_text` and files:** move parsed text to object storage; S3 only (no shared disk); lifecycle rules for old versions.
- **Queue and workers:** scale workers horizontally (the claim already makes that safe); per-provider rate limiting and backoff on 429s; batch/cheaper-model routing; per-tenant concurrency. The sweeper's republish scan needs an index on `(status, updated_at)` and a cursor.
- **Redis** with persistence is a latency optimisation, not a requirement, since Postgres is the source of truth.
- **`audit_log` and `extraction_runs`** grow fastest: partition by month and archive; compress stored prompts (they repeat the document).
- **Updates:** replace polling with SSE or websockets once many users watch many documents.
- **Auth:** a real identity provider, rate limiting and lockout.
