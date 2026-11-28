# Technical Draft

Status: approved plan, pre-implementation. Source of truth for design decisions; update it when a decision changes.
Problem statement: see the root `README.md` (assignment brief) and `jd.md`.

## 1. Principles

1. Work is split into small, verifiable tasks grouped into milestones. Each milestone is testable and deployable (`milestones.md`).
2. DRY and SOLID. Each class or method does exactly what its name says (e.g. the upload service verifies uploads; reading the PDF is a different class).
3. Modular code with unit tests inside each service and E2E tests outside all services (`tests/e2e`).
4. Postgres is the system of record. Redis only coordinates work and can be flushed at any time without losing data.
5. Every state change is auditable.

## 2. Stack

| Concern | Choice | Notes |
|---|---|---|
| Monorepo | pnpm workspaces + Turborepo | `build`, `test`, `lint` wired through `turbo.json` |
| API | NestJS (TypeScript) | JWT + role guards |
| Worker | Separate NestJS app | BullMQ consumer; deployed and scaled independently |
| DB | Postgres 16 + Prisma | Partial indexes via raw SQL migrations |
| Queue | BullMQ on Redis | No RabbitMQ/Kafka |
| PDF text | `unpdf` (Node) | Behind a `PdfTextExtractor` interface. Python skipped for now. |
| LLM | `LlmProvider` interface, OpenAI and Claude adapters | `LLM_PROVIDER=openai` default. Structured output. |
| Storage | `StorageAdapter`: `local` and `s3` drivers | `STORAGE_DRIVER` env |
| Auth | `@nestjs/jwt`, access + refresh tokens in httpOnly cookies | No registration; users created by script |
| Frontend | React + Vite + TanStack Query | Static build behind nginx. Next.js rejected: no SSR need, all state is server-side. |
| Tests | Vitest/Jest (unit, per service), Supertest + Testcontainers (API), Playwright (UI smoke), `tests/e2e` (cross-service) | |
| Logs | pino to stdout and `data/logs/<service>.log` | |
| Ops | One `docker-compose.yml`, a Dockerfile per service, `scripts/up.sh [service...]` | |

## 3. Repository layout

```
backend/
  api/                 NestJS REST API
  worker/              NestJS BullMQ consumer, recovery sweeper
  packages/
    contracts/         zod DTOs and shared types (backend only)
    db/                Prisma schema, migrations, seed
    config/            shared tsconfig / eslint
frontend/
  web/                 React + Vite SPA (imports nothing from backend/)
documents/             technical docs, scripts/create-user
tests/e2e/             cross-service tests
docker/                one Dockerfile per service (api, worker, web, migrate)
data/                  postgres/, uploads/, logs/  (gitignored, .gitkeep kept)
scripts/               up.sh, down.sh, chaos tests
docker-compose.yml
turbo.json
```

### Frontend / backend isolation
- `frontend/web` never imports from `backend/*`. `contracts` is shared only by `api` and `worker`.
- The web app learns the API shape from a committed `openapi.json` that Nest generates on build. The web app generates its own types from it (`openapi-typescript`). That file is the only link between the two sides.
- A lint rule (`no-restricted-imports` or `dependency-cruiser`) in the `lint` pipeline fails the build on a cross-boundary import.
- Each side has its own Dockerfile and can be deployed independently, but one `docker compose up` starts everything.

## 4. Roles and endpoint access

Roles are hierarchical: `creator` can also review and read; `reviewer` can also read; `read_only` can only read values. The role comes from the JWT (never from the request body) and is validated by a guard on every endpoint, in addition to the UI hiding actions.

| Endpoint | Minimum role |
|---|---|
| `POST /documents`, `POST /documents/:id/versions` (multipart), `POST /uploads`, `POST /documents/:id/uploads`, `POST /versions/:id/complete` | creator |
| `POST /values/:id/review`, `POST /versions/:id/retry` | reviewer |
| `GET /documents`, `GET /documents/:id`, `GET /documents/:id/progress`, version history | read_only |
| `POST /auth/login`, `/auth/refresh`, `/auth/logout`, `GET /auth/me` | public / authenticated |

## 5. Authentication and cookies

- `POST /auth/login` checks email + argon2 password hash and sets two cookies, both `HttpOnly; Secure; SameSite=Strict`:
  - access token: ~15 min, `Path=/`.
  - refresh token: ~7 days, `Path=<COOKIE_PATH_PREFIX>/auth` (e.g. `/api/auth` behind the proxy), so it is only sent to the auth endpoints (refresh and logout). The prefix must match the path the browser sees.
- Refresh tokens are stored hashed in `refresh_tokens`, rotate on every use, and belong to a family. Reusing a rotated token revokes the whole family. Logout revokes.
- `GET /auth/me` returns user and role. The UI never decodes the token.
- `AuthCookieService` has two methods: `set(res, tokens)` and `clear(res)`. The JWT strategy reads only the cookie.
- CSRF: `SameSite=Strict` plus an Origin guard that rejects unsafe methods whose `Origin` is not in `ALLOWED_ORIGINS`.
- UI: on 401 it calls refresh once and retries, otherwise goes to login. 403 shows an error page with a "Go home" button. 404, 409 and 5xx are handled in the same API client.
- No registration. Users are created with `documents/scripts/create-user` (`pnpm create-user --email --role`). The migrate step seeds one user per role for demos.
- Cookie settings are env-driven: `COOKIE_SAMESITE`, `COOKIE_SECURE`, `COOKIE_DOMAIN`, `ALLOWED_ORIGINS`.

### Cookies and deployment (Railway / Vercel)
`*.vercel.app` and `*.up.railway.app` are on the Public Suffix List, so a browser calling the API directly on another domain is cross-site: `SameSite=Strict` cookies would not be sent, and third-party-cookie blocking breaks `SameSite=None` as well. The browser must see one origin:

| Option | How | Verdict |
|---|---|---|
| A. Frontend on Railway | nginx container proxies `/api` to the API over the private network | Recommended; identical to local compose |
| B. Frontend on Vercel | `vercel.json` rewrite of `/api/*` to the Railway API URL | Works; verify uploads with a deployed test because proxied body limits are unverified |
| C. Custom domain | `app.x.com` + `api.x.com` with `Domain=.x.com` | Works if a domain is owned |

## 6. Storage and upload

`StorageAdapter`: `createUploadTarget(key, maxSize, ttl)`, `head(key)`, `read(key)`, `exists(key)`.

Primary flow (signed URL, so file bytes never pass through the API):
1. Creator calls `POST /uploads` (new document: type, title, filename, sizeBytes) or `POST /documents/:id/uploads` (new version: filename, sizeBytes). The API inserts the document/version with `upload_status=awaiting_upload` and an `upload_expires_at`, and returns `{ documentId, versionId, versionNo, upload: { url, method, headers, expiresAt } }`.
2. Client `PUT`s the file to `upload.url`. The URL only accepts a body of exactly the declared size.
3. Client calls `POST /versions/:id/complete`. The API checks the object (exists, size matches, `%PDF-` header, `%%EOF` trailer), records sha256, sets `verified`, and in one transaction creates the job row and updates `latest_version_id`; then it publishes to the queue. Calling it again is a no-op (`alreadyCompleted: true`). A failed check marks the version `rejected` (reason in `error`) and deletes the object.
4. A sweeper rejects versions stuck in `awaiting_upload` past `upload_expires_at` (currently run inside the API every `UPLOAD_SWEEP_INTERVAL_MS`; may move to the worker).

Second path (brief-compatible, separate routes): multipart `POST /documents` (fields `type`, optional `title`, `file`) and `POST /documents/:id/versions` (field `file`). The API verifies the bytes, writes them through the adapter, and commits. Both paths end in the same `commitVerified` transaction, so the job row is written exactly once per version.

If Redis is down at enqueue time the request still succeeds: the job row is `queued` in Postgres and the recovery sweeper (M4) publishes it later. Queue job ids are `extract-<versionId>` (BullMQ forbids `:`).

Drivers:
- `s3`: real presigned PUT; the bucket needs a CORS rule allowing `PUT` from the frontend origin.
- `local`: the API serves `PUT /storage/upload/:key?exp=...&sig=...` where `sig` is an HMAC over key, expiry and max size. Same contract as S3, dev-only stand-in. Shared volume `./data/uploads` between services in compose.

Deployment constraint: Railway volumes attach to a single service, so the API and worker cannot share a local filesystem there. The deployed system must use `STORAGE_DRIVER=s3` (S3, R2 or another S3-compatible bucket).

## 7. Extraction coordination (Redis vs Postgres)

- Postgres holds all state: documents, versions, values, reviews, audit log, `extraction_jobs` (status, attempts, lease expiry, error), `extraction_runs` (prompt, raw response, provider, model).
- Redis holds only BullMQ job messages and is disposable.
- Enqueue: version row + job row are written in one DB transaction, then the job is added to BullMQ with the deterministic id `extract-<versionId>`.
- Worker claims a job with `UPDATE ... WHERE status='queued' RETURNING` and takes a lease. A concurrent run exits.
- **Leases:** claiming a job sets `lease_until = now + EXTRACTION_LEASE_SECONDS` and `attempts += 1`. While the worker is healthy a heartbeat renews the lease every third of the lease period, so a slow LLM call is not mistaken for a crash. A dead worker stops renewing and the lease expires. The Postgres lease is the authority; BullMQ's own lock/stall detection is tuned shorter (`QUEUE_LOCK_DURATION_MS`, `QUEUE_STALLED_INTERVAL_MS`) only to bound how long Redis keeps a dead worker's entry.
- **Recovery sweeper** (`RecoverySweeper`, in every worker; on boot and every `SWEEP_INTERVAL_MS`). Postgres wins whenever the two disagree:
  1. *Worker died mid-job* (`running` with an expired lease): the job and version go back to `queued` and the job is republished, replacing any stale queue entry the dead worker left (BullMQ would otherwise drop the publish as a duplicate id). After `MAX_EXTRACTION_ATTEMPTS` the version is marked `failed` ("worker stopped responding") so a crash loop ends in a visible, retryable state instead of looping.
  2. *Redis lost the message* (FLUSHALL, restart, failed publish): every `queued` job of a verified upload older than `REQUEUE_GRACE_SECONDS` is published again. The grace avoids racing the API, which is still mid-enqueue for a brand-new job.
  Every step is a conditional update or an idempotent publish, so several sweepers can run at once.
- **Ordering per document:** the claim itself refuses a version while an earlier version of the same document is `queued` or `extracting` (carry-over needs the earlier values to be final). A refused job stays `queued`; when a version finishes, the worker immediately publishes the next queued version of that document, and the sweeper covers a lost wake-up. A *failed* earlier version does not block later ones.
- Idempotency: `UNIQUE(version_id, field)` on `extracted_values`; deterministic job ids.
- Failures are states: an LLM/parse error sets the version `failed` with the error stored; retry re-queues it.
- A `FLUSHALL` loses only queue messages; the sweeper rebuilds them from Postgres.
- Per document, extraction jobs run one at a time. A version that arrives while the previous is still extracting is queued (carry-over needs the previous version's values to be final).

### Extraction and evidence
Worker flow per job (`ExtractionOrchestrator`): claim -> read file -> parse text -> store `parsed_text` -> build prompt -> LLM call -> parse reply -> validate evidence -> save values. Each step is its own class (`JobClaimer`, `PdfTextExtractor`, `PromptBuilder`, `LlmProvider`, `parseLlmResponse`, `EvidenceValidator`, `ExtractionWriter`).

- **Claim:** one atomic `UPDATE ... WHERE status='queued' OR (status='running' AND lease_until < now()) RETURNING`, so duplicate deliveries and concurrent workers cannot both run a version. The job gets a lease (`EXTRACTION_LEASE_SECONDS`) and the version goes `extracting`.
- **Parsing:** `unpdf`. The text is stored on the version before the LLM call, so validation and the review UI always use that version's own text. No text, unreadable PDF, or text over `MAX_PARSED_TEXT_CHARS` fails the version with a reason.
- **Prompt:** the document is wrapped in `<document>` delimiters, declared untrusted data, and cannot close its own delimiter. The model must return one entry per field: `value`, a verbatim `evidence` quote, or null plus a `reason`. Structured output (JSON schema) is used on both providers; Claude uses `output_config.format` (not forced tool use) and sends no sampling parameters; OpenAI sends `temperature` only if `LLM_TEMPERATURE` is set.
- **Validation (the hallucination defence):** the quote must occur in the version's parsed text after normalization (NFKC, typographic quotes/dashes folded, whitespace collapsed, case preserved). The stored evidence is the original passage from the document, with `evidence_start/end` offsets into `parsed_text` for highlighting. A value becomes a **gap** (`value=null`, with a reason) when: the model gave no value, no evidence, evidence not in the document, a value not in the declared format (ISO date, plain number), or a number whose digits are not in the quoted evidence. Nothing is guessed. Extra or duplicate model entries are ignored; missing ones become gaps.
- **Persistence:** `ExtractionWriter.complete` flips the version `extracting -> extracted`, inserts values (`skipDuplicates`) and marks the job `succeeded` in one transaction. If the version is no longer `extracting` it writes nothing, so a stale worker can neither duplicate values nor overwrite a finished version.
- **Debuggability:** every attempt writes an `extraction_runs` row with the full prompt, the raw reply and any error (API keys are redacted from stored errors).
- **Failure is a state:** any error marks the version and job `failed` with the reason. `POST /versions/:id/retry` (reviewer+) re-queues a failed version; any other status returns 409.

## 8. Versions, "live", and carry-over

- Versions are never deleted. `documents.live_version_id` points to the live version; `latest_version_id` to the newest upload.
- A version, including v1, goes live only when every value in it has an effective review (approved, corrected, or carried over).
- Identical normalized text (layout-only change): skip the LLM, create the version, copy values as carried over, and still require review before it goes live. An auto-approve settings switch is a future task (`future-tasks.md`).
- Normalization: Unicode NFKC, collapse whitespace, strip page/line breaks and hyphenation. Evidence is hashed on the normalized quote.
- Per field: same evidence hash and same extracted value as the previous version: copy the review as `carried_over`. Otherwise the value is `pending` and keeps a reference to the previous value and review so the reviewer sees what changed.

## 9. Database structure

- `users(id, email, password_hash, role, created_at)`
- `refresh_tokens(id, user_id, family_id, token_hash, expires_at, revoked_at)`
- `documents(id, type, title, live_version_id, latest_version_id, created_by)`
- `document_versions(id, document_id, version_no, filename, file_key, upload_expires_at, size_bytes, sha256, upload_status, text_hash, parsed_text, status, error, uploaded_by, created_at)`
- `extraction_jobs(id, version_id, status, attempts, lease_until, error)`
- `extraction_runs(id, version_id, provider, model, prompt, raw_response, error, created_at)`
- `extracted_values(id, version_id, field, value, evidence, evidence_hash, evidence_start, evidence_end, is_gap, gap_reason, prev_value_id, UNIQUE(version_id, field))`: immutable after extraction.
- `reviews(id, version_id, value_id, reviewer_id, action, corrected_value, note, carried_from_review_id, created_at)`: append-only, per value, with a composite FK so the value must belong to `version_id`. Effective review = latest row per value. A correction never overwrites the extracted value.
- `audit_log(id, actor_id, action, entity, entity_id, payload, at)`: append-only.

Multiple reviewers: any reviewer can act; latest action wins and history is kept. No locking or coordination yet (documented limitation).

## 10. Configuration (env)

`DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL`, `COOKIE_SAMESITE`, `COOKIE_SECURE`, `COOKIE_DOMAIN`, `COOKIE_PATH_PREFIX`, `ALLOWED_ORIGINS`, `SEED_USER_PASSWORD`, `TEST_DATABASE_URL`, `STORAGE_DRIVER`, `STORAGE_LOCAL_DIR`, `STORAGE_SIGNING_SECRET`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `LLM_PROVIDER` (`openai` default | `claude`), `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_BASE_URL`, `LLM_TEMPERATURE` (optional), `LLM_TIMEOUT_MS`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `WORKER_CONCURRENCY`, `EXTRACTION_LEASE_SECONDS`, `SWEEP_INTERVAL_MS`, `MAX_EXTRACTION_ATTEMPTS`, `REQUEUE_GRACE_SECONDS`, `QUEUE_LOCK_DURATION_MS`, `QUEUE_STALLED_INTERVAL_MS`, `MAX_PARSED_TEXT_CHARS`, `LOG_DIR`. `.env` is gitignored; `.env.example` is committed.

## 11. Known risks

- LLM quotes can differ from parsed text in whitespace or ligatures: compare normalized text, store the original span.
- Redis/Postgres drift: the sweeper is the single reconciler.
- BullMQ stalled detection vs our lease: lease is the authority; BullMQ's lock is shortened so a killed worker's stale entry clears in seconds, and the sweeper replaces it when it recovers the job.
- `parsed_text` per version bloats the table at scale: move to object storage later.
- A local JWT issuer is not production auth.
- LLM cost and non-determinism: runs are stored, temperature 0.
- Cookies require a single browser origin (section 5).
- Local storage cannot be shared across Railway services (section 6).
- Concurrent reviewers are not coordinated.
- No login rate limiting or lockout yet.
- Integration tests need `TEST_DATABASE_URL` (the server; each package creates and uses its own database, e.g. `app_test_api`, `app_test_worker`) and a Redis (`TEST_REDIS_URL`, DB 14 for api, 15 for worker). They are skipped when `TEST_DATABASE_URL` is unset.
- The worker compiles with `module: nodenext` because `unpdf` is ESM-only; it needs Node >= 22.12 (`require` of ESM).
- Not yet verified against live providers (no API key in the dev environment): the OpenAI/Claude adapters are covered by request/response-shape tests with fake clients only. Confirm `OPENAI_MODEL` / `ANTHROPIC_MODEL` ids and run one real extraction before relying on them.
- If a worker is frozen (not dead) past its lease, another worker can re-claim; the single-writer guard in `ExtractionWriter` still prevents duplicate values or a stale overwrite, at the cost of a second LLM call.
- The chaos suite (`pnpm e2e`) runs `FLUSHALL` on the Redis at `TEST_REDIS_URL` (it wipes every DB there, including dev queue entries, which the sweeper republishes) and `docker compose restart redis`. Run it against the compose Redis, not a shared one.
- Host ports 5433 (Postgres) and 6380 (Redis) are used to avoid clashing with local installs on 5432/6379.
- Relative paths in `.env` (`./data/uploads`, `./fixtures`) are relative to the repo root; run CLIs from there or use absolute paths (Docker will).
- A rejected version keeps `status=queued`; consumers must read `upload_status` first (the API will expose a derived status in M5).
