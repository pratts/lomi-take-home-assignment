# Document review

Upload a PDF (invoice, lease, market report). An LLM extracts a fixed set of fields, **each with the exact passage it came from**. A reviewer checks every value against its quote and approves or corrects it. When a revised document arrives, **only the values whose source changed need review again**.

```sh
scripts/up.sh          # needs Docker. About a minute. Then open http://localhost:8080
```

Sign in as `reviewer@example.com`, `creator@example.com` or `reader@example.com`. The password is printed on the first run and kept in `.env` as `SEED_USER_PASSWORD`.

**More documents**

- [Technical design](documents/technical-draft.md): the reasoning and the exact rules
- [Deployment guide](documents/deployment.md): Railway, or Railway plus Vercel
- [Milestones](documents/milestones.md): what was built, in order
- [Future ideas](documents/future-tasks.md): what was left out
- [The original assignment](documents/assignment-brief.md)

**On this page**

- [Run it](#run-it)
- [What to click first](#what-to-click-first)
- [How it works](#how-it-works)
- [Repository layout](#repository-layout)
- [Data model](#data-model)
- [Extraction and failure handling](#extraction-and-failure-handling)
- [Versions and carry-over](#versions-and-carry-over)
- [Decisions the brief left open](#decisions-the-brief-left-open)
- [Tests](#tests)
- [Deployment](#deployment)
- [What I cut, and what next](#what-i-cut-and-what-next)
- [At 10,000 documents](#at-10000-documents)

## Run it

You need Docker with Compose, and nothing else.

```sh
scripts/up.sh
```

On the first run this creates `.env` with random secrets (there is nothing to edit), builds the images, starts everything, and prints the URL. It took **78 seconds** from an empty checkout on my laptop (about 52 s building, 26 s starting), with Docker's base images already downloaded; downloading them for the first time adds to that, depending on your connection.

It starts, in order: Postgres and Redis; a one-shot `migrate` (database setup and the demo users); `api`, `worker` and `web`; and a one-shot `seed` that uploads version 1 of the three sample documents from `fixtures/`, whose extraction begins at once.

**Real extraction.** With no API key in `.env`, `scripts/up.sh` starts a free local **mock** model whose answers come from simple rules. That is enough to click around, but it is not a quality reference. To use OpenAI, add your key to `.env` and apply it:

```sh
# in .env:  OPENAI_API_KEY=sk-...        (OPENAI_MODEL is already set; check it exists for your account)
scripts/up.sh worker
```

To use Claude instead, set `LLM_PROVIDER=claude`, `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`.

| Command | What it does |
|---|---|
| `scripts/up.sh [service...]` | start everything, or just the named services (`worker`, `redis`, ...) |
| `scripts/down.sh [service...]` | stop and remove the containers (your data in `./data` is kept) |
| `scripts/dev.sh` | run API, worker and web on your machine with hot reload; only Postgres and Redis use Docker |
| `scripts/chaos-docker.sh` | kill and restart the worker and Redis mid-extraction and check that it recovers. It uses your configured model, so with a real key it makes a few cheap calls; it deletes its own test documents |

- **Ports:** 8080 (web), 3000 (API), 5433 (Postgres), 6380 (Redis). If one is taken, set `WEB_PORT`, `API_PORT`, `POSTGRES_PORT` or `REDIS_PORT` in `.env`.
- **Don't run `scripts/dev.sh` and the Docker stack together.** They share the database and queue ports, so their workers would compete for the same jobs. The scripts refuse to start in that case.
- **Plain `docker compose up`** also works once `.env` exists and has `OPENAI_API_KEY` and `OPENAI_MODEL`. `scripts/up.sh` is the easier route: it also creates `.env`, starts the mock model when needed, and runs the containers as you so files in `./data` stay yours.
- **More users:** there is no sign-up. See [technical design, section 4](documents/technical-draft.md#4-roles-and-authentication) for the one-line command.

## What to click first

1. Sign in as **reviewer**. The list puts what needs a person first: the sample documents are under "to review".
2. Open the **invoice**. Each value sits beside the exact quote it came from. Click a value and its quote lights up in the source text on the right. **Approve** values, or **Correct** one (the original stays visible next to your correction). When the last value is reviewed, the version goes **live**.
3. Sign in as **creator**, open the invoice, choose **Upload new version**, and pick `fixtures/documents/invoice-001.v2.pdf`. The page says *"Compared with v1: 2 changed, 3 carried over"*. Sign in as reviewer again: only `due_date` and `total_amount` need review, each showing what it was and how it had been reviewed. Review them and v2 replaces v1 as live. v1 stays readable.
4. Sign in as **reader** (read-only). You can read everything and review nothing. Opening `/upload` shows an access error with a button back home.
5. Try to break it: `docker compose restart worker` or `docker compose kill worker` while a document is extracting, or `FLUSHALL` in Redis. Nothing is lost; the document finishes, or it shows a clear failure with a retry button.

## How it works

```
 browser ──► web (nginx :8080) ──/api──► api (NestJS :3000) ──► Postgres  (the system of record)
                                             │                     ▲
                                             └──► Redis (queue) ───┤        files: local disk, or S3
                                                      │            │        (the browser uploads straight to storage
                                                      ▼            │         with a signed URL; the bytes skip the API)
                                                   worker ─────────┘──► LLM (OpenAI or Claude)
```

1. **Upload.** The browser asks the API for a signed URL, sends the PDF straight to storage, then says "done". The API checks the file, saves the version and a job in **one database transaction**, and only then tells Redis. The upload never waits for the model. (`POST /documents` with a multipart file also works, as the brief describes.)
2. **Extract.** The worker claims the job, reads the PDF text, asks the model for the document type's fields, and **checks every quote against the text of that version**. A value whose quote is not really in the document becomes a *gap*: value empty, with a reason. Nothing is guessed.
3. **Review.** A reviewer approves or corrects each value. Reviews are only ever added, never edited; the extracted value is never changed.
4. **Revise.** A new version is compared with the previous one, and unchanged values keep their review.

**Who can do what.** *Creator*: upload, review, read. *Reviewer*: review, read. *Read-only*: read. The role comes from the login token, is checked on every endpoint, and is also reflected in the UI. Login uses an httpOnly cookie plus a rotating refresh cookie. The browser sees one origin (nginx forwards `/api`), so there is no CORS to configure.

## Repository layout

```
backend/
  api/            REST API (NestJS): login, uploads, reads, reviews. Also holds the generated openapi.json
  worker/         extraction worker (NestJS + BullMQ): parse, ask the model, validate, carry over, recover
  packages/       shared code: contracts (the API's types), db (schema, migrations), storage, queue, logger
frontend/web/     React + Vite app. Imports nothing from backend/: it only reads backend/api/openapi.json
tests/            e2e (real processes), ui (Playwright in a real browser), mock-llm (the free stand-in model)
docker/           one Dockerfile per service, plus the nginx config template
documents/        design notes, deployment guide, milestones, the original brief
scripts/          up, down, dev, chaos-docker
data/             Postgres files, uploads and logs (kept between runs)
```

**Why this split.** The brief asks for a Turborepo whose tasks do something, and leaves the boundaries to me. `backend` and `frontend` are separate trees that build, test and deploy on their own: a lint rule fails the build if the frontend imports backend code, and the only link is the generated `openapi.json`, from which the web app builds its types. `contracts` is shared by `api` and `worker`, so the two cannot disagree about a data shape. Each package tests itself; behaviour across services is tested from `tests/`. `pnpm turbo run build lint test` runs everything.

## Data model

```
documents ──< document_versions ──< extracted_values ──< reviews
   │ live_version_id  ► a version              │ prev_value_id ► the same field in the previous version
   │ latest_version_id ► a version             └ one row per (version, field)
document_versions ──< extraction_jobs, extraction_runs        users ──< refresh_tokens        audit_log
```

| Table | Holds | Why it looks like this |
|---|---|---|
| `documents` | one logical document, its `live_version_id` and `latest_version_id` | "live" and "newest" differ: a version is live only once fully reviewed |
| `document_versions` | file, size, sha256, the parsed text, upload and extraction status | never deleted; keeps the text its own evidence refers to, so v1's screen still works after v2 exists |
| `extracted_values` | field, value, **evidence**, offsets, evidence hash, gap and reason, link to the previous version's value | **immutable** after extraction; one row per field per version, so a second run is harmless |
| `reviews` | which value and **version**, reviewer, approved / corrected / carried over, the corrected value, a note | append-only; the newest row per value is the effective one; carry-over is just another row pointing at the review it came from |
| `extraction_jobs` | status, attempts, a lease, the error | the durable record of work; Redis is only told about it |
| `extraction_runs` | the full prompt, the raw reply, the model, any error, per attempt | so any extraction can be debugged afterwards |
| `audit_log` | who did what | logins, uploads, reviews, retries |

## Extraction and failure handling

**The rule:** Redis *coordinates* work; everything that must survive (jobs, values, reviews, outcomes a user can see) is in Postgres. Redis can be wiped at any moment without losing anything.

- **Starting work.** The job row is written with the version in one transaction; Redis is told afterwards. If that fails, the job just stays `queued` in Postgres.
- **Taking work.** A single atomic database update decides who runs a job, so duplicate messages or several workers cannot run the same version twice. The winner holds a 30-second **lease** and renews it while healthy.
- **Saving work.** The values, any carried-over reviews, the new status and the live pointer are saved in **one transaction**, and only if the version is still `extracting`. Running a version twice by any route cannot duplicate values.
- **Healing.** Every worker runs a sweeper (at start-up and every 30 s). A job whose lease expired (the worker died) goes back in the queue; after 3 lost attempts it becomes visibly **failed** with a retry button. Any job that is queued in Postgres but missing from Redis is published again.
- **Failure is a state.** A model or parsing error leaves the document `failed` with the reason shown; `Retry` re-queues it.

| What goes wrong | What happens |
|---|---|
| The worker is killed, or `docker compose restart worker`, mid-extraction | the lease expires (within 30 s) and a worker finishes it; no duplicates |
| Redis is flushed or restarted | the sweeper republishes every queued job from Postgres |
| A worker keeps dying on one document | after 3 attempts it is `failed`: "worker stopped responding", with a retry button |
| The model is down or answers with garbage | `failed` with the reason; retry when ready |
| The API crashes between saving and telling Redis | the job is `queued` in Postgres; the sweeper publishes it |
| A version is extracted twice (retry, impatient click, recovery) | the second claim is refused, or its write does nothing |

These are exercised, not just described: `tests/e2e` and `scripts/chaos-docker.sh` do each one against real processes and containers.

## Versions and carry-over

- A value keeps its review when the extracted value is the same **and** the evidence it came from is the same. "Same evidence" compares a fingerprint of the *normalised* quote (Unicode, quote marks and dashes folded; spaces and line breaks collapsed; capitalisation kept). A document whose text merely moved, re-wrapped, or gained unrelated sentences keeps its reviews. An edited word, number or capital letter does not.
- A changed value goes back to **pending** and keeps a link to the old one, so the screen says *"It was 2025-10-14 (approved by …)"*. Nothing from an old version is deleted.
- **Gaps are never carried over**: with no evidence there is nothing to compare, and "confirmed missing" may no longer be true.
- **Identical text** (only the layout changed): the model is skipped and the values are copied, but they **still go to review**. Auto-approving them is a planned setting, not built.
- A version goes **live** the moment its last value has a review; if everything carried over, that is immediately. Only the latest version can be reviewed.
- **A version uploaded while the previous one is still extracting** waits and runs after it (the order is enforced when work is claimed), so the comparison always sees final values.

## Decisions the brief left open

| Decision | Choice | Why |
|---|---|---|
| A correction: replace the value, or sit beside it? | **Beside it**: a review record; the effective value is derived | the model's output stays auditable; "what it said" and "what a person decided" are both always visible |
| A new version arrives mid-extraction | **Queue it**, strictly in order per document | carry-over needs the previous values to be final; rejecting loses work; superseding discards a half-reviewed history |
| What "unchanged" means | same value **and** same fingerprint of the normalised quote | robust to layout shifts, strict about content |
| Where to parse | once, stored on the version | validation and highlighting always use *that version's* text |
| How the UI updates | **polling** every 3 s, only while something is processing | a status change takes seconds and matters to whoever has the page open; streaming would add a connection type for little gain |
| Frontend | **React + Vite**, not Next.js | all state is on the server, nothing needs rendering there, and a static bundle behind nginx is the simplest to deploy on its own |
| Auth | httpOnly cookies, one origin through nginx | page scripts can never read the tokens; no CORS |
| Gaps | reviewable (confirm missing, or fill in); never carried | otherwise a version with a gap could never go live |
| Model | a provider interface; **OpenAI by default**, Claude included; structured output; temperature 0 | the brief asks for both |
| Files | local and S3 behind one interface; browsers upload by signed URL | the same code runs locally and deployed |

## Tests

You need Node 22+ and pnpm 9 (`corepack enable` provides it). The integration tests use the Postgres and Redis from the stack.

```sh
scripts/up.sh postgres redis
pnpm install
pnpm turbo run build lint test      # unit + integration tests in every package
pnpm e2e                            # real API and worker processes: restarts, kills, FLUSHALL, versions (mock model)
pnpm ui                             # real Chromium against the running stack (start it with scripts/up.sh and no API key;
                                    #   once: pnpm --filter @app/ui-smoke install:browser)
scripts/chaos-docker.sh             # kill and restart the worker and Redis in the real containers
```

I tested what is most likely to break: the evidence check (made-up, reworded and badly formatted values), the claim, lease and recovery logic and the idempotent write, upload checks and signed URLs, the role check on every route, the carry-over rules, and each state of the review screen. A test fails if `openapi.json` is out of date, if a route is undocumented, or if its documented role differs from the enforced one. Integration tests use real Postgres and Redis, not mocks.

## Deployment

Not deployed, so there is no live link. [`documents/deployment.md`](documents/deployment.md) explains Railway, or Railway plus Vercel, but I have not run it. The three things that matter: services that do not share a disk **must use S3**; the browser must see the web app and `/api` as **one origin** (cookies); and `COOKIE_SECURE=true` over HTTPS.

## What I cut, and what next

Left out on purpose:
- **No live deployment, CI pipeline or Terraform.** The images and the compose file are the deliverable; the deployment guide is untested against a real platform.
- **S3 and Claude are tested only with fakes and offline signing**, not against a real bucket or a live Claude call. OpenAI was run live.
- **No login rate limiting, sign-up, OCR, or locking between reviewers** (two reviewers can both act; the last review wins and the history is kept). A scanned PDF fails visibly with "no extractable text".
- **Not built:** auto-approving identical documents; keeping a "confirmed missing" gap when the surrounding text is provably unchanged; comparing against the last *live* version instead of the previous one.

**Quality note.** I ran `gpt-4o-mini` live on the three samples. My first prompt left 7 of 16 fields empty and picked the *Bill To* company as the vendor. Short per-field descriptions, a rule that a value may be reformatted while quotes stay verbatim, a worked example, and temperature 0 fixed that: 15 of 16 fields correct, and the 16th (median household income) genuinely isn't in the document. That is three small documents, not a benchmark. Re-check quality when you change the model or add document types.

## At 10,000 documents

- **List and search:** keyset pagination and server-side filters ("needs review") with indexes. Today it is offset-based and the UI loads up to 200 documents.
- **Progress counts** are computed on each request; at scale, keep a counter per version and update it inside the review transaction.
- **Parsed text and files:** move parsed text to object storage, use S3 only (no shared disk), and add lifecycle rules for old versions.
- **Workers and the queue:** add workers (the claim already makes that safe); rate-limit per provider and back off on 429s; batch or route to a cheaper model; add per-tenant concurrency limits. The sweeper's republish scan needs an index on `(status, updated_at)` and a cursor.
- **Redis** persistence would only be a latency optimisation, since Postgres is the source of truth.
- **`audit_log` and `extraction_runs`** grow fastest: partition by month, archive old rows, and compress stored prompts (they repeat the document).
- **Updates:** replace polling with server-sent events or websockets once many people watch many documents.
- **Auth:** a real identity provider, plus rate limiting and lockout.
