# Architecture

## Overview

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js UI<br/>React + TanStack Query + Leaflet]
  end
  subgraph App[Next.js server]
    API[REST router + Zod validation + RBAC]
    SVC[Rescue service<br/>transactions, state machine]
    ENG[Pure engine<br/>screening, matching, planning]
    SSE[SSE stream]
  end
  PG[(PostgreSQL<br/>Drizzle)]
  FS[(Private evidence<br/>local disk or Amazon S3)]
  UI -->|JSON, cookie session| API --> SVC --> ENG
  SVC --> PG
  API --> FS
  UI <-- SSE --- SSE --> PG
```

### AWS mapping (SAM stack deployed in ap-south-1)

```mermaid
flowchart LR
  U[Users] --> APIGW[API Gateway HTTP API<br/>throttling]
  APIGW --> APP[App container<br/>App Runner / ECS]
  APP --> RDS[(Data store<br/>PostgreSQL)]
  APP --> S3[(S3 private evidence)]
  W[jobs worker every 60 s<br/>scripts/jobs.mjs] -->|x-cron-secret| APP
  APP & L --> CW[CloudWatch logs + alarms]
```

## Layers

- `src/lib/engine/` — **pure, deterministic** logic shared by server and browser: `policy.js` (screening), `matching.js` (constraints → weighted scoring → planning, volunteer ranking), `statemachine.js` (transition tables, donation-state derivation), `geo.js` (distance, ETA, IST hours).
- `src/server/rescue.js` — orchestration, the public entry point for `src/server/lifecycle/` (one file per stage: `donations`, `matching`, `assignment`, `handover`, `disputes`, `profiles`, `sweep`, with locks and shared state lists in `common`). Every inventory move happens in a DB transaction with row locks (`SELECT … FOR UPDATE`) **and** conditional updates (`UPDATE … WHERE meals_available >= n`), backed by `CHECK` constraints (`meals_available >= 0`, `demand_meals >= 0`, `capacity_remaining >= 0`).
- `src/server/core.js` — audit, validated transitions, verification tokens, idempotency, policy/flags.
- `src/server/routes.js` — the REST dispatcher: roles per route, CSRF origin check, rate limits, idempotency keys, error mapping. The routes themselves live in `src/server/http/` by area (`account`, `demo`, `donations`, `allocations`, `insights`, `admin`, `evidence`, `system`), with Zod schemas and cookie/body helpers in `http/shared.js`.
- `src/server/queries.js` — read side with ownership and **location redaction**.
- `src/server/analytics.js` — metrics computed from records (pure `computeMetrics`).
- `src/server/demo.js`, `scenario.js` — the demo seed and the scripted rescue. Each demo visitor gets a private copy of the seeded world (mode `demo-<id>`), expired after `DEMO_WORLD_TTL_HOURS` and capped at `DEMO_MAX_WORLDS`.
- `src/components/views/` — one file per screen for each role (`donor-create`, `donor-tracking`, `admin-verification`, …); `donor.jsx`, `admin.jsx`, `ngo.jsx` and `volunteer.jsx` re-export them for `ViewRouter`.

## State machine

Allocation (one pickup → one recipient): `RESERVED → VOLUNTEER_ASSIGNED → PICKUP_CONFIRMED → IN_TRANSIT → HANDOVER_PENDING → DELIVERED → COMPLETED`, with `REASSIGNING`, `REJECTED`, `CANCELLED`, `EXPIRED`, `FAILED`, `DISPUTED`.
Donation: `DRAFT → SUBMITTED → SCREENING → ELIGIBLE/ON_HOLD/REJECTED → MATCHING → RESERVED/PARTIALLY_ALLOCATED → …` then derived from its allocations (`deriveDonationState`) to `COMPLETED`, etc.
Every transition writes `state_transitions` (actor, actor type, timestamp, from, to, reason, evidence, correlation ID). Invalid transitions throw `INVALID_TRANSITION` (409).

## Inventory invariant

`meals_total = meals_available + Σ meals(allocations not CANCELLED/REJECTED/EXPIRED) + meals_written_off`. Pickup shortfalls and cancelled disputes are *written off*, never silently returned. `/admin/system` shows live inconsistency count (expected 0) and tests assert the invariant after every scenario.

## Concurrency design

| Risk | Guard |
|---|---|
| Same donation matched twice concurrently | donation row `FOR UPDATE`; conditional decrement |
| Two donations oversubscribing one recipient | recipient rows locked in id order; conditional `demand >= n AND capacity >= n` |
| Two volunteers claim one task | volunteer lock then allocation lock; conditional `volunteer_id IS NULL AND state IN (…)` |
| One volunteer, two missions | count of active missions checked under volunteer row lock |
| Code replay / brute force | attempt counter committed outside the business transaction; single-use consumption inside it |
| Duplicate release | conditional state update in `releaseAllocation` |

## Matching engine

1. **Hard constraints** (any failure excludes, with reasons): verified, outstanding demand, remaining capacity, dietary compatibility, hot-food and sealed-packaging acceptance, service radius, arrival before declared last consumption, pickup window, hours since preparation at arrival, recipient open at arrival (IST, overnight ranges supported), and at least one verified, free, in-range volunteer.
2. **Weighted score** (admin-configurable, normalised): demand fit 0.30, distance 0.22, time margin 0.18, reliability 0.15, capacity fit 0.10, need 0.05.
3. **Planning**: greedy in rank order, capped by availability, demand, capacity; shares larger than the biggest vehicle are split into several allocations (multiple volunteers).
4. Each allocation stores its explanation lines, score parts, weights and policy version.

Distances are **estimates**: haversine × 1.35 circuity at 22 km/h. “Routing unavailable” applies a ×1.3 time buffer and flags results as degraded. No routing API is called.

## Data model (PostgreSQL, `src/db/schema.js`)

`organizations`, `users`, `sessions`, `password_resets`, `volunteers`, `donations`, `allocations`, `state_transitions`, `verification_tokens`, `audit_logs`, `idempotency_keys`, `notifications`, `settings`. Every operational table has `mode` (`live` | `demo` | `test`); every query filters by the session's mode.


## Realtime

`GET /api/stream` (Server-Sent Events) polls the latest transition ID every 3 s per connection and emits `change`; clients invalidate their TanStack Query cache. Map data also auto-refreshes every 15 s and shows its age.


The AWS deployment design (SAM template, Lambda, EventBridge, Step Functions, SNS, Bedrock, Cognito, DynamoDB) is in [`infra/`](../infra/README.md). It is deployed as the CloudFormation stack `annsetu` in ap-south-1. The live app runs on Render as the origin, is served through the stack's API Gateway (`ALLOWED_HOSTS` lets the cross-origin check accept the gateway host), and stores evidence in Amazon S3. The EventBridge, Step Functions and SNS adapters are not switched on in the live app yet, and Bedrock is designed only.

## Design decisions

- **Language cookie.** The signed-in layout reads the language cookie, not the root layout. Reading it in the root layout would make every public page dynamic and lose the static landing page. Public pages switch language on the client.
- **CSP on static pages.** Prerendered pages are the same HTML for everyone and cannot carry a nonce, so they allow inline scripts. Every other directive matches the dynamic pages, which use a per-request nonce with `'strict-dynamic'`.
- **WhatsApp recipients.** Numbers come from the organisation's or volunteer's own profile with an explicit opt-in, never from an operator-maintained list.
- **Rules first, AI optional.** Donation intake is pre-filled by rules. The Bedrock adapter is off unless `AI_DRIVER=bedrock` is set, and falls back to rules on any error.
- **Jobs in production.** The worker calls `POST /api/internal/jobs` with the cron secret instead of running a script, so the production image needs no dev dependencies.
- **Verified impact only.** Dashboards count meals only after the recipient confirms the handover. Rejected meals are recorded, not hidden.
