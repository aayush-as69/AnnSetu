# Configuration and operational limits

All optional services start disabled. The supplied Compose file is a local demo. For provider testing, set server environment variables in the app and worker separately or run both directly with the same private .env. Never commit tokens. Set ANNSETU_ENV=production, DEMO_ENABLED=false and unique long TOKEN_SECRET and INTERNAL_CRON_SECRET values before considering a live deployment. Review migrations on a staging database. The schema push command targets the configured database.

## Planning and reports

- Donors see offered meals, excluding drafts and rejected batches. NGOs see declared need. Both use the average for the same weekday over up to four prior weeks. Missing dates within the recorded history count as zero. At least two weeks of history are required.
- Reports cover closed IST months and confirmed handovers. Donors can download PDFs. The maintenance schedule retries the previous month by donor when SMTP is configured. See [release checks](RELEASE.md).
- Branches share an organisation’s permissions and billing. Select, add, archive or restore pickup kitchens using preset NCR locality centres. Branch-level staff accounts, street-level geocoding and independent branch compliance review are outside this build.

## Optional providers

| Feature | Configuration and behaviour |
|---|---|
| WhatsApp | Set WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TEMPLATE_PROPOSAL (optionally WHATSAPP_TEMPLATE_ASSIGNMENT). The approved template body takes six variables: organisation name, meals, food summary, pickup area, acceptance deadline (IST) and link. Messages go only to NGOs and volunteers who entered their own number in their profile and ticked the WhatsApp opt-in; unticking stops them. Delivery runs from the outbox in `scripts/jobs.mjs` with retries, then falls back to email (SMTP_HOST, MAIL_FROM) and finally to in-app only. No codes or street addresses are sent. |
| Amazon S3 storage | Set STORAGE_DRIVER=s3, S3_BUCKET, S3_REGION (ap-south-1 for our bucket), S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY. Leave S3_ENDPOINT empty for AWS; set it for Cloudflare R2 or MinIO. Photos and documents are written with @aws-sdk/client-s3 and served only through 5-minute presigned GET URLs after a permission check. Use an IAM user limited to that bucket. |
| Razorpay | Use test mode first. Provide RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_PLAN_ID and RAZORPAY_WEBHOOK_SECRET. Register the HTTPS endpoint /api/razorpay/webhook for subscription updates. One configured plan runs for 12 billing cycles. The signed webhook fetches current provider state and checks the organisation binding. Never grant access based on a browser redirect. The checkout displays actual terms. Donors can refresh status, recover an interrupted checkout and cancel. Only active status maps to subscribed. The pilot remains free and no rescue feature is paywalled. |

The integration_outbox table is leased by the jobs worker. Alerts get up to five attempts per channel. Near-expiry proposals may switch to email earlier. Investigate unsent rows at the attempt limit. Delivery is at least once and consumers should deduplicate by event ID. An interrupted billing request can leave pending_creation. Check Razorpay for an existing subscription and reconcile it before clearing a lock. Automated tests stub every provider, so they make no real AWS calls, messages, subscription orders or billable calls.

## Interface and data

- The public map uses only demo data. It hides volunteer markers, replaces participant names and rounds locations. Seed the demo first. Signed-in operations use role-specific data. The guided screen shows the current demo network. Never put real personal information into demo records.
- Speech requires a compatible browser and microphone permission. Speech can reach the browser’s recognition service. The text can be reviewed before extraction. QR decoding runs locally in jsQR and never submits a handover by itself. Use localhost or HTTPS and allow camera access. Hardware behaviour remains unverified.
- Hindi covers navigation, common actions, key form fields, landing headings and guided steps. Some explanations, logs, errors, options, reports and secondary screens remain English. The source includes the dictionary in src/components/Language.jsx.
- Cognito and DynamoDB in [`infra/`](../infra/README.md) are migration examples only. PostgreSQL and local sessions remain authoritative. The SAM stack is deployed as the CloudFormation stack `annsetu` in ap-south-1. The EventBridge, Step Functions and SNS adapters in `src/server/aws.js` are off unless configured, and the live demo does not configure them yet. Bedrock is designed only.
- Volunteer directions open external navigation. Map lines and ETA calculations are estimates. The public map uses fictional data and refreshes every 60 seconds when enabled.
