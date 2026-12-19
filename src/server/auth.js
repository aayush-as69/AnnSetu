import crypto from "node:crypto";
import { promisify } from "node:util";
import { and, eq, gt, isNull } from "drizzle-orm";
import { isDemoMode } from "@/lib/modes";
import { db } from "@/db";
import * as s from "@/db/schema";
import { AppError, conflict } from "./errors";
import { normalizePhone } from "./messaging";

const scrypt = promisify(crypto.scrypt);
const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [alg, saltHex, keyHex] = stored.split("$");
  if (alg !== "scrypt") return false;
  const key = await scrypt(pw, Buffer.from(saltHex, "hex"), 64);
  const expected = Buffer.from(keyHex, "hex");
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

export const SELF_REGISTER_ROLES = ["donor", "ngo", "volunteer"]; // admin accounts are never self-registered

export async function registerAccount(input, mode = "live") {
  if (!SELF_REGISTER_ROLES.includes(input.role))
    throw new AppError("FORBIDDEN_ROLE", "This role cannot be self-registered", 403);
  const email = input.email.trim().toLowerCase();
  const exists = await db
    .select({ id: s.users.id })
    .from(s.users)
    .where(and(eq(s.users.mode, mode), eq(s.users.email, email)))
    .limit(1);
  if (exists.length) throw conflict("An account with this email already exists", "EMAIL_TAKEN");
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(s.users)
      .values({ mode, email, name: input.name, passwordHash, role: input.role })
      .returning();
    let orgId = null;
    if (input.role === "donor" || input.role === "ngo") {
      if (input.inviteCode) {
        const [lead] = await tx
          .select()
          .from(s.leads)
          .where(
            and(
              eq(s.leads.mode, mode),
              eq(s.leads.status, "converted"),
              eq(s.leads.inviteHash, sha256(input.inviteCode)),
              gt(s.leads.inviteExpires, new Date()),
            ),
          )
          .for("update");
        if (!lead?.convertedOrgId || input.role !== "donor")
          throw conflict("Request a new donor invitation from the operator", "INVITE_INVALID");
        // The mobile entered at registration is the donor's current number and wins over the one
        // on the quick report; with the field left blank, the number the operator called stays.
        let phone;
        if (input.phone?.trim()) {
          phone = normalizePhone(input.phone);
          if (!phone) throw new AppError("PHONE_INVALID", "Enter a mobile number we can call", 400);
        }
        const [claimed] = await tx
          .update(s.organizations)
          .set({
            ownerUserId: user.id,
            email,
            contactName: input.name,
            name: input.orgName,
            subtype: input.orgSubtype || "individual",
            fssaiLicense: input.fssaiLicense || null,
            ...(phone ? { phone } : {}),
          })
          .where(
            and(
              eq(s.organizations.id, lead.convertedOrgId),
              eq(s.organizations.mode, mode),
              eq(s.organizations.kind, "donor"),
              isNull(s.organizations.ownerUserId),
            ),
          )
          .returning();
        if (!claimed) throw conflict("Donor already registered", "CLAIMED");
        orgId = claimed.id;
        await tx
          .update(s.leads)
          .set({ inviteHash: null, inviteExpires: null, contactStage: "registered" })
          .where(eq(s.leads.id, lead.id));
      } else {
        const [org] = await tx
          .insert(s.organizations)
          .values({
            mode,
            kind: input.role === "donor" ? "donor" : "ngo",
            subtype: input.orgSubtype || (input.role === "donor" ? "restaurant" : "ngo"),
            name: input.orgName,
            contactName: input.name,
            email,
            phone: input.phone,
            area: input.area,
            city: input.city || "Greater Noida",
            address: input.address,
            lat: input.lat ?? null,
            lng: input.lng ?? null,
            ownerUserId: user.id,
            fssaiLicense: input.fssaiLicense || null,
            capacityMealsPerDay: 0,
            capacityRemaining: 0,
            demandMeals: 0,
          })
          .returning();
        orgId = org.id;
      }
      await tx.update(s.users).set({ orgId }).where(eq(s.users.id, user.id));
    } else {
      await tx.insert(s.volunteers).values({
        mode,
        userId: user.id,
        name: input.name,
        phone: input.phone,
        area: input.area,
        lat: input.lat ?? null,
        lng: input.lng ?? null,
        vehicle: input.vehicle || "bike",
        capacityMeals: input.vehicle === "car" ? 80 : input.vehicle === "van" ? 150 : 30,
      });
    }
    await tx.insert(s.auditLogs).values({
      mode,
      actorId: user.id,
      actorRole: input.role,
      actorLabel: input.name,
      action: "account.registered",
      resourceType: "user",
      resourceId: user.id,
      details: { role: input.role },
    });
    return { ...user, orgId };
  });
}

export async function authenticate(emailRaw, password, mode = "live") {
  const email = emailRaw.trim().toLowerCase();
  const [user] = await db
    .select()
    .from(s.users)
    .where(and(eq(s.users.mode, mode), eq(s.users.email, email)))
    .limit(1);
  // Always run a hash comparison to keep timing similar for unknown accounts.
  const ok = await verifyPassword(password, user?.passwordHash || "scrypt$00$00");
  if (!user || !ok) throw new AppError("BAD_CREDENTIALS", "Email or password is incorrect", 401);
  return user;
}

const SESSION_TTL_MS = 12 * 3600 * 1000;

export async function createSession(userId, mode) {
  const token = crypto.randomBytes(32).toString("base64url");
  await db
    .insert(s.sessions)
    .values({ id: sha256(token), userId, mode, expiresAt: new Date(Date.now() + SESSION_TTL_MS) });
  return { token, maxAge: SESSION_TTL_MS / 1000 };
}

export async function lookupSession(token) {
  if (!token) return null;
  const rows = await db
    .select({ session: s.sessions, user: s.users })
    .from(s.sessions)
    .innerJoin(s.users, eq(s.users.id, s.sessions.userId))
    .where(and(eq(s.sessions.id, sha256(token)), gt(s.sessions.expiresAt, new Date())))
    .limit(1);
  if (!rows.length) return null;
  const { session, user } = rows[0];
  if (user.mode !== session.mode) return null; // defence in depth: a session can never cross modes
  let volunteerId = null;
  if (user.role === "volunteer") {
    const [v] = await db
      .select({ id: s.volunteers.id })
      .from(s.volunteers)
      .where(eq(s.volunteers.userId, user.id))
      .limit(1);
    volunteerId = v?.id ?? null;
  }
  return {
    userId: user.id,
    mode: user.mode,
    role: user.role,
    orgId: user.orgId,
    volunteerId,
    name: user.name,
    email: user.email,
    isDemo: isDemoMode(user.mode),
  };
}

export async function destroySession(token) {
  if (token) await db.delete(s.sessions).where(eq(s.sessions.id, sha256(token)));
}

export async function createPasswordReset(emailRaw, mode = "live") {
  const email = emailRaw.trim().toLowerCase();
  const [user] = await db
    .select()
    .from(s.users)
    .where(and(eq(s.users.mode, mode), eq(s.users.email, email)))
    .limit(1);
  if (!user || !user.passwordHash) return null; // never reveal whether the account exists
  const token = crypto.randomBytes(24).toString("base64url");
  // Only the newest link works: earlier unused links for the account stop working when a new
  // one is issued.
  await db.transaction(async (tx) => {
    await tx
      .update(s.passwordResets)
      .set({ usedAt: new Date() })
      .where(and(eq(s.passwordResets.userId, user.id), isNull(s.passwordResets.usedAt)));
    await tx
      .insert(s.passwordResets)
      .values({ userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 30 * 60000) });
  });
  return token;
}

export async function consumePasswordReset(token, newPassword) {
  const [row] = await db
    .select()
    .from(s.passwordResets)
    .where(eq(s.passwordResets.tokenHash, sha256(token)))
    .limit(1);
  if (!row || row.usedAt || row.expiresAt < new Date())
    throw new AppError("RESET_INVALID", "This reset link is invalid or has expired", 400);
  const updated = await db
    .update(s.passwordResets)
    .set({ usedAt: new Date() })
    .where(and(eq(s.passwordResets.id, row.id), isNull(s.passwordResets.usedAt)))
    .returning();
  if (!updated.length) throw new AppError("RESET_INVALID", "This reset link has already been used", 400);
  // Any other outstanding link for the account dies with this reset.
  await db
    .update(s.passwordResets)
    .set({ usedAt: new Date() })
    .where(and(eq(s.passwordResets.userId, row.userId), isNull(s.passwordResets.usedAt)));
  await db
    .update(s.users)
    .set({ passwordHash: await hashPassword(newPassword) })
    .where(eq(s.users.id, row.userId));
  await db.delete(s.sessions).where(eq(s.sessions.userId, row.userId));
}
