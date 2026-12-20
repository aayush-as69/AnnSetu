# Known limits

AnnSetu is a hackathon-stage prototype. These are the limits we know about.

## Product

- Meal counts are donor estimates. Only recipient-confirmed meals count as impact.
- Screening thresholds in `src/lib/engine/policy.js` are illustrative and need sign-off from a food-safety professional. Software screening does not certify that food is safe.
- Map lines and ETAs are estimates, and maps need internet access to OpenStreetMap tiles.
- Hindi covers navigation, common actions, the NGO and volunteer flows and the guided steps. Server-generated text and some donor and admin screens are still in English.
- Billing is switched off (`BILLING_ENABLED=false`) and the pilot is free.

## Operations

- WhatsApp alerts need a Meta Business account and an approved template. Without them, alerts fall back to email and then in-app.
- Rate limits are per server instance, not distributed.
- Uploads are not scanned for malware.
- The privacy policy and terms (DPDP Act) have not had a legal review.
- Speech input and QR scanning depend on the browser and device, and have not been tested on a wide range of hardware.
- The AWS stack in [`infra/`](../infra/README.md) is deployed, but the live app uses only S3 from it so far. API Gateway proxies to the app but its host is not yet accepted by the origin check, and EventBridge, Step Functions, SNS, Cognito and DynamoDB are provisioned but not wired in, and Bedrock is designed only.

See [configuration](CONFIGURATION.md) for how each optional provider behaves, and [release checks](RELEASE.md) before any live launch.
