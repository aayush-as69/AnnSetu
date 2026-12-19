// Graceful stop for the container. With NEXT_MANUAL_SIG_HANDLE=true (set in the Dockerfile) Next
// leaves SIGTERM and SIGINT to the app. On a signal the liveness check starts failing so the host
// stops sending traffic, in-flight requests get a short grace period, then the realtime listener
// and the database pool close before the process exits.
import { pool } from "@/db";
import { closeRealtime } from "./realtime";
import { logger } from "./log";

const state = (globalThis.__annsetuShutdown ??= { installed: false, draining: false });
export const isDraining = () => state.draining;

export function installShutdown({ graceMs = Number(process.env.SHUTDOWN_GRACE_MS || 5000) } = {}) {
  if (state.installed) return;
  state.installed = true;
  const stop = (signal) => {
    if (state.draining) return;
    state.draining = true;
    logger.info("shutdown.started", { signal, graceMs });
    setTimeout(async () => {
      await closeRealtime().catch(() => {});
      await pool.end().catch(() => {});
      process.exit(signal === "SIGINT" ? 130 : 143);
    }, graceMs);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}
