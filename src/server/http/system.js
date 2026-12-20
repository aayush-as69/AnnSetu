import { flushAws } from "../aws";
// Realtime events and the internal endpoints the jobs runner calls.
import crypto from "node:crypto";
import { z } from "zod";
import { AppError } from "../errors";
import { cronSecret } from "../config";
import { logger } from "../log";
import * as rescue from "../rescue";
import * as realtime from "../realtime";
import { runJobs } from "../jobs";
import { ok, PUBLIC } from "./shared";

// Shared-secret check for the jobs endpoints, compared in constant time.
function cronAuthorized(req) {
  const secret = cronSecret();
  const given = req.headers.get("x-cron-secret") || "";
  if (!secret) return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

export const systemRoutes = [
  {
    m: "POST",
    p: "/internal/aws",
    roles: PUBLIC,
    h: async ({ req }) => {
      if (!cronAuthorized(req)) throw new AppError("FORBIDDEN", "Forbidden", 403);
      return ok({ processed: await flushAws() });
    },
  },
  // ---- realtime
  {
    m: "GET",
    p: "/stream",
    roles: ["donor", "ngo", "volunteer", "admin"],
    raw: true,
    h: async ({ req, session }) => {
      // No database work per client: events come from the process-wide LISTEN connection.
      const enc = new TextEncoder();
      let unsubscribe = () => {},
        keepalive;
      const stream = new ReadableStream({
        async start(controller) {
          const write = (chunk) => {
            try {
              controller.enqueue(enc.encode(chunk));
            } catch {
              /* closed */
            }
          };
          const close = () => {
            clearInterval(keepalive);
            unsubscribe();
            try {
              controller.close();
            } catch {}
          };
          req.signal.addEventListener("abort", close);
          write(`retry: 5000\nevent: ready\ndata: {}\n\n`);
          try {
            unsubscribe = await realtime.subscribe(session, (ev) =>
              write(`event: change\ndata: ${JSON.stringify(ev)}\n\n`),
            );
          } catch (err) {
            logger.warn("realtime.subscribe_failed", { err });
            write(`event: degraded\ndata: {}\n\n`); // the client keeps its 60 s polling
          }
          keepalive = setInterval(() => write(": keepalive\n\n"), 25000);
        },
        cancel() {
          clearInterval(keepalive);
          unsubscribe();
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    },
  },
  // ---- internal (the jobs runner calls these with the shared secret)
  {
    m: "POST",
    p: "/internal/jobs",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      if (!cronAuthorized(req)) throw new AppError("FORBIDDEN", "Forbidden", 403);
      const mode = z.object({ mode: z.enum(["live", "demo"]).default("live") }).parse(body).mode;
      return ok(
        await runJobs(mode, z.enum(["urgent", "alerts", "maintenance", "all"]).default("all").parse(body.lane)),
      );
    },
  },
  {
    m: "POST",
    p: "/internal/sweep",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      if (!cronAuthorized(req)) throw new AppError("FORBIDDEN", "Forbidden", 403);
      const mode = z.object({ mode: z.enum(["live", "demo"]).default("live") }).parse(body).mode;
      return ok(await rescue.sweep(mode));
    },
  },
];
