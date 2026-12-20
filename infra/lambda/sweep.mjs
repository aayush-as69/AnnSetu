// EventBridge (scheduled) -> this Lambda -> POST /api/internal/sweep on the AnnSetu app.
// Expires unaccepted reservations, retries volunteer search and re-matching.
// (Needs @aws-sdk/client-secrets-manager, which is included in the Lambda Node.js runtime.)
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";

const sm = new SecretsManagerClient({});

export const handler = async (event) => {
  const task = event?.task === "aws" ? "aws" : "sweep";
  const cached = (await sm.send(new GetSecretValueCommand({ SecretId: process.env.CRON_SECRET_ARN }))).SecretString;
  const res = await fetch(`${process.env.APP_URL}/api/internal/${task}`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: { "content-type": "application/json", "x-cron-secret": cached },
    body: JSON.stringify({ mode: "live" }),
  });
  if (!res.ok) throw new Error(`${task} failed: ${res.status}`);
  await res.json();
  return { ok: true };
};
