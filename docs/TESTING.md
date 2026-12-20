# Testing and verification

## Latest results

GitHub Actions runs on every push to `main`. The latest run: lint and Prettier clean, migrations applied to an empty PostgreSQL database, production build, **250 tests in 27 files passing**, and **54 browser page checks** at 1366 and 390 pixels with no failures or page errors.

What the suites cover:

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

Not measured: Lighthouse scores and a full k6 load run (`loadtest/k6.js` is included but not run in CI).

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
