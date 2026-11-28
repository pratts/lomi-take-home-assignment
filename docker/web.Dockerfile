# syntax=docker/dockerfile:1
# Frontend: built once, served by nginx, which also proxies /api to the API (one origin: cookies stay first-party).
FROM node:22-bookworm-slim AS build
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter web \
 && pnpm --filter web run build

FROM nginx:1.27-alpine AS runtime
# The official image renders /etc/nginx/templates/*.template at start. Only the two variables below are substituted,
# so nginx's own $variables are left alone.
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
ENV API_UPSTREAM=http://api:3000 DNS_RESOLVER=127.0.0.11 NGINX_ENVSUBST_FILTER='^(API_UPSTREAM|DNS_RESOLVER)$'
COPY --from=build /repo/frontend/web/dist /usr/share/nginx/html
EXPOSE 80
