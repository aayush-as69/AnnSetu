import { NextResponse } from "next/server";
import { pool } from "@/db";
import { validateConfig } from "@/server/config";
import { storageHealth } from "@/server/storage";
import { getPolicy } from "@/server/core";
import { requireApproval } from "@/server/release";

export const dynamic = "force-dynamic";

// For an external uptime monitor: 200 when everything is fine, 503 otherwise. Counts only, no
// personal data. An alert more than 30 minutes past its due time counts as a failure.
const STUCK_MINUTES = 30;

export async function GET() {
  const checks = {};
  const started = Date.now();
  try {
    await pool.query("select 1");
    checks.database = { ok: true, ms: Date.now() - started };
  } catch {
    checks.database = { ok: false, ms: Date.now() - started };
  }
  checks.storage = await storageHealth();
  if (checks.database.ok) {
    try {
      const { rows } = await pool.query(
        `select count(*) filter (where status = 'pending')::int as pending,
                count(*) filter (where status = 'dead')::int as dead,
                greatest(0, coalesce(extract(epoch from now() - min(due) filter (where status = 'pending')) / 60, 0))::int as overdue_minutes
         from integration_outbox where mode = 'live'`,
      );
      const r = rows[0];
      // A job past its due time means the jobs runner has stopped or a provider is down.
      checks.outbox = {
        ok: r.overdue_minutes <= STUCK_MINUTES,
        pending: r.pending,
        dead: r.dead,
        overdueMinutes: r.overdue_minutes,
      };
    } catch {
      checks.outbox = { ok: false };
    }
  } else checks.outbox = { ok: false };
  // Live dispatch refuses to reserve food without a current safety approval for the exact policy.
  // That pause is an outage for donors and NGOs, so the monitor must see it.
  checks.dispatch = { ok: false };
  if (checks.database.ok) {
    try {
      requireApproval("live", await getPolicy("live"));
      checks.dispatch = { ok: true };
    } catch (err) {
      checks.dispatch = { ok: false, code: err?.code || "UNKNOWN" };
    }
  }
  const problems = validateConfig();
  const ok = checks.database.ok && checks.storage.ok && checks.outbox.ok && checks.dispatch.ok && problems.length === 0;
  return NextResponse.json(
    {
      status: ok ? "ok" : "degraded",
      service: "annsetu",
      database: checks.database.ok ? "up" : "down",
      checks,
      configProblems: problems.length,
      time: new Date().toISOString(),
    },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
