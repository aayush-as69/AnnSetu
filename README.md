<div align="center">

# AnnSetu · अन्नसेतु

**Get tonight's leftover wedding feast to a shelter before it spoils: matched, routed and verified at both handovers.**

[![CI](https://github.com/aayush-as69/AnnSetu/actions/workflows/ci.yml/badge.svg)](https://github.com/aayush-as69/AnnSetu/actions/workflows/ci.yml)
![Tests](https://img.shields.io/badge/tests-250%20passing-2ea44f)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs)
![Node](https://img.shields.io/badge/Node-22.13%2B-339933?logo=nodedotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Drizzle-4169E1?logo=postgresql&logoColor=white)
![Amazon S3](https://img.shields.io/badge/Amazon%20S3-ap--south--1-FF9900?logo=amazons3&logoColor=white)
![Winter Hacks](https://img.shields.io/badge/Winter%20Hacks-WeMakeDevs%20%C3%97%20AWS-1f6feb)

### [▶ Live demo: annsetu-winterhacks.onrender.com](https://annsetu-winterhacks.onrender.com)

Also served through the AWS front door: [Amazon API Gateway (ap-south-1)](https://ruaueur4vc.execute-api.ap-south-1.amazonaws.com/demo)

<sub>Hosted on Render's free tier, so the first visit can take about a minute to wake up. No account needed: choose <b>Live demo</b> to explore any role on fictional data.</sub>

Built by **Team Startend** for **Winter Hacks** (Bharat Builds Tour, WeMakeDevs × AWS Builder Center), December 17–20, 2026.

</div>

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/landing.jpg" alt="AnnSetu home page with the 10 PM Wedding Rescue demo card" width="100%">
</p>

| Donor: create a donation (type or speak, English or Hindi) | NGO: accept or reject a proposed allocation |
| --- | --- |
| ![Donor create donation](docs/screenshots/donor-new-donation.jpg) | ![NGO allocation review](docs/screenshots/ngo-review.jpg) |
| **Operator: verified-only analytics** | **Volunteer: active pickup on mobile** |
| ![Admin analytics](docs/screenshots/admin-analytics.jpg) | <img src="docs/screenshots/volunteer-mission-mobile.jpg" alt="Volunteer active pickup" width="300"> |

Every screen above runs on fictional demo data. Try it yourself at [annsetu-winterhacks.onrender.com/demo](https://annsetu-winterhacks.onrender.com/demo) (allow about a minute for the free-tier server to wake up).

## The problem

Indian weddings and banquets cook for the guest list they hoped for, not the one that showed up. When the hall closes at 10 PM, trays of good food are thrown out within the hour, while shelters a few kilometres away are short of dinner. The food exists and the need exists. What is missing is a fast, trustworthy way to split one batch across several recipients, find someone to carry it, and prove it actually arrived.

**Who it is for**

- **Donors**: banquet halls, caterers, restaurants and hotels with surplus food.
- **NGOs and shelters**: night shelters, orphanages and community kitchens that can use it tonight.
- **Volunteers**: people with a bike or car who can do a pickup nearby.
- **Operators**: the team that verifies partners, clears safety holds and watches the network.

## The 10 PM Wedding Rescue

Winter is wedding season in North India, and it is also when night shelters fill up. The built-in demo plays out that exact evening:

1. At 10 PM a banquet hall in Knowledge Park III, Greater Noida reports **150 vegetarian meals**, hot, by voice or text.
2. The screening engine checks food type, temperature and time since cooking against FSSAI-style rules and sets a use-by time.
3. The matching engine splits the batch: **90 meals to Shelter A and 60 to Shelter B**, scored on need, distance, time left, capacity, diet and packaging fit, with the reasons shown.
4. Each shelter accepts or declines before any volunteer is sent. Meals are row-locked so they are never promised twice.
5. A volunteer picks up with a one-time code from the donor and delivers with a code or QR from the shelter.
6. Only meals the recipient confirms count towards impact. Rejected meals are recorded, not hidden.

Choose **Run 10 PM Wedding Rescue** on the home page, or **Start the guided scenario** in the demo, to run it step by step. **Run everything** completes the whole flow in one request.

## Features

| Who | What they can do |
| --- | --- |
| **Donor** | Offer surplus food in three steps, by typing or speaking in English or Hindi; "Donate this again" in one click; follow each portion to a shelter; download delivery receipts, a monthly CSR statement and impact reports; manage several kitchens. |
| **NGO / shelter** | Set today's need, serving hours and capacity (or a weekly recurring need); accept or decline each offer before a volunteer is sent; confirm delivery with a one-time code or QR and record rejected meals; see history and a demand estimate. |
| **Volunteer** | Set vehicle, capacity and availability; take nearby pickups or be assigned automatically; verify pickup and delivery with codes at both ends; track reliability and verified meals; download a contribution certificate PDF. |
| **Operator** | Live operations map; approve partner documents; clear safety holds and disputes; quick reports from people without accounts; analytics, audit log and system health. |
| **Anyone** | Report surplus without an account, browse the public map, try the matching simulator on the home page, or explore a private copy of the demo in any role. |

Under the hood: explainable matching, food-safety screening, row-locked inventory, realtime updates, scheduled sweeps for expiry and reassignment, a Hindi switch for the main screens, a "Start here" checklist on every dashboard, per-client rate limits, and verified-only impact numbers. See [features and recent improvements](docs/IMPROVEMENTS.md).

## Tech stack

| Layer | Technology |
| --- | --- |
| App | Next.js 16 (App Router), React 19, JavaScript/JSX, Tailwind CSS 4 |
| Data | PostgreSQL, Drizzle ORM with versioned SQL migrations |
| Maps and media | Leaflet with marker clustering, QR codes (qrcode, jsQR), PDFKit for receipts and certificates |
| Validation and data fetching | Zod, TanStack Query |
| Cloud | Amazon S3 (`@aws-sdk/client-s3`), AWS CLI for backups |
| Messaging (optional) | SMTP email via Nodemailer, WhatsApp Cloud API templates |
| Quality | Vitest, Playwright with axe-core page checks, ESLint, Prettier, GitHub Actions CI |
| Run | Docker and Docker Compose, or plain Node 22.13+ |

## Architecture

```mermaid
flowchart LR
    subgraph Users
        D[Donor]
        N[NGO / shelter]
        V[Volunteer]
        A[Operator]
    end

    subgraph App["Next.js app (App Router)"]
        UI[Role dashboards<br/>English / Hindi]
        API[REST routes<br/>src/server/http]
        ENG[Engine<br/>screening, matching,<br/>state machine]
        LC[Rescue lifecycle<br/>allocate, pickup, deliver]
    end

    DB[(PostgreSQL<br/>Drizzle)]
    S3[(Amazon S3<br/>ap-south-1<br/>evidence bucket)]
    JOBS[Scheduled jobs<br/>expiry, reassignment,<br/>alerts, statements]
    MSG[Email / WhatsApp]

    GW[Amazon API Gateway<br/>ap-south-1]

    D & N & V & A --> GW --> UI --> API
    API --> ENG
    API --> LC --> DB
    API -- "photos and documents<br/>(PutObject)" --> S3
    API -- "5-minute signed GET URL<br/>after permission check" --> UI
    JOBS --> API
    LC --> MSG
```

The engine in `src/lib/engine` is pure logic, so the home-page simulator in the browser and the server use the same screening and matching code.

## How we use AWS

Honest status as of submission. The Next.js app and its PostgreSQL database run on Render as the origin. Amazon API Gateway is the AWS front door in front of it.

**In use**

- **Amazon API Gateway (HTTP API), ap-south-1.** The live app is reachable through API Gateway at [ruaueur4vc.execute-api.ap-south-1.amazonaws.com/demo](https://ruaueur4vc.execute-api.ap-south-1.amazonaws.com/demo), which proxies every request to the Render origin. Sign-in and all demo actions work through it. The app accepts the gateway host through `ALLOWED_HOSTS`.
- **Amazon S3 for evidence uploads.** Food photos and partner verification documents are stored in a private bucket in **ap-south-1 (Mumbai)**, written with `@aws-sdk/client-s3` (`src/server/storage.js`). Nothing in the bucket is public. After a permission check the app hands out a short-lived (5 minute) SigV4 presigned GET URL. The live demo runs with `STORAGE_DRIVER=s3`, through a dedicated IAM user whose policy allows only object read, write and delete on that bucket.
- **AWS SAM and CloudFormation.** [`infra/template.yaml`](infra/template.yaml) is deployed as the CloudFormation stack `annsetu` in ap-south-1 (15 resources).
- **AWS CLI for database backups.** `scripts/backup.sh` runs `pg_dump | gzip`, uploads with `aws s3 cp` and keeps the newest 14 copies with `aws s3 ls` and `aws s3 rm`.

**Provisioned by the stack, not yet wired into the live app**

The same stack also creates a scheduled Lambda (calls the app's sweep endpoint), an EventBridge bus, a Step Functions workflow, an SNS topic, a Cognito user pool, a DynamoDB table, a Secrets Manager secret and CloudWatch logs and alarms. The app has adapters for EventBridge, Step Functions and SNS (`src/server/aws.js`), switched on by the settings in [`infra/README.md`](infra/README.md). The live demo does not set them yet, so rescue events still flow through PostgreSQL, and PostgreSQL sessions remain the source of truth instead of Cognito and DynamoDB.

**Designed only**

- **Amazon Bedrock** for drafting donation fields from free text (`AI_DRIVER=bedrock`). The adapter is written and covered by mocked tests, but it is not enabled anywhere. Intake uses rules.

## Quick start

### Docker (fastest)

```bash
git clone https://github.com/aayush-as69/AnnSetu.git
cd AnnSetu
docker compose up --build
```

Open <http://localhost:3000/demo>. Compose starts PostgreSQL, applies migrations, runs the app and three scheduled workers. Its credentials are development defaults for your own machine only.

### Node

Needs Node 22.13+ (or 24), npm and an empty PostgreSQL database.

```bash
cp .env.example .env        # then set DATABASE_URL
npm ci
npm run db:migrate
npm run seed:demo           # fictional demo data
npm run dev                 # or: npm run build && npm start
```

On Windows PowerShell use `Copy-Item .env.example .env` for the first line.

## Environment variables

Copy `.env.example` for the full, commented list. The ones that matter most:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. |
| `APP_URL` | Public base URL, used in links inside alerts. |
| `ALLOWED_HOSTS` | Extra public hosts that front the app, such as an API Gateway URL (comma separated). |
| `TOKEN_SECRET` | HMAC secret for pickup and delivery codes (32+ characters in production). |
| `INTERNAL_CRON_SECRET` | Shared secret for the scheduled job endpoints. Required on a public `APP_URL`. |
| `TRUSTED_PROXY_COUNT` | `1` behind Render, Vercel or a load balancer; `0` on your own machine. |
| `DEMO_ENABLED`, `DEMO_PER_VISITOR` | Demo mode, and a private demo copy per visitor (expires after `DEMO_WORLD_TTL_HOURS`, at most `DEMO_MAX_WORLDS`). |
| `STORAGE_DRIVER` | `local` (default, files in `.data/evidence`) or `s3`. |
| `S3_BUCKET` | Bucket name, for example `annsetu-evidence-<account-id>`. |
| `S3_REGION` | `ap-south-1` for our AWS bucket (`auto` for Cloudflare R2). |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Credentials of an IAM user scoped to the bucket. Needed to sign URLs. |
| `S3_ENDPOINT` | Leave empty for AWS. Set it only for S3-compatible stores such as R2 or MinIO. |
| `SMTP_*`, `MAIL_FROM` | Email for password reset and alerts (required in production). |
| `WHATSAPP_*` | Optional WhatsApp Cloud API alerts to people who opted in. |

Never commit `.env`. To host a public demo, follow [Public demo deployment](docs/DEPLOY_DEMO_BUSINESS.md#public-demo-deployment).

## Tests

**250 tests across 27 files pass in CI**, plus 54 browser page checks with no failures or page errors.

```bash
npm run lint
npm test               # Vitest; needs a disposable PostgreSQL database
npm run test:full      # after a build: starts a server on port 3100, checks health, runs Vitest
npm run test:ui        # Playwright + axe-core page checks
```

Never run the test suite against a real deployment. See [verification](docs/TESTING.md).

## Project structure

```
src/app               pages: public site (site), sign-in (auth), role workspaces (app), REST entry (api)
src/components/views  one file per screen for each role
src/server/http       REST routes by area, dispatched from src/server/routes.js
src/server/lifecycle  the rescue lifecycle by stage, entry point src/server/rescue.js
src/lib/engine        pure screening, matching and state-machine logic (server and browser)
src/db, drizzle/      schema and versioned migrations
tests/                Vitest suites; scripts/ui-check.mjs runs the browser checks
infra/                AWS SAM template and Lambda (deployed as stack annsetu)
```

More: [architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [configuration](docs/CONFIGURATION.md) · [security and safety](docs/SECURITY_AND_SAFETY.md) · [release checks](docs/RELEASE.md) · [limitations](docs/LIMITATIONS.md)

## Roadmap

What comes next, including the AWS services above, is in [docs/ROADMAP.md](docs/ROADMAP.md).

## Team Startend

| Member | Role | GitHub |
| --- | --- | --- |
| Divyansh Pandey (team leader) | Frontend and UI/UX | [@pandeyji0070](https://github.com/pandeyji0070) |
| Aayush Singh | Backend and infrastructure | [@aayush-as69](https://github.com/aayush-as69) |
| Bhavya Gupta | Research | [@guptabhavyaa1112-ctrl](https://github.com/guptabhavyaa1112-ctrl) |
| Divyaa Mohan | Testing and QA | [@DivsAndDigits](https://github.com/DivsAndDigits) |

---

This is a hackathon build. Use fictional data for demonstrations. Software screening does not certify that food is safe.

Made for Winter Hacks, Bharat Builds Tour by WeMakeDevs in collaboration with AWS Builder Center. Questions or feedback: [open an issue](https://github.com/aayush-as69/AnnSetu/issues).
