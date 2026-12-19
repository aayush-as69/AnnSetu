// REST API definition. Every route declares the roles allowed; RBAC, ownership checks and
// validation happen here and in the service layer, never in the client.
import crypto from "node:crypto";
import { z, ZodError } from "zod";
import { NextResponse } from "next/server";
import { and, desc, eq, isNull, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { AppError, forbidden, notFound } from "./errors";
import { demoEnabled, cronSecret } from "./config";
import { rateLimit, limitClient, assertNotLocked, recordFailure, clearFailures } from "./ratelimit";
import * as auth from "./auth";
import { sessionCtx, idempotent, setSetting, getPolicy, newCorrelationId, audit } from "./core";
import { logger } from "./log";
import { extraRoutes, resolvePickup } from "./extensions";
import * as rescue from "./rescue";
import * as q from "./queries";
import { getMetrics } from "./analytics";
import * as demo from "./demo";
import { runScenarioAction, scenarioStatus } from "./scenario";
import { getEvidence, evidenceType, extractDonation, MAX_UPLOAD_BYTES } from "./adapters";
import { signedUrl, storageDriver, verifyLocalSignature } from "./storage";
import { recurringRoutes } from "./recurring";
import { appUrl, emailSender, normalizePhone } from "./messaging";
import * as onetap from "./onetap";
import { PURPOSES, saveUpload, canViewEvidence, ownedUpload, markAttached } from "./evidence";
import { EVIDENCE_KEY } from "./adapters";
import { DARPAN_ID } from "./verification";
import * as leads from "./leads";
import { pdfBuffer } from "./pdf";
import * as realtime from "./realtime";
import { runJobs } from "./jobs";

export const COOKIE = "annsetu_session";

// ------------------------------------------------------------- schemas
const iso = z
  .string()
  .datetime({ offset: true })
  .or(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/));
const num = z.coerce.number();
const DonationFields = {
  title: z.string().trim().min(3).max(120),
  occasion: z.string().max(160).optional(),
  category: z.enum(["cooked_meals", "packed_meals", "bakery", "fruit_veg", "packaged"]).optional(),
  itemsDescription: z.string().max(600).optional(),
  mealsTotal: z.coerce.number().int().min(1).max(5000),
  weightKg: num.min(0).max(5000).optional().nullable(),
  preparedAt: iso.optional().nullable(),
  useByAt: iso.optional().nullable(),
  storage: z.enum(["hot_held", "ambient", "refrigerated"]).optional().nullable(),
  tempC: num.min(-30).max(120).optional().nullable(),
  packaging: z.enum(["sealed", "covered_containers", "open"]).optional().nullable(),
  dietary: z.enum(["veg", "nonveg", "jain", "mixed"]).optional().nullable(),
  allergens: z.array(z.string().trim().max(40)).max(12).optional().nullable(),
  pickupFrom: iso.optional().nullable(),
  pickupUntil: iso.optional().nullable(),
  pickupArea: z.string().max(160).optional(),
  pickupAddress: z.string().trim().max(300).optional().nullable(),
  pickupLat: num.min(5).max(40).optional(),
  pickupLng: num.min(60).max(100).optional(),
  photoKey: z
    .string()
    .regex(/^[0-9a-f-]{36}\.(jpg|png|webp)$/)
    .optional()
    .nullable(),
};
const CreateDonation = z.object({ ...DonationFields, submit: z.boolean().optional() });
const Register = z
  .object({
    role: z.enum(["donor", "ngo", "volunteer"]),
    name: z.string().trim().min(2).max(80),
    email: z.string().email().max(120),
    password: z.string().min(10).max(128),
    orgName: z.string().trim().min(2).max(120).optional(),
    inviteCode: z.string().trim().length(32).optional(),
    orgSubtype: z.string().max(40).optional(),
    phone: z.string().max(20).optional(),
    area: z.string().max(120).optional(),
    city: z.string().max(60).optional(),
    address: z.string().max(200).optional(),
    lat: num.optional(),
    lng: num.optional(),
    fssaiLicense: z.string().max(40).optional(),
    vehicle: z.enum(["bike", "scooter", "car", "van"]).optional(),
  })
  .refine((v) => v.role === "volunteer" || !!v.orgName, {
    message: "Organisation name is required",
    path: ["orgName"],
  });

// ------------------------------------------------------------- helpers
// Client address for rate limiting. X-Forwarded-For is client-controlled unless a proxy we trust
// overwrites/appends it, so it is ignored unless TRUSTED_PROXY_COUNT says how many trusted hops sit
// in front of the app; the client is then the entry that many hops from the right.
export function clientIp(req, env = process.env) {
  const hops = Math.max(0, Number.parseInt(env.TRUSTED_PROXY_COUNT || "0", 10) || 0);
  if (!hops) return "direct";
  const chain = (req.headers.get("x-forwarded-for") || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!chain.length) return "direct";
  return chain[Math.max(0, chain.length - hops)];
}
const ip = (req) => clientIp(req);
// Shared-secret check for the jobs endpoints, compared in constant time.
function cronAuthorized(req) {
  const secret = cronSecret();
  const given = req.headers.get("x-cron-secret") || "";
  if (!secret) return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}
// "null" (sandboxed frames, file: pages) and malformed origins are never our own host.
const originHost = (origin) => {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
};
// JSON bodies are small forms; uploads have their own route and limit. A body over the limit is
// refused before it is parsed, by Content-Length and again while streaming.
export const MAX_JSON_BYTES = 64 * 1024;
async function readJson(req) {
  const declared = Number(req.headers.get("content-length") || 0);
  const tooLarge = () => new AppError("PAYLOAD_TOO_LARGE", "Request body is too large", 413);
  if (declared > MAX_JSON_BYTES) throw tooLarge();
  if (!req.body) return {};
  const reader = req.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    return {};
  }
}
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
// Reset links on screen: only with DEV_RESET_LINKS=true, never in production, and only for a
// request addressed to this machine.
export function devResetLinks(req, env = process.env) {
  if (env.ANNSETU_ENV === "production" || env.DEV_RESET_LINKS !== "true") return false;
  let host = "";
  try {
    host = new URL(req.url).hostname;
  } catch {
    return false;
  }
  return LOCAL_HOSTS.has(host);
}
const ok = (data, status = 200) => NextResponse.json(data, { status });
// Secure whenever the visitor is on HTTPS, not only in production mode: a local-mode demo served
// over HTTPS still needs it. Behind a trusted proxy, its X-Forwarded-Proto says how the visitor
// connected.
export function secureCookie(req, env = process.env) {
  if (env.ANNSETU_ENV === "production") return true;
  if (!req) return false;
  const hops = Number.parseInt(env.TRUSTED_PROXY_COUNT || "0", 10) || 0;
  const forwarded = hops ? (req.headers.get("x-forwarded-proto") || "").split(",")[0].trim() : "";
  try {
    return (forwarded || new URL(req.url).protocol.replace(":", "")) === "https";
  } catch {
    return false;
  }
}
function withCookie(res, token, maxAge, req) {
  res.cookies.set(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: secureCookie(req), path: "/", maxAge });
  return res;
}
const clearCookie = (res, req) => {
  res.cookies.set(COOKIE, "", { httpOnly: true, sameSite: "lax", secure: secureCookie(req), path: "/", maxAge: 0 });
  return res;
};
const csvCell = (v) => {
  const t = v == null ? "" : String(v instanceof Date ? v.toISOString() : v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const toCsv = (rows) => {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  return [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n");
};

const DONATION_ACTIONS = z.discriminatedUnion("action", [
  z.object({ action: z.literal("submit") }),
  z.object({ action: z.literal("cancel"), reason: z.string().max(200).optional() }),
  z.object({ action: z.literal("rematch") }),
  z.object({ action: z.literal("update"), patch: z.object(DonationFields).partial() }),
  z.object({ action: z.literal("raise_safety"), note: z.string().min(5).max(400) }),
]);
const ALLOC_ACTIONS = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept") }),
  z.object({ action: z.literal("reject"), reason: z.string().min(3).max(300) }),
  z.object({ action: z.literal("claim") }),
  z.object({ action: z.literal("volunteer_cancel"), reason: z.string().min(3).max(300) }),
  z.object({
    action: z.literal("pickup"),
    code: z.string().min(4).max(12),
    collectedMeals: z.coerce.number().int(),
    evidenceKey: z.string().regex(EVIDENCE_KEY).optional(),
    note: z.string().max(300).optional(),
  }),
  z.object({ action: z.literal("transit") }),
  z.object({ action: z.literal("arrive") }),
  z.object({
    action: z.literal("deliver"),
    code: z.string().min(4).max(12),
    acceptedMeals: z.coerce.number().int(),
    rejectedMeals: z.coerce.number().int().default(0),
    rejectionReason: z.string().max(300).optional(),
    evidenceKey: z.string().regex(EVIDENCE_KEY).optional(),
  }),
  z.object({
    action: z.literal("delay"),
    minutes: z.coerce.number().int().min(1).max(480),
    note: z.string().max(300).optional(),
  }),
  z.object({ action: z.literal("dispute"), reason: z.string().min(5).max(400) }),
  z.object({
    action: z.literal("resolve"),
    outcome: z.enum(["COMPLETED", "FAILED", "CANCELLED"]),
    note: z.string().min(5).max(400),
  }),
]);

async function receiptPdf(session, id) {
  const a = await q.allocationFor(session, id);
  if (!a || !a.receiptNo) throw notFound("Receipt");
  return pdfBuffer((doc) => {
    doc.fontSize(20).fillColor("#123C32").text("AnnSetu — Delivery Receipt", { underline: false });
    doc.moveDown().fontSize(10).fillColor("#202824");
    doc
      .text(`Receipt no: ${a.receiptNo}`)
      .text(`Verified at: ${new Date(a.completedAt || a.deliveredAt).toISOString()}`)
      .moveDown();
    doc.text(`Donor: ${a.donor?.name}`).text(`Recipient: ${a.recipient?.name}`).text(`Food: ${a.donation.title}`);
    doc
      .text(`Dietary: ${a.donation.dietary}  ·  Storage: ${a.donation.storage}  ·  Packaging: ${a.donation.packaging}`)
      .moveDown();
    doc
      .text(`Meals picked up: ${a.pickedMeals}`)
      .text(`Meals accepted by recipient: ${a.acceptedMeals}`)
      .text(`Meals rejected: ${a.rejectedMeals}${a.rejectionReason ? ` (${a.rejectionReason})` : ""}`)
      .moveDown();
    doc
      .fontSize(8)
      .fillColor("#555")
      .text(
        "Verified by one-time code at handover. Meal counts are donor-estimated portions; acceptance is recipient-verified. This receipt is not a food-safety certificate.",
      );
  });
}

async function reportData(session) {
  const allocs = await q.allAllocations(session);
  if (allocs.truncated)
    throw new AppError("EXPORT_TOO_LARGE", "Too many rescues to export at once. Contact support.", 413);
  return allocs.map((a) => ({
    receipt: a.receiptNo || "",
    date: (a.completedAt || a.createdAt)?.toISOString?.() || "",
    donor: a.donor?.name,
    recipient: a.recipient?.name,
    food: a.donation.title,
    state: a.state,
    meals_allocated: a.meals,
    meals_picked_up: a.pickedMeals ?? "",
    meals_accepted_verified: a.acceptedMeals ?? "",
    meals_rejected: a.rejectedMeals ?? "",
    rejection_reason: a.rejectionReason || "",
    distance_km: a.distanceKm ?? "",
  }));
}

// ------------------------------------------------------------- route table
const PUBLIC = null;
// PATCH /profile: validated per role, then the role's profile service.
async function updateProfile({ body, ctx, session }) {
  const docKey = z.string().regex(EVIDENCE_KEY).optional();
  const common = {
    phone: z.string().max(20).optional(),
    area: z.string().max(120).optional(),
    address: z.string().max(200).optional(),
    lat: num.optional(),
    lng: num.optional(),
    whatsappOptIn: z.boolean().optional(),
    ...(session.role === "volunteer"
      ? { licenceDocKey: docKey }
      : {
          verificationDocKey: docKey,
          darpanId: z
            .union([z.literal(""), z.string().trim().toUpperCase().regex(DARPAN_ID, "Use the format UP/2017/0123456")])
            .optional(),
        }),
  };
  // Documents must be the caller's own verification uploads.
  const attachKey = body?.licenceDocKey || body?.verificationDocKey;
  if (attachKey) await ownedUpload(session, attachKey, "verification");
  // WhatsApp opt-in needs a number we can actually message (the one being saved, or the one on file).
  if (body?.whatsappOptIn === true && session.role !== "donor") {
    const table = session.role === "ngo" ? s.organizations : s.volunteers;
    const [cur] = await db
      .select({ phone: table.phone })
      .from(table)
      .where(eq(table.id, session.role === "ngo" ? session.orgId : session.volunteerId));
    if (!normalizePhone(body.phone ?? cur?.phone))
      throw new z.ZodError([
        { code: "custom", path: ["phone"], message: "Enter a mobile number to get WhatsApp alerts" },
      ]);
  }
  if (session.role === "ngo") {
    const b = z
      .object({
        ...common,
        name: z.string().min(2).max(120).optional(),
        demandMeals: z.coerce.number().int().min(0).max(100000).optional(),
        capacityMealsPerDay: z.coerce.number().int().min(0).max(100000).optional(),
        openFrom: z
          .string()
          .regex(/^\d\d:\d\d$/)
          .optional(),
        openTo: z
          .string()
          .regex(/^\d\d:\d\d$/)
          .optional(),
        dietaryAccepts: z
          .array(z.enum(["veg", "nonveg", "jain"]))
          .min(1)
          .optional(),
        allowsHotFood: z.boolean().optional(),
        requiresSealedPackaging: z.boolean().optional(),
        maxHoursSincePrep: z.coerce.number().int().min(1).max(24).nullable().optional(),
        requirementsNote: z.string().max(400).optional(),
      })
      .parse(body);
    return ok(await rescue.updateNgoProfile(ctx, b));
  }
  if (session.role === "donor")
    return ok(
      await rescue.updateDonorProfile(
        ctx,
        z
          .object({
            ...common,
            name: z.string().min(2).max(120).optional(),
            fssaiLicense: z.string().max(40).optional(),
            subtype: z.string().max(40).optional(),
          })
          .parse(body),
      ),
    );
  return ok(
    await rescue.updateVolunteerProfile(
      ctx,
      z
        .object({
          ...common,
          name: z.string().min(2).max(80).optional(),
          available: z.boolean().optional(),
          vehicle: z.enum(["bike", "scooter", "car", "van"]).optional(),
          capacityMeals: z.coerce.number().int().min(1).max(500).optional(),
          idType: z.enum(["aadhaar", "driving_licence", "voter_id", "passport"]).optional(),
          idLast4: z
            .string()
            .regex(/^\d{4}$/)
            .optional(),
        })
        .parse(body),
    ),
  );
}

export const ROUTES = [
  ...extraRoutes,
  ...recurringRoutes,
  {
    m: "GET",
    p: "/demo/map",
    roles: PUBLIC,
    h: async ({ req }) => {
      if (!demoEnabled()) throw notFound("Demo");
      limitClient(ip(req), "map", 60, 60000, 600);
      await demo.ensureDemo("demo"); // the public map always shows the shared world
      const data = await q.mapData({ mode: "demo", role: "admin" });
      const coarse = (x) => (Number.isFinite(x) ? Number(x.toFixed(2)) : null);
      const point = (p, label) => ({ label, lat: coarse(p.lat), lng: coarse(p.lng) });
      const markers = data.markers
        .filter((x) => x.type !== "volunteer")
        .map((x, i) => ({
          ...x,
          id: x.type + "-" + (i + 1),
          name: (x.type === "ngo" ? "Shelter " : "Donation ") + (i + 1),
          area: "Delhi NCR",
          lat: coarse(x.lat),
          lng: coarse(x.lng),
        }));
      const routes = data.routes.map((x) => ({
        ...x,
        volunteer: null,
        from: point(x.from, "Pickup"),
        to: point(x.to, "Shelter"),
      }));
      return ok({ ...data, markers, routes, precision: "fictional, approximate locations" });
    },
  },
  // ---- auth
  {
    m: "POST",
    p: "/auth/register",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      const input = Register.parse(body);
      const client = ip(req);
      // Without a trusted proxy every client shares one address key, so also key by email.
      rateLimit(`reg:${client}:${input.email.toLowerCase()}`, 6, 600000);
      // Cap attempts per client across all emails, and stop a client that keeps hitting
      // addresses that already have accounts: that pattern is someone mapping who uses AnnSetu.
      limitClient(client, "regclient", 10, 3600000, 200);
      const takenKey = `regtaken:${client && client !== "direct" ? client : "site"}`;
      assertNotLocked(takenKey, client && client !== "direct" ? 5 : 50, 3600000);
      let u;
      try {
        u = await auth.registerAccount(input, "live");
      } catch (e) {
        if (e?.code === "EMAIL_TAKEN") recordFailure(takenKey);
        throw e;
      }
      const sess = await auth.createSession(u.id, "live");
      return withCookie(ok({ ok: true, role: u.role }), sess.token, sess.maxAge, req);
    },
  },
  {
    m: "POST",
    p: "/auth/login",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      const b = z.object({ email: z.string().email(), password: z.string().min(1).max(128) }).parse(body);
      const email = b.email.trim().toLowerCase();
      rateLimit(`login:${ip(req)}:${email}`, 8, 300000);
      assertNotLocked(`loginfail:${email}`, 10, 15 * 60000);
      let u;
      try {
        u = await auth.authenticate(b.email, b.password, "live");
      } catch (e) {
        if (e?.code === "BAD_CREDENTIALS") recordFailure(`loginfail:${email}`);
        throw e;
      }
      clearFailures(`loginfail:${email}`);
      const sess = await auth.createSession(u.id, "live");
      return withCookie(ok({ ok: true, role: u.role }), sess.token, sess.maxAge, req);
    },
  },
  {
    m: "POST",
    p: "/auth/logout",
    roles: PUBLIC,
    h: async ({ req }) => {
      await auth.destroySession(req.cookies.get(COOKIE)?.value);
      return clearCookie(ok({ ok: true }), req);
    },
  },
  {
    m: "GET",
    p: "/auth/me",
    roles: PUBLIC,
    h: async ({ session }) =>
      ok({
        session: session
          ? {
              role: session.role,
              name: session.name,
              email: session.email,
              isDemo: session.isDemo,
              orgId: session.orgId,
              volunteerId: session.volunteerId,
            }
          : null,
      }),
  },
  {
    m: "POST",
    p: "/auth/forgot",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      const b = z.object({ email: z.string().email() }).parse(body);
      rateLimit(`forgot:${ip(req)}:${b.email.toLowerCase()}`, 5, 600000);
      const token = await auth.createPasswordReset(b.email, "live");
      // The link goes by email only. Showing it on screen is a developer convenience that needs
      // DEV_RESET_LINKS=true outside production and a request to localhost, so a public
      // deployment (even one running in local mode for the demo) never hands out reset links.
      const devLink = devResetLinks(req);
      if (token && !devLink) {
        try {
          const send = emailSender();
          if (!send) throw Error("No mail transport configured");
          await send({
            to: b.email.trim().toLowerCase(),
            subject: "Reset your AnnSetu password",
            text:
              "Use this link within 30 minutes to choose a new password. If you did not request it, ignore this email.\n" +
              appUrl() +
              "/reset-password?token=" +
              encodeURIComponent(token),
          });
        } catch {
          logger.error("password_reset.delivery_failed", {});
        }
      }
      return ok({
        ok: true,
        message:
          "If your email is registered, check your inbox for a reset link. If it does not arrive, contact support.",
        devResetLink: devLink && token ? `/reset-password?token=${token}` : undefined,
        delivery: devLink ? "local development mailbox (no email sent)" : "email",
      });
    },
  },
  {
    m: "POST",
    p: "/auth/reset",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      limitClient(ip(req), "reset", 8, 600000, 100);
      const b = z.object({ token: z.string().min(10).max(100), password: z.string().min(10).max(128) }).parse(body);
      rateLimit(`reset:token:${b.token.slice(0, 24)}`, 5, 600000);
      await auth.consumePasswordReset(b.token, b.password);
      return ok({ ok: true });
    },
  },
  {
    m: "POST",
    p: "/contact",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      const b = z
        .object({
          name: z.string().min(2).max(80),
          email: z.string().email().max(120),
          kind: z.string().max(60).optional(),
          message: z.string().min(10).max(2000),
        })
        .parse(body);
      rateLimit(`contact:${ip(req)}:${b.email.toLowerCase()}`, 5, 600000);
      const [row] = await db
        .insert(s.contactMessages)
        .values({ mode: "live", name: b.name, email: b.email, kind: b.kind || null, message: b.message })
        .returning({ id: s.contactMessages.id });
      // The audit log records only that a message arrived, never its content or sender.
      await db.insert(s.auditLogs).values({
        mode: "live",
        actorLabel: "public",
        actorRole: "public",
        action: "contact.received",
        resourceType: "contact",
        resourceId: row.id,
        details: {},
      });
      return ok({ ok: true });
    },
  },
  // ---- demo
  {
    m: "POST",
    p: "/demo/enter",
    roles: PUBLIC,
    h: async ({ req, body, session }) => {
      if (!demoEnabled()) throw new AppError("DEMO_DISABLED", "Demo mode is disabled in this deployment", 403);
      limitClient(ip(req), "demo", 30, 60000, 300);
      const b = z.object({ role: z.enum(["donor", "ngo", "volunteer", "admin"]) }).parse(body);
      const world = session?.isDemo ? session.mode : undefined;
      // A new private world is seeded for each new visitor; cap how often one client can do that.
      if (!world) limitClient(ip(req), "demoworld", 10, 3600000, 600);
      const r = await demo.enterDemo(b.role, { world });
      return withCookie(ok({ ok: true, role: b.role }), r.token, 4 * 3600, req);
    },
  },
  {
    m: "POST",
    p: "/demo/reset",
    roles: PUBLIC,
    h: async ({ req, session }) => {
      if (!demoEnabled()) throw new AppError("DEMO_DISABLED", "Demo mode is disabled in this deployment", 403);
      if (!session?.isDemo) throw forbidden("Demo reset is only available from a demo session");
      rateLimit(`demoreset:${session.userId}`, 6, 60000);
      // Resets only the guided scenario, in the caller's world; their session stays valid.
      return ok({ ok: true, ...(await demo.resetDemo(session.mode)) });
    },
  },
  {
    m: "GET",
    p: "/demo/scenario",
    roles: ["donor", "ngo", "volunteer", "admin"],
    demoOnly: true,
    h: async ({ session }) => ok(await scenarioStatus(session.mode)),
  },
  {
    m: "POST",
    p: "/demo/scenario",
    roles: ["donor", "ngo", "volunteer", "admin"],
    demoOnly: true,
    h: async ({ body, session }) => {
      const b = z.object({ action: z.string().min(2).max(40) }).parse(body);
      rateLimit(`scn:${session.userId}`, 60, 60000);
      return ok({
        ok: true,
        ...(await runScenarioAction(b.action, session.mode)),
        status: await scenarioStatus(session.mode),
      });
    },
  },
  // ---- profile
  {
    m: "GET",
    p: "/profile",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ session }) => {
      const out = { user: { name: session.name, email: session.email, role: session.role, isDemo: session.isDemo } };
      if (session.orgId)
        out.org = (await db.select().from(s.organizations).where(eq(s.organizations.id, session.orgId)))[0];
      if (session.volunteerId)
        out.volunteer = (await db.select().from(s.volunteers).where(eq(s.volunteers.id, session.volunteerId)))[0];
      return ok(out);
    },
  },
  {
    m: "PATCH",
    p: "/profile",
    roles: ["donor", "ngo", "volunteer"],
    h: async (args) => {
      const res = await updateProfile(args);
      const key = args.body?.licenceDocKey || args.body?.verificationDocKey;
      if (key) await markAttached(db, key);
      return res;
    },
  },
  // ---- one-tap proposal links from alerts: no login, the token is the credential
  {
    m: "GET",
    p: "/a/:token",
    roles: PUBLIC,
    h: async ({ req, params }) => {
      limitClient(ip(req), "onetap", 30, 60000, 300);
      rateLimit(`onetap:link:${String(params.token).slice(0, 32)}`, 20, 60000);
      return ok(await onetap.viewLink(params.token));
    },
  },
  {
    m: "POST",
    p: "/a/:token",
    roles: PUBLIC,
    h: async ({ req, params, body, correlationId }) => {
      limitClient(ip(req), "onetap", 30, 60000, 300);
      rateLimit(`onetap:link:${String(params.token).slice(0, 32)}`, 20, 60000);
      const b = z
        .object({ action: z.enum(["accept", "reject"]), reason: z.string().trim().max(300).optional() })
        .refine((v) => v.action === "accept" || (v.reason || "").length >= 3, {
          message: "Tell us why",
          path: ["reason"],
        })
        .parse(body);
      return ok(await onetap.useLink(params.token, b.action, b.reason || "", correlationId));
    },
  },
  // ---- policy defaults used to pre-fill the donation form (no admin-only detail)
  {
    m: "GET",
    p: "/policy/defaults",
    roles: ["donor", "admin"],
    h: async ({ session }) => {
      const p = await getPolicy(session.mode);
      return ok({ maxHoursSincePrep: p.maxHoursSincePrep, minHandoverBufferMinutes: p.minHandoverBufferMinutes });
    },
  },
  // ---- donations
  {
    m: "GET",
    p: "/donations",
    roles: ["donor", "admin"],
    h: async ({ session, query }) => ok({ donations: await q.listDonations(session, { scope: query.scope || "all" }) }),
  },
  {
    m: "POST",
    p: "/donations",
    roles: ["donor"],
    idem: true,
    h: async ({ body, ctx, session }) => {
      rateLimit(`don:${ctx.actor.id}`, 30, 600000);
      const b = CreateDonation.parse(body);
      const { submit, ...input } = b;
      Object.assign(
        input,
        await resolvePickup(ctx, { ...input, branchId: body.branchId ? z.string().uuid().parse(body.branchId) : null }),
      );
      if (input.photoKey) await ownedUpload(session, input.photoKey, "donation_photo"); // someone else's upload is never attachable
      const d = await rescue.createDonation(ctx, input);
      if (input.photoKey) await markAttached(db, input.photoKey);
      if (submit) return ok({ donation: d, ...(await rescue.submitDonation(ctx, d.id)) }, 201);
      return ok({ donation: d }, 201);
    },
  },
  {
    m: "GET",
    p: "/donations/:id",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ session, params }) => ok(await q.donationDetail(session, params.id)),
  },
  {
    m: "GET",
    p: "/donations/:id/preview",
    roles: ["donor", "admin"],
    h: async ({ session, ctx, params }) => {
      await q.donationDetail(session, params.id);
      return ok(await rescue.previewMatching(ctx, params.id));
    },
  },
  {
    m: "POST",
    p: "/donations/:id/actions",
    roles: ["donor", "ngo", "volunteer", "admin"],
    idem: true,
    h: async ({ body, ctx, params, session }) => {
      const b = DONATION_ACTIONS.parse(body);
      if (b.action === "raise_safety") return ok(await rescue.raiseSafetyException(ctx, params.id, b.note));
      if (!["donor", "admin"].includes(session.role)) throw forbidden();
      if (session.role === "donor") await q.donationDetail(session, params.id);
      if (b.action === "submit") return ok(await rescue.submitDonation(ctx, params.id));
      if (b.action === "cancel") return ok(await rescue.cancelDonation(ctx, params.id, b.reason));
      if (b.action === "rematch") return ok(await rescue.runMatching(ctx, params.id, {}));
      // Same rule as creating a donation: only the caller's own photo upload can be attached.
      if (b.patch?.photoKey) await ownedUpload(session, b.patch.photoKey, "donation_photo");
      const donation = await rescue.updateDonationInfo(ctx, params.id, b.patch);
      if (b.patch?.photoKey) await markAttached(db, b.patch.photoKey);
      return ok({ donation });
    },
  },
  // ---- allocations
  {
    m: "GET",
    p: "/allocations",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ session, query }) => {
      const rows = await q.listAllocations(session, {
        scope: query.scope,
        states: query.states ? query.states.split(",").slice(0, 12) : undefined,
        limit: query.limit,
        before: query.before,
      });
      return ok({ allocations: [...rows], nextCursor: rows.nextCursor });
    },
  },
  {
    m: "GET",
    p: "/allocations/:id/code",
    roles: ["donor", "volunteer"],
    h: async ({ ctx, params, query }) =>
      ok(await rescue.getCode(ctx, params.id, query.kind === "delivery" ? "delivery" : "pickup")),
  },
  {
    m: "POST",
    p: "/allocations/:id/actions",
    roles: ["ngo", "volunteer", "admin", "donor"],
    idem: true,
    h: async ({ body, ctx, params, session }) => {
      const b = ALLOC_ACTIONS.parse(body);
      const need = {
        accept: ["ngo"],
        reject: ["ngo"],
        claim: ["volunteer"],
        volunteer_cancel: ["volunteer"],
        pickup: ["volunteer"],
        transit: ["volunteer"],
        arrive: ["volunteer"],
        deliver: ["ngo"],
        delay: ["volunteer"],
        dispute: ["donor", "ngo", "volunteer", "admin"],
        resolve: ["admin"],
      }[b.action];
      if (!need.includes(session.role)) throw forbidden();
      if (["pickup", "deliver"].includes(b.action)) rateLimit(`verify:${session.userId}`, 20, 60000);
      // A handover photo must be the caller's own upload; it is linked to the allocation through
      // the transition record, which is what the evidence party check reads.
      if (b.evidenceKey) {
        await ownedUpload(session, b.evidenceKey, "handover");
        const res = await (b.action === "pickup"
          ? rescue.confirmPickup(ctx, params.id, b)
          : rescue.confirmDelivery(ctx, params.id, b));
        await markAttached(db, b.evidenceKey);
        return ok(res);
      }
      switch (b.action) {
        case "accept":
          return ok(await rescue.recipientDecision(ctx, params.id, "accept"));
        case "reject":
          return ok(await rescue.recipientDecision(ctx, params.id, "reject", b.reason));
        case "claim":
          return ok(await rescue.claimAsVolunteer(ctx, params.id, session.volunteerId));
        case "volunteer_cancel":
          return ok(await rescue.volunteerCancel(ctx, params.id, b.reason));
        case "pickup":
          return ok(await rescue.confirmPickup(ctx, params.id, b));
        case "transit":
          return ok(await rescue.startTransit(ctx, params.id));
        case "arrive":
          return ok(await rescue.arriveAtDestination(ctx, params.id));
        case "deliver":
          return ok(await rescue.confirmDelivery(ctx, params.id, b));
        case "delay":
          return ok(await rescue.reportDelay(ctx, params.id, b));
        case "dispute":
          return ok(await rescue.openDispute(ctx, params.id, b.reason));
        default:
          return ok(await rescue.resolveDispute(ctx, params.id, b));
      }
    },
  },
  {
    m: "GET",
    p: "/volunteer/nearby",
    roles: ["volunteer"],
    h: async ({ session }) => ok({ assignments: await q.nearbyForVolunteer(session) }),
  },
  // ---- map, analytics, notifications
  {
    m: "GET",
    p: "/map",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ session }) => ok(await q.mapData(session)),
  },
  {
    m: "GET",
    p: "/analytics",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ session }) => ok(await getMetrics(session)),
  },
  {
    m: "GET",
    p: "/notifications",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ session }) => ok({ notifications: await q.notificationsFor(session) }),
  },
  // ---- admin
  // ---- contact messages (admin)
  {
    m: "GET",
    p: "/admin/messages",
    roles: ["admin"],
    h: async ({ session, query }) =>
      ok({
        items: await db
          .select()
          .from(s.contactMessages)
          .where(
            and(
              // The demo admin is a real admin session in demo mode; it must never see live messages.
              eq(s.contactMessages.mode, session.mode),
              query.handled === "1" ? isNotNull(s.contactMessages.handledAt) : isNull(s.contactMessages.handledAt),
            ),
          )
          .orderBy(desc(s.contactMessages.createdAt))
          .limit(200),
      }),
  },
  {
    m: "POST",
    p: "/admin/messages/:id/handled",
    roles: ["admin"],
    h: async ({ session, ctx, params }) => {
      const id = z.string().uuid().parse(params.id);
      const [row] = await db
        .update(s.contactMessages)
        .set({ handledAt: new Date() })
        .where(and(eq(s.contactMessages.id, id), eq(s.contactMessages.mode, session.mode)))
        .returning({ id: s.contactMessages.id });
      if (!row) throw notFound("Message");
      await audit(db, ctx, "contact.handled", "contact", id);
      return ok({ ok: true });
    },
  },
  // ---- quick reports without an account
  {
    m: "POST",
    p: "/leads",
    roles: PUBLIC,
    h: async ({ req, body, session }) =>
      ok(await leads.createLead({ mode: session?.mode || "live", ip: ip(req), input: body }), 201),
  },
  {
    m: "GET",
    p: "/admin/leads",
    roles: ["admin"],
    h: async ({ session, query }) =>
      ok(
        await leads.leadsPage(session, {
          status: ["new", "converted", "dismissed"].includes(query.status) ? query.status : "new",
          before: query.before || null,
        }),
      ),
  },
  {
    m: "POST",
    p: "/admin/leads/:id/contact",
    roles: ["admin"],
    h: async ({ ctx, params, body }) =>
      ok(
        await leads.contactLead(
          ctx,
          z.string().uuid().parse(params.id),
          z.enum(["claimed", "no answer", "called", "released", "takeover"]).parse(body.stage),
        ),
      ),
  },
  {
    m: "POST",
    p: "/admin/leads/:id/invite",
    roles: ["admin"],
    h: async ({ ctx, params }) => ok(await leads.inviteLead(ctx, z.string().uuid().parse(params.id))),
  },
  {
    m: "POST",
    p: "/admin/leads/:id/convert",
    roles: ["admin"],
    idem: true,
    h: async ({ ctx, params, body }) =>
      ok(
        await leads.convertLead(
          ctx,
          z.string().uuid().parse(params.id),
          z.object({ orgName: z.string().trim().max(120).optional() }).parse(body || {}),
        ),
      ),
  },
  {
    m: "POST",
    p: "/admin/leads/:id/dismiss",
    roles: ["admin"],
    h: async ({ ctx, params, body }) =>
      ok(
        await leads.dismissLead(
          ctx,
          z.string().uuid().parse(params.id),
          z.object({ reason: z.string().trim().max(300).optional() }).parse(body || {}).reason,
        ),
      ),
  },
  {
    m: "GET",
    p: "/admin/queue",
    roles: ["admin"],
    h: async ({ session, query }) => ok({ items: await q.adminQueue(session, query.kind) }),
  },
  {
    m: "GET",
    p: "/admin/donations",
    roles: ["admin"],
    h: async ({ session, query }) => ok({ donations: await q.listDonations(session, { scope: query.scope || "all" }) }),
  },
  {
    m: "POST",
    p: "/admin/verify",
    roles: ["admin"],
    h: async ({ ctx, body }) => {
      const b = z
        .object({
          type: z.enum(["organization", "volunteer"]),
          id: z.string().uuid(),
          decision: z.enum(["verified", "rejected"]),
          note: z.string().max(300).optional(),
          reviewedDocKey: z.string().max(60).optional(),
        })
        .parse(body);
      return ok(await rescue.verifyEntity(ctx, b.type, b.id, b.decision, b.note, b.reviewedDocKey));
    },
  },
  {
    m: "POST",
    p: "/admin/safety",
    roles: ["admin"],
    h: async ({ ctx, body }) => {
      const b = z
        .object({
          donationId: z.string().uuid(),
          decision: z.enum(["release", "reject"]),
          note: z.string().min(10).max(400),
        })
        .parse(body);
      return ok(await rescue.safetyReview(ctx, b.donationId, b));
    },
  },
  {
    m: "GET",
    p: "/admin/audit",
    roles: ["admin"],
    h: async ({ session, query }) =>
      ok({ logs: await q.listAudit(session, { action: query.action, limit: Number(query.limit) || 100 }) }),
  },
  { m: "GET", p: "/admin/system", roles: ["admin"], h: async ({ session }) => ok(await q.systemHealth(session)) },
  {
    m: "POST",
    p: "/admin/system",
    roles: ["admin"],
    h: async ({ session, ctx, body }) => {
      const b = z
        .object({
          weights: z
            .object({
              demandFit: num.min(0).max(1),
              distance: num.min(0).max(1),
              timeMargin: num.min(0).max(1),
              reliability: num.min(0).max(1),
              capacityFit: num.min(0).max(1),
              need: num.min(0).max(1),
            })
            .partial()
            .optional(),
          acceptanceWindowMinutes: z.coerce.number().int().min(1).max(240).optional(),
          maxRadiusKm: num.min(1).max(100).optional(),
        })
        .parse(body);
      const cur = await getPolicy(session.mode);
      await setSetting(session.mode, "policy", { ...cur, ...b, weights: { ...cur.weights, ...(b.weights || {}) } });
      return ok({ ok: true });
    },
  },
  { m: "POST", p: "/admin/sweep", roles: ["admin"], h: async ({ session }) => ok(await rescue.sweep(session.mode)) },
  // ---- ai (optional, draft-only)
  {
    m: "POST",
    p: "/ai/extract",
    roles: ["donor"],
    h: async ({ body, session }) => {
      rateLimit(`ai:${session.userId}`, 20, 600000);
      const b = z.object({ text: z.string().min(3).max(800) }).parse(body);
      return ok({
        ...(await extractDonation(b.text)),
        note: "Pre-fills the form only. You must review every field; AI output never approves food safety or changes inventory.",
      });
    },
  },
  // ---- uploads & evidence (private)
  {
    m: "POST",
    p: "/uploads",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ req, session, query }) => {
      rateLimit(`up:${session.userId}`, 20, 600000);
      const purpose = PURPOSES.includes(query.purpose) ? query.purpose : "donation_photo";
      // Refuse oversized uploads from the declared length, before reading a byte of the body.
      const declared = Number(req.headers.get("content-length"));
      if (!Number.isFinite(declared) || declared <= 0)
        throw new AppError("LENGTH_REQUIRED", "Upload size is missing", 411);
      if (declared > MAX_UPLOAD_BYTES + 64 * 1024)
        throw new AppError("FILE_TOO_LARGE", "File must be 3 MB or smaller", 413);
      const form = await req.formData();
      const f = form.get("file");
      if (!f || typeof f === "string") throw new AppError("NO_FILE", "Attach an image file", 400);
      const r = await saveUpload(session, Buffer.from(await f.arrayBuffer()), f.type, purpose);
      return ok({ key: r.key, type: r.type });
    },
  },
  {
    m: "GET",
    p: "/evidence/:key",
    roles: ["donor", "ngo", "volunteer", "admin"],
    raw: true,
    h: async ({ session, ctx, params }) => {
      await canViewEvidence(session, ctx, params.key);
      if (!EVIDENCE_KEY.test(params.key)) throw notFound("Evidence");
      // After the party check, hand out a short-lived signed URL; the bytes never pass through here
      // when a bucket is configured.
      return new Response(null, {
        status: 302,
        headers: {
          Location: signedUrl(params.key, { contentType: evidenceType(params.key) }),
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    },
  },
  // Local storage driver only: the signature from signedUrl() is the credential.
  {
    m: "GET",
    p: "/files/:key",
    roles: PUBLIC,
    raw: true,
    h: async ({ params, query }) => {
      if (storageDriver() !== "local" || !verifyLocalSignature(params.key, query.exp, query.sig))
        throw notFound("File");
      const e = await getEvidence(params.key);
      return new Response(e.body, {
        headers: {
          "Content-Type": e.type,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Disposition": "inline",
        },
      });
    },
  },
  // ---- reports
  {
    m: "GET",
    p: "/reports",
    roles: ["donor", "ngo", "admin"],
    raw: true,
    h: async ({ session, query }) => {
      const rows = await reportData(session);
      if (query.format === "pdf") {
        const m = await getMetrics(session);
        const buf = await pdfBuffer((doc) => {
          doc.fontSize(20).fillColor("#123C32").text("AnnSetu — Impact Report");
          doc
            .moveDown()
            .fontSize(10)
            .fillColor("#202824")
            .text(
              `${session.name} · generated ${new Date().toISOString()}${session.isDemo ? " · DEMO DATA (fictional)" : ""}`,
            )
            .moveDown();
          for (const [k, v, b] of [
            ["Meals offered (estimated)", m.mealsOffered, m.basis.mealsOffered],
            ["Meals accepted (verified by recipients)", m.mealsAccepted, m.basis.mealsAccepted],
            ["Meals rejected at handover", m.mealsRejected, ""],
            ["Weight redistributed (kg)", m.kgRedistributed, m.basis.kgRedistributed],
            ["Completed rescues", m.counts.completedRescues, ""],
            ["Average delivery duration (min)", m.avgDeliveryMinutes ?? "n/a", ""],
          ]) {
            doc.fontSize(11).text(`${k}: ${v}`);
            if (b) doc.fontSize(8).fillColor("#666").text(b).fillColor("#202824");
          }
          doc.moveDown().fontSize(12).text("Delivery records");
          rows
            .slice(0, 40)
            .forEach((r) =>
              doc
                .fontSize(8)
                .text(
                  `${r.date.slice(0, 10)} · ${r.food} to ${r.recipient} · ${r.state} · accepted ${r.meals_accepted_verified || 0}/${r.meals_allocated}${r.receipt ? ` · ${r.receipt}` : ""}`,
                ),
            );
        });
        return new Response(buf, {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": 'attachment; filename="annsetu-impact-report.pdf"',
          },
        });
      }
      return new Response(toCsv(rows), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="annsetu-rescue-history.csv"',
        },
      });
    },
  },
  {
    m: "GET",
    p: "/receipts/:id",
    roles: ["donor", "ngo", "admin"],
    raw: true,
    h: async ({ session, params }) =>
      new Response(await receiptPdf(session, params.id), {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `inline; filename="receipt-${params.id.slice(0, 8)}.pdf"`,
        },
      }),
  },
  // ---- realtime
  {
    m: "GET",
    p: "/stream",
    roles: ["donor", "ngo", "volunteer", "admin"],
    raw: true,
    h: async ({ req, session }) => {
      // No database work per client: events come from the process-wide LISTEN connection.
      const enc = new TextEncoder();
      let unsubscribe = () => {},
        keepalive;
      const stream = new ReadableStream({
        async start(controller) {
          const write = (chunk) => {
            try {
              controller.enqueue(enc.encode(chunk));
            } catch {
              /* closed */
            }
          };
          const close = () => {
            clearInterval(keepalive);
            unsubscribe();
            try {
              controller.close();
            } catch {}
          };
          req.signal.addEventListener("abort", close);
          write(`retry: 5000\nevent: ready\ndata: {}\n\n`);
          try {
            unsubscribe = await realtime.subscribe(session, (ev) =>
              write(`event: change\ndata: ${JSON.stringify(ev)}\n\n`),
            );
          } catch (err) {
            logger.warn("realtime.subscribe_failed", { err });
            write(`event: degraded\ndata: {}\n\n`); // the client keeps its 60 s polling
          }
          keepalive = setInterval(() => write(": keepalive\n\n"), 25000);
        },
        cancel() {
          clearInterval(keepalive);
          unsubscribe();
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    },
  },
  // ---- internal (the jobs runner calls these with the shared secret)
  {
    m: "POST",
    p: "/internal/jobs",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      if (!cronAuthorized(req)) throw new AppError("FORBIDDEN", "Forbidden", 403);
      const mode = z.object({ mode: z.enum(["live", "demo"]).default("live") }).parse(body).mode;
      return ok(
        await runJobs(mode, z.enum(["urgent", "alerts", "maintenance", "all"]).default("all").parse(body.lane)),
      );
    },
  },
  {
    m: "POST",
    p: "/internal/sweep",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      if (!cronAuthorized(req)) throw new AppError("FORBIDDEN", "Forbidden", 403);
      const mode = z.object({ mode: z.enum(["live", "demo"]).default("live") }).parse(body).mode;
      return ok(await rescue.sweep(mode));
    },
  },
];

const compiled = ROUTES.map((r) => ({ ...r, re: new RegExp("^" + r.p.replace(/:([a-z]+)/g, "(?<$1>[^/]+)") + "$") }));

// A client-supplied correlation id is accepted only in a safe shape; otherwise one is generated.
const correlationFrom = (req) => {
  const given = req.headers.get("x-correlation-id");
  return given && /^[A-Za-z0-9_.:-]{6,64}$/.test(given) ? given : newCorrelationId();
};

export async function dispatch(method, segments, req) {
  const path = "/" + segments.join("/");
  const started = Date.now();
  const correlationId = correlationFrom(req);
  let route = null;
  let res;
  try {
    route = compiled.find((r) => r.m === method && r.re.test(path));
    if (!route) throw new AppError("NOT_FOUND", "Unknown endpoint", 404);
    const params = route.re.exec(path).groups || {};
    const session = await auth.lookupSession(req.cookies.get(COOKIE)?.value);
    if (route.roles) {
      if (!session) throw new AppError("UNAUTHENTICATED", "Please sign in", 401);
      if (!route.roles.includes(session.role)) throw forbidden();
    }
    if (route.demoOnly && !session?.isDemo) throw forbidden("Available in demo mode only");
    if (method !== "GET") {
      const origin = req.headers.get("origin");
      if (origin && originHost(origin) !== req.headers.get("host"))
        throw new AppError("CSRF", "Cross-origin request blocked", 403);
      // Browsers send Sec-Fetch-Site on every request; anything but our own pages (or a request
      // typed by the user) is refused, even when Origin is missing.
      const site = req.headers.get("sec-fetch-site");
      if (site && !["same-origin", "none"].includes(site))
        throw new AppError("CSRF", "Cross-site request blocked", 403);
      if (session?.userId) rateLimit(`api:${session.userId}`, 240, 60000);
      else limitClient(ip(req), "api", 240, 60000, 2400);
    }
    let body = {};
    if (["POST", "PATCH", "PUT"].includes(method) && !path.startsWith("/uploads")) body = await readJson(req);
    const query = Object.fromEntries(req.nextUrl.searchParams);
    // Reads never change state: expiry and reassignment run only in scripts/jobs.mjs.
    const ctx = session ? sessionCtx(session, correlationId) : null;
    const run = () => route.h({ req, params, query, body, session, ctx, correlationId });
    const key = route.idem ? req.headers.get("idempotency-key") : null;
    if (key && key.length <= 80) {
      const r = await idempotent(ctx, `${path}:${key}`, async () => {
        const res = await run();
        return { status: res.status || 200, body: res.json ? await res.json() : res };
      });
      res = ok(r.replay ? { ...r.body, idempotentReplay: true } : r.body, r.status);
    } else {
      res = await run();
    }
  } catch (e) {
    res = errorResponse(e, { correlationId, method, route: route ? route.p : path, ms: Date.now() - started });
  }
  const status = res?.status ?? 200;
  try {
    res.headers.set("X-Correlation-Id", correlationId);
  } catch {
    /* immutable response */
  }
  // 5xx are logged with their stack in errorResponse. Successful reads are frequent (polling),
  // so they log at debug; set LOG_LEVEL=debug to see them.
  const level = status >= 500 ? null : status >= 400 ? "warn" : method === "GET" ? "debug" : "info";
  if (level)
    logger[level]("request", {
      correlationId,
      method,
      route: route ? route.p : path,
      status,
      ms: Date.now() - started,
    });
  return res;
}

export function errorResponse(e, meta = {}) {
  // Stable validation shape: issues[] of { path: "a.b", message } so forms can show each error under its field.
  if (e instanceof ZodError) {
    const issues = e.issues.map((i) => ({ path: i.path.join(".") || "body", message: i.message }));
    return NextResponse.json(
      { error: { code: "VALIDATION", message: issues.map((i) => `${i.path}: ${i.message}`).join("; "), issues } },
      { status: 400 },
    );
  }
  if (e instanceof AppError || e?.code === "INVALID_TRANSITION") {
    const res = NextResponse.json(
      { error: { code: e.code, message: e.message, ...(e.extra || {}) } },
      { status: e.status || 400 },
    );
    if (e.extra?.retryAfter) res.headers.set("Retry-After", String(e.extra.retryAfter));
    return res;
  }
  if (e?.code === "23514")
    return NextResponse.json(
      { error: { code: "INVARIANT", message: "Operation would violate an inventory or capacity invariant" } },
      { status: 409 },
    );
  // Unexpected: log the stack with the correlation id and give the caller the id to quote.
  logger.error("unhandled error", { ...meta, status: 500, err: e });
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL",
        message: "Something went wrong. Please try again.",
        correlationId: meta.correlationId,
      },
    },
    { status: 500 },
  );
}
