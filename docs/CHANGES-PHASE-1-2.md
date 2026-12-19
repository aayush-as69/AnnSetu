# Phase 1–2 changes

One commit per step on `main` (run `git log --oneline`). Tests: 79 → 100, all passing with
`npm run test:full`. `npm run lint` exits 0 (4 warnings, previously 11 errors).

| Step | Change | Main files |
| --- | --- | --- |
| 1 | `raise_safety` requires a donation party; non-parties get 404 | `src/server/rescue.js` |
| 2 | Donation ids hidden from non-parties on maps and the nearby list | `src/server/queries.js`, `src/server/routes.js` |
| 3 | `TRUSTED_PROXY_COUNT` for client IP; 10 failed logins per email / 15 min → 429 | `src/server/routes.js`, `src/server/ratelimit.js` |
| 4 | Daily IST capacity recount; capacity edits recount instead of applying a delta | `src/server/operations.js`, `scripts/jobs.mjs` |
| 5 | Production config validated at startup; no default `DATABASE_URL` | `src/instrumentation.js`, `src/db/index.js` |
| 6 | Lint passes: keyed form components, clock hooks, `useSyncExternalStore` language | `src/components/**`, `src/lib/clock.js` |
| 7 | CI for GitHub Actions and GitLab | `.github/workflows/ci.yml`, `.gitlab-ci.yml` |
| 8 | Volunteers assigned only after recipient acceptance | `src/server/rescue.js`, `src/server/scenario.js` |
| 9 | Exact pickup pins, private pickup address, address-based navigation | `src/components/Tools.jsx`, `src/lib/navigation.js` |
| 10 | Idempotency keys per user intent; replays keep their status | `src/lib/api.js`, `src/lib/intent.js`, `src/server/core.js` |
| 11 | 17 foreign keys, 3 indexes, versioned migrations (`npm run db:migrate`) | `src/db/schema.js`, `drizzle/`, `scripts/migrate.mjs` |
| 12 | Demo reset only resets the guided scenario; sessions survive | `src/server/demo.js` |
| 13 | JSON logs with correlation ids; id returned in 500 bodies | `src/server/log.js`, `src/server/routes.js` |

## Upgrade notes

- **Behind a proxy** (Vercel, Render, a load balancer): set `TRUSTED_PROXY_COUNT=1`. With the default `0`, all clients share one address key for IP-based limits.
- **Existing databases** created with `db:push`: run `npm run db:push` (fix any orphan rows it reports), then `npm run db:migrate -- --adopt-push-db`. New databases: `npm run db:migrate`.
- **New env vars:** `TRUSTED_PROXY_COUNT`, `LOG_LEVEL` (see `.env.example`).
