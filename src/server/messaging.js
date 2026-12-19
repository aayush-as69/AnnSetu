// Outbound alerts with content: WhatsApp (Cloud API over fetch) -> email (SMTP via nodemailer)
// -> in-app. The in-app notification is always written inside the rescue transaction by
// core.notify; this module only queues an outbox row there and delivers it later from the
// jobs runner, so a slow or failing provider never blocks or rolls back a rescue.
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { logger } from "./log";
import { decisionLink } from "./onetap";
import { isDemoMode } from "@/lib/modes";

export const MAX_ATTEMPTS = 5; // per channel, then fall back to the next channel
const KINDS = new Set(["alert.proposal", "alert.assignment"]);

export const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
export const whatsappConfigured = (kind) =>
  !!(process.env.WHATSAPP_TOKEN && /^\d+$/.test(process.env.WHATSAPP_PHONE_NUMBER_ID || "") && templateFor(kind));
const templateFor = (kind) =>
  kind === "alert.proposal" ? process.env.WHATSAPP_TEMPLATE_PROPOSAL : process.env.WHATSAPP_TEMPLATE_ASSIGNMENT;
export const emailConfigured = () => !!(process.env.SMTP_HOST && process.env.MAIL_FROM);

// WhatsApp wants digits with the country code. Ten-digit Indian mobiles get +91.
export function normalizePhone(raw) {
  if (!raw) return null;
  let d = String(raw).replace(/[^\d]/g, "").replace(/^00/, "");
  if (/^0?[6-9]\d{9}$/.test(d)) d = "91" + d.slice(-10);
  return /^[1-9]\d{9,14}$/.test(d) ? d : null;
}

// Queue inside the caller's transaction. Demo data has no real recipients, so it never queues.
export async function queueAlert(tx, ctx, { kind, allocationId }) {
  if (isDemoMode(ctx.mode)) return;
  await tx.insert(s.outbox).values({ mode: ctx.mode, kind: `alert.${kind}`, payload: { allocationId } });
}

const ist = (d) =>
  new Date(d).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

// Builds the recipient and the message. Returns null when the alert no longer applies
// (the proposal was answered or expired, the volunteer was replaced).
export async function buildAlert(job, { link } = {}) {
  const [row] = await db
    .select({ a: s.allocations, d: s.donations, donor: s.organizations })
    .from(s.allocations)
    .innerJoin(s.donations, eq(s.donations.id, s.allocations.donationId))
    .innerJoin(s.organizations, eq(s.organizations.id, s.donations.donorOrgId))
    .where(eq(s.allocations.id, job.payload.allocationId));
  if (!row) return null;
  const { a, d, donor } = row;
  if (job.kind === "alert.proposal") {
    if (a.state !== "RESERVED" || a.recipientAcceptedAt || !a.reservedUntil || +a.reservedUntil <= Date.now())
      return null;
    const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, a.recipientOrgId));
    const [owner] = org?.ownerUserId
      ? await db.select({ email: s.users.email }).from(s.users).where(eq(s.users.id, org.ownerUserId))
      : [];
    const acceptLink = link || (await decisionLink(job.mode, a, appUrl()));
    const vars = [
      org.name,
      String(a.meals),
      d.title,
      d.pickupArea || donor.area || "",
      ist(a.reservedUntil),
      acceptLink,
    ];
    return {
      expiresAt: +a.reservedUntil,
      to: { phone: org.whatsappOptIn ? normalizePhone(org.phone) : null, email: org.email || owner?.email || null },
      vars,
      subject: `${a.meals} meals offered to ${org.name}: answer by ${vars[4]}`,
      text: `Hello ${org.name},\n\n${donor.name} has ${a.meals} meals for you: ${d.title}.\nPickup area: ${vars[3]}.\nPlease accept or decline by ${vars[4]} (IST), or the food is offered to someone else.\n\nAnswer here: ${acceptLink}\n\nAnnSetu`,
    };
  }
  if (job.kind === "alert.assignment") {
    if (a.state !== "VOLUNTEER_ASSIGNED" || !a.volunteerId) return null;
    const [v] = await db.select().from(s.volunteers).where(eq(s.volunteers.id, a.volunteerId));
    const [u] = v?.userId
      ? await db.select({ email: s.users.email }).from(s.users).where(eq(s.users.id, v.userId))
      : [];
    const missionLink = `${appUrl()}/volunteer/mission`;
    const vars = [v.name, String(a.meals), d.title, d.pickupArea || donor.area || "", ist(d.useByAt), missionLink];
    return {
      to: { phone: v.whatsappOptIn ? normalizePhone(v.phone) : null, email: u?.email || null },
      vars,
      subject: `Pickup assigned: ${a.meals} meals from ${vars[3]}`,
      text: `Hello ${v.name},\n\nYou are assigned to collect ${a.meals} meals (${d.title}) from ${vars[3]}. The food must be delivered before ${vars[4]} (IST).\n\nOpen your pickup: ${missionLink}\n\nAnnSetu`,
    };
  }
  return null;
}

// ---- transports (tests replace them with fakes)
async function whatsappSend({ to, template, vars }) {
  const version = process.env.WHATSAPP_API_VERSION || "v21.0";
  const res = await fetch(`https://graph.facebook.com/${version}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: template,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en" },
        components: [
          { type: "body", parameters: vars.map((text) => ({ type: "text", text: String(text).slice(0, 900) })) },
        ],
      },
    }),
  });
  if (!res.ok) {
    let code = "";
    try {
      code = (await res.json())?.error?.code ?? "";
    } catch {}
    throw Error(`WhatsApp rejected the message (HTTP ${res.status}${code ? `, code ${code}` : ""})`);
  }
}

let mailer;
async function emailSend({ to, subject, text, attachments }) {
  if (!mailer) {
    const nodemailer = (await import("nodemailer")).default;
    const port = Number(process.env.SMTP_PORT || 587);
    mailer = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 15000,
      port,
      secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  await mailer.sendMail({ from: process.env.MAIL_FROM, to, subject, text, attachments });
}

const defaultTransports = { whatsapp: whatsappSend, email: emailSend };
let transports = defaultTransports;
export function setTransports(t) {
  transports = t ? { ...defaultTransports, ...t } : defaultTransports;
}

// For jobs outside the alert outbox (monthly statements). Null when SMTP is not configured.
export const emailSender = () => (emailConfigured() ? (m) => transports.email(m) : null);

// The channels this job can still use, best first.
export function channelsFor(job, msg) {
  const tried = new Set(job.payload.tried || []);
  const out = [];
  if (!tried.has("whatsapp") && msg.to.phone && whatsappConfigured(job.kind)) out.push("whatsapp");
  if (!tried.has("email") && msg.to.email && emailConfigured()) out.push("email");
  return out;
}

// Delivers one claimed outbox job. Never throws.
export async function deliverAlert(job, opts = {}) {
  const done = (set) => db.update(s.outbox).set(set).where(eq(s.outbox.id, job.id));
  let msg;
  try {
    msg = await buildAlert(job, opts);
  } catch (err) {
    logger.error("alert.build_failed", { jobId: job.id, err });
    return done({ error: "Could not build the message", due: new Date(Date.now() + 60000 * 2 ** job.attempts) });
  }
  if (!msg) return done({ status: "skipped", channel: null, error: "No longer applies", sent: new Date() });
  const [channel, next] = channelsFor(job, msg);
  if (!channel) {
    logger.info("alert.skipped", {
      jobId: job.id,
      kind: job.kind,
      reason: "no channel configured or opted in; in-app only",
    });
    return done({ status: "skipped", channel: "in_app", error: null, sent: new Date() });
  }
  try {
    if (channel === "whatsapp")
      await transports.whatsapp({ to: msg.to.phone, template: templateFor(job.kind), vars: msg.vars });
    else await transports.email({ to: msg.to.email, subject: msg.subject, text: msg.text });
    logger.info("alert.sent", { jobId: job.id, kind: job.kind, channel });
    return done({ status: "sent", channel, error: null, sent: new Date() });
  } catch (err) {
    const message = String(err?.message || err).slice(0, 300);
    logger.warn("alert.failed", { jobId: job.id, kind: job.kind, channel, attempt: job.attempts, error: message });
    const due = new Date(Date.now() + Math.min(120000, 15000 * 2 ** (job.attempts - 1)));
    if (job.attempts < MAX_ATTEMPTS && !(next && msg.expiresAt && +due + 120000 >= msg.expiresAt))
      return done({ channel, error: message, due });
    // This channel is exhausted: fall back to the next one now, or dead-letter the job.
    if (next)
      return done({
        channel,
        error: message,
        attempts: 0,
        due: new Date(),
        payload: { ...job.payload, tried: [...(job.payload.tried || []), channel] },
      });
    return done({ status: "dead", channel, error: message });
  }
}

// Claims due alert jobs for one mode (SKIP LOCKED, so several runners never double-send).
export async function flushAlerts({ mode = "live", limit = 30, link } = {}) {
  let processed = 0;
  for (; processed < limit; processed++) {
    const [job] = await db
      .update(s.outbox)
      .set({ attempts: sql`attempts + 1`, due: sql`now() + interval '5 minutes'` })
      .where(
        sql`id = (select id from integration_outbox where mode = ${mode} and status = 'pending' and kind like 'alert.%' and due <= now() order by due for update skip locked limit 1)`,
      )
      .returning();
    if (!job) break;
    if (!KINDS.has(job.kind)) {
      await db.update(s.outbox).set({ status: "dead", error: "Unknown alert kind" }).where(eq(s.outbox.id, job.id));
      continue;
    }
    await deliverAlert(job, { link: link?.(job) });
  }
  return processed;
}

export async function outboxBacklog(mode = "live") {
  const rows = await db
    .select({ status: s.outbox.status, n: sql`count(*)::int` })
    .from(s.outbox)
    .where(and(eq(s.outbox.mode, mode)))
    .groupBy(s.outbox.status);
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}
