# Features and recent improvements

This page lists what changed in the latest rounds of work on AnnSetu V3, newest first, and how each change was tested. For what the app does overall, see the [README](../README.md#what-it-does).

## December 20, 2026: usability and new features

| Change | Why | How it was checked |
| --- | --- | --- |
| **Start here guide on every dashboard.** Three numbered steps per role (donor, NGO, volunteer, operator) with links, ticked off as they are opened, hideable. Demo visitors also get a link to the guided scenario. | A first-time user, or a judge, could not tell where the main journey starts without a walkthrough. | Browser check on all role pages (no layout overflow, no accessibility violations); remembered per browser without a hydration mismatch. |
| **Repeat a past donation.** "Donate this again" on a donation opens the form pre-filled with its food, quantity, storage, packaging, dietary and allergen details. Times, photo and pickup point start fresh. | Kitchens give the same food again and again; retyping it is the slowest part of donating. | Clicked through in the demo: the form opens with the copied fields and a note saying the times are new. |
| **Volunteer contribution certificate.** A PDF of verified deliveries, meals accepted, shelters served and the period covered, from the volunteer dashboard. Demo certificates are marked fictional. | Student volunteers need proof of service hours for college. | 3 tests: only completed, code-verified deliveries count; empty state; only the volunteer can download it. |
| **Layout fixes.** Sidebar stays in view on long pages; nested pages show the right breadcrumb; the home-page simulator shows "81% match" instead of a raw score. | Small things a new user notices. | Screenshots before and after. |
| **Stricter lint.** Unused imports and undefined names are now errors; about a dozen leftovers removed. | A missing import would only have shown up at runtime. | `npm run lint` clean. |
| **Hindi** for all of the new text. | The Hindi switch should not fall back to English on new screens. | Phrase table entries added. |

## December 19–20, 2026: review fixes, demo isolation and structure

- **Private demo per visitor.** Each visitor who enters the demo gets their own seeded copy (under a second to create), kept when switching roles, deleted after 8 hours unused, capped at 200 copies. One visitor's clicks or reset never change what another sees. 5 tests.
- **Unique receipt numbers.** Ten characters of the delivery id instead of six, plus a database unique index; existing duplicates are renamed by the migration.
- **Sign-up probing limited.** Per-device cap on registrations, and a device that keeps hitting "email already exists" is blocked for an hour.
- **Security advisories cleared.** `npm audit` reports 0 issues.
- **Code split for maintainability.** The REST routes (about 1,350 lines) are now 8 files by area; the rescue service (about 1,660 lines) is 8 files by lifecycle stage; the donor and admin screens are one file per screen. Behaviour is unchanged.
- **Code review fixes** (earlier the same day): reset links are emailed instead of returned by the API; admin messages are scoped to their mode; per-client rate limits for public endpoints; receipts are looked up by id; exports no longer stop at 200 rows; upload ownership is checked on edit; request bodies are capped at 64 KB; secure cookies behind HTTPS proxies; the health check reports when dispatch is blocked; graceful shutdown; new database indexes. 15 tests.
- **Audit findings** (8): deleted NGO needs no longer receive food; fully booked serving windows are skipped so another shelter can be matched; the map shows every opening window; reports page past the newest 200; failed CSR emails retry for six months; health reflects blocked dispatch; dashboard and CSR use India time; registration keeps the phone number the donor typed. 11 tests.

## Testing

`npm run test:full` runs the Vitest suites against a live local server and a disposable database (245 tests at the time of writing). `npm run test:ui` loads 54 pages at desktop and phone width and fails on layout overflow, serious accessibility violations, page errors or engineering jargon on role screens. See [verification](TESTING.md).
