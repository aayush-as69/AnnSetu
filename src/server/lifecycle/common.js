// Shared pieces of the rescue lifecycle: clocks, role checks, row locks and states.
import { and, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { forbidden, notFound } from "../errors";

export const now = () => new Date();
export const asSystem = (ctx, label = "AnnSetu engine") => ({
  ...ctx,
  actor: { type: "system", id: null, label, role: "system" },
});
export const requireRole = (ctx, ...roles) => {
  if (!roles.includes(ctx.actor.role) && ctx.actor.role !== "system") throw forbidden();
};
export const NO_ROLLUP = [
  "DRAFT",
  "SUBMITTED",
  "SCREENING",
  "ELIGIBLE",
  "ON_HOLD",
  "REJECTED",
  "CANCELLED",
  "EXPIRED",
  "FAILED",
];
export const MATCHABLE = [
  "ELIGIBLE",
  "MATCHING",
  "PARTIALLY_ALLOCATED",
  "RESERVED",
  "VOLUNTEER_ASSIGNED",
  "REASSIGNING",
];

export const lockDonation = async (tx, mode, id) => {
  const [d] = await tx
    .select()
    .from(s.donations)
    .where(and(eq(s.donations.id, id), eq(s.donations.mode, mode)))
    .for("update")
    .limit(1);
  if (!d) throw notFound("Donation");
  return d;
};
export const lockAllocation = async (tx, mode, id) => {
  const [a] = await tx
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, id), eq(s.allocations.mode, mode)))
    .for("update")
    .limit(1);
  if (!a) throw notFound("Allocation");
  return a;
};
