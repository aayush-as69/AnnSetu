# syntax=docker/dockerfile:1
# Three stages: install, build, and a small runtime holding only Next's standalone server,
# static assets, public files and the SQL migrations (with their runner).
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS run
WORKDIR /app
# NEXT_MANUAL_SIG_HANDLE: the app drains and closes its database pool on SIGTERM (src/server/shutdown.js).
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 NEXT_MANUAL_SIG_HANDLE=true
RUN addgroup -S app && adduser -S app -G app
# server.js, the traced node_modules, drizzle/ and scripts/migrate.mjs (see outputFileTracingIncludes)
COPY --from=build --chown=app:app /app/.next/standalone ./
COPY --from=build --chown=app:app /app/.next/static ./.next/static
COPY --from=build --chown=app:app /app/public ./public
RUN mkdir -p .data && chown app:app .data
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/api/health/live || exit 1
# Migrations: docker run <image> node scripts/migrate.mjs
CMD ["node", "server.js"]
