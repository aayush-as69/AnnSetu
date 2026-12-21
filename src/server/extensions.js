import { and, eq, desc } from "drizzle-orm";
import { z } from "zod";
import { statementData, statementPdf } from "./statement";
import { previousIstMonth } from "@/lib/engine/ist";
import { db } from "@/db";
import { branches as b, subscriptions as sub, monthlyReports as reports } from "@/db/schema";
import { NCR_AREAS } from "@/lib/areas";
import { badRequest, conflict, notFound } from "./errors";
import { forecasts } from "./operations";
import { billingReady, subscribe, reconcile, planAccess } from "./integrations";
const owned = (mode, id) => and(eq(b.mode, mode), eq(b.orgId, id));
export async function resolveBranch(ctx, id) {
  const [branch] = await db
    .select()
    .from(b)
    .where(and(owned(ctx.mode, ctx.actor.orgId), eq(b.id, id), eq(b.active, true)));
  if (!branch) throw notFound("Kitchen");
  const area = NCR_AREAS.find((x) => x.name === branch.area);
  if (!area) throw notFound("Area");
  const pinned = Number.isFinite(branch.lat) && Number.isFinite(branch.lng);
  return {
    branchId: id,
    pickupArea: branch.name + " · " + branch.area,
    pickupAddress: [branch.address, branch.landmark].filter(Boolean).join(" · ") || null,
    pickupLat: pinned ? branch.lat : area.lat,
    pickupLng: pinned ? branch.lng : area.lng,
    pickupPrecise: pinned,
  };
}

// Pickup location for a new donation. An explicit pin wins; then a pinned kitchen; then the
// kitchen's locality centre (pickupPrecise false). With neither, createDonation falls back to the
// organisation's registered point, also marked imprecise so volunteers navigate by address.
export async function resolvePickup(ctx, { branchId, pickupLat, pickupLng, pickupAddress }) {
  const branch = branchId ? await resolveBranch(ctx, branchId) : null;
  if (Number.isFinite(pickupLat) && Number.isFinite(pickupLng)) {
    return {
      ...(branch || {}),
      pickupLat,
      pickupLng,
      pickupPrecise: true,
      pickupAddress: pickupAddress || branch?.pickupAddress || null,
    };
  }
  if (branch) return { ...branch, pickupAddress: pickupAddress || branch.pickupAddress };
  return { pickupPrecise: false, ...(pickupAddress ? { pickupAddress } : {}) };
}
const donors = ["donor"];
const json = Response.json.bind(Response);
export const extraRoutes = [
  {
    m: "GET",
    p: "/forecast",
    roles: ["ngo", "donor"],
    h: async ({ session }) => json(await forecasts(session)),
  },
  {
    m: "GET",
    p: "/kitchens",
    roles: donors,
    h: async ({ session: s }) => json({ items: await db.select().from(b).where(owned(s.mode, s.orgId)) }),
  },
  {
    m: "POST",
    p: "/kitchens",
    roles: donors,
    h: async ({ session: s, body }) => {
      const { name, area, lat, lng, address, landmark } = z
        .object({
          name: z.string().trim().min(2).max(60),
          area: z.enum(NCR_AREAS.map((x) => x.name)),
          lat: z.coerce.number().min(5).max(40).optional(),
          lng: z.coerce.number().min(60).max(100).optional(),
          address: z.string().trim().max(200).optional(),
          landmark: z.string().trim().max(120).optional(),
        })
        .refine((v) => (v.lat == null) === (v.lng == null), { message: "Pin needs both latitude and longitude" })
        .parse(body);
      const [created] = await db
        .insert(b)
        .values({
          mode: s.mode,
          orgId: s.orgId,
          name,
          area,
          lat: lat ?? null,
          lng: lng ?? null,
          address: address || null,
          landmark: landmark || null,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) throw conflict("Choose a unique kitchen name", "KITCHEN_NAME_TAKEN");
      return json(created);
    },
  },
  {
    m: "POST",
    p: "/kitchens/:id",
    roles: donors,
    h: async ({ session: s, body, params }) => {
      const [row] = await db
        .update(b)
        .set({ active: z.boolean().parse(body.active) })
        .where(and(owned(s.mode, s.orgId), eq(b.id, z.string().uuid().parse(params.id))))
        .returning();
      if (!row) throw notFound("Kitchen");
      return json(row);
    },
  },
  {
    m: "GET",
    p: "/billing",
    roles: donors,
    h: async ({ session: s }) => {
      if (s.mode !== "live" || !billingReady()) return json({ enabled: false });
      const [row] = await db.select().from(sub).where(eq(sub.orgId, s.orgId));
      return json({
        enabled: true,
        status: row?.status,
        access: planAccess(row?.status),
        url: row?.status === "created" ? row.url : null,
      });
    },
  },
  {
    m: "POST",
    p: "/billing/reconcile",
    roles: donors,
    h: async ({ session, body }) => json(await reconcile(session, body.externalId)),
  },
  {
    m: "POST",
    p: "/billing/cancel",
    roles: donors,
    h: async ({ session, body }) => json(await reconcile(session, null, z.literal(true).parse(body.confirm))),
  },
  {
    m: "POST",
    p: "/billing",
    roles: donors,
    h: async ({ session }) => json(await subscribe(session)),
  },
  {
    m: "GET",
    p: "/csr",
    roles: donors,
    h: async ({ session: s, query }) => {
      const where = and(eq(reports.mode, s.mode), eq(reports.orgId, s.orgId));
      if (!query.month)
        return json({
          items: await db.select().from(reports).where(where).orderBy(desc(reports.month)),
        });
      const month = z
        .string()
        .regex(/^\d{4}-\d{2}$/)
        .parse(query.month);
      // A statement is final only once its IST month has ended; a running month would look final
      // while handovers are still being added.
      if (month > previousIstMonth()) throw badRequest("Choose a month that has ended", "MONTH_OPEN");
      // Built from the completed handovers of that IST month, with the organisation's name.
      const pdf = await statementPdf(await statementData(s.mode, s.orgId, month));
      return new Response(pdf, {
        headers: {
          "Content-Type": "application/pdf",
          "Cache-Control": "private, no-store",
          "Content-Disposition": `attachment; filename="AnnSetu-statement-${month}.pdf"`,
        },
      });
    },
  },
];
