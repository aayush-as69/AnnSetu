# Testing and verification

## Latest results

GitHub Actions runs lint, formatting, migrations, a production build, coverage and browser checks on pull requests and pushes to main.

The local integration run on 20 December 2026 passed 280 tests in 29 files against disposable PostgreSQL. V8 reported 53.96% branch coverage (2,755 of 5,105), 63.53% line coverage, 61.42% statement coverage and 47.68% function coverage. The repository-wide branch minimum is 53%. The test scope still includes all JavaScript and JSX under src. These results exclude the separate Playwright suite.

The suite covers the following areas.

- **Engine**: screening rules, matching scores and the state machine, as pure functions.
- **Lifecycle**: allocation with row locks (four simultaneous claims, one winner), pickup and delivery codes, cancellation and reassignment, idempotent replays after a network drop.
- **Security and privacy**: role checks on every route, demo isolation, rate limits, sign-up probing, upload ownership, redaction in logs.
- **Reports**: CSR statements, receipts, volunteer certificates and analytics. A 3,000-delivery history is checked against reference totals for all four roles.
- **Providers**: WhatsApp, email, payments and AWS adapters use stubs, so tests make no external calls.
- **Browser** (`npm run test:ui`, Playwright and axe-core): every page at desktop and phone width, failing on layout overflow, serious accessibility violations, page errors or engineering jargon on role screens.

Backup and restore scripts have their own tests with a failing dump producer and a simulated restore target.

## Performance (measured locally)

| Measure | Result |
| --- | --- |
| Landing page LCP (390 px, 4× CPU slowdown, ~1.6 Mbps, 150 ms RTT) | 812–848 ms over 3 runs |
| Landing page transfer | 527 KB (JS 221 KB, images 41 KB, self-hosted fonts 223 KB) |
| Admin analytics payload | 2.3 KB, aggregated in SQL |

See [local k6 results](../loadtest/README.md). CI excludes k6. Lighthouse scores remain unmeasured.

## Reproduce

Use a disposable database only, never a real deployment.

```bash
npm ci
npm run db:migrate
npm run seed:demo
npm run build
npm run test:full       # starts a server on port 3100, checks health, runs Vitest
npx playwright install chromium
npm run test:ui
sh scripts/test-backup.sh && sh scripts/test-restore.sh
```

Before a live launch, complete the [release checks](RELEASE.md): independent safety approval, a real restore rehearsal, provider sandbox testing, device checks and operational sign-off.
