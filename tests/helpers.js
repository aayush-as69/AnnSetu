import { eq, like } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { makeCtx } from "@/server/core";

export const MODE = "test";
const mins = (n) => new Date(Date.now() + n * 60000);

export async function cleanTest() {
  await db.delete(s.idempotencyKeys).where(like(s.idempotencyKeys.scope, `${MODE}:%`));
  for (const t of [
    s.contactMessages,
    s.leads,
    s.uploads,
    s.outbox,
    s.sessions,
    s.verificationTokens,
    s.stateTransitions,
    s.auditLogs,
    s.notifications,
    s.settings,
    s.allocations,
    s.donations,
    s.volunteers,
    s.organizations,
    s.users,
  ]) {
    await db.delete(t).where(eq(t.mode, MODE));
  }
}

export async function mkOrg(v) {
  const [o] = await db
    .insert(s.organizations)
    .values({ mode: MODE, verification: "verified", city: "Greater Noida", ...v })
    .returning();
  return o;
}
export async function mkVol(v) {
  const [o] = await db
    .insert(s.volunteers)
    .values({
      mode: MODE,
      verification: "verified",
      available: true,
      vehicle: "car",
      capacityMeals: 120,
      lat: 28.473,
      lng: 77.502,
      reliability: 0.9,
      ...v,
    })
    .returning();
  return o;
}

// Fictional world: one donor, two NGOs (demand 90 / 60), three volunteers near the pickup.
export async function mkWorld({ demandA = 90, demandB = 60, vols = 3 } = {}) {
  const donor = await mkOrg({
    kind: "donor",
    subtype: "wedding_venue",
    name: "Test Banquets",
    lat: 28.469,
    lng: 77.509,
    area: "Knowledge Park III",
  });
  const base = {
    kind: "ngo",
    subtype: "shelter",
    dietaryAccepts: ["veg"],
    openFrom: "00:00",
    openTo: "23:59",
    capacityMealsPerDay: 500,
    capacityRemaining: 500,
    allowsHotFood: true,
  };
  const A = await mkOrg({ ...base, name: "Shelter A", lat: 28.453, lng: 77.519, demandMeals: demandA });
  const B = await mkOrg({ ...base, name: "Shelter B", lat: 28.495, lng: 77.542, demandMeals: demandB });
  const volunteers = [];
  for (let i = 0; i < vols; i++)
    volunteers.push(
      await mkVol({ name: `Vol ${i + 1}`, capacityMeals: i === 0 ? 120 : 80, lat: 28.473 + i * 0.002, lng: 77.502 }),
    );
  return { donor, A, B, volunteers };
}

export const donorCtx = (o) => makeCtx(MODE, { type: "user", role: "donor", orgId: o.id, id: null, label: o.name });
export const ngoCtx = (o) => makeCtx(MODE, { type: "user", role: "ngo", orgId: o.id, label: o.name });
export const volCtx = (v) => makeCtx(MODE, { type: "user", role: "volunteer", volunteerId: v.id, label: v.name });
export const adminCtx = () => makeCtx(MODE, { type: "user", role: "admin", label: "Test admin" });

export const goodDonation = (o = {}) => ({
  title: "Test wedding dinner",
  mealsTotal: 150,
  weightKg: 100,
  storage: "hot_held",
  tempC: 68,
  packaging: "covered_containers",
  dietary: "veg",
  allergens: [],
  preparedAt: mins(-60).toISOString(),
  useByAt: mins(180).toISOString(),
  pickupFrom: mins(0).toISOString(),
  pickupUntil: mins(90).toISOString(),
  ...o,
});
