// Runtime configuration + production configuration validation.
const DEV_TOKEN_SECRET = "dev-only-insecure-token-secret";
const DEV_CRON_SECRET = "dev-only-insecure-cron-secret";

export const isProd = () => process.env.ANNSETU_ENV === "production";

export function validateConfig(env = process.env) {
  const problems = [];
  if (env.ANNSETU_ENV === "production") {
    if (!env.SMTP_HOST || !env.MAIL_FROM)
      problems.push("Production needs SMTP_HOST and MAIL_FROM for account recovery");
    try {
      const u = new URL(env.APP_URL);
      if (
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.pathname !== "/" ||
        u.search ||
        u.hash ||
        ["localhost", "127.0.0.1"].includes(u.hostname)
      )
        throw Error();
    } catch {
      problems.push("APP_URL must be your public HTTPS origin");
    }
    if (!env.DATABASE_URL) problems.push("DATABASE_URL is required");
    if (!env.TOKEN_SECRET || env.TOKEN_SECRET.length < 32) problems.push("TOKEN_SECRET must be set (>= 32 chars)");
    if (!env.INTERNAL_CRON_SECRET || env.INTERNAL_CRON_SECRET.length < 16)
      problems.push("INTERNAL_CRON_SECRET must be set (>= 16 chars)");
    if (env.DEMO_ENABLED === "true") problems.push("DEMO_ENABLED should be false in production");
    if (env.STORAGE_DRIVER === "s3" && !(env.S3_BUCKET || env.EVIDENCE_BUCKET))
      problems.push("S3_BUCKET required when STORAGE_DRIVER=s3");
    if (env.STORAGE_DRIVER === "s3" && !(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY))
      problems.push(
        "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3 (signed URLs need them)",
      );
    if (
      env.BILLING_ENABLED === "true" &&
      !(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_PLAN_ID && env.RAZORPAY_WEBHOOK_SECRET)
    )
      problems.push("BILLING_ENABLED=true needs all RAZORPAY_* variables");
  }
  return problems;
}

export function tokenSecret() {
  const s = process.env.TOKEN_SECRET;
  if (s) return s;
  if (isProd()) throw new Error("TOKEN_SECRET is required in production");
  return DEV_TOKEN_SECRET;
}

export function cronSecret() {
  const s = process.env.INTERNAL_CRON_SECRET;
  if (s) return s;
  if (isProd()) return null;
  return DEV_CRON_SECRET;
}

// Paid plans are off until the terms say otherwise. Razorpay code stays, gated by this switch.
export const billingEnabled = (env = process.env) => env.BILLING_ENABLED === "true";
export const demoEnabled = () =>
  isProd() ? process.env.DEMO_ENABLED === "true" : process.env.DEMO_ENABLED !== "false";
export const costPerKm = () => Number(process.env.COST_PER_KM_INR || 8);

export const adapters = () => ({
  storage: process.env.STORAGE_DRIVER === "s3" ? "s3-compatible" : "local",
  alerts: [process.env.WHATSAPP_TOKEN ? "whatsapp" : null, process.env.SMTP_HOST ? "email" : null, "in-app"]
    .filter(Boolean)
    .join(" -> "),
  intake: "rules",
  auth: "local-scrypt-sessions",
  database: "PostgreSQL via Drizzle",
});
