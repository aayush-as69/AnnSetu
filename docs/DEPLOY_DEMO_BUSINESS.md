# Deployment, cost, demo script and startup overview

## Deployment

**Local / Docker**: see README. Keep a local-mode stack on your own machine unless you follow
"Public demo deployment" below.

### Production container

Build the image (`Dockerfile`), provide PostgreSQL and run the migrations once per release:

```
npm run db:migrate        # or: docker run --rm <image> node scripts/migrate.mjs
```

The server refuses to start in production unless all of these are set (see `validateConfig()` in
`src/server/config.js`):

| Variable | Value |
| --- | --- |
| `ANNSETU_ENV` | `production` |
| `DATABASE_URL` | Your PostgreSQL connection string |
| `APP_URL` | Your public HTTPS origin, e.g. `https://annsetu.example.org` (no path) |
| `TOKEN_SECRET` | Random, at least 32 characters |
| `INTERNAL_CRON_SECRET` | Random, at least 16 characters |
| `SMTP_HOST`, `MAIL_FROM` | Mail server for password resets and statements (`SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` as needed) |
| `DEMO_ENABLED` | `false` |
| `S3_*` | Only with `STORAGE_DRIVER=s3`: bucket, access key and secret |
| `RAZORPAY_*` | Only with `BILLING_ENABLED=true` |

Also set:

- `TRUSTED_PROXY_COUNT=1` behind Render, Vercel, a load balancer or any single reverse proxy that
  appends the client address. With 0, client addresses are unknown and anonymous rate limits fall
  back to site-wide ceilings; the server prints a warning at startup.
- `SAFETY_REVIEWER`, `SAFETY_APPROVAL_REF`, `SAFETY_POLICY_SHA256` and `SAFETY_VALID_UNTIL`: live
  dispatch stays paused until the current food policy has a documented approval. Saving new
  matching weights in **Admin → System** changes the policy hash, so renew the approval after.

Health endpoints:

- `GET /api/health/live`: the server answers and reaches the database. Use it for the container or
  host health check (the Dockerfile `HEALTHCHECK` does).
- `GET /api/health`: business readiness for an uptime monitor. It returns 503 while live dispatch is
  paused for approval, an alert is stuck past its due time, storage fails or the configuration is
  invalid.

Run the scheduled jobs with `POST /api/internal/jobs` and the `X-Cron-Secret` header (Compose runs
three loops for you). Create the first admin with `npm run create-admin`.

### Public demo deployment

The demo needs `ANNSETU_ENV=local`, because production mode refuses `DEMO_ENABLED=true`. When
`APP_URL` is a public address, local mode still requires real secrets and the server will not
start without them:

- `TOKEN_SECRET` (at least 32 characters) and `INTERNAL_CRON_SECRET` (at least 16).
- `DEV_RESET_LINKS` unset or `false`. Reset links are only ever shown on screen with
  `DEV_RESET_LINKS=true` and a request to `localhost`; on a public address they go by email, so set
  `SMTP_HOST` and `MAIL_FROM` if you want password resets to work.
- `TRUSTED_PROXY_COUNT=1` behind a hosting proxy, as above.

Each visitor gets a private copy of the fictional world when they first enter the demo, so their
changes never show up for anyone else, and **Reset demo** only resets their copy. Switching roles
keeps the same copy. Copies are deleted after `DEMO_WORLD_TTL_HOURS` (default 8) without a visit,
by the nightly jobs and whenever a new copy is made; at `DEMO_MAX_WORLDS` (default 200) the least
recently used copy is removed to make room, which signs its visitor out. A copy is about 20
organisations and volunteers plus their history, and takes well under a second to seed. Set
`DEMO_PER_VISITOR=false` to go back to one shared world. The public demo map on the landing page
always shows the shared world.

**AWS**: evidence storage can use Amazon S3 today (`STORAGE_DRIVER=s3`, see
[configuration](CONFIGURATION.md)). The SAM template and Lambda design in
[`infra/`](../infra/README.md) are deployed as the CloudFormation stack `annsetu` in ap-south-1.

## AWS cost considerations (estimates, not quotes)

These notes cover the optional AWS design in `infra/`, not the container deployment.
Idle prototype: mostly pennies (Lambda per-minute schedule ≈ 43k invocations/month, inside the free tier; DynamoDB on-demand and SNS/S3 at negligible volume). The dominant costs would be the container runtime and a managed PostgreSQL (or RDS) instance, and API Gateway requests at scale. Bedrock is optional and billed per token. Re-check current AWS pricing before budgeting.

## Three-minute demo script — “The 10 PM Wedding Rescue”

1. **0:00 Landing** — Headline, then scroll to the *interactive allocation demo*; drag meals to 150, set hours since prep to 5 to show dispatch blocked at screening, then back to 1.5.
2. **0:35 `/demo` → Start the guided scenario** — banner shows simulation labels. Press **Run step** 1–2: screening checks listed, with the “not a food-safety assessment” note.
3. **1:00 Step 3–4** — eligible Shelter A (90) and Shelter B (60) with explanations; excluded organisations with reasons (diet, capacity, distance, no demand).
4. **1:20 Step 5–7** — atomic allocation 90 + 60 (inventory line “150 total = 0 unallocated + 150 reserved”), volunteers assigned; open **Live map** in another tab.
5. **1:45 Steps “accept” → “Volunteer cancels”** — Neha cancels; automatic replacement Imran with recalculated feasibility.
6. **2:10 Pickup and delivery** — donor code, volunteer code, recipients verify; receipts generated.
7. **2:30 Failure controls** — *Reset demo*, run through allocate, then **Duplicate claims** (one winner of four) and **Network interruption** (idempotent replay).
8. **2:50 Admin → Analytics** — verified meals only; “How these numbers are measured”. Close on the audit log timeline for the donation.

## Startup overview (hypotheses, not facts)

- **Problem**: surplus food from events and kitchens is discovered late; coordination, capacity, safety and trust are the bottleneck.
- **Customers**: free for NGOs/shelters/volunteers; paid reporting and workflow for hospitality businesses and caterers.
- **Hypothesised tiers** (unvalidated): Community free · Starter ₹499/mo · Professional ₹1,499/mo · Hospitality ₹4,999/mo · Enterprise custom. No payment collection is implemented.
- **Moat candidates**: explainable matching with recorded decisions, verified-impact data suited to CSR reporting, operational trust (traceability, handover verification).
- **Next steps**: food-safety adviser validation, pilot with 2–3 kitchens and 3–5 NGOs in Greater Noida, a managed database, a real routing API, SMS alerts (WhatsApp and email alerts are already implemented).
