# Deployment guide (Railway, or Railway + Vercel)

**Status: written but not executed.** Nothing here has been deployed from this repository. The Docker images and `docker-compose.yml` are tested (see the README); the Railway and Vercel specifics below follow their documentation as I understand it and need a first-run check. Items marked **verify** are the ones I am least sure of.

## What every deployment needs

| Requirement | Why |
|---|---|
| **One browser origin** for the web app and `/api` | auth cookies are `SameSite=Strict`; a browser calling an API on another site (`*.vercel.app` vs `*.up.railway.app` are different sites) will not send them |
| `STORAGE_DRIVER=s3` | the API and worker run in separate containers and cannot share a disk (Railway volumes attach to one service) |
| A bucket CORS rule allowing `PUT` from the web origin | browsers upload straight to the bucket with a signed URL |
| `COOKIE_SECURE=true` and HTTPS | cookies must not travel in clear text |
| Postgres and Redis | Redis may be wiped; Postgres is the source of truth |

## Services

Build each from the repository root with its Dockerfile (all context = repo root).

| Service | Dockerfile | Port | Notes |
|---|---|---|---|
| `api` | `docker/api.Dockerfile` | 3000 | health check path `/health`; **start command** below runs migrations first |
| `worker` | `docker/worker.Dockerfile` | none | run 1+ replicas; safe to scale (the claim is atomic) |
| `web` | `docker/web.Dockerfile` | 80 | nginx; serves the SPA and proxies `/api` |
| Postgres, Redis | platform plugins | | give the app `DATABASE_URL` / `REDIS_URL` |

**Migrations and users.** Set the `api` start command to:

```sh
sh -c "cd backend/packages/db && node_modules/.bin/prisma migrate deploy && cd /repo && node backend/api/dist/main.js"
```

Create users once (there is no sign-up). From a shell on the API service, `SEED_USER_PASSWORD=... node backend/packages/db/dist/seed.js` creates the three demo users. For real users, run `documents/scripts/create-user.ts` from your own machine with `DATABASE_URL` pointing at the deployed database (the script is not inside the images); see technical-draft.md section 4. To load the sample documents: `node backend/api/dist/seed.js` (needs the `fixtures/` folder, which the API image contains).

## Environment variables

Shared by `api` and `worker`: `DATABASE_URL`, `REDIS_URL`, `STORAGE_DRIVER=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT` (for R2/MinIO/Railway buckets; empty for AWS), `S3_FORCE_PATH_STYLE`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `LOG_DIR` (e.g. `/tmp`; logs also go to stdout, which is what a platform collects).

`api` only: `JWT_SECRET` (32+ chars), `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL`, `COOKIE_SECURE=true`, `COOKIE_SAMESITE=strict`, `COOKIE_PATH_PREFIX=/api`, `ALLOWED_ORIGINS=https://<your web origin>`, `MAX_UPLOAD_BYTES`, `PORT=3000`.

`worker` only: `LLM_PROVIDER` (`openai` or `claude`), `OPENAI_API_KEY` + `OPENAI_MODEL` (or `ANTHROPIC_API_KEY` + `ANTHROPIC_MODEL`), `LLM_TEMPERATURE=0` (OpenAI; leave unset for models that reject it), `EXTRACTION_LEASE_SECONDS` (30), `WORKER_CONCURRENCY`.

`web`: `API_UPSTREAM` (where nginx finds the API, e.g. `http://api.railway.internal:3000`) and `DNS_RESOLVER` (the platform's DNS server; default `127.0.0.11` is Docker Compose's). **verify** the resolver value Railway needs for private networking (IPv6 resolvers are written `[fd12::10]` in nginx).

## Option A: everything on Railway

1. Create a project; add the Postgres and Redis plugins.
2. Add `api`, `worker`, `web` services from the repo with the Dockerfiles above; reference the plugins' connection variables.
3. Create the bucket and CORS rule (below); set the S3 variables.
4. Set `ALLOWED_ORIGINS` to the `web` service's public URL. Only `web` needs a public domain; `api` can stay on the private network, reached through `API_UPSTREAM`.
5. Deploy, run the user seed, sign in.

Because nginx proxies `/api`, the browser sees a single origin and nothing else about cookies needs configuring.

## Option B: web on Vercel, API on Railway

1. Deploy `api` and `worker` on Railway as above (the API needs a public URL for Vercel to reach).
2. In Vercel, import the repo with root directory `frontend/web`, install command `cd ../.. && pnpm install --frozen-lockfile --filter web`, build command `pnpm build`, output `dist`.
3. Create `frontend/web/vercel.json` (it does not exist in the repo) with a rewrite, so the browser still sees one origin:

   ```json
   { "rewrites": [{ "source": "/api/:path*", "destination": "https://<api-public-url>/:path*" }] }
   ```

4. API: `ALLOWED_ORIGINS=https://<vercel-domain>`, `COOKIE_PATH_PREFIX=/api`, `COOKIE_SECURE=true`.

With S3, file bytes go from the browser straight to the bucket, so only small JSON passes through the Vercel rewrite (this avoids any body-size limit on rewrites; **verify** it behaves as expected for cookies and `Set-Cookie` on the rewrite).

## Bucket CORS (S3 / R2 / compatible)

```json
[{ "AllowedOrigins": ["https://<your web origin>"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["Content-Type"], "MaxAgeSeconds": 3000 }]
```

The signed URL fixes the exact object key and size, expires after `UPLOAD_URL_TTL_SECONDS` (900), and S3 rejects a body of any other length. Use a bucket that is not publicly readable.

## After deploying: a short check

1. `GET /api/health` returns `{"status":"ok"}`.
2. Sign in; the list loads (this proves cookies, the proxy and CORS-free same-origin).
3. Upload a PDF in the UI (this proves the signed URL and bucket CORS) and watch it go queued, extracting, extracted.
4. Restart the worker service while a document is extracting; it must finish or show a retry button.
