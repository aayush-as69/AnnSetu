import { NextResponse } from "next/server";
import { pool } from "@/db";
import { isDraining } from "@/server/shutdown";

export const dynamic = "force-dynamic";

// Liveness for container and host health checks: the server answers and reaches the database.
// Business readiness (dispatch approval, alert backlog, configuration) is in /api/health, which
// an uptime monitor should watch. Keeping them apart stops a host from restarting a healthy
// container just because live dispatch is waiting for its safety approval.
export async function GET() {
  let ok = false;
  // While shutting down, report unhealthy so the host stops routing new requests here.
  if (!isDraining())
    try {
      await pool.query("select 1");
      ok = true;
    } catch {}
  return NextResponse.json(
    { status: ok ? "ok" : "down", service: "annsetu", time: new Date().toISOString() },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
