# API reference

Base path `/api`. JSON in/out. Errors: `{ "error": { "code", "message" } }`. Session cookie `annsetu_session` (httpOnly, SameSite=Lax, Secure in production). State-changing requests with a cross-origin `Origin` are rejected. Action endpoints accept an `Idempotency-Key` header (replays return the stored result with `idempotentReplay: true`).

Roles: **P** public, **D** donor, **N** NGO, **V** volunteer, **A** admin.

| Method & path | Roles | Purpose |
|---|---|---|
| `GET /health` | P | DB + config health (200/503) |
| `POST /auth/register` | P | Register donor/NGO/volunteer (never admin). Rate limited |
| `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` | P | Session. Login limited to 8 / 5 min per IP+email |
| `POST /auth/forgot` · `POST /auth/reset` | P | Single-use 30-min reset token. Local mode returns the link (no email service) |
| `POST /contact` | P | Store a contact message |
| `POST /demo/enter` | P | Start a demo session `{role}` in a private copy of the demo world (kept when switching roles; disabled if `DEMO_ENABLED≠true` in production) |
| `POST /demo/reset` · `GET/POST /demo/scenario` | demo | Reset the caller's demo copy; scenario status/actions |
| `GET/PATCH /profile` | D N V (GET: A) | Own organisation / volunteer profile, demand, capacity, availability |
| `GET/POST /donations` | D (A list) | List / create (`submit:true` also screens and matches) |
| `GET /donations/:id` | D N V A | Detail with transitions; non-parties get 404; coordinates coarsened for non-owners |
| `GET /donations/:id/preview` | D A | Read-only engine output (ranked, excluded, plan) |
| `POST /donations/:id/actions` | D A (raise_safety: all) | `submit`, `cancel`, `rematch`, `update`, `raise_safety` |
| `GET /allocations?scope=&states=` | all | Role-scoped allocations (redacted) |
| `POST /allocations/:id/actions` | per action | `accept`/`reject` (N), `claim`/`volunteer_cancel`/`pickup`/`transit`/`arrive`/`delay` (V), `deliver` (N), `dispute` (D N V A), `resolve` (A) |
| `GET /allocations/:id/code?kind=pickup\|delivery` | D (pickup), V (delivery) | One-time code for the party that must display it |
| `GET /volunteer/nearby` | V | Open tasks within range, with blockers |
| `GET /map` | all | Markers/routes; exact for admin, ~1 km coarse otherwise; volunteers admin-only |
| `GET /analytics` | all (scoped) | Metrics with `basis` explanations |
| `GET /reports?format=csv\|pdf` · `GET /receipts/:id` | D N A | Exports and delivery receipt PDF |
| `POST /uploads` · `GET /evidence/:key` | D N V A | Private images (JPEG/PNG/WebP ≤ 3 MB, magic-byte checked); read only by parties/admin |
| `POST /ai/extract` | D | Draft field extraction (rule-based, English and Hindi); output validated and only pre-fills a form |
| `GET /stream` | all | SSE change feed |
| `GET /admin/queue?kind=verification\|safety\|disputes\|volunteers` · `GET /admin/donations` · `GET /admin/audit` · `GET/POST /admin/system` · `POST /admin/verify` · `POST /admin/safety` · `POST /admin/sweep` | A | Operations |
| `POST /internal/sweep` | secret | `x-cron-secret` header; runs the sweep for one mode |

Status codes: 400 validation, 401 unauthenticated, 403 forbidden/CSRF, 404, 409 conflict/invalid state, 410 expired code/window, 422 dispatch blocked, 429 rate limited/locked code.

## Kitchens, reports, billing and leads

All paths below use /api. Normal POST requests use the existing session, origin and rate checks. The Razorpay callback uses raw-body signature verification.

| Method and path | Access | Function |
|---|---|---|
| GET /demo/map | Public when demo enabled | Redacted demo markers and routes |
| GET /forecast | Donor or NGO | Organisation-specific estimate |
| GET, POST /kitchens | Donor | List or create with name and area |
| POST /kitchens/:id | Donor | Set active to true or false |
| POST /donations | Donor | Optional branchId selects an owned, active branch |
| GET /csr | Donor | Closed months, or PDF with ?month=YYYY-MM |
| GET, POST /billing | Donor | Status or hosted checkout creation |
| POST /razorpay/webhook | Signed provider request | Reconcile subscription status |
| GET /availability | Public | Runtime demo flag |
| POST /admin/leads/:id/contact | Admin | Claim, record a call, release or take over after inactivity |
| POST /admin/leads/:id/invite | Admin | Issue a short-lived donor registration code after conversion |
| POST /billing/reconcile | Donor | Refresh from provider, optionally supply externalId for pending creation |
| POST /billing/cancel | Donor | Immediate provider cancellation with confirm set to true |
