# AnnSetu V3: Phases 3–5 change log

40 commits on `main` after the Phase 1–2 delivery, one or more per numbered step. Formatting-only
commits are separate. The AWS work is kept on the branch `parked/aws`.

## Results

| Measure | Before Phase 3 | After Phase 5 | How measured |
| --- | --- | --- | --- |
| Tests (`npm run test:full`) | 100 | 197, all passing | Run here, and again from a clean clone into an empty database |
| Lint / Prettier | 0 errors / not set up | 0 errors / all files formatted | `npm run lint`, `npm run format:check` |
| Browser check (`npm run test:ui`) | not in CI | 52 page/viewport checks: 0 overflow, 0 serious or critical axe violations, 0 page errors | Playwright + axe, CSP enabled |
| Landing LCP (390 px, 4× CPU, ~1.6 Mbps, 150 ms RTT) | ~3.5 s (audit) | 812–848 ms over 3 runs | `lcp.mjs`; fonts self-hosted; map tiles blocked in this sandbox |
| Landing transfer | 658 KB, JS 227 KB | 527 KB, JS 221 KB, images 41 KB, fonts 223 KB | same run |
| Static JS chunks | 2.3 MB (audit) | 1.55 MB (largest 242 KB raw / 67 KB gzip) | `.next/static/chunks` |
| Admin analytics page data | 76.6 KB of allocations + metrics | 2.3 KB (`/api/analytics`) | measured on demo data |

Landing JS went from 198 KB after step 10 to 221 KB at the end: the key-based Hindi dictionaries
(step 11) load with the root language provider. Not measured: Lighthouse scores (Lighthouse is
not installed here), a real k6 run (k6 is not installed), and the Docker image build (no Docker
daemon). The standalone server output was run directly instead.

## Per step

| Step | What changed |
| --- | --- |
| 1 | One palette (forest, marigold for action, terracotta for problems); `--jade` layer and positional tile tints removed; `StatTile` `tone`; hex literals in JSX replaced by tokens; 0 colour-contrast violations |
| 2 | Fraunces / Manrope / Noto Sans Devanagari self-hosted via `next/font/local` (Google blocked here); tabular figures; Devanagari one size step larger |
| 3 | `Slip` ledger card with a ticking use-by countdown; donor and NGO homes use slips; admin tiles are links |
| 4 | Plain language: same-weekday 4-week average forecast, "Best match because…", split "In progress" / "Delivered (verified)", engineering FAQ moved to /how-it-works |
| 5 | `ReasonSheet` bottom sheet replaces every `prompt()` / `confirm()` |
| 6 | Field-level Zod errors with `aria-invalid` / `aria-describedby`; 3-step donation form with smart defaults; photo upload progress and retry |
| 7 | Skeletons instead of "Loading…"; every empty state says what happens next |
| 8 | Link underline, live notification count, named reset button |
| 9 | Quick-link row and workspace banners removed; simulated vehicle movement replaced by real states |
| 10 | Static five-section landing, `next/image`, SVG bar chart; Recharts and Motion uninstalled |
| 11 | Key-based i18n (`src/lib/i18n`), cookie language read by the signed-in layout (no flash of English), NGO and volunteer flows fully in Hindi, parity test |
| 12 | `npm run test:ui` (Playwright + axe, 52 checks) in both CI files |
| 13 | `ngo_recurring_needs`; nightly reset writes each day's demand, window and `demand_log` |
| 14 | WhatsApp Cloud API (fetch) → email (nodemailer) → in-app through the outbox, retries, fallback, dead letters; opt-in fields |
| 15 | One-tap accept/reject links (`/a/[token]`): HMAC, single use, expiring, audited, assigns a volunteer on accept |
| 16 | Verification documents (FSSAI / NGO registration with Darpan ID / driving licence); admin must open the document before approving; BUG-15 fixed |
| 17 | Handover photos with camera capture; party check on `/evidence/:key` |
| 18 | Public `/report` quick report, `leads` table, honeypot and rate limits, admin convert/dismiss |
| 19 | Monthly CSR statement PDF with organisation name (BUG-12), one `pdfBuffer` helper, emailed on the 1st |
| 20 | `BILLING_ENABLED=false` by default; prices removed; Terms state no payments |
| 21 | Postgres LISTEN/NOTIFY → SSE fan-out filtered by party; targeted query invalidation; 60 s fallback polling |
| 22 | Metrics aggregated in SQL (equal to the old function on a mixed fixture and a 3,000-delivery history); paged, slimmer allocation lists |
| 23 | No state changes on GET requests; sweeps only from the jobs runner |
| 24 | `server/storage.js` (local / S3-compatible), 5-minute signed URLs, orphan clean-up |
| 25 | AWS parked on `parked/aws`; four AWS SDKs, Google Routes, TypeScript and `@types` removed; `jsconfig.json`; standalone output and multi-stage Dockerfile; jobs over an internal endpoint |
| 26 | Prettier (separate formatting commit), `qrCode` → `lib/qr.js`, imports hoisted, `format:check` in CI |
| 27 | Nonce CSP on dynamic pages, static-safe CSP on prerendered pages, HSTS in production, Content-Length and Sec-Fetch-Site checks, nightly session purge |
| 28 | `contact_messages` table, audit log holds no message content, 180-day retention, privacy page section (pending legal review) |
| 29 | `backup.sh` / `restore.sh` with a passing restore drill, `docs/runbook.md`, `/health` with storage and outbox backlog |
| 30 | `loadtest/k6.js` with account and link helpers; not run in CI |

## Decisions worth knowing

- **Language cookie (step 11).** Read in the signed-in layout, not the root layout: reading it in
  the root layout would make every public page dynamic and undo the static landing page. Public
  pages switch language on the client.
- **CSP on static pages (step 27).** Prerendered pages are the same HTML for everyone and cannot
  carry a nonce, so they allow inline scripts; every other directive is the same as on dynamic
  pages, which use a per-request nonce with `'strict-dynamic'`.
- **WhatsApp recipients (step 14).** Numbers come from the organisation's or volunteer's own
  profile with an explicit opt-in, replacing the old operator-maintained JSON list.
- **Bedrock (step 25).** It needed the AWS SDK, so intake pre-fill is rule-based on main and the
  Bedrock code is parked.
- **Jobs in production (step 25).** `tsx` is a dev dependency now, so the production worker calls
  `POST /api/internal/jobs` with the cron secret instead of running a script.
- **Strings left in English.** Server-generated text (match explanations, notification messages,
  error messages) and the donor and admin screens still use English or the older phrase map; the
  NGO and volunteer flows are fully keyed and translated.

## Not done in code (open items)

- Meta Business account and an approved WhatsApp template.
- Legal review of the DPDP-aligned privacy policy and terms.
- Food-safety adviser sign-off on the thresholds in `src/lib/engine/policy.js`.
- Choosing the host (and database, bucket).
- Setting up the uptime monitor on `/api/health`.
- Hosted CI has not run these workflows; the same steps pass from a clean clone here.
