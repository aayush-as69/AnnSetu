# AnnSetu verification

The full Next.js build completed with Node 24.24. A disposable PostgreSQL 19 instance was migrated and seeded. All 207 tests in 22 files passed. The 3,000-record analytics test checks all four roles against reference totals with the original two-second limit. This is a local regression result, not a production latency forecast.

The browser suite completed 54 checks with zero failures or page errors at 1366 and 390 pixels. A separate 320-pixel report submission followed by API checks verified the selected area, edited note, operator claim, conversion, invitation, active donor draft and editing. All three job lanes returned success.

A production-mode smoke test verified hidden demo navigation, redirects, delivery to a local SMTP inbox, identical public responses for registered and unknown addresses, and one-time reset. Alert and payment provider tests use stubs. Backup tests use a failing dump producer and a simulated restore target.

## Reproduce

Use a disposable database only. Run `npm ci`, `npm run db:migrate`, `npm run seed:demo`, `npm run build` and `npm run test:full`. Install Playwright Chromium and run `npm run test:ui`. Run `sh scripts/test-backup.sh` and `sh scripts/test-restore.sh` in a POSIX shell.

Before a live launch, complete [release checks](RELEASE.md) including independent safety approval, real restore rehearsal, provider sandbox testing, device checks and operational sign-off. The private browser demo is a separate simulation.
