# Deployment, cost, demo script and startup overview

## Deployment

**Local / Docker**: see README. **Production-style container**: build the image (`Dockerfile`), provide PostgreSQL, run `npx drizzle-kit push --force` once, set:

```
ANNSETU_ENV=production  DATABASE_URL=…  TOKEN_SECRET=<>=32 chars>  INTERNAL_CRON_SECRET=<>=16 chars>  DEMO_ENABLED=false
```
Check `GET /api/health` (returns 503 and `configProblems` if misconfigured). Create the first admin with `npm run create-admin`.

**AWS**: the SAM template and Lambda design are parked on the `parked/aws` branch and are not maintained on main.

## AWS cost considerations (estimates, not quotes)

Idle prototype: mostly pennies (Lambda per-minute schedule ≈ 43k invocations/month, inside the free tier; DynamoDB on-demand and SNS/S3 at negligible volume). The dominant costs would be the container runtime and a managed PostgreSQL (or RDS) instance, and API Gateway requests at scale. Bedrock is optional and billed per token. Re-check current AWS pricing before budgeting.

## Three-minute demo script — “The 10 PM Wedding Rescue”

1. **0:00 Landing** — Headline, then scroll to the *interactive allocation demo*; drag meals to 150, set hours since prep to 5 to show dispatch blocked at screening, then back to 1.5.
2. **0:35 `/demo` → Start the guided scenario** — banner shows simulation labels. Press **Run step** 1–2: screening checks listed, with the “not a food-safety assessment” note.
3. **1:00 Step 3–4** — eligible Shelter A (90) and Shelter B (60) with explanations; excluded organisations with reasons (diet, capacity, distance, no demand).
4. **1:20 Step 5–7** — atomic allocation 90 + 60 (inventory line “150 total = 0 unallocated + 150 reserved”), volunteers assigned; open **Live map** in another tab.
5. **1:45 Steps “accept” → “Volunteer cancels”** — Neha cancels; automatic replacement Imran with recalculated feasibility.
6. **2:10 Pickup and delivery** — donor code, volunteer code, recipients verify; receipts generated.
7. **2:30 Failure controls** — *Reset demo*, run through allocate, then **Duplicate claims** (one winner of four) and **Network interruption** (idempotent replay).
8. **2:50 Admin → Analytics** — verified meals only; “How these numbers are measured”. Close on the audit log timeline for the donation.

## Startup overview (hypotheses, not facts)

- **Problem**: surplus food from events and kitchens is discovered late; coordination, capacity, safety and trust are the bottleneck.
- **Customers**: free for NGOs/shelters/volunteers; paid reporting and workflow for hospitality businesses and caterers.
- **Hypothesised tiers** (unvalidated): Community free · Starter ₹499/mo · Professional ₹1,499/mo · Hospitality ₹4,999/mo · Enterprise custom. No payment collection is implemented.
- **Moat candidates**: explainable matching with recorded decisions, verified-impact data suited to CSR reporting, operational trust (traceability, handover verification).
- **Next steps**: food-safety adviser validation, pilot with 2–3 kitchens and 3–5 NGOs in Greater Noida, Cognito + managed DB migration, real routing API, SMS/WhatsApp notifications.
