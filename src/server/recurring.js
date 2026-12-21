import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { ngoRecurringNeeds as rn, organizations } from "@/db/schema";
import { notFound } from "./errors";
import { audit } from "./core";
import { istDay, weekdayBit } from "@/lib/engine/ist";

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

// A deleted or paused need stops attracting food straight away instead of at the next nightly
// reset: its window leaves the NGO's service windows, and the meals it still had open today come
// off today's demand. With no active need left, the NGO is back to no standing demand.
async function withdrawNeed(tx, mode, orgId, need, now = new Date()) {
  const [org] = await tx
    .select({ serviceWindows: organizations.serviceWindows })
    .from(organizations)
    .where(and(eq(organizations.id, orgId), eq(organizations.mode, mode)))
    .for("update");
  // Nothing to undo until a reset has turned the needs into windows and demand.
  if (!org?.serviceWindows) return;
  const active = await tx
    .select()
    .from(rn)
    .where(and(eq(rn.mode, mode), eq(rn.orgId, orgId), eq(rn.active, true)))
    .orderBy(asc(rn.windowStart), asc(rn.id));
  if (!active.length) {
    await tx
      .update(organizations)
      .set({ serviceWindows: null, demandMeals: 0 })
      .where(and(eq(organizations.id, orgId), eq(organizations.mode, mode)));
    return;
  }
  const windows = active.map((r) => {
    const w = shape(r);
    return { id: r.id, start: w.windowStart, end: w.windowEnd, meals: r.meals, weekdays: r.weekdays };
  });
  let open = 0;
  if (org.serviceWindows.some((w) => w.id === need.id) && need.weekdays & weekdayBit(now)) {
    const key = `${need.id}@${istDay(now)}`;
    const used = await tx.execute(
      sql`select coalesce(sum(case when state in ('COMPLETED','DELIVERED') then coalesce(accepted_meals, meals) else meals end), 0)::int as n
          from allocations where mode = ${mode} and recipient_org_id = ${orgId}
            and explanation->'facts'->>'windowKey' = ${key} and state not in ('FAILED','REJECTED','EXPIRED','CANCELLED')`,
    );
    open = Math.max(0, need.meals - Number(used.rows[0].n));
  }
  await tx
    .update(organizations)
    .set({ serviceWindows: windows, demandMeals: sql`greatest(0, ${organizations.demandMeals} - ${open})` })
    .where(and(eq(organizations.id, orgId), eq(organizations.mode, mode)));
}

export async function updateNeed(ctx, s, id, input) {
  const v = RecurringNeed.partial().parse(input);
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(rn).where(own(s, id)).for("update");
    if (!before) throw notFound("Recurring need");
    const [row] = await tx
      .update(rn)
      .set({ ...v, updatedAt: new Date() })
      .where(own(s, id))
      .returning();
    if (before.active && v.active === false) await withdrawNeed(tx, s.mode, s.orgId, before);
    await audit(tx, ctx, "recurring_need.updated", "organization", s.orgId, { needId: id, ...v });
    return shape(row);
  });
}

export async function deleteNeed(ctx, s, id) {
  return db.transaction(async (tx) => {
    const [row] = await tx.delete(rn).where(own(s, id)).returning();
    if (!row) throw notFound("Recurring need");
    if (row.active) await withdrawNeed(tx, s.mode, s.orgId, row);
    await audit(tx, ctx, "recurring_need.deleted", "organization", s.orgId, { needId: id });
    return { ok: true };
  });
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
