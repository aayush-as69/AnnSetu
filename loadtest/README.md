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
