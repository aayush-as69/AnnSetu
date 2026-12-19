// Demo environment: fictional organisations and events, fully isolated from production data by
// the `mode = 'demo'` column. Demo users have no password hash and can only be entered through
// /api/demo/enter, which is disabled when DEMO_ENABLED is not true.
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { roadKm, travelMinutes } from "@/lib/engine/geo";
import { createSession } from "./auth";
import { makeCtx } from "./core";
import { createDonation, submitDonation } from "./rescue";
import { AppError } from "./errors";
import { demoEnabled } from "./config";
import { recomputeCapacity } from "./operations";
import PDFDocument from "pdfkit";
import { putEvidence } from "./adapters";
import { objectExists } from "./storage";

const SCENARIO_KEY = "wedding-10pm";

const MODE = "demo";
const mins = (n) => new Date(Date.now() + n * 60000);
const days = (n) => new Date(Date.now() - n * 86400000);

export const DEMO_ORGS = {
  anand: {
    name: "Anand Vatika Banquets",
    subtype: "wedding_venue",
    area: "Knowledge Park III, Greater Noida",
    city: "Greater Noida",
    lat: 28.469,
    lng: 77.509,
    address: "Plot 12, Knowledge Park III (fictional)",
  },
};

async function wipe() {
  for (const t of [s.sessions]) await db.delete(t).where(eq(t.mode, MODE));
  await db.delete(s.idempotencyKeys).where(like(s.idempotencyKeys.scope, "demo:%"));
  for (const t of [
    s.demandLog,
    s.branches,
    s.monthlyReports,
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

// Operator reset (npm run seed:demo): wipes every demo record, including users and sessions.
export async function resetDemoFull() {
  await wipe();
  return seedDemo();
}

// Visitor reset (/api/demo/reset): demo visitors share one dataset, so this only removes the
// guided scenario's records and restores what the scenario changes (shelter demand and capacity,
// volunteer availability and counts, scenario flags). Users, sessions and anything other
// visitors created stay, so nobody else is signed out.
export async function resetDemo() {
  await ensureDemo();
  const scenario = await db
    .select({ id: s.donations.id })
    .from(s.donations)
    .where(and(eq(s.donations.mode, MODE), eq(s.donations.scenarioKey, SCENARIO_KEY)));
  const ids = scenario.map((d) => d.id);
  await db.transaction(async (tx) => {
    if (ids.length) {
      await tx
        .delete(s.stateTransitions)
        .where(and(eq(s.stateTransitions.mode, MODE), inArray(s.stateTransitions.donationId, ids)));
      await tx.delete(s.donations).where(inArray(s.donations.id, ids)); // allocations and tokens cascade
    }
    await tx
      .delete(s.auditLogs)
      .where(and(eq(s.auditLogs.mode, MODE), eq(s.auditLogs.correlationId, `demo_${SCENARIO_KEY}`)));
    await tx.delete(s.settings).where(and(eq(s.settings.mode, MODE), inArray(s.settings.key, ["flags", "policy"])));
    for (const [name, v] of Object.entries(SEED_VOLUNTEER_STATE)) {
      await tx
        .update(s.volunteers)
        .set(v)
        .where(and(eq(s.volunteers.mode, MODE), eq(s.volunteers.name, name)));
    }
    // Outstanding demand = seeded demand minus meals other visitors' allocations still hold.
    for (const [name, v] of Object.entries(SEED_NGO_STATE)) {
      await tx.execute(sql`update organizations o set capacity_meals_per_day = ${v.capacityMealsPerDay}, verification = ${v.verification},
        demand_meals = greatest(0, ${v.demandMeals} - coalesce((select sum(a.meals) from allocations a where a.recipient_org_id = o.id
          and a.state in ('RESERVED','VOLUNTEER_ASSIGNED','REASSIGNING','PICKUP_CONFIRMED','IN_TRANSIT','HANDOVER_PENDING')), 0))
        where o.mode = ${MODE} and o.name = ${name}`);
    }
    await recomputeCapacity(tx, MODE);
    // Seeded verification requests that a visitor decided go back to the review queue.
    await tx
      .update(s.organizations)
      .set({ verification: "pending" })
      .where(and(eq(s.organizations.mode, MODE), inArray(s.organizations.name, SEED_PENDING_ORGS)));
  });
  await attachSampleDocuments();
  return { scenarioRecordsRemoved: ids.length };
}

// The seeded pending registrations carry clearly marked sample documents so a visitor can try the
// admin review flow (open the document, then approve). Fixed keys keep resets from piling up files.
const SAMPLE_DOCS = [
  {
    key: "00000000-0000-4000-8000-00000000d001.pdf",
    table: "organizations",
    name: "Gupta Sweets & Catering",
    title: "FSSAI registration",
    kind: "fssai",
  },
  {
    key: "00000000-0000-4000-8000-00000000d002.pdf",
    table: "organizations",
    name: "New Horizon Trust",
    title: "NGO registration certificate",
    kind: "ngo_registration",
  },
  {
    key: "00000000-0000-4000-8000-00000000d003.pdf",
    table: "volunteers",
    name: "Sandeep Rawat",
    title: "Driving licence",
  },
];
const samplePdf = (title, name) =>
  new Promise((resolve) => {
    const doc = new PDFDocument({ size: "A5", margin: 40 });
    const parts = [];
    doc.on("data", (c) => parts.push(c)).on("end", () => resolve(Buffer.concat(parts)));
    doc.fontSize(22).text("SAMPLE — DEMO ONLY", { align: "center" }).moveDown();
    doc.fontSize(14).text(title, { align: "center" }).moveDown(0.5).text(name, { align: "center" }).moveDown();
    doc
      .fontSize(10)
      .text(
        "This is not a real licence or registration. It exists so visitors can try AnnSetu's verification review.",
        { align: "center" },
      );
    doc.end();
  });
export async function attachSampleDocuments() {
  for (const d of SAMPLE_DOCS) {
    if (!(await objectExists(d.key)))
      await putEvidence(await samplePdf(d.title, d.name), "application/pdf", { allowPdf: true, key: d.key });
    await db
      .insert(s.uploads)
      .values({
        key: d.key,
        mode: MODE,
        purpose: "verification",
        contentType: "application/pdf",
        bytes: 0,
        attachedAt: new Date(),
      })
      .onConflictDoNothing();
    if (d.table === "volunteers")
      await db
        .update(s.volunteers)
        .set({ licenceDocKey: d.key })
        .where(and(eq(s.volunteers.mode, MODE), eq(s.volunteers.name, d.name)));
    else
      await db
        .update(s.organizations)
        .set({ verificationDocKey: d.key, verificationDocKind: d.kind })
        .where(and(eq(s.organizations.mode, MODE), eq(s.organizations.name, d.name)));
  }
}

export async function ensureDemo() {
  const rows = await db
    .select({ id: s.organizations.id })
    .from(s.organizations)
    .where(eq(s.organizations.mode, MODE))
    .limit(1);
  if (!rows.length) await seedDemo();
}

// Seeded values the guided scenario (or a visitor) can change; resetDemo restores them by name.
const SEED_NGO_STATE = {
  "Asha Night Shelter (Shelter A)": { demandMeals: 90, capacityMealsPerDay: 200, verification: "verified" },
  "Roshni Rain Basera (Shelter B)": { demandMeals: 60, capacityMealsPerDay: 150, verification: "verified" },
  "Jain Bhojan Seva Trust": { demandMeals: 70, capacityMealsPerDay: 150, verification: "verified" },
  "Udaan Day Care Centre": { demandMeals: 40, capacityMealsPerDay: 0, verification: "verified" },
  "Sahara Student Hostel": { demandMeals: 0, capacityMealsPerDay: 120, verification: "verified" },
  "Gyan Jyoti Children's Home": { demandMeals: 80, capacityMealsPerDay: 180, verification: "verified" },
  "Navjeevan Shelter": { demandMeals: 150, capacityMealsPerDay: 300, verification: "verified" },
};
const SEED_PENDING_ORGS = ["Gupta Sweets & Catering", "New Horizon Trust"];
const SEED_VOLUNTEER_STATE = {
  "Rohit Chauhan": {
    available: true,
    verification: "verified",
    reliability: 0.94,
    completedCount: 41,
    cancelledCount: 1,
    capacityMeals: 120,
    vehicle: "van",
    lat: 28.473,
    lng: 77.502,
  },
  "Neha Bhati": {
    available: true,
    verification: "verified",
    reliability: 0.95,
    completedCount: 33,
    cancelledCount: 0,
    capacityMeals: 80,
    vehicle: "car",
    lat: 28.464,
    lng: 77.517,
  },
  "Imran Qureshi": {
    available: true,
    verification: "verified",
    reliability: 0.9,
    completedCount: 19,
    cancelledCount: 2,
    capacityMeals: 80,
    vehicle: "car",
    lat: 28.478,
    lng: 77.515,
  },
  "Pooja Yadav": {
    available: true,
    verification: "verified",
    reliability: 0.88,
    completedCount: 12,
    cancelledCount: 1,
    capacityMeals: 30,
    vehicle: "bike",
    lat: 28.488,
    lng: 77.498,
  },
  "Sandeep Rawat": {
    available: false,
    verification: "pending",
    reliability: 0.9,
    completedCount: 0,
    cancelledCount: 0,
    capacityMeals: 25,
    vehicle: "scooter",
    lat: 28.57,
    lng: 77.36,
  },
};

async function org(v) {
  const [o] = await db
    .insert(s.organizations)
    .values({ mode: MODE, verification: "verified", city: "Greater Noida", ...v })
    .returning();
  return o;
}
async function vol(v) {
  const [o] = await db
    .insert(s.volunteers)
    .values({ mode: MODE, verification: "verified", available: true, ...v })
    .returning();
  return o;
}

export async function seedDemo() {
  const O = {};
  // ---- Donors (fictional)
  O.anand = await org({
    kind: "donor",
    ...DEMO_ORGS.anand,
    contactName: "Meera Sharma",
    email: "events@anandvatika.example",
    fssaiLicense: "FSSAI-DEMO-0001",
    plan: "hospitality",
  });
  O.spice = await org({
    kind: "donor",
    subtype: "restaurant",
    name: "Spice Route Restaurant",
    area: "Sector 18, Noida",
    city: "Noida",
    lat: 28.57,
    lng: 77.3219,
    address: "Sector 18 (fictional)",
    plan: "starter",
  });
  O.ganga = await org({
    kind: "donor",
    subtype: "hotel",
    name: "Hotel Ganga Residency",
    area: "Kaushambi, Ghaziabad",
    city: "Ghaziabad",
    lat: 28.6492,
    lng: 77.3238,
    address: "Kaushambi (fictional)",
    plan: "hospitality",
  });
  O.dilli = await org({
    kind: "donor",
    subtype: "catering",
    name: "Dilli Darbar Caterers",
    area: "Karol Bagh, Delhi",
    city: "Delhi",
    lat: 28.6519,
    lng: 77.1909,
    address: "Karol Bagh (fictional)",
    plan: "professional",
  });
  O.info = await org({
    kind: "donor",
    subtype: "corporate_cafeteria",
    name: "InfoBridge Tech Cafeteria",
    area: "Sector 62, Noida",
    city: "Noida",
    lat: 28.627,
    lng: 77.3649,
    address: "Sector 62 (fictional)",
    plan: "enterprise",
  });
  O.gupta = await org({
    kind: "donor",
    subtype: "catering",
    name: "Gupta Sweets & Catering",
    area: "Indirapuram, Ghaziabad",
    city: "Ghaziabad",
    lat: 28.6459,
    lng: 77.3689,
    verification: "pending",
    fssaiLicense: "FSSAI-DEMO-PENDING",
  });
  // ---- Recipients (fictional)
  const ngoBase = {
    kind: "ngo",
    dietaryAccepts: ["veg"],
    openFrom: "00:00",
    openTo: "23:59",
    allowsHotFood: true,
    reliability: 0.92,
  };
  O.shelterA = await org({
    ...ngoBase,
    subtype: "shelter",
    name: "Asha Night Shelter (Shelter A)",
    area: "Pari Chowk, Greater Noida",
    lat: 28.453,
    lng: 77.519,
    address: "Near Pari Chowk (fictional)",
    capacityMealsPerDay: 200,
    capacityRemaining: 200,
    demandMeals: 90,
    contactName: "Warden Kavita Singh",
  });
  O.shelterB = await org({
    ...ngoBase,
    subtype: "shelter",
    name: "Roshni Rain Basera (Shelter B)",
    area: "Surajpur, Greater Noida",
    lat: 28.495,
    lng: 77.542,
    address: "Surajpur (fictional)",
    capacityMealsPerDay: 150,
    capacityRemaining: 150,
    demandMeals: 60,
    reliability: 0.9,
  });
  O.jain = await org({
    ...ngoBase,
    subtype: "ngo",
    name: "Jain Bhojan Seva Trust",
    area: "Alpha II, Greater Noida",
    lat: 28.48,
    lng: 77.52,
    address: "Alpha II (fictional)",
    dietaryAccepts: ["jain"],
    capacityMealsPerDay: 150,
    capacityRemaining: 150,
    demandMeals: 70,
  });
  O.udaan = await org({
    ...ngoBase,
    subtype: "ngo",
    name: "Udaan Day Care Centre",
    area: "Omicron I, Greater Noida",
    lat: 28.44,
    lng: 77.53,
    address: "Omicron I (fictional)",
    capacityMealsPerDay: 0,
    capacityRemaining: 0,
    demandMeals: 40,
  });
  O.sahara = await org({
    ...ngoBase,
    subtype: "ngo",
    name: "Sahara Student Hostel",
    area: "Ecotech III, Greater Noida",
    lat: 28.51,
    lng: 77.5,
    address: "Ecotech III (fictional)",
    capacityMealsPerDay: 120,
    capacityRemaining: 120,
    demandMeals: 0,
  });
  O.gyan = await org({
    ...ngoBase,
    subtype: "ngo",
    name: "Gyan Jyoti Children's Home",
    area: "Vaishali, Ghaziabad",
    city: "Ghaziabad",
    lat: 28.645,
    lng: 77.34,
    address: "Vaishali (fictional)",
    capacityMealsPerDay: 180,
    capacityRemaining: 180,
    demandMeals: 80,
    dietaryAccepts: ["veg", "nonveg"],
  });
  O.navjeevan = await org({
    ...ngoBase,
    subtype: "shelter",
    name: "Navjeevan Shelter",
    area: "Sarai Kale Khan, Delhi",
    city: "Delhi",
    lat: 28.588,
    lng: 77.258,
    address: "Sarai Kale Khan (fictional)",
    capacityMealsPerDay: 300,
    capacityRemaining: 300,
    demandMeals: 150,
    dietaryAccepts: ["veg", "nonveg", "jain"],
  });
  O.horizon = await org({
    ...ngoBase,
    subtype: "ngo",
    name: "New Horizon Trust",
    area: "Sector 15, Noida",
    city: "Noida",
    lat: 28.585,
    lng: 77.31,
    verification: "pending",
    capacityMealsPerDay: 120,
    capacityRemaining: 120,
    demandMeals: 60,
  });

  // ---- Volunteers (fictional)
  const V = {};
  V.rohit = await vol({
    name: "Rohit Chauhan",
    vehicle: "van",
    capacityMeals: 120,
    area: "Alpha II, Greater Noida",
    lat: 28.473,
    lng: 77.502,
    reliability: 0.94,
    completedCount: 41,
    cancelledCount: 1,
    idType: "driving_licence",
    idLast4: "4821",
  });
  V.neha = await vol({
    name: "Neha Bhati",
    vehicle: "car",
    capacityMeals: 80,
    area: "Pari Chowk, Greater Noida",
    lat: 28.464,
    lng: 77.517,
    reliability: 0.95,
    completedCount: 33,
    cancelledCount: 0,
    idType: "aadhaar",
    idLast4: "7310",
  });
  V.imran = await vol({
    name: "Imran Qureshi",
    vehicle: "car",
    capacityMeals: 80,
    area: "Alpha I, Greater Noida",
    lat: 28.478,
    lng: 77.515,
    reliability: 0.9,
    completedCount: 19,
    cancelledCount: 2,
    idType: "driving_licence",
    idLast4: "1190",
  });
  V.pooja = await vol({
    name: "Pooja Yadav",
    vehicle: "bike",
    capacityMeals: 30,
    area: "Delta I, Greater Noida",
    lat: 28.488,
    lng: 77.498,
    reliability: 0.88,
    completedCount: 12,
    cancelledCount: 1,
    idType: "aadhaar",
    idLast4: "0925",
  });
  V.sandeep = await vol({
    name: "Sandeep Rawat",
    vehicle: "scooter",
    capacityMeals: 25,
    area: "Noida Sector 50",
    lat: 28.57,
    lng: 77.36,
    verification: "pending",
    available: false,
    reliability: 0.9,
    idType: "aadhaar",
    idLast4: "5544",
  });

  // ---- Demo users (no password: reachable only through /api/demo/enter)
  const mk = async (role, name, orgId) =>
    (
      await db
        .insert(s.users)
        .values({ mode: MODE, email: `demo.${role}@demo.annsetu.local`, name, role, orgId: orgId ?? null })
        .returning()
    )[0];
  await mk("donor", "Meera Sharma (demo donor)", O.anand.id);
  const un = await mk("ngo", "Kavita Singh (demo NGO)", O.shelterA.id);
  await db.update(s.organizations).set({ ownerUserId: un.id }).where(eq(s.organizations.id, O.shelterA.id));
  const uv = await mk("volunteer", "Rohit Chauhan (demo volunteer)", null);
  await db.update(s.volunteers).set({ userId: uv.id }).where(eq(s.volunteers.id, V.rohit.id));
  await mk("admin", "Operations Admin (demo)", null);

  // ---- Historical completed rescues (fictional seed records) so analytics have real rows
  const hist = [
    {
      donor: O.spice,
      ngo: O.gyan,
      v: V.imran,
      meals: 80,
      accepted: 80,
      ago: 1,
      kg: 58,
      title: "Restaurant dinner surplus",
    },
    {
      donor: O.info,
      ngo: O.navjeevan,
      v: V.neha,
      meals: 120,
      accepted: 112,
      ago: 2,
      kg: 90,
      title: "Cafeteria lunch surplus",
      reason: "8 portions had open lids on arrival",
    },
    {
      donor: O.dilli,
      ngo: O.navjeevan,
      v: V.rohit,
      meals: 150,
      accepted: 150,
      ago: 4,
      kg: 118,
      title: "Corporate event catering",
    },
    {
      donor: O.ganga,
      ngo: O.gyan,
      v: V.pooja,
      meals: 30,
      accepted: 30,
      ago: 5,
      kg: 22,
      title: "Hotel breakfast buffet",
    },
    {
      donor: O.spice,
      ngo: O.gyan,
      v: V.imran,
      meals: 60,
      accepted: 60,
      ago: 7,
      kg: 44,
      title: "Restaurant lunch surplus",
      cancelled: true,
    },
    {
      donor: O.anand,
      ngo: O.shelterB,
      v: V.rohit,
      meals: 100,
      accepted: 100,
      ago: 9,
      kg: 76,
      title: "Engagement ceremony dinner",
    },
    {
      donor: O.info,
      ngo: O.shelterA,
      v: V.neha,
      meals: 70,
      accepted: 70,
      ago: 11,
      kg: 51,
      title: "Cafeteria dinner surplus",
    },
  ];
  // The planning demo needs a closed month and enough complete IST days to fit the weekly model.
  for (let i = 12; i <= 42; i++) {
    const meals = 30 + (i % 7) * 6;
    hist.push({
      donor: O.anand,
      ngo: O.shelterA,
      v: V.rohit,
      meals,
      accepted: meals,
      ago: i,
      kg: meals * 0.6,
      title: "Fictional banquet history",
    });
  }
  await db.insert(s.demandLog).values(
    Array.from({ length: 42 }, (_, i) => ({
      mode: MODE,
      orgId: O.shelterA.id,
      day: new Date(days(i + 1).getTime() + 19800000).toISOString().slice(0, 10),
      meals: 70 + (i % 7) * 4,
    })),
  );
  for (const h of hist) {
    const t0 = days(h.ago);
    const km = Math.round(roadKm(h.donor.lat, h.donor.lng, h.ngo.lat, h.ngo.lng) * 10) / 10;
    const eta = travelMinutes(km);
    const [d] = await db
      .insert(s.donations)
      .values({
        mode: MODE,
        donorOrgId: h.donor.id,
        title: h.title,
        mealsTotal: h.meals,
        mealsAvailable: 0,
        weightKg: h.kg,
        state: "COMPLETED",
        storage: "hot_held",
        tempC: 66,
        packaging: "covered_containers",
        dietary: "veg",
        allergens: [],
        preparedAt: new Date(t0.getTime() - 3600000),
        useByAt: new Date(t0.getTime() + 4 * 3600000),
        pickupFrom: t0,
        pickupUntil: new Date(t0.getTime() + 5400000),
        pickupLat: h.donor.lat,
        pickupLng: h.donor.lng,
        pickupArea: h.donor.area,
        submittedAt: t0,
        createdAt: t0,
        scenarioKey: "seed-history",
        correlationId: "seed",
      })
      .returning();
    const tAlloc = new Date(t0.getTime() + 5 * 60000),
      tPick = new Date(t0.getTime() + 25 * 60000),
      tDel = new Date(tPick.getTime() + (eta + 8) * 60000);
    const rejected = h.meals - h.accepted;
    const [a] = await db
      .insert(s.allocations)
      .values({
        mode: MODE,
        donationId: d.id,
        recipientOrgId: h.ngo.id,
        volunteerId: h.v.id,
        meals: h.meals,
        state: "COMPLETED",
        distanceKm: km,
        etaMinutes: eta,
        score: 0.8,
        recipientAcceptedAt: tAlloc,
        pickedMeals: h.meals,
        acceptedMeals: h.accepted,
        rejectedMeals: rejected,
        rejectionReason: h.reason || null,
        pickedAt: tPick,
        deliveredAt: tDel,
        completedAt: tDel,
        receiptNo: `AS-SEED-${d.id.slice(0, 6).toUpperCase()}`,
        createdAt: tAlloc,
        updatedAt: tDel,
        correlationId: "seed",
        reservedUntil: new Date(tAlloc.getTime() + 1800000),
      })
      .returning();
    const chain = [
      [null, "RESERVED", tAlloc],
      ["RESERVED", "VOLUNTEER_ASSIGNED", tAlloc],
      ...(h.cancelled
        ? [
            ["VOLUNTEER_ASSIGNED", "REASSIGNING", tAlloc],
            ["REASSIGNING", "VOLUNTEER_ASSIGNED", tAlloc],
          ]
        : []),
      ["VOLUNTEER_ASSIGNED", "PICKUP_CONFIRMED", tPick],
      ["PICKUP_CONFIRMED", "IN_TRANSIT", tPick],
      ["IN_TRANSIT", "HANDOVER_PENDING", tDel],
      ["HANDOVER_PENDING", "DELIVERED", tDel],
      ["DELIVERED", "COMPLETED", tDel],
    ];
    await db.insert(s.stateTransitions).values(
      chain.map(([f, to, at]) => ({
        mode: MODE,
        entityType: "allocation",
        entityId: a.id,
        donationId: d.id,
        fromState: f,
        toState: to,
        actorType: "system",
        actorLabel: "Seed data (fictional)",
        reason: "Seeded historical record",
        correlationId: "seed",
        createdAt: at,
      })),
    );
  }

  // ---- A disputed handover (fictional) for the admin dispute queue
  const [dd] = await db
    .insert(s.donations)
    .values({
      mode: MODE,
      donorOrgId: O.ganga.id,
      title: "Hotel banquet surplus (disputed handover)",
      mealsTotal: 50,
      mealsAvailable: 0,
      state: "DISPUTED",
      storage: "hot_held",
      tempC: 64,
      packaging: "covered_containers",
      dietary: "veg",
      allergens: [],
      preparedAt: mins(-120),
      useByAt: mins(120),
      pickupFrom: mins(-60),
      pickupUntil: mins(30),
      pickupLat: O.ganga.lat,
      pickupLng: O.ganga.lng,
      pickupArea: O.ganga.area,
      submittedAt: mins(-100),
      scenarioKey: "seed-dispute",
      correlationId: "seed",
    })
    .returning();
  const [da] = await db
    .insert(s.allocations)
    .values({
      mode: MODE,
      donationId: dd.id,
      recipientOrgId: O.gyan.id,
      volunteerId: V.pooja.id,
      meals: 50,
      state: "DISPUTED",
      distanceKm: 9.4,
      etaMinutes: 26,
      score: 0.7,
      recipientAcceptedAt: mins(-90),
      pickedMeals: 50,
      pickedAt: mins(-50),
      createdAt: mins(-95),
      correlationId: "seed",
      reservedUntil: mins(-60),
    })
    .returning();
  await db.insert(s.stateTransitions).values(
    [
      [null, "RESERVED"],
      ["RESERVED", "VOLUNTEER_ASSIGNED"],
      ["VOLUNTEER_ASSIGNED", "PICKUP_CONFIRMED"],
      ["PICKUP_CONFIRMED", "IN_TRANSIT"],
      ["IN_TRANSIT", "HANDOVER_PENDING"],
      ["HANDOVER_PENDING", "DISPUTED"],
    ].map(([f, to], i) => ({
      mode: MODE,
      entityType: "allocation",
      entityId: da.id,
      donationId: dd.id,
      fromState: f,
      toState: to,
      actorType: "system",
      actorLabel: "Seed data (fictional)",
      reason: to === "DISPUTED" ? "Dispute opened: recipient reports quantity shortfall at handover" : "Seeded record",
      correlationId: "seed",
      createdAt: mins(-95 + i * 10),
    })),
  );
  await db.insert(s.auditLogs).values({
    mode: MODE,
    actorLabel: "Seed data",
    actorRole: "system",
    action: "demo.seeded",
    details: { note: "All records in demo mode are fictional" },
    correlationId: "seed",
  });

  // ---- Items for the safety queue, created through the real services (so screening is genuine)
  const donorCtx = (o) => makeCtx(MODE, { type: "system", role: "donor", orgId: o.id, label: `Seed for ${o.name}` });
  const missing = await createDonation(donorCtx(O.spice), {
    title: "Spice Route — dinner service surplus",
    mealsTotal: 40,
    storage: "hot_held",
    packaging: "covered_containers",
    dietary: "veg",
    allergens: [],
    preparedAt: mins(-60).toISOString(),
    useByAt: mins(180).toISOString(),
    pickupUntil: mins(90).toISOString(),
    weightKg: 30,
    scenarioKey: "seed-hold",
  });
  await submitDonation(donorCtx(O.spice), missing.id, { autoMatch: false });
  const warm = await createDonation(donorCtx(O.info), {
    title: "InfoBridge — chilled salad boxes",
    mealsTotal: 60,
    storage: "refrigerated",
    tempC: 9,
    packaging: "sealed",
    dietary: "veg",
    allergens: ["nuts"],
    preparedAt: mins(-90).toISOString(),
    useByAt: mins(240).toISOString(),
    pickupUntil: mins(120).toISOString(),
    weightKg: 24,
    scenarioKey: "seed-hold",
  });
  await submitDonation(donorCtx(O.info), warm.id, { autoMatch: false });
  await (await import("./operations")).monthly(MODE);
  await attachSampleDocuments();
  return { orgs: Object.keys(O).length, volunteers: Object.keys(V).length };
}

export async function enterDemo(role) {
  if (!demoEnabled()) throw new AppError("DEMO_DISABLED", "Demo mode is disabled in this deployment", 403);
  if (!["donor", "ngo", "volunteer", "admin"].includes(role)) throw new AppError("BAD_ROLE", "Unknown demo role", 400);
  await ensureDemo();
  const [user] = await db
    .select()
    .from(s.users)
    .where(eq(s.users.mode, MODE))
    .then((rows) => rows.filter((u) => u.role === role));
  const sess = await createSession(user.id, MODE);
  return { ...sess, user };
}
