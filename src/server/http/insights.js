// Map, analytics and notifications, and the reports and receipts built from them.
import { AppError, notFound } from "../errors";
import * as q from "../queries";
import { getMetrics } from "../analytics";
import { pdfBuffer } from "../pdf";
import { ok, csvCell } from "./shared";

const toCsv = (rows) => {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  return [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n");
};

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

export const insightRoutes = [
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
];

export const reportRoutes = [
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
];
