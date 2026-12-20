# AWS integration

The existing app uses the ap-south-1 Gateway in front of Render and S3 for evidence. Existing `ALLOWED_HOSTS` entries remain supported as comma-separated HTTPS host names with optional ports. This revision adds a reservation rule and a delivery schedule. It requires a stack update and app configuration before activation. Local checks use mocked AWS clients.

## Configure a deployment

1. Run `npm run db:migrate` before deploying the server. Keep the same strong `TOKEN_SECRET` on every replica. Keep the canonical HTTPS `APP_URL` on the app and use that URL for the stack's `AppUrl`.
2. Validate with `sam validate --lint --template-file infra/template.yaml`. Review the change set, IAM permissions, data processing and costs before deploying. Leave the existing evidence bucket and S3 configuration intact.
3. Set the application's `INTERNAL_CRON_SECRET` to the value of the stack's CronSecret through secret management. Both Lambda schedules require it. Keep secret values out of source, command arguments and logs.
4. Save the CloudFormation describe-stacks JSON for the updated stack privately. Run `node scripts/aws-settings.mjs MODEL_ID < stack.json` locally with an approved Converse model ID. The script prints only the settings below. It makes no network requests. Review and apply these settings to the app together.

| Setting | Value or effect |
| --- | --- |
| API_GATEWAY_ORIGIN | Exact HTTPS ApiEndpoint output without path or trailing slash. Forwarded host headers cannot add origins. |
| AWS_REGION | Region of the API and message bus |
| ANNSETU_EVENT_BUS | RescueEventBus output for live transitions |
| ANNSETU_WORKFLOW_DRIVER=eventbridge | Mark live allocation reservations for the reservation rule |
| NOTIFY_DRIVER=sns and SNS_TOPIC_ARN | Publish role, correlation ID and event ID to NotificationTopicArn. Subscribe an authorized consumer separately. |
| AI_DRIVER=bedrock and BEDROCK_MODEL_ID | Send live intake text for validated drafts only. Rules handle errors and every demo. |

Use the SDK credential chain with a dedicated workload identity. Scope events:PutEvents to the bus, sns:Publish to the topic and bedrock:InvokeModel to the chosen model or inference profile and any required underlying models. Check SNS encryption permissions. The rule has its own role scoped to states:StartExecution on RescueWorkflowArn. PostgreSQL and application sessions remain authoritative.

## Delivery and verification

The minute schedules call authenticated POST /api/internal/sweep and /api/internal/aws separately. The latter leases up to 30 pending outbox records within a time budget. Existing live alerts jobs can also drain the queue. Keep maintenance scheduled for expired rate buckets. Failed deliveries retry after five minutes and reach dead status after five attempts. Monitor pending age, dead rows, EventBridge FailedInvocations and workflow failures. Acceptance by the bus or topic does not prove downstream consumption.

Only a live allocation entering RESERVED with watch set to true starts a watch via EventBridge. The workflow waits 30 minutes and calls the idempotent sweep. The normal sweep enforces actual deadlines. Legacy direct mode uses ANNSETU_STATE_MACHINE with no workflow driver. Drain legacy rows before removing its permissions. The event marker prevents double scheduling during cutover. Delivery is at least once. Deduplicate notifications by eventId.

After a separately approved rollout, verify sign-in and demo actions through both hosts, then follow a synthetic live reservation through the outbox, rule, execution and subscriber. Check the intake response source with non-sensitive text. To pause new deliveries remove the corresponding driver and destination settings together. Disabled destinations retain pending rows. Leave the database migration in place.
