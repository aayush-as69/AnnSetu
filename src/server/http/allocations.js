// Allocations (recipient decisions, pickup, delivery) and one-tap links from alerts.
import { z } from "zod";
import { db } from "@/db";
import { forbidden } from "../errors";
import { rateLimit, limitClient } from "../ratelimit";
import * as rescue from "../rescue";
import * as q from "../queries";
import * as onetap from "../onetap";
import { ownedUpload, markAttached } from "../evidence";
import { EVIDENCE_KEY } from "../adapters";
import { ip, ok, PUBLIC } from "./shared";

const ALLOC_ACTIONS = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept") }),
  z.object({ action: z.literal("reject"), reason: z.string().min(3).max(300) }),
  z.object({ action: z.literal("claim") }),
  z.object({ action: z.literal("volunteer_cancel"), reason: z.string().min(3).max(300) }),
  z.object({
    action: z.literal("pickup"),
    code: z.string().min(4).max(12),
    collectedMeals: z.coerce.number().int(),
    evidenceKey: z.string().regex(EVIDENCE_KEY).optional(),
    note: z.string().max(300).optional(),
  }),
  z.object({ action: z.literal("transit") }),
  z.object({ action: z.literal("arrive") }),
  z.object({
    action: z.literal("deliver"),
    code: z.string().min(4).max(12),
    acceptedMeals: z.coerce.number().int(),
    rejectedMeals: z.coerce.number().int().default(0),
    rejectionReason: z.string().max(300).optional(),
    evidenceKey: z.string().regex(EVIDENCE_KEY).optional(),
  }),
  z.object({
    action: z.literal("delay"),
    minutes: z.coerce.number().int().min(1).max(480),
    note: z.string().max(300).optional(),
  }),
  z.object({ action: z.literal("dispute"), reason: z.string().min(5).max(400) }),
  z.object({
    action: z.literal("resolve"),
    outcome: z.enum(["COMPLETED", "FAILED", "CANCELLED"]),
    note: z.string().min(5).max(400),
  }),
]);

export const oneTapRoutes = [
  // ---- one-tap proposal links from alerts: no login, the token is the credential
  {
    m: "GET",
    p: "/a/:token",
    roles: PUBLIC,
    h: async ({ req, params }) => {
      await limitClient(ip(req), "onetap", 30, 60000, 300);
      await rateLimit(`onetap:link:${String(params.token).slice(0, 32)}`, 20, 60000);
      return ok(await onetap.viewLink(params.token));
    },
  },
  {
    m: "POST",
    p: "/a/:token",
    roles: PUBLIC,
    h: async ({ req, params, body, correlationId }) => {
      await limitClient(ip(req), "onetap", 30, 60000, 300);
      await rateLimit(`onetap:link:${String(params.token).slice(0, 32)}`, 20, 60000);
      const b = z
        .object({ action: z.enum(["accept", "reject"]), reason: z.string().trim().max(300).optional() })
        .refine((v) => v.action === "accept" || (v.reason || "").length >= 3, {
          message: "Tell us why",
          path: ["reason"],
        })
        .parse(body);
      return ok(await onetap.useLink(params.token, b.action, b.reason || "", correlationId));
    },
  },
];

export const allocationRoutes = [
  // ---- allocations
  {
    m: "GET",
    p: "/allocations",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ session, query }) => {
      const rows = await q.listAllocations(session, {
        scope: query.scope,
        states: query.states ? query.states.split(",").slice(0, 12) : undefined,
        limit: query.limit,
        before: query.before,
      });
      return ok({ allocations: [...rows], nextCursor: rows.nextCursor });
    },
  },
  {
    m: "GET",
    p: "/allocations/:id/code",
    roles: ["donor", "volunteer"],
    h: async ({ ctx, params, query }) =>
      ok(await rescue.getCode(ctx, params.id, query.kind === "delivery" ? "delivery" : "pickup")),
  },
  {
    m: "POST",
    p: "/allocations/:id/actions",
    roles: ["ngo", "volunteer", "admin", "donor"],
    idem: true,
    h: async ({ body, ctx, params, session }) => {
      const b = ALLOC_ACTIONS.parse(body);
      const need = {
        accept: ["ngo"],
        reject: ["ngo"],
        claim: ["volunteer"],
        volunteer_cancel: ["volunteer"],
        pickup: ["volunteer"],
        transit: ["volunteer"],
        arrive: ["volunteer"],
        deliver: ["ngo"],
        delay: ["volunteer"],
        dispute: ["donor", "ngo", "volunteer", "admin"],
        resolve: ["admin"],
      }[b.action];
      if (!need.includes(session.role)) throw forbidden();
      if (["pickup", "deliver"].includes(b.action)) await rateLimit(`verify:${session.userId}`, 20, 60000);
      // A handover photo must be the caller's own upload; it is linked to the allocation through
      // the transition record, which is what the evidence party check reads.
      if (b.evidenceKey) {
        await ownedUpload(session, b.evidenceKey, "handover");
        const res = await (b.action === "pickup"
          ? rescue.confirmPickup(ctx, params.id, b)
          : rescue.confirmDelivery(ctx, params.id, b));
        await markAttached(db, b.evidenceKey);
        return ok(res);
      }
      switch (b.action) {
        case "accept":
          return ok(await rescue.recipientDecision(ctx, params.id, "accept"));
        case "reject":
          return ok(await rescue.recipientDecision(ctx, params.id, "reject", b.reason));
        case "claim":
          return ok(await rescue.claimAsVolunteer(ctx, params.id, session.volunteerId));
        case "volunteer_cancel":
          return ok(await rescue.volunteerCancel(ctx, params.id, b.reason));
        case "pickup":
          return ok(await rescue.confirmPickup(ctx, params.id, b));
        case "transit":
          return ok(await rescue.startTransit(ctx, params.id));
        case "arrive":
          return ok(await rescue.arriveAtDestination(ctx, params.id));
        case "deliver":
          return ok(await rescue.confirmDelivery(ctx, params.id, b));
        case "delay":
          return ok(await rescue.reportDelay(ctx, params.id, b));
        case "dispute":
          return ok(await rescue.openDispute(ctx, params.id, b.reason));
        default:
          return ok(await rescue.resolveDispute(ctx, params.id, b));
      }
    },
  },
  {
    m: "GET",
    p: "/volunteer/nearby",
    roles: ["volunteer"],
    h: async ({ session }) => ok({ assignments: await q.nearbyForVolunteer(session) }),
  },
];
