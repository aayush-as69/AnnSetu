# AnnSetu V3 · अन्नसेतु

For the optional AWS providers on this branch, see [AWS recovery and configuration](infra/README.md).

Coordinate surplus meal pickups across Greater Noida and Delhi NCR. A donor registers a batch, the engine screens it and proposes recipient allocations, and a volunteer confirms each handover. Only recipient-confirmed meals count towards verified impact.

Built by **Team Startend** for **Winter Hacks** (Bharat Builds Tour, WeMakeDevs × AWS Builder Center), December 17–20, 2026.

This is a hackathon build. Use fictional data for demonstrations. Software screening does not certify that food is safe.

See [release checks and operating procedures](docs/RELEASE.md) before deployment.

## What it does

| Who | What they can do |
| --- | --- |
| **Donor** (restaurant, banquet hall, caterer) | Offer surplus food in three steps, by typing or speaking in English or Hindi; repeat a past donation in one click; follow each portion to a shelter; download delivery receipts, a monthly CSR statement and impact reports; manage several kitchens. |
| **NGO / shelter** | Set today's need, serving hours and capacity (or a weekly recurring need); accept or decline each offer before a volunteer is sent; confirm delivery with a one-time code or QR and record any rejected meals; see history and a demand estimate. |
| **Volunteer** | Set vehicle, capacity and availability; take nearby pickups or be assigned automatically; verify pickup and delivery with codes at both ends; track reliability and verified meals; download a contribution certificate. |
| **Operator (admin)** | Live operations map; approve partner documents; clear safety holds and disputes; quick reports from people without accounts; contact messages; analytics, audit log and system health. |
| **Anyone** | Report surplus food without an account, browse the public map, try the matching simulator on the home page, or explore the demo in any role. |

Under the hood: food-safety screening against FSSAI-style rules, explainable matching (need, distance, time left, capacity, dietary and packaging fit), row-locked inventory so meals are never promised twice, realtime updates, scheduled sweeps for expiry and reassignment, a Hindi switch for the main screens, and verified-only impact numbers. See [features and recent improvements](docs/IMPROVEMENTS.md) and the [roadmap](docs/ROADMAP.md).

## Run locally with Docker Desktop

From the extracted directory, run `docker compose up --build`. Open [the demo](http://localhost:3000/demo) once the app is ready. The Compose file provides PostgreSQL, schema setup, the app and three scheduled workers. Keep this local setup on your own machine. Its credentials are development defaults.

## Run locally with PowerShell

Use Node 22.13+ or 24, npm and an empty PostgreSQL database. Copy the example once. Edit DATABASE_URL to point at your own development database before starting schema setup.

```powershell
Copy-Item .env.example .env
notepad .env
npm ci
npm run db:migrate
npm run seed:demo
npm run build
npm start
```

Open [AnnSetu](http://localhost:3000). Use `npm run dev` for development. The seed command resets fictional demo records and sessions. Never run the test suite against a real deployment.

Password reset links go by email. To see them on screen while developing on your own machine, set `DEV_RESET_LINKS=true`; this works only for requests to `localhost` and never in production.

## Before you put it online

Local mode is meant for your own machine. To host the demo publicly, follow [Public demo deployment](docs/DEPLOY_DEMO_BUSINESS.md#public-demo-deployment): set `APP_URL` to the public address, real `TOKEN_SECRET` and `INTERNAL_CRON_SECRET` values (the server will not start without them on a public address) and `TRUSTED_PROXY_COUNT=1` behind a hosting proxy. Each demo visitor gets a private copy of the fictional world, so **Reset demo** and everything else they do affects only their copy. For a real service, use [the production setup](docs/DEPLOY_DEMO_BUSINESS.md#production-container).

## Try the merged experience

1. On the home page, try the lifecycle, allocation simulator and role tabs. The simulator uses the same matching and screening functions as the backend.
2. Open **Live demo**, choose **Start the guided scenario** and run each step in order. After allocation, check the map for the 90 and 60 meal routes. Simulate cancellation before pickup. Complete delivery to see verified totals. **Run everything** runs the whole flow in one request. Completed routes leave the active map.
3. Switch to **Donor**. Open **Kitchens**, add a second kitchen and download a closed-month CSR PDF. Choose the new location under **Create donation**. Dictate “150 vegetarian meals, hot, 65 degrees” or “१५० थाली शाकाहारी गर्म भोजन”. Extract fields and check them before submission.
4. Switch to the NGO dashboard for the demand estimate. The donor dashboard shows offered surplus. Use **हिन्दी** to switch key controls and the guided steps.
5. For manual handover, open separate browser profiles for donor, volunteer and NGO. The volunteer scans the donor QR at pickup. The recipient scans the volunteer QR on delivery. Check quantities before confirming. Six-digit codes work without the camera.

## Database migrations

The schema lives in `src/db/schema.js`; versioned SQL migrations live in `drizzle/` and are applied with `npm run db:migrate` (Compose and CI do this automatically). After changing the schema, run `npm run db:generate` and commit the new file in `drizzle/`.

A database created earlier with `npm run db:push` has the tables but no migration history. Run `npm run db:push` once to add the foreign keys (it stops and names the row if orphan records block one), then `npm run db:migrate -- --adopt-push-db`. For disposable demo data you can instead drop and recreate the database.

## Test and operate

- After building, run `npm run test:full` with a disposable database and port 3100 free. It starts a local Next server, checks health, runs Vitest and stops the server.
- Use the three independent schedules in Compose. Run `npm run jobs` for a manual pass across all live tasks. For a manual demo sweep use `npm run jobs -- demo`.
- Use `npm run create-admin` with ADMIN_EMAIL and ADMIN_PASSWORD in your environment to provision a live administrator.
- See [V3 configuration and limits](docs/V3.md), [verification](docs/TESTING.md), [API](docs/API.md) and [security](docs/SECURITY_AND_SAFETY.md).

## Project structure

- `src/app` — pages (App Router): public site in `(site)`, sign-in in `(auth)`, role workspaces in `(app)`, REST entry in `api`.
- `src/components/views` — one file per screen for each role.
- `src/server/http` — REST routes by area; `src/server/routes.js` dispatches them.
- `src/server/lifecycle` — the rescue lifecycle by stage; `src/server/rescue.js` is its entry point.
- `src/lib/engine` — pure screening, matching and state-machine logic shared by server and browser.
- `src/db/schema.js` and `drizzle/` — schema and migrations. `tests/` — Vitest suites; `scripts/ui-check.mjs` — browser checks.

The Next.js App Router application uses JavaScript and JSX, Drizzle, PostgreSQL, Leaflet and Tailwind. The merged landing experience lives in src/app/(site) and src/components/Story.jsx. Server policy, the matching engine, role workspaces, reporting, audits, tests and jobs use Version B as their foundation. Version A supplied the landing layout, lifecycle, role showcase and the approach to orchestration. Public and guided maps use B’s shared map renderer and data model. Local photos come from the Pexels references in Version B (6646987, 6995247 and 36766850).

## Team Startend

| Name | Role |
| --- | --- |
| Divyansh Pandey | Team leader |
| Aayush Singh | Team member |
| Bhavya Gupta | Team member |
| Divyaa Mohan | Team member |

Made for Winter Hacks, Bharat Builds Tour by WeMakeDevs in collaboration with AWS Builder Center. Questions or feedback: open an issue on [aayush-as69/AnnSetu](https://github.com/aayush-as69/AnnSetu/issues).
