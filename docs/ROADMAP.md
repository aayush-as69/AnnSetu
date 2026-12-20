# Roadmap

AnnSetu is a hackathon-stage prototype. This is the order we would take it towards a pilot with real kitchens and shelters in Greater Noida.

## Next (pilot readiness)

1. **Notifications switched on for real.** WhatsApp templates for "food offered" and "volunteer assigned" are built but need an approved business number; add SMS as a fallback and an "arriving now" message. Volunteers at 10 PM read messages, not dashboards.
2. **Food-safety sign-off by a professional.** The screening thresholds are illustrative. Before any real food moves, an FSSAI-certified auditor should review the hold times, temperature ranges and packaging rules, and the app should record who approved each policy version.
3. **Onboarding for partners.** Guided document upload and verification for NGOs and kitchens, with status messages instead of a silent queue.
4. **Offline-tolerant volunteer screens.** Pickup and delivery codes that still work with a weak signal, syncing when the connection returns.

## Later (scaling up)

- **Route planning for multi-stop runs** so one van can serve two shelters on the way, using the existing distance and time-left inputs.
- **Recurring donations** for kitchens with predictable surplus (for example, every Saturday night), building on "Donate this again".
- **Shelter demand forecasting** from history, shown next to the current weekday average.
- **More languages** after Hindi (Punjabi, Bengali) through the same phrase tables.
- **Partner API** so caterers' order systems can create donations directly.

- **Wire the live app into the AWS stack.** The SAM template in [`infra/`](../infra/README.md) is deployed as the CloudFormation stack `annsetu` in ap-south-1 The live app is already served through its API Gateway. Next: point the app at the EventBridge bus, Step Functions workflow and SNS topic, move sign-in to Cognito, and turn on Bedrock for drafting donations from free text.

## Known limits today

See [known limits](LIMITATIONS.md) and [configuration](CONFIGURATION.md).
