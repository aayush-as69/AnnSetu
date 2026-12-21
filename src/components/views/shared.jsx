"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import { BarChart } from "../BarChart";
import { Download, Copy } from "lucide-react";
import { token } from "@/lib/tokens";
import { api, useQ, fmtDateTime, fmtTime } from "@/lib/api";
import { Btn, Card, Pill, Stat, Notice, cn } from "../ui";
import { useT } from "../Language";
import { lookup, DICTS } from "@/lib/i18n";

const ENTITY = { donation: "Donation", allocation: "Delivery" };
// technical: admins see entity types, actor types and correlation ids; others see plain steps.
// Handover photo on the timeline. The file route enforces who may see it.
function EvidencePhoto({ k }) {
  const tr = useT();
  return (
    <a
      href={`/api/evidence/${k}`}
      target="_blank"
      rel="noreferrer"
      className="mt-1 inline-block rounded-lg border border-ivory-300 p-1"
    >
      {/* private, cookie-authenticated file: the image optimiser cannot fetch it */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/evidence/${k}`}
        alt={tr("common.handoverPhoto")}
        loading="lazy"
        className="h-24 w-32 rounded object-cover"
      />
    </a>
  );
}

export function Timeline({ transitions, technical = false }) {
  if (!transitions?.length) return <p className="text-charcoal-70">No transitions recorded yet.</p>;
  return (
    <ol className="space-y-3 border-l-2 border-forest-200 pl-5">
      {transitions.map((t) => (
        <li key={t.id} className="relative">
          <span
            className="absolute -left-[27px] top-1.5 h-3 w-3 rounded-full border-2 border-white bg-forest"
            aria-hidden="true"
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-charcoal-70">
              {technical ? t.entityType : ENTITY[t.entityType] || "Update"}
            </span>
            {t.from && (
              <>
                <Pill state={t.from} />
                <span aria-hidden="true">→</span>
              </>
            )}
            <Pill state={t.to} />
            <time className="tabular text-sm text-charcoal-70">{fmtDateTime(t.at)}</time>
          </div>
          <p className="mt-0.5 text-[15px]">{t.reason}</p>
          {t.evidence?.evidenceKey && <EvidencePhoto k={t.evidence.evidenceKey} />}
          <p className="text-xs text-charcoal-70">
            {technical ? (
              <>
                Actor: {t.actor || "system"}
                {t.actorType === "demo-orchestrator" ? " (simulated)" : ""} · correlation {t.correlationId}
              </>
            ) : (
              <>
                By {t.actor || "AnnSetu"}
                {t.actorType === "demo-orchestrator" ? " (simulated)" : ""}
              </>
            )}
          </p>
        </li>
      ))}
    </ol>
  );
}

// "Best match because …": the engine's reasons in plain words. Scores only for admins.
export function Explain({ a, technical = false }) {
  const t = useT();
  const lines = a?.explanation?.lines;
  if (!lines) return null;
  return (
    <details className="mt-2 rounded-lg bg-forest-50 px-3 py-2 text-[15px]">
      <summary className="cursor-pointer font-bold text-forest">{t("common.alloc.bestMatch")}</summary>
      <ul className="mt-2 list-disc space-y-0.5 pl-5">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {technical && a.explanation.parts && (
        <p className="mt-2 text-xs text-charcoal-70">
          Score {a.score} ·{" "}
          {Object.entries(a.explanation.parts)
            .map(([k, v]) => `${k} ${v}`)
            .join(" · ")}
          {a.explanation.degradedRouting ? " · computed with degraded routing estimates" : ""}
        </p>
      )}
    </details>
  );
}

export function AllocationCard({ a, children, showDonor = true, technical = false }) {
  const t = useT();
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-extrabold text-forest">{a.donation.title}</p>
          <p className="text-[15px] text-charcoal-70">
            {showDonor && a.donor && <>{a.donor.name} · </>}
            <span className="tabular font-bold text-charcoal">{a.meals}</span> {t("common.meals")} → {a.recipient.name}
          </p>
        </div>
        <Pill state={a.state} />
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-[14px] sm:grid-cols-4">
        <div>
          <dt className="text-charcoal-70">{t("common.alloc.distanceEta")}</dt>
          <dd className="tabular font-bold">
            {a.distanceKm ?? "—"} km · {a.etaMinutes ?? "—"} min
          </dd>
        </div>
        <div>
          <dt className="text-charcoal-70">{t("common.alloc.volunteer")}</dt>
          <dd className="font-bold">{a.volunteer?.name || t("common.alloc.notAssigned")}</dd>
        </div>
        <div>
          <dt className="text-charcoal-70">{t("common.alloc.useBy")}</dt>
          <dd className="tabular font-bold">{fmtTime(a.donation.useByAt)}</dd>
        </div>
        <div>
          <dt className="text-charcoal-70">
            {a.recipientAcceptedAt ? t("common.alloc.accepted") : t("common.alloc.acceptanceDue")}
          </dt>
          <dd className="tabular font-bold">
            {a.recipientAcceptedAt ? fmtTime(a.recipientAcceptedAt) : fmtTime(a.reservedUntil)}
          </dd>
        </div>
      </dl>
      {a.delayMinutes ? (
        <p className="mt-2 text-sm font-bold text-terracotta-700">
          {t("common.alloc.delay", { m: a.delayMinutes })}
          {a.delayNote ? ` — ${a.delayNote}` : ""}
        </p>
      ) : null}
      {a.acceptedMeals != null && (
        <p className="mt-2 text-sm">
          <span className="tabular">
            {t("common.alloc.acceptedRejected", { a: a.acceptedMeals, r: a.rejectedMeals })}
          </span>
          {a.rejectionReason ? ` (${a.rejectionReason})` : ""}
          {a.receiptNo && (
            <>
              {" "}
              ·{" "}
              <a
                className="font-bold text-forest underline"
                href={`/api/receipts/${a.id}`}
                target="_blank"
                rel="noreferrer"
              >
                {t("common.alloc.receipt")} {a.receiptNo}
              </a>
            </>
          )}
        </p>
      )}
      <Explain a={a} technical={technical} />
      {children && <div className="mt-3 flex flex-wrap gap-2">{children}</div>}
    </Card>
  );
}

export function MetricsGrid({ m, compact }) {
  const t = useT();
  if (!m) return null;
  const x = (v, s = "") => (v == null ? "n/a" : `${v}${s}`);
  return (
    <div className={cn("grid gap-3", compact ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-2 lg:grid-cols-4")}>
      <Stat label={t("common.metrics.offered")} value={m.mealsOffered} sub={t("common.metrics.offeredSub")} />
      <Stat label={t("common.metrics.inProgress")} value={m.mealsInProgress} sub={t("common.metrics.inProgressSub")} />
      <Stat
        label={t("common.metrics.delivered")}
        value={m.mealsAccepted}
        sub={t("common.metrics.deliveredSub")}
        tone={m.mealsAccepted ? "ok" : "neutral"}
      />
      <Stat
        label={t("common.metrics.rejected")}
        value={m.mealsRejected}
        sub={t("common.metrics.rejectedSub")}
        tone={m.mealsRejected ? "bad" : "neutral"}
      />
      {!compact && (
        <>
          <Stat
            label="Weight redistributed"
            value={x(m.kgRedistributed, " kg")}
            sub="Donor-reported, pro rata to verified meals"
          />
          <Stat
            label="Avg matching time"
            value={x(m.avgMatchingMinutes, " min")}
            sub="Submission to first reservation"
          />
          <Stat label="Avg delivery time" value={x(m.avgDeliveryMinutes, " min")} sub="Pickup to verified delivery" />
          <Stat
            label="Allocation success"
            value={x(m.allocationSuccessRatePct, "%")}
            sub="Completed of all closed allocations"
          />
          <Stat
            label="Volunteer cancellations"
            value={x(m.volunteerCancellationRatePct, "%")}
            sub={`${m.counts.volunteerCancellations} of ${m.counts.volunteerAssignments} assignments`}
          />
          <Stat
            label="Rescue completion"
            value={x(m.rescueCompletionRatePct, "%")}
            sub="Completed of all closed donations"
          />
          <Stat label="Unfulfilled demand" value={m.unfulfilledDemandMeals} sub="Open demand at verified NGOs" />
          <Stat
            label="Est. cost per rescue"
            value={m.estimatedCostPerRescueInr == null ? "n/a" : `₹${m.estimatedCostPerRescueInr}`}
            sub="Assumption-based travel cost"
          />
        </>
      )}
    </div>
  );
}

export function ImpactChart({ m }) {
  if (!m) return null;
  return (
    <Card className="p-4">
      <h3 className="mb-2 font-extrabold text-forest">Verified meals · Last 14 days</h3>
      <BarChart
        data={m.series}
        x="day"
        y="accepted"
        unit=" meals"
        label="Verified meals accepted per day over the last 14 days"
      />
      <p className="mt-3 text-sm text-charcoal-70">Includes completed deliveries confirmed by recipients.</p>
    </Card>
  );
}

export function BasisNote({ m }) {
  const t = useT();
  if (!m?.basis) return null;
  return (
    <details className="card p-4 text-[15px]">
      <summary className="cursor-pointer font-bold text-forest">{t("common.metrics.basisTitle")}</summary>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {Object.entries(m.basis).map(([k, v]) => (
          <li key={k}>
            {lookup(DICTS.en, `common.basis.${k}`) ? (
              t(`common.basis.${k}`)
            ) : (
              <>
                <b>{k}</b>: {v}
              </>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function useMetrics() {
  return useQ("/analytics", { refetch: 60000 });
}

export function CodeBox({ allocationId, kind, label }) {
  const t = useT();
  const { data, error, refetch } = useQ(`/allocations/${allocationId}/code?kind=${kind}`, { refetch: 60000 });
  const [qr, setQr] = useState(null);
  useEffect(() => {
    if (data?.code)
      QRCode.toDataURL(`annsetu://verify?a=${allocationId}&k=${kind}&c=${data.code}`, {
        margin: 1,
        width: 168,
        color: { dark: token("forest") },
      })
        .then(setQr)
        .catch(() => {});
  }, [data?.code, allocationId, kind]);
  if (error) return <Notice tone="warn">{error.message}</Notice>;
  if (!data) return <p className="text-sm text-charcoal-70">{t("common.code.preparing")}</p>;
  return (
    <div className="flex flex-wrap items-center gap-5 rounded-lg border border-forest-200 bg-forest-50 p-4">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {qr && <img src={qr} alt="" width={120} height={120} className="rounded bg-white p-1" />}
      <div>
        <p className="text-sm font-bold text-charcoal-70">{label}</p>
        <p
          className="tabular text-4xl font-extrabold tracking-[0.2em] text-forest"
          aria-label={t("common.code.code", { digits: data.code.split("").join(" ") })}
        >
          {data.code}
        </p>
        <p className="text-xs text-charcoal-70">
          {t("common.code.single", { time: fmtTime(data.expiresAt), n: data.attemptsRemaining })}
        </p>
        <Btn variant="ghost" size="sm" className="mt-2" onClick={() => refetch()}>
          <Copy size={14} aria-hidden="true" /> {t("common.code.refresh")}
        </Btn>
      </div>
    </div>
  );
}

export function DownloadLinks() {
  const t = useT();
  return (
    <div className="flex flex-wrap gap-2">
      <Btn as="a" variant="ghost" size="sm" href="/api/reports?format=csv">
        <Download size={15} aria-hidden="true" /> {t("common.downloads.csv")}
      </Btn>
      <Btn as="a" variant="ghost" size="sm" href="/api/reports?format=pdf">
        <Download size={15} aria-hidden="true" /> {t("common.downloads.pdf")}
      </Btn>
    </div>
  );
}

export function VerificationBanner({ status, kind = "organisation" }) {
  const t = useT();
  if (!status || status === "verified") return null;
  const what = t(kind === "volunteer" ? "common.verify.volunteer" : "common.verify.org");
  return (
    <Notice tone={status === "rejected" ? "bad" : "warn"}>
      <b>{t(status === "rejected" ? "common.verify.rejected" : "common.verify.pending", { kind: what })}</b>{" "}
      {t(kind === "volunteer" ? "common.verify.blockedVolunteer" : "common.verify.blockedOrg")}{" "}
      <Link className="font-bold underline" href="/verification">
        {t("common.verify.status")}
      </Link>
    </Notice>
  );
}

export function useProfile() {
  return useQ("/profile", { refetch: 60000 });
}

export { api };
