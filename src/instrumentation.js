// Runs once when the Next.js server starts. An invalid configuration stops the server instead of
// serving with insecure defaults: the full production check (validateConfig in
// src/server/config.js), and for local mode on a public address, the secrets that must not fall
// back to the development values.
import { integrationProblems, deploymentWarnings, publicLocalProblems, validateConfig } from "./server/config";

export function register() {
  for (const w of deploymentWarnings(process.env)) console.warn(`AnnSetu configuration warning: ${w}`);
  const prod = process.env.ANNSETU_ENV === "production";
  const problems = prod ? validateConfig(process.env) : publicLocalProblems(process.env);
  problems.push(...integrationProblems(process.env));
  if (!problems.length) {
    if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_MANUAL_SIG_HANDLE === "true")
      import("./server/shutdown").then((m) => m.installShutdown());
    return;
  }
  const message = `AnnSetu refused to start: invalid ${prod ? "production" : "public local-mode"} configuration:\n- ${problems.join("\n- ")}`;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Next.js logs a throwing instrumentation hook but keeps serving, so exit explicitly.
    console.error(message);
    process.exit(1);
  }
  throw new Error(message);
}
