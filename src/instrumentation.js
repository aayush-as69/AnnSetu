// Runs once when the Next.js server starts. In production an invalid configuration stops the
// server instead of serving with insecure defaults (see validateConfig in src/server/config.js).
import { validateConfig } from "./server/config";

export function register() {
  if (process.env.ANNSETU_ENV !== "production") return;
  const problems = validateConfig(process.env);
  if (!problems.length) return;
  const message = `AnnSetu refused to start: invalid production configuration:\n- ${problems.join("\n- ")}`;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Next.js logs a throwing instrumentation hook but keeps serving, so exit explicitly.
    console.error(message);
    process.exit(1);
  }
  throw new Error(message);
}
