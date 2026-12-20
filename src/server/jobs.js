// Everything that runs on a schedule, in order, for one mode. Called by scripts/jobs.mjs in
// development and by POST /api/internal/jobs (shared secret) in production, so the standalone
// image needs no build tools to run its jobs.
import { cleanupLimits } from "./ratelimit";
import { flushAws } from "./aws";
import { sweep } from "./rescue";
import { monthly, resetDailyCapacity } from "./operations";
import { flushAlerts, emailSender } from "./messaging";
import { sendMonthlyStatements } from "./statement";
import { deleteOrphanUploads } from "./evidence";
import { purgeExpiredSessions } from "./housekeeping";
import { applyRetention } from "./retention";

import { setSetting } from "./core";
import { logger } from "./log";
import { demoEnabled } from "./config";
import { listWorlds, purgeDemoWorlds } from "./demo";

// "demo" covers the shared demo world and every visitor's private copy of it.
export async function runJobs(mode = "live", lane = "all") {
  if (!["demo", "live"].includes(mode) || !["urgent", "alerts", "maintenance", "all"].includes(lane))
    throw Error("Unknown schedule");
  if (mode === "live") return runFor(mode, lane);
  const modes = ["demo", ...(await listWorlds()).map((w) => w.mode)];
  const results = {};
  const failed = [];
  for (const m of modes) {
    try {
      results[m] = await runFor(m, lane);
    } catch (err) {
      failed.push(m);
      results[m] = { error: err.message };
    }
  }
  if (failed.length) throw Error(`Scheduled tasks failed in ${failed.join(", ")}`);
  return results;
}

async function runFor(mode, lane) {
  const results = {};
  const failures = [];
  async function run(name, fn) {
    try {
      results[name] = await fn();
    } catch (err) {
      failures.push(name);
      logger.error("jobs.failed", { name, mode, err });
    }
  }
  async function urgent() {
    await run("capacity", () => resetDailyCapacity(mode));
    await run("sweep", () => sweep(mode));
  }
  async function alerts() {
    if (mode === "live") await run("aws", () => flushAws());
    if (mode === "live") await run("alerts", () => flushAlerts({ mode }));
  }
  async function maintenance() {
    await run("reports", () => monthly(mode));
    if (mode === "live") {
      await run("statements", () => sendMonthlyStatements(mode, { send: emailSender(), catchUp: true }));
      await run("orphanUploads", () => deleteOrphanUploads());
      await run("limits", cleanupLimits);
      await run("sessions", () => purgeExpiredSessions());
      await run("retention", () => applyRetention());
      if (demoEnabled()) await run("demoWorlds", () => purgeDemoWorlds());
    }
  }
  const tasks = { urgent, alerts, maintenance };
  await Promise.all((lane === "all" ? Object.values(tasks) : [tasks[lane]]).map((fn) => fn()));
  await setSetting(mode, "jobs." + lane, { at: new Date().toISOString(), failures });
  if (failures.length) throw Error("Scheduled tasks failed: " + failures.join(", "));
  return results;
}
