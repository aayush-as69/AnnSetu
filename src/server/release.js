import { createHash } from "node:crypto";
import { AppError } from "./errors";
export function policyId(policy) {
  return createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}
export function requireApproval(mode, policy, env = process.env) {
  if (mode !== "live" || env.ANNSETU_ENV !== "production") return;
  if (
    !env.SAFETY_REVIEWER?.trim() ||
    !env.SAFETY_APPROVAL_REF?.trim() ||
    env.SAFETY_POLICY_SHA256 !== policyId(policy) ||
    !(Date.parse(env.SAFETY_VALID_UNTIL) > Date.now())
  )
    throw new AppError(
      "REVIEW_REQUIRED",
      "Dispatch paused until the current food policy has documented professional approval.",
      503,
    );
}
