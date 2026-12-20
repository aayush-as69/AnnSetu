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

// A deployment counts as public when APP_URL names a host other than this machine. Local mode
// (which the demo needs) is still allowed there, but not with the built-in development secrets.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
export function isPublicUrl(env = process.env) {
  if (!env.APP_URL) return false;
  try {
    return !LOCAL_HOSTS.has(new URL(env.APP_URL).hostname);
  } catch {
    return false;
  }
}

// Problems that stop a local-mode server reachable at a public address from starting.
export function publicLocalProblems(env = process.env) {
  if (env.ANNSETU_ENV === "production" || !isPublicUrl(env)) return [];
  const problems = [];
  if (!env.TOKEN_SECRET || env.TOKEN_SECRET.length < 32)
    problems.push("TOKEN_SECRET must be set (>= 32 chars) when APP_URL is a public address");
  if (!env.INTERNAL_CRON_SECRET || env.INTERNAL_CRON_SECRET.length < 16)
    problems.push("INTERNAL_CRON_SECRET must be set (>= 16 chars) when APP_URL is a public address");
  if (env.DEV_RESET_LINKS === "true") problems.push("DEV_RESET_LINKS must not be true on a public address");
  return problems;
}

// Advice printed at startup; the server still starts.
export function deploymentWarnings(env = process.env) {
  const warnings = [];
  const hops = Number.parseInt(env.TRUSTED_PROXY_COUNT || "0", 10) || 0;
  if ((env.ANNSETU_ENV === "production" || isPublicUrl(env)) && hops === 0)
    warnings.push(
      "TRUSTED_PROXY_COUNT is 0, so client addresses are unknown and anonymous rate limits fall back to site-wide ceilings. Set it to 1 behind Render, Vercel or a load balancer.",
    );
  return warnings;
}

export function tokenSecret() {
  const s = process.env.TOKEN_SECRET;
  if (s) return s;
  if (isProd()) throw new Error("TOKEN_SECRET is required in production");
  if (isPublicUrl()) throw new Error("TOKEN_SECRET is required when APP_URL is a public address");
  return DEV_TOKEN_SECRET;
}

export function cronSecret() {
  const s = process.env.INTERNAL_CRON_SECRET;
  if (s) return s;
  if (isProd() || isPublicUrl()) return null;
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
  intake: process.env.AI_DRIVER === "bedrock" && process.env.BEDROCK_MODEL_ID ? "bedrock" : "rules",
  auth: "local-scrypt-sessions",
  database: "PostgreSQL via Drizzle",
});

export function integrationProblems(env) {
  const problems = [];
  if (env.API_GATEWAY_ORIGIN) {
    try {
      const u = new URL(env.API_GATEWAY_ORIGIN);
      if (u.protocol !== "https:" || u.origin !== env.API_GATEWAY_ORIGIN) throw Error();
    } catch {
      problems.push("API_GATEWAY_ORIGIN must be an exact HTTPS origin without a trailing slash");
    }
  }
  if (env.ANNSETU_WORKFLOW_DRIVER === "eventbridge" && !env.ANNSETU_EVENT_BUS)
    problems.push("EventBridge requires ANNSETU_EVENT_BUS");
  if (env.AI_DRIVER === "bedrock" && !env.BEDROCK_MODEL_ID) problems.push("Bedrock requires BEDROCK_MODEL_ID");
  if (env.NOTIFY_DRIVER === "sns" && !env.SNS_TOPIC_ARN) problems.push("SNS requires SNS_TOPIC_ARN");
  return problems;
}
