// Registration, sign-in, password reset and the signed-in user's profile.
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { rateLimit, limitClient, assertNotLocked, recordFailure, clearFailures } from "../ratelimit";
import * as auth from "../auth";
import { logger } from "../log";
import * as rescue from "../rescue";
import { appUrl, emailSender, normalizePhone } from "../messaging";
import { ownedUpload, markAttached } from "../evidence";
import { EVIDENCE_KEY } from "../evidence";
import { DARPAN_ID } from "../verification";
import { COOKIE, num, ip, LOCAL_HOSTS, ok, secureCookie, withCookie, PUBLIC } from "./shared";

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

const clearCookie = (res, req) => {
  res.cookies.set(COOKIE, "", { httpOnly: true, sameSite: "lax", secure: secureCookie(req), path: "/", maxAge: 0 });
  return res;
};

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

export const authRoutes = [
  // ---- auth
  {
    m: "POST",
    p: "/auth/register",
    roles: PUBLIC,
    h: async ({ req, body }) => {
      const input = Register.parse(body);
      const client = ip(req);
      // Without a trusted proxy every client shares one address key, so also key by email.
      await rateLimit(`reg:${client}:${input.email.toLowerCase()}`, 6, 600000);
      // Cap attempts per client across all emails, and stop a client that keeps hitting
      // addresses that already have accounts: that pattern is someone mapping who uses AnnSetu.
      await limitClient(client, "regclient", 10, 3600000, 200);
      const takenKey = `regtaken:${client && client !== "direct" ? client : "site"}`;
      await assertNotLocked(takenKey, client && client !== "direct" ? 5 : 50, 3600000);
      let u;
      try {
        u = await auth.registerAccount(input, "live");
      } catch (e) {
        if (e?.code === "EMAIL_TAKEN") await recordFailure(takenKey, client && client !== "direct" ? 5 : 50, 3600000);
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
      await rateLimit(`login:${ip(req)}:${email}`, 8, 300000);
      await assertNotLocked(`loginfail:${email}`, 10, 15 * 60000);
      let u;
      try {
        u = await auth.authenticate(b.email, b.password, "live");
      } catch (e) {
        if (e?.code === "BAD_CREDENTIALS") await recordFailure(`loginfail:${email}`);
        throw e;
      }
      await clearFailures(`loginfail:${email}`);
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
      await rateLimit(`forgot:${ip(req)}:${b.email.toLowerCase()}`, 5, 600000);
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
      await limitClient(ip(req), "reset", 8, 600000, 100);
      const b = z.object({ token: z.string().min(10).max(100), password: z.string().min(10).max(128) }).parse(body);
      await rateLimit(`reset:token:${b.token.slice(0, 24)}`, 5, 600000);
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
      await rateLimit(`contact:${ip(req)}:${b.email.toLowerCase()}`, 5, 600000);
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
];

export const profileRoutes = [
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
];
