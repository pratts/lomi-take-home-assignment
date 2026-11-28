# syntax=docker/dockerfile:1
# Frontend: built once, served by nginx, which also proxies /api to the API (one origin: cookies stay first-party).
FROM node:22-bookworm-slim AS build
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter web \
 && pnpm --filter web run build

FROM nginx:1.27-alpine AS runtime
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/frontend/web/dist /usr/share/nginx/html
EXPOSE 80
