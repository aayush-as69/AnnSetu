// The node scripts (jobs, sweep, seed, create-admin) import app modules through the "@/" alias.
// After tsconfig.json was replaced by jsconfig.json they need scripts/register.mjs; this keeps
// them runnable.
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";

describe("node scripts", () => {
  it("runs the sweep script through the alias-aware loader", () => {
    const out = execFileSync(process.execPath, ["--import", "./scripts/register.mjs", "scripts/sweep.mjs", "demo"], {
      encoding: "utf8",
      timeout: 60000,
    });
    expect(out).toMatch(/expiredReservations/);
  });
});
