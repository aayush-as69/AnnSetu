import {
  pgTable,
  uuid,
  text,
  integer,
  smallint,
  time,
  real,
  doublePrecision,
  boolean,
  timestamp,
  jsonb,
  bigserial,
  primaryKey,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Every operational table carries `mode` ('live' | 'demo' | 'demo-<id>' | 'test'). Demo and production
// data live in the same database but are never queried together: every service query
// filters by the session's mode.
const ts = (name) => timestamp(name, { withTimezone: true });

export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull().default("live"),
    kind: text("kind").notNull(), // donor | ngo
    subtype: text("subtype").notNull(), // wedding_venue, restaurant, hotel, catering, corporate_cafeteria, college_event, individual | ngo, shelter
    name: text("name").notNull(),
    contactName: text("contact_name"),
    phone: text("phone"),
    email: text("email"),
    area: text("area"),
    city: text("city"),
    address: text("address"), // private: never returned to non-admin viewers other than parties to an allocation
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    verification: text("verification").notNull().default("pending"), // pending | verified | rejected
    verificationNote: text("verification_note"),
    ownerUserId: uuid("owner_user_id"),
    fssaiLicense: text("fssai_license"),
    plan: text("plan").default("community"),
    // NGO receiving profile
    capacityMealsPerDay: integer("capacity_meals_per_day").notNull().default(0),
    capacityRemaining: integer("capacity_remaining").notNull().default(0),
    demandMeals: integer("demand_meals").notNull().default(0),
    serviceWindows: jsonb("service_windows"),
    openFrom: text("open_from").default("08:00"),
    openTo: text("open_to").default("22:00"),
    dietaryAccepts: text("dietary_accepts")
      .array()
      .notNull()
      .default(sql`ARRAY['veg']::text[]`),
    allowsHotFood: boolean("allows_hot_food").notNull().default(true),
    requiresSealedPackaging: boolean("requires_sealed_packaging").notNull().default(false),
    maxHoursSincePrep: integer("max_hours_since_prep"),
    requirementsNote: text("requirements_note"),
    reliability: real("reliability").notNull().default(0.9),
    // Alerts: WhatsApp only to a number the organisation entered itself and opted in for.
    whatsappOptIn: boolean("whatsapp_opt_in").notNull().default(false),
    whatsappOptInAt: ts("whatsapp_opt_in_at"),
    // Verification evidence: an FSSAI licence (donors) or NGO registration with Darpan ID (NGOs).
    darpanId: text("darpan_id"),
    verificationDocKey: text("verification_doc_key"),
    verificationDocKind: text("verification_doc_kind"), // fssai | ngo_registration
    reviewedDocKey: text("reviewed_doc_key"), // the document the approving admin opened
    reviewedAt: ts("reviewed_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("org_mode_kind_idx").on(t.mode, t.kind),
    check("org_demand_nonneg", sql`${t.demandMeals} >= 0`),
    check("org_capacity_nonneg", sql`${t.capacityRemaining} >= 0`),
  ],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull().default("live"),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash"), // null for demo users: they can never log in with a password
    role: text("role").notNull(), // donor | ngo | volunteer | admin
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_mode_email_uq").on(t.mode, t.email)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(), // sha256 of cookie token
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mode: text("mode").notNull(),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const passwordResets = pgTable(
  "password_resets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
  },
  (t) => [index("pwreset_token_idx").on(t.tokenHash), index("pwreset_user_idx").on(t.userId)],
);

export const volunteers = pgTable(
  "volunteers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull().default("live"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    phone: text("phone"),
    whatsappOptIn: boolean("whatsapp_opt_in").notNull().default(false),
    whatsappOptInAt: ts("whatsapp_opt_in_at"),
    licenceDocKey: text("licence_doc_key"), // driving licence photo
    reviewedDocKey: text("reviewed_doc_key"),
    reviewedAt: ts("reviewed_at"),
    verifiedCapacityMeals: integer("verified_capacity_meals"), // capacity at approval; raising it re-opens review
    verification: text("verification").notNull().default("pending"),
    verificationNote: text("verification_note"),
    idType: text("id_type"),
    idLast4: text("id_last4"),
    vehicle: text("vehicle").notNull().default("bike"), // bike | scooter | car | van
    capacityMeals: integer("capacity_meals").notNull().default(30),
    area: text("area"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    available: boolean("available").notNull().default(false),
    reliability: real("reliability").notNull().default(0.9),
    completedCount: integer("completed_count").notNull().default(0),
    cancelledCount: integer("cancelled_count").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("vol_mode_idx").on(t.mode)],
);

export const donations = pgTable(
  "donations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull().default("live"),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    donorOrgId: uuid("donor_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    occasion: text("occasion"),
    category: text("category").notNull().default("cooked_meals"),
    itemsDescription: text("items_description"),
    mealsTotal: integer("meals_total").notNull(),
    mealsAvailable: integer("meals_available").notNull(),
    mealsWrittenOff: integer("meals_written_off").notNull().default(0),
    weightKg: real("weight_kg"),
    state: text("state").notNull().default("DRAFT"),
    preparedAt: ts("prepared_at"),
    useByAt: ts("use_by_at"),
    storage: text("storage"), // hot_held | ambient | refrigerated
    tempC: real("temp_c"),
    packaging: text("packaging"), // sealed | covered_containers | open
    dietary: text("dietary"), // veg | nonveg | jain | mixed
    allergens: text("allergens").array(), // null = not declared, [] = none declared
    pickupFrom: ts("pickup_from"),
    pickupUntil: ts("pickup_until"),
    pickupLat: doublePrecision("pickup_lat"),
    pickupLng: doublePrecision("pickup_lng"),
    pickupArea: text("pickup_area"), // coarse locality: may be shown to non-parties
    pickupAddress: text("pickup_address"), // private: street address + landmark, parties only
    pickupPrecise: boolean("pickup_precise").notNull().default(false), // true when pickupLat/Lng is an exact pin, not a locality centre
    holdKind: text("hold_kind"), // missing_info | manual_review
    holdReason: text("hold_reason"),
    screening: jsonb("screening"),
    matchSummary: jsonb("match_summary"),
    excludedOrgIds: uuid("excluded_org_ids")
      .array()
      .notNull()
      .default(sql`ARRAY[]::uuid[]`),
    photoKey: text("photo_key"),
    scenarioKey: text("scenario_key"),
    correlationId: text("correlation_id"),
    version: integer("version").notNull().default(0),
    submittedAt: ts("submitted_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("don_mode_state_idx").on(t.mode, t.state),
    index("don_donor_idx").on(t.mode, t.donorOrgId),
    index("don_photo_idx").on(t.photoKey),
    check("don_available_nonneg", sql`${t.mealsAvailable} >= 0`),
    check("don_available_le_total", sql`${t.mealsAvailable} <= ${t.mealsTotal}`),
  ],
);

export const allocations = pgTable(
  "allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull().default("live"),
    donationId: uuid("donation_id")
      .notNull()
      .references(() => donations.id, { onDelete: "cascade" }),
    recipientOrgId: uuid("recipient_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    volunteerId: uuid("volunteer_id").references(() => volunteers.id, { onDelete: "set null" }),
    meals: integer("meals").notNull(),
    state: text("state").notNull().default("RESERVED"),
    distanceKm: real("distance_km"),
    etaMinutes: integer("eta_minutes"),
    score: real("score"),
    explanation: jsonb("explanation"),
    feasibility: jsonb("feasibility"),
    reservedUntil: ts("reserved_until"),
    recipientAcceptedAt: ts("recipient_accepted_at"),
    pickedMeals: integer("picked_meals"),
    acceptedMeals: integer("accepted_meals"),
    rejectedMeals: integer("rejected_meals"),
    rejectionReason: text("rejection_reason"),
    excludedVolunteerIds: uuid("excluded_volunteer_ids")
      .array()
      .notNull()
      .default(sql`ARRAY[]::uuid[]`),
    delayMinutes: integer("delay_minutes"),
    delayNote: text("delay_note"),
    receiptNo: text("receipt_no"),
    pickedAt: ts("picked_at"),
    deliveredAt: ts("delivered_at"),
    completedAt: ts("completed_at"),
    correlationId: text("correlation_id"),
    version: integer("version").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("alloc_mode_state_idx").on(t.mode, t.state),
    index("alloc_donation_idx").on(t.donationId),
    index("alloc_volunteer_idx").on(t.volunteerId),
    index("alloc_recipient_idx").on(t.recipientOrgId),
    uniqueIndex("alloc_receipt_no_idx")
      .on(t.mode, t.receiptNo)
      .where(sql`${t.receiptNo} is not null`),
    check("alloc_meals_pos", sql`${t.meals} > 0`),
  ],
);

export const stateTransitions = pgTable(
  "state_transitions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    mode: text("mode").notNull(),
    entityType: text("entity_type").notNull(), // donation | allocation
    entityId: uuid("entity_id").notNull(),
    donationId: uuid("donation_id"),
    fromState: text("from_state"),
    toState: text("to_state").notNull(),
    actorType: text("actor_type").notNull(), // user | system | demo-orchestrator
    actorId: text("actor_id"),
    actorLabel: text("actor_label"),
    reason: text("reason").notNull(),
    evidence: jsonb("evidence"),
    correlationId: text("correlation_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("trans_entity_idx").on(t.entityType, t.entityId),
    index("trans_don_idx").on(t.donationId),
    // Handover photo access checks and the orphan sweep look transitions up by evidence key.
    index("trans_evidence_key_idx").on(sql`(${t.evidence}->>'evidenceKey')`),
  ],
);

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull(),
    allocationId: uuid("allocation_id")
      .notNull()
      .references(() => allocations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // pickup | delivery
    expiresAt: ts("expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    usedAt: ts("used_at"),
    supersededAt: ts("superseded_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("tok_alloc_idx").on(t.allocationId, t.kind)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    mode: text("mode").notNull(),
    actorId: text("actor_id"),
    actorRole: text("actor_role"),
    actorLabel: text("actor_label"),
    action: text("action").notNull(),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    details: jsonb("details"),
    correlationId: text("correlation_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("audit_mode_idx").on(t.mode, t.createdAt)],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    status: integer("status"),
    response: jsonb("response"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.key] })],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull(),
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    volunteerId: uuid("volunteer_id").references(() => volunteers.id, { onDelete: "cascade" }),
    role: text("role"),
    channel: text("channel").notNull().default("in_app"),
    message: text("message").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("notif_mode_org_idx").on(t.mode, t.orgId), index("notif_mode_vol_idx").on(t.mode, t.volunteerId)],
);

export const settings = pgTable(
  "settings",
  {
    mode: text("mode").notNull(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.mode, t.key] })],
);

export const branches = pgTable(
  "branches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    area: text("area").notNull(),
    active: boolean("active").notNull().default(true),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    address: text("address"),
    landmark: text("landmark"),
  },
  (t) => [uniqueIndex("branch_name").on(t.mode, t.orgId, t.name)],
);
export const monthlyReports = pgTable(
  "monthly_reports",
  {
    mode: text("mode").notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    summary: jsonb("summary").notNull(),
    createdAt: ts("created_at").defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.mode, t.orgId, t.month] })],
);
// status: pending -> sent | skipped (nothing to send through) | dead (every channel failed).
// channel records which channel delivered or was last tried.
export const outbox = pgTable(
  "integration_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull().default("live"),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    due: ts("due").defaultNow().notNull(),
    sent: ts("sent"),
    error: text("error"),
    status: text("status").notNull().default("pending"),
    channel: text("channel"),
  },
  (t) => [index("outbox_due_idx").on(t.mode, t.status, t.due)],
);
export const subscriptions = pgTable("subscriptions", {
  orgId: uuid("org_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "restrict" }),
  externalId: text("external_id").unique(),
  status: text("status").notNull(),
  url: text("url"),
  updatedAt: ts("updated_at").defaultNow(),
});
export const demandLog = pgTable(
  "demand_log",
  {
    mode: text("mode").notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    day: text("day").notNull(),
    meals: integer("meals").notNull(),
  },
  (t) => [primaryKey({ columns: [t.mode, t.orgId, t.day] })],
);

// Standing demand: "80 meals Mon–Sat, open 19:00–22:00". weekdays is a bitmask, bit 0 = Monday
// ... bit 6 = Sunday (IST). The nightly capacity reset turns today's active rows into demand.
export const ngoRecurringNeeds = pgTable(
  "ngo_recurring_needs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    weekdays: smallint("weekdays").notNull(),
    meals: integer("meals").notNull(),
    windowStart: time("window_start").notNull(),
    windowEnd: time("window_end").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ngo_recurring_needs_org_idx").on(t.mode, t.orgId)],
);

// Every uploaded file, with its owner, so access checks and orphan clean-up have facts to use.
// purpose: donation_photo | handover | verification. attachedAt is set once something references it.
export const uploads = pgTable(
  "uploads",
  {
    key: text("key").primaryKey(),
    mode: text("mode").notNull(),
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
    purpose: text("purpose").notNull(),
    contentType: text("content_type").notNull(),
    bytes: integer("bytes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    attachedAt: timestamp("attached_at", { withTimezone: true }),
  },
  (t) => [
    index("uploads_owner_idx").on(t.mode, t.ownerUserId),
    index("uploads_orphan_idx").on(t.attachedAt, t.createdAt),
  ],
);

// Quick reports from people without an account ("I have about 40 meals, ready by 10 PM").
// An admin calls them back, then converts the lead into a donor organisation and a draft
// donation, or dismisses it. status: new | converted | dismissed.
export const leads = pgTable(
  "leads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull(),
    phone: text("phone").notNull(),
    name: text("name"),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    area: text("area"),
    address: text("address"),
    meals: integer("meals").notNull(),
    readyBy: timestamp("ready_by", { withTimezone: true }).notNull(),
    note: text("note"),
    status: text("status").notNull().default("new"),
    operatorId: uuid("operator_id"),
    operatorName: text("operator_name"),
    contactStage: text("contact_stage"),
    contactAt: ts("contact_at"),
    inviteHash: text("invite_hash"),
    inviteExpires: ts("invite_expires"),
    convertedOrgId: uuid("converted_org_id").references(() => organizations.id, { onDelete: "set null" }),
    convertedDonationId: uuid("converted_donation_id").references(() => donations.id, { onDelete: "set null" }),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("leads_queue_idx").on(t.mode, t.status, t.createdAt)],
);

// Contact-form messages. Personal data lives here, not in audit_logs (which only records that a
// message arrived), and is deleted after 180 days by the jobs runner.
export const contactMessages = pgTable(
  "contact_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: text("mode").notNull(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    kind: text("kind"),
    message: text("message").notNull(),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("contact_messages_queue_idx").on(t.mode, t.createdAt)],
);

// Shared across application processes. Only keyed digests are stored.
export const throttleBuckets = pgTable(
  "throttle_buckets",
  {
    bucket: text("bucket").primaryKey(),
    hits: ts("hits").array().notNull(),
    expires: ts("expires").notNull(),
  },
  (t) => [index("throttle_expiry_idx").on(t.expires)],
);
