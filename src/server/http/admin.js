// Operator screens: queues, contact messages and quick reports from people without accounts.
import { z } from "zod";
import { and, desc, eq, isNull, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { notFound } from "../errors";
import { setSetting, getPolicy, audit } from "../core";
import * as rescue from "../rescue";
import * as q from "../queries";
import * as leads from "../leads";
import { num, ip, ok, PUBLIC } from "./shared";

export const adminRoutes = [
  // ---- admin
  // ---- contact messages (admin)
  {
    m: "GET",
    p: "/admin/messages",
    roles: ["admin"],
    h: async ({ session, query }) =>
      ok({
        items: await db
          .select()
          .from(s.contactMessages)
          .where(
            and(
              // The demo admin is a real admin session in demo mode; it must never see live messages.
              eq(s.contactMessages.mode, session.mode),
              query.handled === "1" ? isNotNull(s.contactMessages.handledAt) : isNull(s.contactMessages.handledAt),
            ),
          )
          .orderBy(desc(s.contactMessages.createdAt))
          .limit(200),
      }),
  },
  {
    m: "POST",
    p: "/admin/messages/:id/handled",
    roles: ["admin"],
    h: async ({ session, ctx, params }) => {
      const id = z.string().uuid().parse(params.id);
      const [row] = await db
        .update(s.contactMessages)
        .set({ handledAt: new Date() })
        .where(and(eq(s.contactMessages.id, id), eq(s.contactMessages.mode, session.mode)))
        .returning({ id: s.contactMessages.id });
      if (!row) throw notFound("Message");
      await audit(db, ctx, "contact.handled", "contact", id);
      return ok({ ok: true });
    },
  },
  // ---- quick reports without an account
  {
    m: "POST",
    p: "/leads",
    roles: PUBLIC,
    h: async ({ req, body, session }) =>
      ok(await leads.createLead({ mode: session?.mode || "live", ip: ip(req), input: body }), 201),
  },
  {
    m: "GET",
    p: "/admin/leads",
    roles: ["admin"],
    h: async ({ session, query }) =>
      ok(
        await leads.leadsPage(session, {
          status: ["new", "converted", "dismissed"].includes(query.status) ? query.status : "new",
          before: query.before || null,
        }),
      ),
  },
  {
    m: "POST",
    p: "/admin/leads/:id/contact",
    roles: ["admin"],
    h: async ({ ctx, params, body }) =>
      ok(
        await leads.contactLead(
          ctx,
          z.string().uuid().parse(params.id),
          z.enum(["claimed", "no answer", "called", "released", "takeover"]).parse(body.stage),
        ),
      ),
  },
  {
    m: "POST",
    p: "/admin/leads/:id/invite",
    roles: ["admin"],
    h: async ({ ctx, params }) => ok(await leads.inviteLead(ctx, z.string().uuid().parse(params.id))),
  },
  {
    m: "POST",
    p: "/admin/leads/:id/convert",
    roles: ["admin"],
    idem: true,
    h: async ({ ctx, params, body }) =>
      ok(
        await leads.convertLead(
          ctx,
          z.string().uuid().parse(params.id),
          z.object({ orgName: z.string().trim().max(120).optional() }).parse(body || {}),
        ),
      ),
  },
  {
    m: "POST",
    p: "/admin/leads/:id/dismiss",
    roles: ["admin"],
    h: async ({ ctx, params, body }) =>
      ok(
        await leads.dismissLead(
          ctx,
          z.string().uuid().parse(params.id),
          z.object({ reason: z.string().trim().max(300).optional() }).parse(body || {}).reason,
        ),
      ),
  },
  {
    m: "GET",
    p: "/admin/queue",
    roles: ["admin"],
    h: async ({ session, query }) => ok({ items: await q.adminQueue(session, query.kind) }),
  },
  {
    m: "GET",
    p: "/admin/donations",
    roles: ["admin"],
    h: async ({ session, query }) => ok({ donations: await q.listDonations(session, { scope: query.scope || "all" }) }),
  },
  {
    m: "POST",
    p: "/admin/verify",
    roles: ["admin"],
    h: async ({ ctx, body }) => {
      const b = z
        .object({
          type: z.enum(["organization", "volunteer"]),
          id: z.string().uuid(),
          decision: z.enum(["verified", "rejected"]),
          note: z.string().max(300).optional(),
          reviewedDocKey: z.string().max(60).optional(),
        })
        .parse(body);
      return ok(await rescue.verifyEntity(ctx, b.type, b.id, b.decision, b.note, b.reviewedDocKey));
    },
  },
  {
    m: "POST",
    p: "/admin/safety",
    roles: ["admin"],
    h: async ({ ctx, body }) => {
      const b = z
        .object({
          donationId: z.string().uuid(),
          decision: z.enum(["release", "reject"]),
          note: z.string().min(10).max(400),
        })
        .parse(body);
      return ok(await rescue.safetyReview(ctx, b.donationId, b));
    },
  },
  {
    m: "GET",
    p: "/admin/audit",
    roles: ["admin"],
    h: async ({ session, query }) =>
      ok({ logs: await q.listAudit(session, { action: query.action, limit: Number(query.limit) || 100 }) }),
  },
  { m: "GET", p: "/admin/system", roles: ["admin"], h: async ({ session }) => ok(await q.systemHealth(session)) },
  {
    m: "POST",
    p: "/admin/system",
    roles: ["admin"],
    h: async ({ session, ctx, body }) => {
      const b = z
        .object({
          weights: z
            .object({
              demandFit: num.min(0).max(1),
              distance: num.min(0).max(1),
              timeMargin: num.min(0).max(1),
              reliability: num.min(0).max(1),
              capacityFit: num.min(0).max(1),
              need: num.min(0).max(1),
            })
            .partial()
            .optional(),
          acceptanceWindowMinutes: z.coerce.number().int().min(1).max(240).optional(),
          maxRadiusKm: num.min(1).max(100).optional(),
        })
        .parse(body);
      const cur = await getPolicy(session.mode);
      await setSetting(session.mode, "policy", { ...cur, ...b, weights: { ...cur.weights, ...(b.weights || {}) } });
      return ok({ ok: true });
    },
  },
  { m: "POST", p: "/admin/sweep", roles: ["admin"], h: async ({ session }) => ok(await rescue.sweep(session.mode)) },
];
