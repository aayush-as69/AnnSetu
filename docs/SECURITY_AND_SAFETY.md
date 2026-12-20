# Security, privacy and food-safety assumptions

## Security controls implemented

- **Auth**: scrypt password hashing; random 256-bit session tokens stored only as SHA-256 hashes; 12 h expiry; httpOnly + SameSite=Lax cookie (Secure when `ANNSETU_ENV=production`).
- **RBAC**: each route declares allowed roles; services re-check ownership (donor org, recipient org, assigned volunteer). Non-parties get 404/403. Admins cannot be self-registered (`npm run create-admin`).
- **Validation**: Zod schemas on all inputs; DB `CHECK` constraints on inventory.
- **Rate limiting**: in-memory sliding window (login, register, reset, contact, uploads, AI, code verification, generic API). *Single-instance only; API Gateway throttling is the AWS equivalent.*
- **CSRF**: Origin/host check on mutating requests plus SameSite cookies.
- **Verification codes**: HMAC-derived 6-digit codes (no plaintext stored), bound to token + allocation + kind, 30-min expiry, single use, 5 attempts (counted outside the business transaction so failures persist), concurrent replay yields one winner.
- **Idempotency keys** on action endpoints.
- **Uploads**: type allow-list by magic bytes, 3 MB cap, random file names, stored outside `public/`, served via an authorised route with `private, no-store`.
- **Location privacy**: non-admin viewers get coordinates rounded to ~1 km; precise addresses only for the assigned volunteer (active mission), the receiving NGO, and admins; volunteer positions are admin-only.
- **Audit**: append-only `audit_logs` with correlation IDs; sensitive keys (`password`, `token`, `code`, `phone`, `address`, …) redacted.
- **Demo isolation**: `mode` column on every table; each demo visitor works in a private copy (`demo-<id>` mode) that no other visitor can see; demo users have no password hash; sessions are rejected if the user's mode differs from the session's mode; demo entry is disabled when `DEMO_ENABLED` is not `true` in production; there is no anonymous production fallback.
- **Production config validation**: `validateConfig()` (surfaced at `/api/health` and `/admin/system`) fails health in production when secrets are missing/short or demo is enabled.
- **Headers**: `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`.
- **Storage**: a private bucket; files are reached only through 5-minute signed URLs after a permission check.

A nonce-based Content Security Policy is set on dynamic pages and HSTS in production, and `npm audit` reports 0 issues.

Not done: Cognito/MFA wiring, malware scanning of uploads, distributed rate limiting, field-level encryption.

## Food-safety assumptions

AnnSetu performs **software eligibility screening**, not a food-safety assessment. A photograph, an AI output or a countdown never certifies food.

Policy basis: Food Safety and Standards (Recovery and Distribution of Surplus Food) Regulations, 2019 (FSSAI). Taken from the regulations: food must be safe; segregated; packed to avoid contamination; carried in clean covered containers with date marking; prepared food labelled with name, source, date of preparation, last date of consumption and veg/non-veg; distributed within shelf life; refrigerators for surplus food below 7 °C; records including food temperature, quantities and dates.

Deliberately **not invented**: the regulations give no universal hours-since-preparation limit. AnnSetu uses (1) the donor-declared last time of consumption as the primary limit and (2) configurable secondary windows (hot-held 4 h, ambient 2 h, refrigerated 12 h) and a hot-holding minimum of 60 °C that are **illustrative, labelled as such, and not professionally validated**. Every screening result and policy version is stored.

Implemented rules: mandatory declarations → `ON_HOLD` (missing information); temperature out of range, open packaging, or an unresolved safety concern → `ON_HOLD` (manual review, human release needs a ≥10-character note and is audited); elapsed windows → `REJECTED`; dispatch is re-screened at matching and at pickup; recipient can reject portions with reasons; allergens and veg/non-veg are mandatory. Missing-information holds can only be cleared by the donor supplying data — an admin cannot override them.

Before any real use, a qualified food-safety professional must validate thresholds and procedures.

## AI boundaries

The rule-based intake parser can only propose draft donation fields, validated with Zod and shown to the donor for review. It cannot approve safety, override eligibility, change inventory, complete deliveries, verify organisations or produce metrics. Every workflow works with AI off. Not implemented: voice input, incident summarisation, demand-pattern suggestions, draft report generation, LLM-written match explanations (explanations are generated from verified engine outputs by templates).
