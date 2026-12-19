// Rescue lifecycle state machine. Invalid transitions are rejected.
export const STATES = [
  "DRAFT",
  "SUBMITTED",
  "SCREENING",
  "ELIGIBLE",
  "MATCHING",
  "RESERVED",
  "VOLUNTEER_ASSIGNED",
  "PICKUP_CONFIRMED",
  "IN_TRANSIT",
  "HANDOVER_PENDING",
  "DELIVERED",
  "COMPLETED",
  "ON_HOLD",
  "PARTIALLY_ALLOCATED",
  "REASSIGNING",
  "EXPIRED",
  "REJECTED",
  "CANCELLED",
  "DISPUTED",
  "FAILED",
];

export class InvalidTransitionError extends Error {
  constructor(entity, from, to) {
    super(`Invalid ${entity} transition: ${from ?? "(new)"} -> ${to}`);
    this.name = "InvalidTransitionError";
    this.code = "INVALID_TRANSITION";
    this.status = 409;
  }
}

// ---- Allocation (one pickup -> one recipient) ----
export const ALLOCATION_TRANSITIONS = {
  RESERVED: ["VOLUNTEER_ASSIGNED", "REJECTED", "CANCELLED", "EXPIRED", "FAILED"],
  VOLUNTEER_ASSIGNED: ["PICKUP_CONFIRMED", "REASSIGNING", "REJECTED", "CANCELLED", "EXPIRED", "FAILED"],
  REASSIGNING: ["VOLUNTEER_ASSIGNED", "CANCELLED", "EXPIRED", "FAILED", "REJECTED"],
  PICKUP_CONFIRMED: ["IN_TRANSIT", "REASSIGNING", "FAILED", "DISPUTED"],
  IN_TRANSIT: ["HANDOVER_PENDING", "REASSIGNING", "FAILED", "DISPUTED"],
  HANDOVER_PENDING: ["DELIVERED", "FAILED", "DISPUTED"],
  DELIVERED: ["COMPLETED", "DISPUTED"],
  COMPLETED: ["DISPUTED"],
  DISPUTED: ["COMPLETED", "FAILED", "CANCELLED"],
  REJECTED: [],
  CANCELLED: [],
  EXPIRED: [],
  FAILED: [],
};

// ---- Donation (the inventory-holding parent; in-flight states are derived from allocations) ----
const IN_FLIGHT = [
  "RESERVED",
  "PARTIALLY_ALLOCATED",
  "VOLUNTEER_ASSIGNED",
  "PICKUP_CONFIRMED",
  "IN_TRANSIT",
  "HANDOVER_PENDING",
  "DELIVERED",
  "REASSIGNING",
];
export const DONATION_TRANSITIONS = {
  DRAFT: ["SUBMITTED", "CANCELLED"],
  SUBMITTED: ["SCREENING", "CANCELLED"],
  SCREENING: ["ELIGIBLE", "ON_HOLD", "REJECTED"],
  ON_HOLD: ["SCREENING", "ELIGIBLE", "REJECTED", "CANCELLED"],
  ELIGIBLE: ["MATCHING", "ON_HOLD", "CANCELLED", "EXPIRED"],
  MATCHING: ["RESERVED", "PARTIALLY_ALLOCATED", "ON_HOLD", "EXPIRED", "CANCELLED", "COMPLETED"],
  ...Object.fromEntries(
    IN_FLIGHT.map((s) => [
      s,
      [
        ...IN_FLIGHT.filter((x) => x !== s),
        "MATCHING",
        "COMPLETED",
        "FAILED",
        "CANCELLED",
        "EXPIRED",
        "ON_HOLD",
        "DISPUTED",
      ],
    ]),
  ),
  COMPLETED: ["DISPUTED"],
  DISPUTED: ["COMPLETED", "FAILED", "ON_HOLD"],
  REJECTED: [],
  CANCELLED: [],
  EXPIRED: [],
  FAILED: [],
};

export function canTransition(entity, from, to) {
  const table = entity === "allocation" ? ALLOCATION_TRANSITIONS : DONATION_TRANSITIONS;
  if (from == null) return entity === "allocation" ? to === "RESERVED" : to === "DRAFT";
  return (table[from] || []).includes(to);
}

export function assertTransition(entity, from, to) {
  if (!canTransition(entity, from, to)) throw new InvalidTransitionError(entity, from, to);
}

export const RELEASED_ALLOCATION_STATES = ["CANCELLED", "REJECTED", "EXPIRED"];
export const PRE_PICKUP_STATES = ["RESERVED", "VOLUNTEER_ASSIGNED", "REASSIGNING"];
export const ACTIVE_ALLOCATION_STATES = [
  "RESERVED",
  "VOLUNTEER_ASSIGNED",
  "REASSIGNING",
  "PICKUP_CONFIRMED",
  "IN_TRANSIT",
  "HANDOVER_PENDING",
  "DELIVERED",
  "DISPUTED",
];
export const VOLUNTEER_BUSY_STATES = ["VOLUNTEER_ASSIGNED", "PICKUP_CONFIRMED", "IN_TRANSIT", "HANDOVER_PENDING"];

const PROGRESS = [
  "RESERVED",
  "REASSIGNING",
  "VOLUNTEER_ASSIGNED",
  "PICKUP_CONFIRMED",
  "IN_TRANSIT",
  "HANDOVER_PENDING",
  "DELIVERED",
  "COMPLETED",
];

// Derive the donation-level state from its non-released allocations.
export function deriveDonationState(mealsAvailable, allocationStates) {
  const live = allocationStates.filter((s) => !RELEASED_ALLOCATION_STATES.includes(s));
  if (!live.length) return "MATCHING";
  if (live.includes("DISPUTED")) return "DISPUTED";
  if (live.every((s) => s === "FAILED")) return mealsAvailable > 0 ? "MATCHING" : "FAILED";
  const notFailed = live.filter((s) => s !== "FAILED");
  if (notFailed.every((s) => s === "COMPLETED" || s === "DELIVERED")) {
    return mealsAvailable > 0 ? "PARTIALLY_ALLOCATED" : "COMPLETED";
  }
  const slowest = notFailed.reduce((m, s) => (PROGRESS.indexOf(s) < PROGRESS.indexOf(m) ? s : m), notFailed[0]);
  if (mealsAvailable > 0 && (slowest === "RESERVED" || slowest === "VOLUNTEER_ASSIGNED")) return "PARTIALLY_ALLOCATED";
  return slowest;
}
