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
- Public deployments require PostgreSQL for shared limits. Offline development defaults to process-local counters.
- Uploads are not scanned for malware.
- The privacy policy and terms (DPDP Act) have not had a legal review.
- Speech input and QR scanning depend on the browser and device, and have not been tested on a wide range of hardware.
- The [AWS setup guide](../infra/README.md) covers the Gateway origin, scheduled delivery, EventBridge reservation watches, SNS and Bedrock. The updated stack and app settings still require deployment and cloud verification. Cognito and DynamoDB remain migration options.

See [configuration](CONFIGURATION.md) for how each optional provider behaves, and [release checks](RELEASE.md) before any live launch.
