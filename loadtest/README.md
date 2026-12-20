# Load test (k6)

Simulates 50 concurrent sessions against a **staging** deployment: 15 browsing, 10 donors
creating and submitting donations, 10 NGOs reviewing and accepting proposals, 10 volunteers
claiming pickups and running the full handover with real pickup and delivery codes, and
optionally 5 sessions accepting through one-tap links. It is not run in CI.

Never point it at production: it creates real donations and signs in as test accounts.

## Steps

1. Install k6 (https://grafana.com/docs/k6/latest/set-up/install-k6/).
2. Create the test accounts in the staging database (10 donors, 10 NGOs with effectively unlimited
   capacity, 15 verified volunteers, all on `@loadtest.annsetu.invalid`):

   ```sh
   DATABASE_URL=postgres://.../staging LOADTEST_PASSWORD='a-long-password' node --import ./scripts/register.mjs loadtest/setup.mjs
   ```

3. Run the test:

   ```sh
   k6 run -e BASE_URL=https://staging.example -e PASSWORD='a-long-password' loadtest/k6.js
   ```

   `DURATION` (default `3m`) changes the length. The staging app needs `TRUSTED_PROXY_COUNT` set
   correctly, or every session shares one rate-limit key and logins start returning 429.

4. Optional, one-tap links: while the test (or a donors-only run) has open proposals, mint links
   the way an alert would and pass them in:

   ```sh
   DATABASE_URL=... APP_URL=https://staging.example node --import ./scripts/register.mjs loadtest/links.mjs > loadtest/links.json
   k6 run -e BASE_URL=... -e PASSWORD=... -e LINKS=./links.json loadtest/k6.js
   ```

5. Remove the accounts afterwards: `node --import ./scripts/register.mjs loadtest/setup.mjs --remove`.

## Reading the results

Thresholds: under 2% failed requests (a 409 from a lost race or a 410 from an expired link counts
as expected), p95 under 800 ms for reads and 1.5 s for writes, and 98% of checks passing.
`rescues_completed` counts handovers confirmed end to end; `handover_step_ms` times each step.
Watch `/api/health` during the run: `outbox.overdueMinutes` rising means the jobs worker cannot
keep up.

`loadtest/users.json` and `loadtest/links.json` are generated and git-ignored.

## Reproduce on loopback

Use a fresh disposable PostgreSQL database with external integrations disabled. Set DATABASE_URL, ANNSETU_ENV=local, RATE_LIMIT_STORE=postgres, APP_URL=http://127.0.0.1:3194 and random TOKEN_SECRET, INTERNAL_CRON_SECRET and LOADTEST_PASSWORD values in the environment. Run npm run db:migrate, npm run build and the account setup above. Start the built app on 127.0.0.1 port 3194 using those same settings. From a second shell with the same environment, run the following commands.

```sh
node loadtest/offers.mjs
node --import ./scripts/register.mjs loadtest/links.mjs > loadtest/links.json
umask 077
raw=$(mktemp)
trap 'rm -f "$raw"' EXIT
rc=0
PASSWORD="$LOADTEST_PASSWORD" k6 run --no-usage-report --summary-export "$raw" \
  -e BASE_URL="$APP_URL" -e LINKS=./links.json -e DURATION=3m loadtest/k6.js || rc=$?
node loadtest/summary.mjs < "$raw"
exit "$rc"
```

Use a disposable shell for the block, which propagates k6's exit status. Discard the database and local fixtures after the run. Keep raw exports private because k6 includes setup cookies. The summary script retains aggregate metrics only. A nonempty failedThresholds list indicates a failed gate. For http_req_failed, the k6 passes counter counts requests where the failure flag was true.

The test authenticates all 35 fixture accounts sequentially during setup and includes these requests in write latency. The scenarios then use explicit cookies per role. The one-tap scenario attempts 100 opens across 20 seeded offers and finishes before the longer scenarios. The run peaks at 50 virtual users and continues with 45. Completed rescues require successful delivery confirmation.

## Local results on 20 December 2026

Both runs used k6 v1.4.2, the production Next.js build on loopback, a fresh PostgreSQL database, shared limits and a three-minute scenario duration. These figures describe a single local server. Cloud providers and network hops were excluded.

| Run | Peak VUs | Requests | Failed requests | Checks passed | Rescues | Read p95 | Write p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Initial](results/local-initial.json) | 50 | 5,789 | 3 | 4,796 / 4,799 | 91 | 416 ms | 1,738 ms |
| [Repeat](results/local-final.json) | 50 | 6,081 | 0 | 5,171 / 5,171 | 134 | 382 ms | 1,403 ms |

The initial run missed the write threshold and three donations received HTTP 429. Global worker IDs could select the same donor repeatedly. The repeat used scenario iteration numbers to cycle through fixtures. All five thresholds passed without changing application limits. The first run shared the host with other checks. Timing variation and different fixture placement prevent attributing the latency change to any one factor. Expected 409 and 410 responses are excluded from the HTTP failure rate. Neither run measures a simultaneous login burst.
