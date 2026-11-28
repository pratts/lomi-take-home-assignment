# syntax=docker/dockerfile:1
# One-shot job: apply database migrations, then create the demo users. Build context: the repository root.
FROM node:22-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /repo
COPY . .
# NOTE: this stage is identical in api / worker / migrate on purpose. Docker then builds it once and the three
# images share the result, which roughly thirds the cold build time. Keep the three copies in sync.
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@app/api..." --filter "@app/worker..." \
 && pnpm --filter "@app/api..." --filter "@app/worker..." run build

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /repo/backend/packages/db
COPY --from=build /repo /repo
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && node dist/seed.js"]
