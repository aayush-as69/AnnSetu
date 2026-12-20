# Optional AWS providers

Optional AWS adapters and an AWS SAM template for running AnnSetu on serverless AWS services. The template is deployed as the CloudFormation stack `annsetu` in ap-south-1 (15 resources). The app runs on Render as the origin and is served through the stack's API Gateway; set `ALLOWED_HOSTS` to the gateway host so sign-in and actions work through it. The app-side adapters are off by default, and Bedrock is not enabled. The app, its PostgreSQL database, authentication, alert channels, billing and evidence storage work without it. Amazon S3 evidence storage is configured separately and is in use today (see [configuration](../docs/CONFIGURATION.md)).

## Configuration

Leave the following settings unset for local operation. Use an AWS workload role with permissions limited to the enabled resources and set AWS_REGION. Configure the app separately from the SAM stack.

| App setting | Purpose |
| --- | --- |
| ANNSETU_EVENT_BUS | RescueEventBus output for live transition events |
| ANNSETU_STATE_MACHINE | RescueWorkflowArn output for live allocation reservations |
| NOTIFY_DRIVER=sns and SNS_TOPIC_ARN | NotificationTopicArn output for role, correlation ID and event ID only. No message text or one-tap links. |
| AI_DRIVER=bedrock and BEDROCK_MODEL_ID | Sends live donor text to Bedrock for validated draft fields. Review data handling before enabling. Errors fall back to rules. |
| STORAGE_DRIVER=s3, S3_BUCKET, S3_REGION | Existing storage adapter. Use EvidenceBucketName for a new installation. Migrate existing objects before changing buckets. |

Run the existing live alerts or all-jobs schedule to drain AWS rows from integration_outbox. The Lambda only calls the sweep endpoint. Keep the normal maintenance jobs. A disabled destination leaves queued rows pending. Review the backlog before switching destinations. Consumers should deduplicate by eventId. Failed deliveries retry after five minutes and reach dead status after five failed attempts. Step Functions uses the row ID for the Standard execution name.

## Infrastructure scope

The SAM template needs a separately hosted application with a direct HTTPS origin (AppUrl without a trailing slash). Synchronize the generated CronSecret with the application's INTERNAL_CRON_SECRET through secret management. The scheduled Lambda calls /api/internal/sweep every minute. Avoid duplicating that schedule. The 30-minute workflow is an additional check. The server enforces the actual deadlines.

Cognito and DynamoDB are prospective migration resources. PostgreSQL and existing app sessions remain authoritative. Review costs, IAM, endpoint configuration and the intended schedule before deployment. Validate with sam validate --lint --template-file infra/template.yaml and test in an isolated account. Local provider tests mock AWS and do not certify deployment.
