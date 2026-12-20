// Quick reports without an account, and the admin queue that turns them into real donations.
import crypto from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import * as s from "@/db/schema";
import { AppError, notFound, conflict } from "./errors";
import { audit, notify, systemCtx } from "./core";
import { normalizePhone } from "./messaging";
import { limitClient, rateLimit } from "./ratelimit";
import * as rescue from "./rescue";

const num = z.coerce.number();
export const LeadInput = z
  .object({
    phone: z
      .string()
      .trim()
      .min(6)
      .max(20)
      .refine((v) => !!normalizePhone(v), "Enter a mobile number we can call"),
    name: z.string().trim().max(80).optional(),
    lat: num.min(-90).max(90),
    lng: num.min(-180).max(180),
    area: z.string().trim().max(120).optional(),
    address: z.string().trim().max(200).optional(),
    meals: z.coerce.number().int().min(5, "At least 5 meals").max(5000),
    readyBy: z.coerce.date(),
    note: z.string().trim().max(500).optional(),
    website: z.string().optional(), // honeypot: people never see or fill it
  })
  .refine((v) => v.readyBy.getTime() > Date.now() - 30 * 60000 && v.readyBy.getTime() < Date.now() + 2 * 86400000, {
    message: "Pick a time in the next two days",
    path: ["readyBy"],
  });

// Public. Rate limited by client IP and by phone so one number cannot flood the queue.
export async function createLead({ mode, ip, input }) {
  const v = LeadInput.parse(input);
  const phone = normalizePhone(v.phone);
  if (v.website) {
    // Looks accepted to a bot, stores nothing.
    return { ok: true, id: null };
  }
  await limitClient(ip, "lead:ip", 5, 3600000, 100);
  await rateLimit(`lead:phone:${phone}`, 3, 3600000);
  const [row] = await db
    .insert(s.leads)
    .values({
      mode,
      phone,
      name: v.name || null,
      lat: v.lat,
      lng: v.lng,
      area: v.area || null,
      address: v.address || null,
      meals: v.meals,
      readyBy: v.readyBy,
      note: v.note || null,
    })
    .returning({ id: s.leads.id });
  await db.transaction((tx) =>
    notify(tx, systemCtx(mode, "Quick report"), {
      role: "admin",
      message: `New quick report: about ${v.meals} meals${v.area ? ` near ${v.area}` : ""}, ready by ${v.readyBy.toISOString()}`,
    }),
  );
  return { ok: true, id: row.id };
}

// The queue is read a page at a time, newest first. `before` is the cursor returned with the
// previous page (created time and id of its last row), so every report stays reachable however
// long the queue gets, and rows that share a timestamp are neither skipped nor repeated.
export const LEADS_PAGE = 100;
const encodeCursor = (row) => Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString("base64url");
function decodeCursor(cursor) {
  if (!cursor) return null;
  const [at, id] = Buffer.from(String(cursor), "base64url").toString().split("|");
  const date = new Date(at);
  if (Number.isNaN(+date) || !/^[0-9a-f-]{36}$/i.test(id || "")) throw new AppError("BAD_CURSOR", "Invalid page", 400);
  return { date, id };
}

export async function leadsPage(session, { status = "new", before = null, limit = LEADS_PAGE } = {}) {
  const size = Math.min(Math.max(1, Number(limit) || LEADS_PAGE), 200);
  const c = decodeCursor(before);
  const rows = await db
    .select()
    .from(s.leads)
    .where(
      and(
        eq(s.leads.mode, session.mode),
        eq(s.leads.status, status),
        c
          ? sql`(${s.leads.createdAt}, ${s.leads.id}) < (${c.date.toISOString()}::timestamptz, ${c.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(s.leads.createdAt), desc(s.leads.id))
    .limit(size + 1);
  const more = rows.length > size;
  const page = more ? rows.slice(0, size) : rows;
  return {
    items: page.map(({ inviteHash, ...row }) => ({
      ...row,
      invited: !!inviteHash,
      mine: !!row.operatorId && row.operatorId === session.userId,
    })),
    next: more ? encodeCursor(page.at(-1)) : null,
  };
}

export async function listLeads(session, opts = {}) {
  return (await leadsPage(session, opts)).items;
}

async function openLead(tx, mode, id) {
  const [lead] = await tx
    .select()
    .from(s.leads)
    .where(and(eq(s.leads.id, id), eq(s.leads.mode, mode)))
    .for("update");
  if (!lead) throw notFound("Report");
  if (lead.status !== "new") throw conflict(`This report was already ${lead.status}`, "LEAD_DECIDED");
  return lead;
}

// Creates a pending donor organisation (it still needs verification before it can submit food)
// The caller claims the draft and completes safety details before submission.
export async function convertLead(ctx, id, { orgName } = {}) {
  return db.transaction(async (tx) => {
    const lead = await openLead(tx, ctx.mode, id);
    checkOwner(ctx, lead);
    const [org] = await tx
      .insert(s.organizations)
      .values({
        mode: ctx.mode,
        kind: "donor",
        subtype: "individual",
        name: (orgName || lead.name || `Quick report (…${lead.phone.slice(-4)})`).slice(0, 120),
        contactName: lead.name,
        phone: lead.phone,
        area: lead.area,
        address: lead.address,
        lat: lead.lat,
        lng: lead.lng,
        verification: "pending",
      })
      .returning();
    const readyBy = new Date(lead.readyBy);
    const d = await rescue.createDonation(
      ctx,
      {
        orgId: org.id,
        title: "Reported surplus (quick report)",
        itemsDescription: lead.note || undefined,
        mealsTotal: lead.meals,
        pickupFrom: readyBy.toISOString(),
        pickupLat: lead.lat,
        pickupLng: lead.lng,
        pickupArea: lead.area || undefined,
        pickupAddress: lead.address || undefined,
        pickupPrecise: true,
      },
      tx,
    );
    const [upd] = await tx
      .update(s.leads)
      .set({
        status: "converted",
        convertedOrgId: org.id,
        convertedDonationId: d.id,
        decidedBy: ctx.actor.label,
        decidedAt: new Date(),
      })
      .where(and(eq(s.leads.id, id), eq(s.leads.status, "new")))
      .returning();
    if (!upd) throw new AppError("LEAD_DECIDED", "Another administrator handled this report first", 409);
    await audit(tx, ctx, "lead.converted", "lead", id, { orgId: org.id, donationId: d.id });
    return { ok: true, orgId: org.id, donationId: d.id };
  });
}

export async function dismissLead(ctx, id, reason = "") {
  const out = await db.transaction(async (tx) => {
    checkOwner(ctx, await openLead(tx, ctx.mode, id));
    await tx
      .update(s.leads)
      .set({ status: "dismissed", decidedBy: ctx.actor.label, decidedAt: new Date() })
      .where(eq(s.leads.id, id));
    await audit(tx, ctx, "lead.dismissed", "lead", id, { reason });
    return { ok: true };
  });
  return out;
}

function checkOwner(ctx, l) {
  if (l.operatorId && l.operatorId !== ctx.actor.id)
    throw conflict("Another operator owns this report. Ask them to release it.", "CLAIMED");
}
export async function contactLead(ctx, id, stage) {
  return db.transaction(async (tx) => {
    const l = await openLead(tx, ctx.mode, id);
    if (stage !== "takeover" || !l.contactAt || Date.now() - l.contactAt.getTime() < 15 * 60000) checkOwner(ctx, l);
    const release = stage === "released";
    await tx
      .update(s.leads)
      .set({
        operatorId: release ? null : ctx.actor.id,
        operatorName: release ? null : ctx.actor.label,
        contactStage: stage,
        contactAt: new Date(),
      })
      .where(eq(s.leads.id, id));
    await audit(tx, ctx, "lead." + stage, "lead", id, { previous: l.operatorId });
    return { ok: true };
  });
}
export async function inviteLead(ctx, id) {
  return db.transaction(async (tx) => {
    const [l] = await tx
      .select()
      .from(s.leads)
      .where(and(eq(s.leads.id, id), eq(s.leads.mode, ctx.mode)))
      .for("update");
    if (!l?.convertedOrgId) throw notFound("Converted report");
    const [org] = await tx.select().from(s.organizations).where(eq(s.organizations.id, l.convertedOrgId)).for("update");
    if (org?.ownerUserId) throw conflict("This donor already has an account", "CLAIMED");
    const code = crypto.randomBytes(24).toString("base64url");
    await tx
      .update(s.leads)
      .set({
        inviteHash: crypto.createHash("sha256").update(code).digest("hex"),
        inviteExpires: new Date(Date.now() + 30 * 60000),
      })
      .where(eq(s.leads.id, id));
    await audit(tx, ctx, "lead.invited", "lead", id, {});
    return { code };
  });
}
