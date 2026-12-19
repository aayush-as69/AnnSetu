import { describe, it, expect } from "vitest";
import { screenDonation, DEFAULT_POLICY } from "@/lib/engine/policy";
import { rankRecipients, planAllocation, rankVolunteers, dietaryCompatible } from "@/lib/engine/matching";
import {
  assertTransition,
  canTransition,
  deriveDonationState,
  ALLOCATION_TRANSITIONS,
  STATES,
} from "@/lib/engine/statemachine";
import { isOpenAt, haversineKm } from "@/lib/engine/geo";
import { computeMetrics } from "@/server/analytics";
import { deriveCode } from "@/server/core";
import { extractWithRules } from "@/server/adapters";
import { redact } from "@/server/errors";

const now = new Date("2026-01-10T16:30:00Z"); // 22:00 IST
const mins = (n) => new Date(now.getTime() + n * 60000);
const good = {
  mealsTotal: 150,
  mealsAvailable: 150,
  storage: "hot_held",
  tempC: 68,
  packaging: "covered_containers",
  dietary: "veg",
  allergens: [],
  preparedAt: mins(-60),
  useByAt: mins(180),
  pickupFrom: now,
  pickupUntil: mins(90),
  pickupLat: 28.469,
  pickupLng: 77.509,
};
const org = (id, o = {}) => ({
  id,
  name: id,
  verification: "verified",
  demandMeals: 90,
  capacityRemaining: 200,
  dietaryAccepts: ["veg"],
  allowsHotFood: true,
  requiresSealedPackaging: false,
  openFrom: "00:00",
  openTo: "23:59",
  lat: 28.453,
  lng: 77.519,
  reliability: 0.9,
  ...o,
});
const vol = (o = {}) => ({
  id: "v1",
  name: "V",
  verification: "verified",
  available: true,
  busy: false,
  capacityMeals: 120,
  lat: 28.473,
  lng: 77.502,
  reliability: 0.9,
  vehicle: "van",
  ...o,
});

describe("eligibility screening", () => {
  it("passes complete, in-range declarations", () =>
    expect(screenDonation(good, DEFAULT_POLICY, now).outcome).toBe("ELIGIBLE"));
  it("holds for missing information, never guessing", () => {
    const r = screenDonation({ ...good, tempC: undefined }, DEFAULT_POLICY, now);
    expect(r.outcome).toBe("ON_HOLD");
    expect(r.holdKind).toBe("missing_info");
    expect(r.reason).toMatch(/temperature/);
    expect(screenDonation({ ...good, allergens: null }, DEFAULT_POLICY, now).holdKind).toBe("missing_info");
  });
  it("sends out-of-range temperature and open packaging to manual review", () => {
    expect(screenDonation({ ...good, tempC: 45 }, DEFAULT_POLICY, now)).toMatchObject({
      outcome: "ON_HOLD",
      holdKind: "manual_review",
    });
    expect(screenDonation({ ...good, packaging: "open" }, DEFAULT_POLICY, now).holdKind).toBe("manual_review");
    expect(screenDonation({ ...good, storage: "refrigerated", tempC: 9 }, DEFAULT_POLICY, now).holdKind).toBe(
      "manual_review",
    );
  });
  it("rejects when the declared window or illustrative limit is exceeded", () => {
    expect(screenDonation({ ...good, useByAt: mins(10) }, DEFAULT_POLICY, now).outcome).toBe("REJECTED");
    expect(screenDonation({ ...good, preparedAt: mins(-5 * 60) }, DEFAULT_POLICY, now).outcome).toBe("REJECTED");
  });
  it("labels the policy as illustrative", () => expect(DEFAULT_POLICY.label).toMatch(/Illustrative/));
});

describe("matching engine", () => {
  const ctx = { now, policy: DEFAULT_POLICY, volunteers: [vol()] };
  it("applies mandatory constraints before scoring and explains exclusions", () => {
    const orgs = [
      org("A"),
      org("far", { lat: 28.9, lng: 77.5 }),
      org("nodiet", { dietaryAccepts: ["jain"] }),
      org("nocap", { capacityRemaining: 0 }),
      org("nodemand", { demandMeals: 0 }),
      org("unverified", { verification: "pending" }),
      org("sealed", { requiresSealedPackaging: true }),
    ];
    const { ranked, excluded } = rankRecipients(good, orgs, ctx);
    expect(ranked.map((r) => r.orgId)).toEqual(["A"]);
    expect(excluded.length).toBe(6);
    expect(excluded.find((e) => e.orgId === "far").reasons.join()).toMatch(/Too far/);
    expect(excluded.find((e) => e.orgId === "nodiet").reasons.join()).toMatch(/Dietary/);
    expect(ranked[0].explanation.length).toBeGreaterThanOrEqual(5);
  });
  it("excludes recipients closed at the estimated arrival (IST hours)", () => {
    expect(isOpenAt("20:00", "06:00", now)).toBe(true);
    const { ranked, excluded } = rankRecipients(good, [org("day", { openFrom: "08:00", openTo: "18:00" })], ctx);
    expect(ranked).toHaveLength(0);
    expect(excluded[0].reasons.join()).toMatch(/closed/);
  });
  it("requires a feasible volunteer", () => {
    const { ranked, excluded } = rankRecipients(good, [org("A")], { ...ctx, volunteers: [vol({ busy: true })] });
    expect(ranked).toHaveLength(0);
    expect(excluded[0].reasons.join()).toMatch(/volunteer/);
  });
  it("is deterministic", () => {
    const orgs = [org("B", { lat: 28.495, lng: 77.542, demandMeals: 60 }), org("A")];
    const a = JSON.stringify(rankRecipients(good, orgs, ctx).ranked.map((r) => [r.orgId, r.score]));
    expect(JSON.stringify(rankRecipients(good, [...orgs].reverse(), ctx).ranked.map((r) => [r.orgId, r.score]))).toBe(
      a,
    );
  });
  it("plans one-to-many 90 + 60 and never exceeds availability", () => {
    const { ranked } = rankRecipients(good, [org("A"), org("B", { lat: 28.495, lng: 77.542, demandMeals: 60 })], ctx);
    const { plan, unallocated } = planAllocation(150, ranked);
    expect(plan.map((p) => [p.orgId, p.meals]).sort()).toEqual([
      ["A", 90],
      ["B", 60],
    ]);
    expect(unallocated).toBe(0);
  });
  it("supports partial fulfilment and never over-allocates", () => {
    const { ranked } = rankRecipients(
      { ...good, mealsAvailable: 100 },
      [org("A", { demandMeals: 500 }), org("B", { demandMeals: 500, lat: 28.495, lng: 77.542 })],
      ctx,
    );
    const { plan } = planAllocation(100, ranked);
    expect(plan.reduce((t, p) => t + p.meals, 0)).toBe(100);
    const small = planAllocation(150, rankRecipients(good, [org("A", { demandMeals: 40 })], ctx).ranked);
    expect(small.plan[0].meals).toBe(40);
    expect(small.unallocated).toBe(110);
  });
  it("splits a share across several vehicles", () => {
    const { ranked } = rankRecipients(good, [org("A", { demandMeals: 150 })], ctx);
    const { plan } = planAllocation(150, ranked, { maxVehicle: 80 });
    expect(plan).toHaveLength(2);
    expect(plan.reduce((t, p) => t + p.meals, 0)).toBe(150);
    expect(Math.max(...plan.map((p) => p.meals))).toBeLessThanOrEqual(80);
  });
  it("ranks volunteers by feasibility and excludes cancelled/undersized ones", () => {
    const alloc = { meals: 90, etaMinutes: 8, distanceKm: 3, excludedVolunteerIds: ["bad"] };
    const { candidates, excluded } = rankVolunteers(alloc, {
      donation: good,
      recipient: org("A"),
      now,
      policy: DEFAULT_POLICY,
      volunteers: [vol({ id: "ok" }), vol({ id: "bad" }), vol({ id: "small", capacityMeals: 30 })],
    });
    expect(candidates.map((c) => c.volunteerId)).toEqual(["ok"]);
    expect(excluded.map((e) => e.volunteerId).sort()).toEqual(["bad", "small"]);
  });
  it("checks dietary compatibility rules", () => {
    expect(dietaryCompatible("mixed", ["veg"])).toBe(false);
    expect(dietaryCompatible("mixed", ["veg", "nonveg"])).toBe(true);
    expect(dietaryCompatible("jain", ["veg"])).toBe(true);
    expect(dietaryCompatible("veg", ["jain"])).toBe(false);
  });
  it("haversine sanity", () => expect(haversineKm(28.6139, 77.209, 28.6139, 77.209)).toBe(0));
});

describe("state machine", () => {
  it("accepts the happy path", () => {
    const path = [
      "RESERVED",
      "VOLUNTEER_ASSIGNED",
      "PICKUP_CONFIRMED",
      "IN_TRANSIT",
      "HANDOVER_PENDING",
      "DELIVERED",
      "COMPLETED",
    ];
    for (let i = 1; i < path.length; i++) expect(canTransition("allocation", path[i - 1], path[i])).toBe(true);
  });
  it("rejects invalid transitions", () => {
    expect(() => assertTransition("allocation", "RESERVED", "COMPLETED")).toThrow(/Invalid allocation transition/);
    expect(() => assertTransition("allocation", "COMPLETED", "RESERVED")).toThrow();
    expect(() => assertTransition("donation", "DRAFT", "COMPLETED")).toThrow();
    expect(() => assertTransition("allocation", "CANCELLED", "VOLUNTEER_ASSIGNED")).toThrow();
  });
  it("terminal states have no exits and every state is defined", () => {
    for (const t of ["REJECTED", "CANCELLED", "EXPIRED", "FAILED"]) expect(ALLOCATION_TRANSITIONS[t]).toEqual([]);
    expect(STATES).toHaveLength(20);
  });
  it("derives donation state from allocations", () => {
    expect(deriveDonationState(0, ["RESERVED", "RESERVED"])).toBe("RESERVED");
    expect(deriveDonationState(60, ["RESERVED"])).toBe("PARTIALLY_ALLOCATED");
    expect(deriveDonationState(0, ["COMPLETED", "IN_TRANSIT"])).toBe("IN_TRANSIT");
    expect(deriveDonationState(0, ["COMPLETED", "COMPLETED"])).toBe("COMPLETED");
    expect(deriveDonationState(0, ["COMPLETED", "REASSIGNING"])).toBe("REASSIGNING");
    expect(deriveDonationState(150, ["CANCELLED"])).toBe("MATCHING");
  });
});

describe("analytics", () => {
  const don = (o) => ({
    id: "d1",
    state: "COMPLETED",
    mealsTotal: 100,
    weightKg: 80,
    submittedAt: new Date("2026-01-01T10:00:00Z"),
    ...o,
  });
  it("counts only verified acceptance, avoids double counting and separates estimates", () => {
    const allocations = [
      {
        id: "a1",
        donationId: "d1",
        state: "COMPLETED",
        meals: 60,
        acceptedMeals: 50,
        rejectedMeals: 10,
        createdAt: new Date("2026-01-01T10:05:00Z"),
        pickedAt: new Date("2026-01-01T10:20:00Z"),
        deliveredAt: new Date("2026-01-01T10:50:00Z"),
        completedAt: new Date("2026-01-01T10:50:00Z"),
        distanceKm: 5,
      },
      { id: "a2", donationId: "d1", state: "EXPIRED", meals: 40, createdAt: new Date("2026-01-01T10:06:00Z") },
      { id: "a3", donationId: "d1", state: "HANDOVER_PENDING", meals: 30, createdAt: new Date("2026-01-01T10:07:00Z") },
    ];
    const m = computeMetrics({
      donations: [don()],
      allocations,
      now: new Date("2026-01-02T00:00:00Z"),
      costPerKmInr: 8,
    });
    expect(m.mealsOffered).toBe(100);
    expect(m.mealsAllocated).toBe(90);
    expect(m.mealsAccepted).toBe(50);
    expect(m.mealsRejected).toBe(10);
    expect(m.kgRedistributed).toBe(40);
    expect(m.avgMatchingMinutes).toBe(5);
    expect(m.avgDeliveryMinutes).toBe(30);
    expect(m.allocationSuccessRatePct).toBe(50);
    expect(m.estimatedCostPerRescueInr).toBe(40);
  });
  it("computes volunteer cancellation rate from transitions", () => {
    const tr = [
      { entityType: "allocation", toState: "VOLUNTEER_ASSIGNED" },
      { entityType: "allocation", toState: "VOLUNTEER_ASSIGNED" },
      { entityType: "allocation", fromState: "VOLUNTEER_ASSIGNED", toState: "REASSIGNING" },
    ];
    expect(computeMetrics({ donations: [], allocations: [], transitions: tr }).volunteerCancellationRatePct).toBe(50);
  });
});

describe("misc safety helpers", () => {
  it("derives stable 6-digit codes bound to token+allocation+kind", () => {
    const c = deriveCode("t1", "a1", "pickup");
    expect(c).toMatch(/^\d{6}$/);
    expect(deriveCode("t1", "a1", "pickup")).toBe(c);
    expect(deriveCode("t1", "a1", "delivery")).not.toBe(c);
    expect(deriveCode("t2", "a1", "pickup")).not.toBe(c);
  });
  it("redacts sensitive audit fields", () =>
    expect(redact({ code: "123456", password: "x", nested: { token: "t", ok: 1 } })).toEqual({
      code: "[redacted]",
      password: "[redacted]",
      nested: { token: "[redacted]", ok: 1 },
    }));
  it("rule-based extraction handles English and Hindi numerals but only drafts", () => {
    const r = extractWithRules(
      "150 plates veg dal paneer, hot 68 degrees, covered containers, contains dairy and nuts",
    );
    expect(r).toMatchObject({
      mealsTotal: 150,
      dietary: "veg",
      storage: "hot_held",
      packaging: "covered_containers",
      tempC: 68,
    });
    expect(r.allergens).toContain("nuts");
    expect(extractWithRules("१२० लोग").mealsTotal).toBe(120);
    expect(r.state).toBeUndefined();
    expect(r.safe).toBeUndefined();
  });
});
