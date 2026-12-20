// Demo entry, reset and the guided scenario, plus the public demo map.
import { z } from "zod";
import { AppError, forbidden, notFound } from "../errors";
import { demoEnabled } from "../config";
import { rateLimit, limitClient } from "../ratelimit";
import * as q from "../queries";
import * as demo from "../demo";
import { runScenarioAction, scenarioStatus } from "../scenario";
import { ip, ok, withCookie, PUBLIC } from "./shared";

export const publicMapRoutes = [
  {
    m: "GET",
    p: "/demo/map",
    roles: PUBLIC,
    h: async ({ req }) => {
      if (!demoEnabled()) throw notFound("Demo");
      await limitClient(ip(req), "map", 60, 60000, 600);
      await demo.ensureDemo("demo"); // the public map always shows the shared world
      const data = await q.mapData({ mode: "demo", role: "admin" });
      const coarse = (x) => (Number.isFinite(x) ? Number(x.toFixed(2)) : null);
      const point = (p, label) => ({ label, lat: coarse(p.lat), lng: coarse(p.lng) });
      const markers = data.markers
        .filter((x) => x.type !== "volunteer")
        .map((x, i) => ({
          ...x,
          id: x.type + "-" + (i + 1),
          name: (x.type === "ngo" ? "Shelter " : "Donation ") + (i + 1),
          area: "Delhi NCR",
          lat: coarse(x.lat),
          lng: coarse(x.lng),
        }));
      const routes = data.routes.map((x) => ({
        ...x,
        volunteer: null,
        from: point(x.from, "Pickup"),
        to: point(x.to, "Shelter"),
      }));
      return ok({ ...data, markers, routes, precision: "fictional, approximate locations" });
    },
  },
];

export const demoRoutes = [
  // ---- demo
  {
    m: "POST",
    p: "/demo/enter",
    roles: PUBLIC,
    h: async ({ req, body, session }) => {
      if (!demoEnabled()) throw new AppError("DEMO_DISABLED", "Demo mode is disabled in this deployment", 403);
      await limitClient(ip(req), "demo", 30, 60000, 300);
      const b = z.object({ role: z.enum(["donor", "ngo", "volunteer", "admin"]) }).parse(body);
      const world = session?.isDemo ? session.mode : undefined;
      // A new private world is seeded for each new visitor; cap how often one client can do that.
      if (!world) await limitClient(ip(req), "demoworld", 10, 3600000, 600);
      const r = await demo.enterDemo(b.role, { world });
      return withCookie(ok({ ok: true, role: b.role }), r.token, 4 * 3600, req);
    },
  },
  {
    m: "POST",
    p: "/demo/reset",
    roles: PUBLIC,
    h: async ({ req, session }) => {
      if (!demoEnabled()) throw new AppError("DEMO_DISABLED", "Demo mode is disabled in this deployment", 403);
      if (!session?.isDemo) throw forbidden("Demo reset is only available from a demo session");
      await rateLimit(`demoreset:${session.userId}`, 6, 60000);
      // Resets only the guided scenario, in the caller's world; their session stays valid.
      return ok({ ok: true, ...(await demo.resetDemo(session.mode)) });
    },
  },
  {
    m: "GET",
    p: "/demo/scenario",
    roles: ["donor", "ngo", "volunteer", "admin"],
    demoOnly: true,
    h: async ({ session }) => ok(await scenarioStatus(session.mode)),
  },
  {
    m: "POST",
    p: "/demo/scenario",
    roles: ["donor", "ngo", "volunteer", "admin"],
    demoOnly: true,
    h: async ({ body, session }) => {
      const b = z.object({ action: z.string().min(2).max(40) }).parse(body);
      await rateLimit(`scn:${session.userId}`, 60, 60000);
      return ok({
        ok: true,
        ...(await runScenarioAction(b.action, session.mode)),
        status: await scenarioStatus(session.mode),
      });
    },
  },
];
