import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { ngoRecurringNeeds as rn } from "@/db/schema";
import { notFound } from "./errors";
import { audit } from "./core";

// Standing NGO demand ("80 meals Mon–Sat, open 19:00–22:00"). The nightly capacity reset in
// operations.applyRecurringNeeds turns today's active rows into demand_meals and demand_log.
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
export const RecurringNeed = z.object({
  weekdays: z.coerce.number().int().min(1, "Pick at least one day").max(127),
  meals: z.coerce.number().int().min(1).max(5000),
  windowStart: HHMM,
  windowEnd: HHMM,
  active: z.boolean().optional(),
});

const shape = (r) => ({
  ...r,
  windowStart: String(r.windowStart).slice(0, 5),
  windowEnd: String(r.windowEnd).slice(0, 5),
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const own = (s, id) => {
  if (!UUID.test(id)) throw notFound("Recurring need");
  return and(eq(rn.mode, s.mode), eq(rn.orgId, s.orgId), eq(rn.id, id));
};

export async function listNeeds(s) {
  const rows = await db
    .select()
    .from(rn)
    .where(and(eq(rn.mode, s.mode), eq(rn.orgId, s.orgId)))
    .orderBy(asc(rn.createdAt));
  return rows.map(shape);
}

export async function createNeed(ctx, s, input) {
  const v = RecurringNeed.parse(input);
  const [row] = await db
    .insert(rn)
    .values({
      mode: s.mode,
      orgId: s.orgId,
      weekdays: v.weekdays,
      meals: v.meals,
      windowStart: v.windowStart,
      windowEnd: v.windowEnd,
      active: v.active ?? true,
    })
    .returning();
  await audit(db, ctx, "recurring_need.created", "organization", s.orgId, {
    needId: row.id,
    weekdays: v.weekdays,
    meals: v.meals,
  });
  return shape(row);
}

export async function updateNeed(ctx, s, id, input) {
  const v = RecurringNeed.partial().parse(input);
  const [row] = await db
    .update(rn)
    .set({ ...v, updatedAt: new Date() })
    .where(own(s, id))
    .returning();
  if (!row) throw notFound("Recurring need");
  await audit(db, ctx, "recurring_need.updated", "organization", s.orgId, { needId: id, ...v });
  return shape(row);
}

export async function deleteNeed(ctx, s, id) {
  const [row] = await db.delete(rn).where(own(s, id)).returning({ id: rn.id });
  if (!row) throw notFound("Recurring need");
  await audit(db, ctx, "recurring_need.deleted", "organization", s.orgId, { needId: id });
  return { ok: true };
}

const json = (x, status = 200) => Response.json(x, { status });
export const recurringRoutes = [
  {
    m: "GET",
    p: "/ngo/recurring",
    roles: ["ngo"],
    h: async ({ session }) => json({ items: await listNeeds(session) }),
  },
  {
    m: "POST",
    p: "/ngo/recurring",
    roles: ["ngo"],
    idem: true,
    h: async ({ session, ctx, body }) => json(await createNeed(ctx, session, body), 201),
  },
  {
    m: "PATCH",
    p: "/ngo/recurring/:id",
    roles: ["ngo"],
    h: async ({ session, ctx, params, body }) => json(await updateNeed(ctx, session, params.id, body)),
  },
  {
    m: "DELETE",
    p: "/ngo/recurring/:id",
    roles: ["ngo"],
    h: async ({ session, ctx, params }) => json(await deleteNeed(ctx, session, params.id)),
  },
];
