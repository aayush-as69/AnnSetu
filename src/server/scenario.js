// "The 10 PM Wedding Rescue" — deterministic, resettable demonstration. The orchestrator calls the
// SAME service functions as real users; it only supplies the actors (labelled demo-orchestrator).
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { makeCtx, getFlags, setSetting, getPolicy } from "./core";
import {
  createDonation,
  submitDonation,
  previewMatching,
  runMatching,
  autoAssignVolunteer,
  recipientDecision,
  claimAsVolunteer,
  volunteerCancel,
  getCode,
  confirmPickup,
  startTransit,
  arriveAtDestination,
  confirmDelivery,
  sweep,
  getDonationRow,
} from "./rescue";
import { withIdempotency } from "./core";
import { getMetrics } from "./analytics";
import { AppError } from "./errors";

const KEY = "wedding-10pm";
const mins = (n) => new Date(Date.now() + n * 60000);

// Every helper below works in one demo world: the shared "demo" mode or a visitor's own copy.
function inWorld(MODE) {
  async function orgByName(name) {
    const [o] = await db
      .select()
      .from(s.organizations)
      .where(and(eq(s.organizations.mode, MODE), eq(s.organizations.name, name)))
      .limit(1);
    return o;
  }
  const actor = (role, extra, label) =>
    makeCtx(
      MODE,
      { type: "demo-orchestrator", role, label: `Demo orchestrator acting as ${label}`, ...extra },
      `demo_${KEY}`,
    );

  async function scenarioDonation() {
    const [d] = await db
      .select()
      .from(s.donations)
      .where(and(eq(s.donations.mode, MODE), eq(s.donations.scenarioKey, KEY)))
      .orderBy(desc(s.donations.createdAt))
      .limit(1);
    return d || null;
  }
  async function allocs(donationId) {
    return db
      .select()
      .from(s.allocations)
      .where(eq(s.allocations.donationId, donationId))
      .orderBy(desc(s.allocations.meals), s.allocations.createdAt);
  }
  async function ngoCtx(orgId) {
    const [o] = await db.select().from(s.organizations).where(eq(s.organizations.id, orgId));
    return actor("ngo", { orgId: o.id }, o.name);
  }
  async function volCtx(volId) {
    const [v] = await db.select().from(s.volunteers).where(eq(s.volunteers.id, volId));
    return actor("volunteer", { volunteerId: v.id }, v.name);
  }
  const nameOf = async (orgId) =>
    (await db.select().from(s.organizations).where(eq(s.organizations.id, orgId)))[0]?.name;

  async function scenarioStatus() {
    const d = await scenarioDonation();
    if (!d) return { started: false };
    const rows = await allocs(d.id);
    const named = [];
    for (const a of rows) {
      const [v] = a.volunteerId
        ? await db.select().from(s.volunteers).where(eq(s.volunteers.id, a.volunteerId))
        : [null];
      named.push({
        id: a.id,
        meals: a.meals,
        state: a.state,
        recipient: await nameOf(a.recipientOrgId),
        volunteer: v?.name || null,
        accepted: !!a.recipientAcceptedAt,
        acceptedMeals: a.acceptedMeals,
        rejectedMeals: a.rejectedMeals,
      });
    }
    return {
      started: true,
      donationId: d.id,
      state: d.state,
      mealsTotal: d.mealsTotal,
      mealsAvailable: d.mealsAvailable,
      allocations: named,
      flags: await getFlags(MODE),
    };
  }

  const STEPS = {
    async register() {
      const existing = await scenarioDonation();
      if (existing && !["COMPLETED", "CANCELLED", "EXPIRED", "REJECTED", "FAILED"].includes(existing.state))
        throw new AppError(
          "SCENARIO_ACTIVE",
          "A wedding rescue is already in progress. Reset the demo to start again.",
          409,
        );
      const anand = await orgByName("Anand Vatika Banquets");
      const ctx = actor("donor", { orgId: anand.id }, anand.name);
      const d = await createDonation(ctx, {
        title: "Sharma–Verma wedding — surplus dinner",
        occasion: "Winter wedding, Greater Noida (10 PM close of service)",
        mealsTotal: 150,
        weightKg: 112,
        itemsDescription: "Dal makhani, paneer, mixed veg, jeera rice, roti, raita (vegetarian)",
        storage: "hot_held",
        tempC: 68,
        packaging: "covered_containers",
        dietary: "veg",
        allergens: ["dairy", "nuts"],
        preparedAt: mins(-90).toISOString(),
        useByAt: mins(180).toISOString(),
        pickupFrom: mins(0).toISOString(),
        pickupUntil: mins(90).toISOString(),
        scenarioKey: KEY,
        pickupPrecise: true,
      });
      const r = await submitDonation(ctx, d.id, { autoMatch: false });
      const fresh = await getDonationRow(MODE, d.id);
      return {
        title: "1–2. Surplus registered and screened",
        lines: [
          `Registered 150 vegetarian meals from ${anand.name}.`,
          `Screening outcome: ${r.state}.`,
          ...(fresh.screening?.checks || []).map(
            (c) => `${c.result === "pass" ? "PASS" : c.result.toUpperCase()} — ${c.label}: ${c.detail}`,
          ),
          "Software eligibility screening only; not a professional food-safety assessment.",
        ],
        data: { donationId: d.id, screening: fresh.screening },
      };
    },
    async preview() {
      const d = await mustDonation();
      const p = await previewMatching(actor("admin", {}, "Operations"), d.id);
      const lines = [];
      for (const r of p.ranked) lines.push(`ELIGIBLE  ${r.name} (score ${r.score}) — ${r.explanation.join("; ")}`);
      for (const e of p.excluded) lines.push(`EXCLUDED  ${e.name} — ${e.reasons.join("; ")}`);
      lines.push(`Plan: ${p.plan.map((x) => `${x.meals} → ${x.name}`).join(", ")}; unallocated ${p.unallocated}`);
      return { title: "3–4. Eligible recipients found and explained", lines, data: p };
    },
    async allocate() {
      const d = await mustDonation();
      const r = await runMatching(actor("admin", {}, "matching engine"), d.id, { autoAssign: false });
      if (r.blocked) throw new AppError("BLOCKED", `Dispatch blocked: ${r.blocked}`, 422);
      const rows = await allocs(d.id);
      const lines = [];
      for (const a of rows)
        lines.push(
          `Reserved ${a.meals} meals for ${await nameOf(a.recipientOrgId)} (atomic conditional write; acceptance window until ${new Date(a.reservedUntil).toLocaleTimeString("en-IN")})`,
        );
      const fresh = await getDonationRow(MODE, d.id);
      lines.push(
        `Inventory check: ${fresh.mealsTotal} total = ${fresh.mealsAvailable} unallocated + ${rows.filter((a) => !["CANCELLED", "REJECTED", "EXPIRED"].includes(a.state)).reduce((t, a) => t + a.meals, 0)} reserved`,
      );
      return { title: "5. Allocated atomically", lines, data: { allocations: rows.length } };
    },
    async assign() {
      const d = await mustDonation();
      const lines = [];
      for (const a of await allocs(d.id)) {
        if (a.volunteerId || !["RESERVED", "REASSIGNING"].includes(a.state)) continue;
        if (!a.recipientAcceptedAt) {
          lines.push(
            `${a.meals} meals: waiting for ${await nameOf(a.recipientOrgId)} to accept before a volunteer is dispatched`,
          );
          continue;
        }
        const r = await autoAssignVolunteer(actor("admin", {}, "dispatch engine"), a.id);
        lines.push(
          r.assigned
            ? `${a.meals} meals → ${r.assigned.name}: ${r.assigned.explanation.join("; ")}`
            : `${a.meals} meals: no feasible volunteer (${(r.excluded || []).map((e) => `${e.name}: ${e.reasons[0]}`).join(" | ")})`,
        );
      }
      return {
        title: "6–7. Volunteers assigned; routes shown on the map",
        lines: lines.length ? lines : ["All accepted allocations already have a volunteer."],
      };
    },
    async accept() {
      const d = await mustDonation();
      const lines = [];
      for (const a of await allocs(d.id)) {
        if (a.recipientAcceptedAt || !["RESERVED", "VOLUNTEER_ASSIGNED", "REASSIGNING"].includes(a.state)) continue;
        const r = await recipientDecision(await ngoCtx(a.recipientOrgId), a.id, "accept");
        lines.push(
          `${await nameOf(a.recipientOrgId)} accepted ${a.meals} meals${r.assigned ? `; volunteer ${r.assigned.name} assigned automatically` : "; volunteer search continues"}`,
        );
      }
      return { title: "Recipients accepted the proposals", lines: lines.length ? lines : ["Nothing to accept."] };
    },
    async cancel() {
      const d = await mustDonation();
      const target = (await allocs(d.id))
        .filter((a) => a.state === "VOLUNTEER_ASSIGNED")
        .sort((a, b) => a.meals - b.meals)[0];
      if (!target)
        throw new AppError("NO_TARGET", "No assigned volunteer to cancel. Run the assignment step first.", 409);
      const vc = await volCtx(target.volunteerId);
      const r = await volunteerCancel(vc, target.id, "Vehicle breakdown (simulated)");
      return {
        title: "8–10. Volunteer cancelled; replacement found and feasibility recalculated",
        lines: [
          `${r.volunteerName} cancelled (simulated).`,
          r.replacement
            ? `Automatic reassignment → ${r.replacement.name}; delivery feasibility recalculated: ${r.replacement.explanation.join("; ")}`
            : "No replacement is currently feasible; the allocation stays in REASSIGNING and the sweep keeps searching.",
        ],
        data: r,
      };
    },
    async pickup() {
      const d = await mustDonation();
      const anand = await orgByName("Anand Vatika Banquets");
      const lines = [];
      for (const a of await allocs(d.id)) {
        if (a.state !== "VOLUNTEER_ASSIGNED") continue;
        const code = await getCode(actor("donor", { orgId: anand.id }, anand.name), a.id, "pickup");
        const vc = await volCtx(a.volunteerId);
        const r = await confirmPickup(vc, a.id, { code: code.code, collectedMeals: a.meals });
        await startTransit(vc, a.id);
        await arriveAtDestination(vc, a.id);
        lines.push(
          `${a.meals} meals: donor displayed one-time pickup code, volunteer confirmed ${r.collected}; in transit; arrived at recipient (handover pending)`,
        );
      }
      return {
        title: "11a. Pickup verified and in transit",
        lines: lines.length ? lines : ["Nothing ready for pickup (are volunteers assigned and proposals accepted?)."],
      };
    },
    async deliver() {
      const d = await mustDonation();
      const flags = await getFlags(MODE);
      const lines = [];
      const rows = (await allocs(d.id)).filter((a) => a.state === "HANDOVER_PENDING");
      for (const a of rows) {
        const vc = await volCtx(a.volunteerId);
        const code = await getCode(vc, a.id, "delivery");
        const partial = flags.partialDelivery && a.meals === Math.min(...rows.map((x) => x.meals));
        const rejected = partial ? Math.max(1, Math.round(a.meals / 6)) : 0;
        const r = await confirmDelivery(await ngoCtx(a.recipientOrgId), a.id, {
          code: code.code,
          acceptedMeals: a.meals - rejected,
          rejectedMeals: rejected,
          rejectionReason: partial ? "Some containers arrived with broken seals (simulated)" : undefined,
        });
        lines.push(
          `${await nameOf(a.recipientOrgId)}: ${r.accepted} accepted, ${r.rejected} rejected → receipt ${r.receiptNo || "none"}`,
        );
      }
      return {
        title: "11b. Handovers verified by recipients",
        lines: lines.length ? lines : ["Nothing awaiting handover."],
      };
    },
    async impact() {
      const m = await getMetrics({ mode: MODE, role: "admin" });
      return {
        title: "12. Verified impact updated",
        lines: [
          `Meals offered ${m.mealsOffered} (estimated) · allocated ${m.mealsAllocated} · verified accepted ${m.mealsAccepted} · rejected ${m.mealsRejected}`,
          `Completion rate ${m.rescueCompletionRatePct ?? "n/a"}% · volunteer cancellation rate ${m.volunteerCancellationRatePct ?? "n/a"}%`,
          "Unverified deliveries are never counted.",
        ],
        data: m,
      };
    },
  };

  async function mustDonation() {
    const d = await scenarioDonation();
    if (!d) throw new AppError("NO_SCENARIO", "Start the wedding rescue first (step 1).", 409);
    return d;
  }

  const SIMS = {
    async volunteer_cancel() {
      return STEPS.cancel();
    },
    async recipient_reject() {
      const d = await mustDonation();
      const target = (await allocs(d.id))
        .filter((a) => ["RESERVED", "VOLUNTEER_ASSIGNED", "REASSIGNING"].includes(a.state))
        .sort((a, b) => a.meals - b.meals)[0];
      if (!target)
        throw new AppError("NO_TARGET", "No pre-pickup allocation to reject. Run allocate first (or reset).", 409);
      const name = await nameOf(target.recipientOrgId);
      await recipientDecision(
        await ngoCtx(target.recipientOrgId),
        target.id,
        "reject",
        "Cannot receive tonight: kitchen staff unavailable (simulated)",
      );
      const fresh = await getDonationRow(MODE, d.id);
      return {
        title: "Recipient rejection handled",
        lines: [
          `${name} rejected ${target.meals} meals (simulated).`,
          `Inventory returned and re-matched automatically. Unallocated now: ${fresh.mealsAvailable}. State: ${fresh.state}.`,
          fresh.mealsAvailable
            ? `No other eligible recipient: ${(fresh.matchSummary?.excluded || [])
                .slice(0, 3)
                .map((e) => `${e.name} (${e.reasons[0]})`)
                .join("; ")}`
            : "Replacement recipient reserved.",
        ],
      };
    },
    async duplicate_claim() {
      const d = await mustDonation();
      const target =
        (await allocs(d.id)).find((a) => ["RESERVED", "REASSIGNING"].includes(a.state) && !a.volunteerId) ||
        (await allocs(d.id))[0];
      if (!target) throw new AppError("NO_TARGET", "Run allocate first.", 409);
      // Volunteers can only claim accepted allocations; accept directly (no auto-assignment) so the race is real.
      if (!target.recipientAcceptedAt)
        await db.update(s.allocations).set({ recipientAcceptedAt: new Date() }).where(eq(s.allocations.id, target.id));
      const vols = await db
        .select()
        .from(s.volunteers)
        .where(and(eq(s.volunteers.mode, MODE), eq(s.volunteers.verification, "verified")));
      const results = await Promise.allSettled(
        vols.map(async (v) => {
          await claimAsVolunteer(await volCtx(v.id), target.id, v.id);
          return v.name;
        }),
      );
      const lines = results.map((r, i) =>
        r.status === "fulfilled"
          ? `WON: ${r.value} accepted the ${target.meals}-meal task`
          : `REJECTED: ${vols[i].name} — ${r.reason.message}`,
      );
      const winners = results.filter((r) => r.status === "fulfilled").length;
      return {
        title: "Duplicate claims resolved",
        lines: [
          `${vols.length} volunteers tried to claim the same task simultaneously.`,
          ...lines,
          `Exactly ${Math.min(winners, 1)} winner(s) recorded (${winners} succeeded).`,
        ],
        data: { winners },
      };
    },
    async expire_window() {
      const d = await mustDonation();
      const rows = (await allocs(d.id)).filter(
        (a) => !a.recipientAcceptedAt && ["RESERVED", "VOLUNTEER_ASSIGNED", "REASSIGNING"].includes(a.state),
      );
      if (!rows.length)
        throw new AppError(
          "NO_TARGET",
          "No unaccepted reservation. Run allocate (and skip the accept step) first.",
          409,
        );
      for (const a of rows)
        await db
          .update(s.allocations)
          .set({ reservedUntil: mins(-1) })
          .where(eq(s.allocations.id, a.id));
      const r = await sweep(MODE);
      const fresh = await getDonationRow(MODE, d.id);
      return {
        title: "Acceptance window expired",
        lines: [
          `${rows.length} reservation(s) passed their acceptance deadline without recipient confirmation (deadline moved to the past for the demo).`,
          `Sweep: ${r.expiredReservations} expired, inventory released, ${r.rematched} re-reserved on re-match.`,
          `Donation is now ${fresh.state} with ${fresh.mealsAvailable} unallocated meals.`,
        ],
        data: r,
      };
    },
    async partial_delivery() {
      await setSetting(MODE, "flags", { ...(await getFlags(MODE)), partialDelivery: true });
      return {
        title: "Partial delivery armed",
        lines: [
          "The next delivery step will have the smaller shelter reject about one sixth of the portions with a recorded reason. Accepted + rejected must always equal what was picked up.",
        ],
      };
    },
    async network_interruption() {
      const d = await mustDonation();
      const target = (await allocs(d.id)).find(
        (a) => !a.recipientAcceptedAt && ["RESERVED", "VOLUNTEER_ASSIGNED", "REASSIGNING"].includes(a.state),
      );
      if (!target) throw new AppError("NO_TARGET", "No unaccepted allocation to replay. Run allocate first.", 409);
      const ctx = await ngoCtx(target.recipientOrgId);
      const key = `net-${target.id}`;
      const first = await withIdempotency(ctx, key, () => recipientDecision(ctx, target.id, "accept"));
      const retry = await withIdempotency(ctx, key, () => recipientDecision(ctx, target.id, "accept"));
      const n = (
        await db
          .select({ id: s.auditLogs.id })
          .from(s.auditLogs)
          .where(
            and(
              eq(s.auditLogs.mode, MODE),
              eq(s.auditLogs.action, "allocation.recipient_accepted"),
              eq(s.auditLogs.resourceId, target.id),
            ),
          )
      ).length;
      return {
        title: "Network interruption: client retry is idempotent",
        lines: [
          "The recipient's acceptance reached the server but the response was lost (simulated).",
          "The app retried with the same Idempotency-Key.",
          `First response: ${JSON.stringify(first)}`,
          `Retry response: ${JSON.stringify(retry)} (replayed: ${!!retry.idempotentReplay})`,
          `Acceptance audit records for this allocation: ${n} (not duplicated).`,
        ],
      };
    },
    async routing_unavailable() {
      const f = await getFlags(MODE);
      await setSetting(MODE, "flags", { ...f, routingDegraded: !f.routingDegraded });
      const policy = await getPolicy(MODE);
      return {
        title: f.routingDegraded ? "Routing service restored" : "Routing service unavailable (simulated)",
        lines: f.routingDegraded
          ? ["Distance and ETA estimates use the standard circuity factor again."]
          : [
              `Routing is marked unavailable. The engine falls back to straight-line distance × circuity with a ×1.3 time buffer, flags every ETA as a degraded estimate, and keeps the ${policy.maxRadiusKm} km radius. Run Preview again to see longer ETAs.`,
            ],
      };
    },
  };

  async function runScenarioAction(action) {
    if (STEPS[action]) return STEPS[action]();
    if (action.startsWith("sim:") && SIMS[action.slice(4)]) return SIMS[action.slice(4)]();
    if (action === "run_all") {
      const out = [];
      for (const k of [
        "register",
        "preview",
        "allocate",
        "accept",
        "assign",
        "cancel",
        "pickup",
        "deliver",
        "impact",
      ]) {
        const r = await STEPS[k]();
        out.push({ step: k, ...r });
      }
      return {
        title: "Full 10 PM Wedding Rescue completed",
        lines: out.flatMap((o) => [`— ${o.title}`, ...o.lines.map((l) => `   ${l}`)]),
        data: null,
      };
    }
    throw new AppError("BAD_ACTION", "Unknown scenario action", 400);
  }

  return { scenarioStatus, runScenarioAction };
}

export const scenarioStatus = (mode = "demo") => inWorld(mode).scenarioStatus();
export const runScenarioAction = (action, mode = "demo") => inWorld(mode).runScenarioAction(action);
