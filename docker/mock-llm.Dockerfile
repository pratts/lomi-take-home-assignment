# syntax=docker/dockerfile:1
# Optional free stand-in for the OpenAI API (compose profile "mock"). Answers come from simple rules, not a model.
FROM node:22-bookworm-slim AS build
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@app/mock-llm..." \
 && pnpm --filter "@app/mock-llm..." run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4010
WORKDIR /repo
COPY --from=build /repo /repo
EXPOSE 4010
CMD ["node", "tests/mock-llm/dist/cli.js"]
