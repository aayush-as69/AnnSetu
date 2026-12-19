// Monthly CSR statement per donor organisation: verified meals per kitchen, who received them
// and when, in plain language. Counts follow the same rule as analytics ("mealsAccepted"):
// only meals the recipient confirmed with a one-time code at handover.
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { notFound } from "./errors";
import { pdfBuffer } from "./pdf";
import { TOKENS } from "@/lib/tokens";
import { logger } from "./log";

export const BASIS =
  "Only meals the receiving organisation confirmed with a one-time code at handover are counted. Rejected meals, failed or unverified handovers and food still on its way are left out. Meal counts are portions estimated by your kitchen.";

const monthRange = (month) => {
  const [y, m] = month.split("-").map(Number);
  // IST calendar month as UTC instants.
  const start = new Date(Date.UTC(y, m - 1, 1) - 5.5 * 3600e3);
  const end = new Date(Date.UTC(y, m, 1) - 5.5 * 3600e3);
  return { start, end };
};
const monthLabel = (month) =>
  new Date(`${month}-15T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const istDate = (d) =>
  new Date(d).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

// Last closed IST month, e.g. on 1 Jan 2027 IST -> "2026-12".
export function previousMonth(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 3600e3);
  const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}

export async function statementData(mode, orgId, month) {
  const [org] = await db
    .select()
    .from(s.organizations)
    .where(and(eq(s.organizations.id, orgId), eq(s.organizations.mode, mode)));
  if (!org || org.kind !== "donor") throw notFound("Organisation");
  const { start, end } = monthRange(month);
  const rows = (
    await db.execute(sql`
    select a.completed_at as at, a.accepted_meals as meals, coalesce(b.name, 'Main kitchen') as kitchen, r.name as recipient, d.title as food
    from allocations a
    join donations d on d.id = a.donation_id and d.mode = a.mode
    join organizations r on r.id = a.recipient_org_id
    left join branches b on b.id = d.branch_id
    where a.mode = ${mode} and d.donor_org_id = ${orgId} and a.state = 'COMPLETED' and a.accepted_meals > 0
      and a.completed_at >= ${start.toISOString()} and a.completed_at < ${end.toISOString()}
    order by a.completed_at`)
  ).rows;
  const sum = (list) => list.reduce((n, r) => n + Number(r.meals), 0);
  const group = (key) =>
    [...rows.reduce((m, r) => m.set(r[key], [...(m.get(r[key]) || []), r]), new Map())].map(([name, list]) => ({
      name,
      meals: sum(list),
      deliveries: list.length,
    }));
  return {
    org: { name: org.name, area: org.area, city: org.city },
    month,
    monthLabel: monthLabel(month),
    totalMeals: sum(rows),
    deliveries: rows.length,
    kitchens: group("kitchen"),
    recipients: group("recipient"),
    handovers: rows.map((r) => ({
      at: r.at,
      kitchen: r.kitchen,
      recipient: r.recipient,
      food: r.food,
      meals: Number(r.meals),
    })),
    demo: mode !== "live",
  };
}

export function statementPdf(data, { compress = true } = {}) {
  return pdfBuffer(
    (doc) => {
      const ink = TOKENS.charcoal,
        brand = TOKENS.forest,
        muted = TOKENS["charcoal-70"];
      doc.fillColor(brand).fontSize(22).text("AnnSetu monthly statement");
      doc.moveDown(0.3).fillColor(ink).fontSize(14).text(`${data.org.name} · ${data.monthLabel}`);
      if (data.org.area || data.org.city)
        doc.fillColor(muted).fontSize(10).text([data.org.area, data.org.city].filter(Boolean).join(", "));
      if (data.demo)
        doc
          .moveDown(0.3)
          .fillColor(TOKENS["terracotta-700"])
          .fontSize(10)
          .text("DEMO DATA: fictional organisations, not a real statement.");
      doc
        .moveDown()
        .fillColor(ink)
        .fontSize(12)
        .text(
          data.deliveries
            ? `In ${data.monthLabel}, your kitchens gave ${data.totalMeals} meals that reached ${data.recipients.length} organisation${data.recipients.length === 1 ? "" : "s"} in ${data.deliveries} confirmed handover${data.deliveries === 1 ? "" : "s"}.`
            : `No confirmed handovers in ${data.monthLabel}.`,
        );
      const section = (title) =>
        doc.moveDown().fillColor(brand).fontSize(13).text(title).moveDown(0.3).fillColor(ink).fontSize(11);
      if (data.kitchens.length) {
        section("Meals by kitchen");
        for (const k of data.kitchens)
          doc.text(`${k.name}: ${k.meals} meals (${k.deliveries} handover${k.deliveries === 1 ? "" : "s"})`);
        section("Organisations that received the food");
        for (const r of data.recipients) doc.text(`${r.name}: ${r.meals} meals`);
        section("Handovers");
        doc.fontSize(9);
        for (const h of data.handovers)
          doc.text(`${istDate(h.at)} · ${h.kitchen} to ${h.recipient} · ${h.meals} meals · ${h.food}`);
      }
      doc.moveDown().fillColor(muted).fontSize(9).text(`How this is counted: ${BASIS}`);
      doc
        .moveDown(0.3)
        .text(
          "Times are India Standard Time. This statement records food redistribution; it is not a tax receipt or a food-safety certificate.",
        );
    },
    { margin: 55, compress, info: { Title: `AnnSetu statement ${data.month}`, Author: "AnnSetu" } },
  );
}

// Runs from scripts/jobs.mjs. On the 1st (IST) it builds last month's statement for every donor
// with confirmed handovers and emails it when SMTP is set up; each month is sent once.
export async function sendMonthlyStatements(
  mode,
  { now = new Date(), send, catchUp = false, resendOrg, requestedMonth } = {},
) {
  const istDay = new Date(now.getTime() + 5.5 * 3600e3).getUTCDate();
  if (!catchUp && istDay !== 1) return { skipped: "not the 1st" };
  const month = requestedMonth || previousMonth(now);
  if (requestedMonth && (!resendOrg || !/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(month) || month > previousMonth(now)))
    throw Error("Choose a closed month and donor");
  const key = "statements_sent_month";
  const [done] = await db
    .select()
    .from(s.settings)
    .where(and(eq(s.settings.mode, mode), eq(s.settings.key, key)));
  if (!resendOrg && done?.value?.month === month) return { skipped: "already sent", month };
  const { start, end } = monthRange(month);
  const orgs = (
    await db.execute(sql`
    select distinct d.donor_org_id as id, coalesce(o.email, u.email) as email
    from allocations a join donations d on d.id = a.donation_id join organizations o on o.id = d.donor_org_id
    left join users u on u.id = o.owner_user_id
    where a.mode = ${mode} and a.state = 'COMPLETED' and a.accepted_meals > 0 and a.completed_at >= ${start.toISOString()} and a.completed_at < ${end.toISOString()}`)
  ).rows;
  let emailed = 0,
    claimed = 0;
  for (const o of orgs) {
    if (resendOrg && o.id !== resendOrg) continue;
    if (!o.email || !send) {
      await db.execute(
        sql`insert into settings(mode,key,value,updated_at) values(${mode},${"statement:" + month + ":" + o.id},'{"state":"pending"}'::jsonb,now()) on conflict do nothing`,
      );
      continue;
    }
    const r = await sendOne(mode, { orgId: o.id, email: o.email, month, now, send, resend: !!resendOrg });
    if (!r.claimed) continue;
    claimed++;
    if (r.sent) emailed++;
  }
  // Earlier months: a statement that failed (or never got an address) is retried on later runs,
  // so a mail outage over the 1st does not lose the month once the calendar rolls over.
  const retried = resendOrg || !send ? 0 : await retryEarlier(mode, { month, now, send });
  if (orgs.length && !claimed && !retried && orgs.every((o) => o.email) && send)
    return { skipped: "already sent", month };
  return { month, organisations: orgs.length, emailed, retried };
}

// Claims the month's item for one donor (so two runners never send the same statement), sends
// it and records the outcome.
async function sendOne(mode, { orgId, email, month, now, send, resend = false }) {
  const itemKey = "statement:" + month + ":" + orgId;
  const lease =
    await db.execute(sql`insert into settings(mode,key,value,updated_at) values(${mode},${itemKey},'{"state":"sending"}'::jsonb,now())
 on conflict(mode,key) do update set value=excluded.value,updated_at=now() where settings.value->>'state' in ('failed','pending') or (${resend} and settings.value->>'state'='sent') or (settings.value->>'state'='sending' and settings.updated_at < now()-interval '30 minutes') returning 1`);
  if (!lease.rows.length) return { claimed: false };
  const finish = (state) =>
    db
      .update(s.settings)
      .set({ value: { state, month, at: now.toISOString() }, updatedAt: new Date() })
      .where(and(eq(s.settings.mode, mode), eq(s.settings.key, itemKey)));
  try {
    const data = await statementData(mode, orgId, month);
    await send({
      to: email,
      subject: `Your AnnSetu statement for ${data.monthLabel}`,
      text: `Hello,\n\nAttached is ${data.org.name}'s AnnSetu statement for ${data.monthLabel}: ${data.totalMeals} meals in ${data.deliveries} confirmed handovers.\n\nYou can download it again from the Impact page in AnnSetu.\n\nAnnSetu`,
      attachments: [{ filename: `annsetu-statement-${month}.pdf`, content: await statementPdf(data) }],
    });
    await finish("sent");
    return { claimed: true, sent: true };
  } catch (err) {
    await finish("failed");
    logger.warn("statement.email_failed", { orgId, month, err });
    return { claimed: true, sent: false };
  }
}

// How far back unsent statements are still worth emailing.
const RETRY_MONTHS = 6;

async function retryEarlier(mode, { month, now, send }) {
  const [y, m] = month.split("-").map(Number);
  const oldest = new Date(Date.UTC(y, m - 1 - RETRY_MONTHS, 1)).toISOString().slice(0, 7);
  const { rows } = await db.execute(sql`
    select st.key, split_part(st.key, ':', 2) as month, split_part(st.key, ':', 3) as org_id, coalesce(o.email, u.email) as email
    from settings st
    join organizations o on o.mode = st.mode and o.id::text = split_part(st.key, ':', 3)
    left join users u on u.id = o.owner_user_id
    where st.mode = ${mode} and st.key like 'statement:%'
      and split_part(st.key, ':', 2) < ${month} and split_part(st.key, ':', 2) >= ${oldest}
      and (st.value->>'state' in ('failed', 'pending')
        or (st.value->>'state' = 'sending' and st.updated_at < now() - interval '30 minutes'))
    order by 2, 3`);
  let retried = 0;
  for (const r of rows) {
    if (!r.email) continue;
    const out = await sendOne(mode, { orgId: r.org_id, email: r.email, month: r.month, now, send });
    if (out.sent) retried++;
  }
  return retried;
}
