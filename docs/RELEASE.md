# AnnSetu release checks

This release is for controlled testing. The hosted demo and the full app run separately. The demo cannot send a report to a dispatcher.

| Capability | Private browser demo | Full app |
|---|---|---|
| Accounts and data | Fictional roles, reset on refresh | PostgreSQL and authenticated sessions |
| Quick reports | Simulated locally | Operator queue, donor claim and verification |
| Demand and surplus | Same-weekday average | Same-weekday average |
| Map | Fictional, 60-second refresh | Public demo disabled in production, private role views |
| Routes | Simulated movement | Estimated journey and external directions |
| Statements | Sample download | PDF plus scheduled SMTP delivery |
| Messaging and billing | No external sends or charges | Configurable providers, free pilot by default |

## Before enabling operations

1. Back up the database. Run `sh scripts/test-backup.sh` to check producer failure handling. For a successful drill, use `BACKUP_DIR` and `DATABASE_URL` with `sh scripts/backup.sh`, restore with `TARGET_DATABASE_URL` pointing to an **empty separate database** and `sh scripts/restore.sh path/to/backup.sql.gz`. Compare table counts and accepted meal sums, open a known receipt, and verify its evidence object separately. Back up object storage independently. Record duration and recovery point.
2. Apply `npm run db:migrate` including migration 0006. Start a fresh schedule cycle before accepting work. Inspect existing reservations for conflicts with newly configured service windows. Changes to standing needs take effect on the next IST reset. Pause dispatch during cutover.
3. Set ANNSETU_ENV=production, DEMO_ENABLED=false, the public HTTPS APP_URL, SMTP_HOST, MAIL_FROM, and the other secrets described in .env.example. Test recovery against a controlled mailbox. Verify that an expired or used link fails. Check password_reset.delivery_failed logs. Keep a separate, isolated local environment for demo sessions.
4. From the full source checkout with dependencies installed, run `node --import ./scripts/register.mjs scripts/policy-review.mjs`. Export the effective live policy to a qualified food-safety reviewer. Record their documented decision and validity period externally. Only after approval configure SAFETY_REVIEWER, SAFETY_APPROVAL_REF, SAFETY_POLICY_SHA256 (approved digest) and SAFETY_VALID_UNTIL (ISO timestamp with zone). Restart the server. Missing, changed or expired approval blocks new live submission, matching, assignment and pickup. The server checks configured metadata, not the reviewer's credentials. Never put a simulated approval in production.
5. Rehearse late collection, rejected food, missing evidence, recalls and trace-back. Test camera and microphone denial on actual phones. Verify provider sandbox events before enabling any external delivery.

## Reports and claims

A caller receives a short reference. Match the reference and phone in Quick reports. Claim the report before calling. Record contact or no answer. Release for shift changes. Another operator can take over after 15 minutes of inactivity. Convert only after confirmation. In Converted, issue a single-use donor code to the verified caller. A new code invalidates the previous one.

The caller registers as a donor with that code within 30 minutes, completes verification, opens the draft under active donations, records storage, allergens, times and packaging, saves, then submits for screening. Existing account merges require operator review. A report alone never confirms a pickup.

## Independent schedules

Send JSON with mode set to live and lane set as below to POST /api/internal/jobs using the internal cron secret header x-cron-secret. Keep the endpoint private. Compose is a local example.

| Lane | Delay after each run | Check |
|---|---|---|
| urgent | 45 seconds | Capacity reset, expiry and reassignment |
| alerts | 15 seconds | WhatsApp and email fallback |
| maintenance | 30 minutes | Reports, statements, retention and housekeeping |

Monitor settings keys jobs.urgent, jobs.alerts and jobs.maintenance for stale timestamps and failures. Retry a failed lane separately. Inspect per-donor statement keys of the form statement:YYYY-MM:UUID. Pending means missing mail configuration or address. Failed deliveries retry. Check SMTP logs before retrying a stale sending claim because an interrupted acknowledgement can cause duplicate delivery. For an authorised manual resend from the full checkout, use `node --import ./scripts/register.mjs scripts/resend-statement.mjs YYYY-MM DONOR_UUID TICKET --send`. Review legacy global month markers against provider logs during upgrade.

## Billing exceptions

Leave BILLING_ENABLED=false in the free pilot. Use a test account first. Review the following queue in a restricted staff session.

```sql
select org_id, external_id, status, updated_at
from subscriptions
where status in ('pending_creation','pending','halted','paused')
order by updated_at;
```

Check the plan and organisation in the provider dashboard. Recover an interrupted creation in Kitchens using the provider ID, then refresh. Never submit another creation while the provider outcome is unknown. If the provider confirms no subscription was created, document the ticket and have a database operator review the pending row before clearing it. Verify cancellation, renewal failure and delayed callbacks in the provider sandbox. Paid product terms and live entitlements remain outside the free pilot.
