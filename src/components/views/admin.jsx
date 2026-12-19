"use client";
import { Cover, ImpactBoard } from "../Overview";
import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import Link from "next/link";
import dynamic from "next/dynamic";
import { api, useAction, useQ, fmtDateTime } from "@/lib/api";
import { Btn, Card, Empty, Field, Input, Loading, Notice, PageHeader, Pill, Stat, Table, Td, Textarea } from "../ui";
import { AllocationCard, BasisNote, ImpactChart, MetricsGrid, Timeline, useMetrics } from "./shared";
import { DonationTable } from "./donor";

const MapView = dynamic(() => import("./MapView"), { ssr: false, loading: () => <Loading label="Loading map…" /> });
export const AdminMap = () => (
  <>
    <PageHeader
      title="Operations map"
      sub="Active donations, verified recipients, available volunteers and their delivery status. Exact locations are visible to administrators only; nobody is GPS-tracked."
    />
    <MapView />
  </>
);
export const MapForRole = () => (
  <>
    <PageHeader
      title="Map"
      sub="Approximate locations (about 1 km) for your privacy. Delivery status comes from handover steps, not GPS."
    />
    <MapView height={520} />
  </>
);

export function AdminOps() {
  const { data: m } = useMetrics();
  const { data: act } = useQ("/allocations?scope=active", { refetch: 60000 });
  const { data: ver } = useQ("/admin/queue?kind=verification");
  const { data: saf } = useQ("/admin/queue?kind=safety");
  const { data: dis } = useQ("/admin/queue?kind=disputes");
  const pendingV = (ver?.items?.organizations?.length || 0) + (ver?.items?.volunteers?.length || 0);
  return (
    <>
      <Cover
        role="admin"
        title={"Operations centre"}
        sub="Monitor active rescues and review exceptions across Delhi NCR."
      />
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat
            href="/admin/verification"
            label="Verification queue"
            value={pendingV}
            tone={pendingV ? "warn" : "neutral"}
            sub="Organisations and volunteers"
          />
          <Stat
            href="/admin/safety"
            label="Safety review queue"
            value={saf?.items?.length}
            tone={saf?.items?.length ? "warn" : "neutral"}
            sub="Donations on hold"
          />
          <Stat
            href="/admin/disputes"
            label="Open disputes"
            value={dis?.items?.length}
            tone={dis?.items?.length ? "bad" : "neutral"}
            sub="Need a decision"
          />
          <Stat href="/admin/map" label="Active rescues" value={act?.allocations?.length} sub="Allocations in flight" />
        </div>
        <MetricsGrid m={m} compact />
        <section>
          <h2 className="mb-3 text-lg font-extrabold text-forest">Active rescue missions</h2>
          {!act ? (
            <Loading />
          ) : act.allocations.length === 0 ? (
            <Empty title="No active missions">
              New reservations and volunteer runs appear here as soon as a donation is matched.
            </Empty>
          ) : (
            <div className="space-y-3">
              {act.allocations.map((a) => (
                <AllocationCard key={a.id} a={a} technical />
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

export function AdminDonations() {
  const { data } = useQ("/admin/donations");
  return (
    <>
      <PageHeader title="Donation management" sub="All donations and their outcomes." />
      {!data ? <Loading /> : <DonationTable rows={data.donations} base="/admin/donation" />}
    </>
  );
}

export function AdminDonationDetail({ id }) {
  const { data, error } = useQ(`/donations/${id}`, { refetch: 60000 });
  if (error) return <Notice tone="bad">{error.message}</Notice>;
  if (!data) return <Loading />;
  const d = data.donation;
  return (
    <>
      <PageHeader
        title={d.title}
        sub={`${data.donor?.name} · ${d.mealsTotal} meals`}
        actions={<Pill state={d.state} />}
      />
      <div className="space-y-5">
        {d.holdReason && <Notice tone="warn">{d.holdReason}</Notice>}
        {data.allocations.map((a) => (
          <AllocationCard key={a.id} a={a} technical />
        ))}
        <Card className="p-5">
          <h2 className="mb-3 font-extrabold text-forest">Timeline</h2>
          <Timeline technical transitions={data.transitions} />
        </Card>
      </div>
    </>
  );
}

const DOC = { fssai: "FSSAI licence", ngo_registration: "NGO registration", driving_licence: "Driving licence" };
function VerificationRow({ type, x, note, setNote, opened, onOpen, busy, decide }) {
  const seen = x.docKey && opened === x.docKey;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-extrabold text-forest">{x.name}</p>
          <p className="text-[15px] text-charcoal-70">
            {type === "organization"
              ? `${x.kind} · ${x.subtype} · ${x.area || ""}${x.fssaiLicense ? ` · FSSAI ${x.fssaiLicense}` : ""}${x.darpanId ? ` · Darpan ${x.darpanId}` : ""}`
              : `${x.vehicle}, capacity ${x.capacityMeals}${x.verifiedCapacityMeals ? ` (approved ${x.verifiedCapacityMeals})` : ""} · ${x.area || ""} · ID: ${x.idType || "not provided"}${x.idLast4 ? ` ····${x.idLast4}` : ""}`}
          </p>
          <p className="text-sm text-charcoal-70">Registered {fmtDateTime(x.createdAt)}</p>
          {x.note && <p className="text-sm font-semibold text-terracotta-700">{x.note}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={`Note for ${x.name}`}
            placeholder="Note (optional)"
            value={note || ""}
            onChange={(e) => setNote(e.target.value)}
            className="field !w-44"
          />
          <Btn
            size="sm"
            disabled={busy || !seen}
            aria-describedby={`why-${x.id}`}
            onClick={() => decide(type, x, "verified")}
          >
            Verify
          </Btn>
          <Btn size="sm" variant="danger" disabled={busy} onClick={() => decide(type, x, "rejected")}>
            Reject
          </Btn>
        </div>
      </div>
      {!x.docKey ? (
        <p id={`why-${x.id}`} className="text-sm text-charcoal-70">
          No document uploaded yet, so this cannot be approved.
        </p>
      ) : (
        <details
          className="rounded-lg border border-ivory-300"
          onToggle={(e) => e.currentTarget.open && onOpen(x.docKey)}
        >
          <summary className="cursor-pointer px-3 py-2 font-bold text-forest">
            Open {DOC[x.docKind] || "document"}
            {!seen && (
              <span id={`why-${x.id}`} className="ml-2 text-sm font-normal text-charcoal-70">
                (open it to enable Verify)
              </span>
            )}
          </summary>
          {seen &&
            (/\.pdf$/.test(x.docKey) ? (
              <>
                {/* iframe, not <object>: the CSP keeps object-src 'none' and allows PDFs in frames */}
                <iframe
                  src={`/api/evidence/${x.docKey}`}
                  className="h-[480px] w-full"
                  title={`${DOC[x.docKind] || "Document"} for ${x.name}`}
                />
                <a
                  className="m-3 inline-block font-bold underline"
                  href={`/api/evidence/${x.docKey}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open the PDF in a new tab
                </a>
              </>
            ) : (
              // Private, cookie-authenticated file: the image optimiser cannot fetch it.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/evidence/${x.docKey}`}
                alt={`${DOC[x.docKind] || "Document"} for ${x.name}`}
                className="max-h-[480px] w-full object-contain"
              />
            ))}
        </details>
      )}
    </Card>
  );
}

export function AdminVerification() {
  const { data } = useQ("/admin/queue?kind=verification");
  const { run, busy } = useAction();
  const [notes, setNotes] = useState({});
  // Approval stays disabled until this admin has opened the current document here; the server
  // checks the same thing from the audit log, so the button state is a convenience, not the rule.
  const [opened, setOpened] = useState({});
  const decide = (type, x, decision) =>
    run(
      "/admin/verify",
      { type, id: x.id, decision, note: notes[x.id], reviewedDocKey: decision === "verified" ? x.docKey : undefined },
      { success: `Marked ${decision}` },
    );
  const it = data?.items;
  return (
    <>
      <PageHeader
        title="Verification queue"
        sub="Check registration details and licences before approving. Verification is a human decision; software never verifies an organisation."
      />
      {!it ? (
        <Loading />
      ) : (
        <div className="space-y-6">
          <section>
            <h2 className="mb-3 font-extrabold text-forest">Organisations ({it.organizations.length})</h2>
            <div className="space-y-3">
              {it.organizations.map((x) => (
                <VerificationRow
                  key={x.id}
                  type="organization"
                  x={x}
                  note={notes[x.id]}
                  setNote={(v) => setNotes((n) => ({ ...n, [x.id]: v }))}
                  opened={opened[x.id]}
                  onOpen={(k) => setOpened((o) => ({ ...o, [x.id]: k }))}
                  busy={busy}
                  decide={decide}
                />
              ))}
              {!it.organizations.length && (
                <Empty title="No organisations waiting">New donor and NGO registrations land here for review.</Empty>
              )}
            </div>
          </section>
          <section>
            <h2 className="mb-3 font-extrabold text-forest">Volunteers ({it.volunteers.length})</h2>
            <div className="space-y-3">
              {it.volunteers.map((x) => (
                <VerificationRow
                  key={x.id}
                  type="volunteer"
                  x={x}
                  note={notes[x.id]}
                  setNote={(v) => setNotes((n) => ({ ...n, [x.id]: v }))}
                  opened={opened[x.id]}
                  onOpen={(k) => setOpened((o) => ({ ...o, [x.id]: k }))}
                  busy={busy}
                  decide={decide}
                />
              ))}
              {!it.volunteers.length && (
                <Empty title="No volunteers waiting">
                  Volunteers appear here after they register and add their ID details.
                </Empty>
              )}
            </div>
          </section>
        </div>
      )}
    </>
  );
}

export function AdminSafety() {
  const { data } = useQ("/admin/queue?kind=safety");
  const { run, busy } = useAction();
  const [notes, setNotes] = useState({});
  return (
    <>
      <PageHeader
        title="Food-safety review queue"
        sub="Donations held for missing information or manual review. A release records your name and reason and makes you responsible for the exception."
      />
      {!data ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <Empty title="No donations on hold">
          Donations with missing details or out-of-range readings wait here for a decision.
        </Empty>
      ) : (
        <div className="space-y-4">
          {data.items.map((d) => (
            <Card key={d.id} className="space-y-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-extrabold text-forest">{d.title}</p>
                  <p className="text-[15px] text-charcoal-70">
                    {d.donorName} · {d.mealsTotal} meals
                  </p>
                </div>
                <Pill state="ON_HOLD">{d.holdKind === "missing_info" ? "Missing information" : "Manual review"}</Pill>
              </div>
              <p className="text-[15px]">
                <b>Reason:</b> {d.holdReason}
              </p>
              <ul className="space-y-1 text-[14px]">
                {(d.screening?.checks || []).map((c) => (
                  <li key={c.id}>
                    <b>{c.result.toUpperCase()}</b> — {c.label}: {c.detail}
                  </li>
                ))}
              </ul>
              <Field label="Reviewer note (min. 10 characters)" id={`n${d.id}`}>
                <Textarea
                  id={`n${d.id}`}
                  value={notes[d.id] || ""}
                  onChange={(e) => setNotes({ ...notes, [d.id]: e.target.value })}
                />
              </Field>
              <div className="flex gap-2">
                <Btn
                  variant="danger"
                  disabled={busy}
                  onClick={() =>
                    run(
                      "/admin/safety",
                      { donationId: d.id, decision: "reject", note: notes[d.id] || "" },
                      { success: "Donation rejected" },
                    )
                  }
                >
                  Reject food
                </Btn>
                <Btn
                  variant="ghost"
                  disabled={busy || d.holdKind === "missing_info"}
                  title={
                    d.holdKind === "missing_info"
                      ? "Missing-information holds clear only when the donor supplies the declarations"
                      : ""
                  }
                  onClick={() =>
                    run(
                      "/admin/safety",
                      { donationId: d.id, decision: "release", note: notes[d.id] || "" },
                      { success: "Released for matching" },
                    )
                  }
                >
                  Release with my sign-off
                </Btn>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

export function AdminVolunteers() {
  const { data } = useQ("/admin/queue?kind=volunteers");
  const { run, busy } = useAction();
  return (
    <>
      <PageHeader title="Volunteer management" />
      {!data ? (
        <Loading />
      ) : (
        <Table head={["Volunteer", "Vehicle", "Verification", "Available", "Reliability", "Missions", ""]}>
          {data.items.map((v) => (
            <tr key={v.id}>
              <Td className="font-bold">
                {v.name}
                <br />
                <span className="text-sm font-normal text-charcoal-70">{v.area}</span>
              </Td>
              <Td>
                {v.vehicle} · {v.capacityMeals}
              </Td>
              <Td>
                <Pill state={v.verification} />
              </Td>
              <Td>{v.available ? "Yes" : "No"}</Td>
              <Td className="tabular">{Math.round(v.reliability * 100)}%</Td>
              <Td className="tabular">
                {v.completedCount} done · {v.cancelledCount} cancelled
              </Td>
              <Td>
                {v.verification !== "verified" ? (
                  <Btn
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      run(
                        "/admin/verify",
                        { type: "volunteer", id: v.id, decision: "verified" },
                        { success: "Verified" },
                      )
                    }
                  >
                    Verify
                  </Btn>
                ) : (
                  <Btn
                    size="sm"
                    variant="danger"
                    disabled={busy}
                    onClick={() =>
                      run(
                        "/admin/verify",
                        { type: "volunteer", id: v.id, decision: "rejected", note: "Revoked by admin" },
                        { success: "Verification revoked" },
                      )
                    }
                  >
                    Revoke
                  </Btn>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

export function AdminDisputes() {
  const { data } = useQ("/admin/queue?kind=disputes");
  const { run, busy } = useAction();
  const [notes, setNotes] = useState({});
  return (
    <>
      <PageHeader
        title="Dispute management"
        sub="A delivery without recipient verification can never be resolved as COMPLETED."
      />
      {!data ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <Empty title="No open disputes">Problems reported by donors, recipients or volunteers appear here.</Empty>
      ) : (
        <div className="space-y-4">
          {data.items.map((a) => (
            <AllocationCard key={a.id} a={a} technical>
              <div className="w-full space-y-2">
                <Field label="Resolution note" id={`d${a.id}`}>
                  <Textarea
                    id={`d${a.id}`}
                    value={notes[a.id] || ""}
                    onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })}
                  />
                </Field>
                <div className="flex flex-wrap gap-2">
                  {[
                    ["COMPLETED", "Resolve as completed", "primary"],
                    ["FAILED", "Mark failed", "ghost"],
                    ["CANCELLED", "Cancel (write off)", "danger"],
                  ].map(([o, l, v]) => (
                    <Btn
                      key={o}
                      size="sm"
                      variant={v}
                      disabled={busy}
                      onClick={() =>
                        run(
                          `/allocations/${a.id}/actions`,
                          { action: "resolve", outcome: o, note: notes[a.id] || "" },
                          { success: `Resolved as ${o}` },
                        )
                      }
                    >
                      {l}
                    </Btn>
                  ))}
                </div>
              </div>
            </AllocationCard>
          ))}
        </div>
      )}
    </>
  );
}

export function AdminAnalytics() {
  const { data: m } = useMetrics();
  return (
    <>
      <PageHeader
        title="Analytics"
        sub="Review the network’s verified deliveries and recipient reach."
        actions={
          <>
            <Btn as="a" variant="ghost" size="sm" href="/api/reports?format=csv">
              CSV
            </Btn>
            <Btn as="a" variant="ghost" size="sm" href="/api/reports?format=pdf">
              PDF
            </Btn>
          </>
        }
      />
      {!m ? (
        <Loading />
      ) : (
        <div className="space-y-6">
          <ImpactBoard m={m} />
          <Card className="p-4">
            <h3 className="mb-2 font-extrabold text-forest">Donations by state</h3>
            <div className="flex flex-wrap gap-2">
              {Object.entries(m.stateCounts).map(([k, v]) => (
                <span key={k} className="flex items-center gap-1.5">
                  <Pill state={k} /> <b className="tabular">{v}</b>
                </span>
              ))}
            </div>
          </Card>
          <BasisNote m={m} />
        </div>
      )}
    </>
  );
}

export function AdminAudit() {
  const [q, setQ] = useState("");
  const { data } = useQ(`/admin/audit?limit=150${q ? `&action=${encodeURIComponent(q)}` : ""}`, { refetch: 60000 });
  return (
    <>
      <PageHeader title="Audit log" sub="Structured, append-only records. Sensitive values are redacted." />
      <div className="mb-3 max-w-sm">
        <Input
          aria-label="Filter by action"
          placeholder="Filter by action, e.g. allocation"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {!data ? (
        <Loading />
      ) : (
        <Table head={["Time", "Actor", "Action", "Resource", "Details", "Correlation"]}>
          {data.logs.map((l) => (
            <tr key={l.id}>
              <Td className="tabular whitespace-nowrap">{fmtDateTime(l.createdAt)}</Td>
              <Td>
                {l.actorLabel}
                <br />
                <span className="text-xs text-charcoal-70">{l.actorRole}</span>
              </Td>
              <Td className="font-bold">{l.action}</Td>
              <Td className="text-sm">
                {l.resourceType} {l.resourceId?.slice(0, 8)}
              </Td>
              <Td className="max-w-xs break-words text-xs">{JSON.stringify(l.details)}</Td>
              <Td className="text-xs">{l.correlationId}</Td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

export function AdminSystem() {
  const { data, refetch } = useQ("/admin/system", { refetch: 60000 });
  const { run, busy } = useAction();
  const [w, setW] = useState({});
  if (!data) return <Loading />;
  const weights = { ...data.policy.weights, ...w };
  return (
    <>
      <PageHeader
        title="System health"
        sub="Platform status, matching policy and adapters."
        actions={
          <Btn
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              await run("/admin/sweep", {}, { success: "Sweep complete" });
              refetch();
            }}
          >
            Run sweep now
          </Btn>
        }
      />
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Database" value={data.database.ok ? "Up" : "Down"} sub={`${data.database.latencyMs} ms`} />
          <Stat
            label="Inventory inconsistencies"
            value={data.inventoryInconsistencies}
            tone={data.inventoryInconsistencies ? "warn" : undefined}
            sub="Should always be 0"
          />
          <Stat label="Overdue reservations" value={data.pendingExpiry} sub="Waiting for sweep" />
          <Stat label="Transitions (24 h)" value={data.transitions24h} />
        </div>
        {data.configProblems.length > 0 && (
          <Notice tone="bad">Configuration problems: {data.configProblems.join("; ")}</Notice>
        )}
        <Card className="p-5">
          <h2 className="font-extrabold text-forest">Matching policy</h2>
          <p className="text-sm text-terracotta-700">{data.policy.label}</p>
          <p className="mt-1 text-sm text-charcoal-70">
            Version {data.policy.version} · acceptance window {data.policy.acceptanceWindowMinutes} min · radius{" "}
            {data.policy.maxRadiusKm} km
          </p>
          <form
            className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6"
            onSubmit={(e) => {
              e.preventDefault();
              run(
                "/admin/system",
                { weights: Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, Number(v)])) },
                { success: "Weights saved (scores are normalised)" },
              );
            }}
          >
            {Object.keys(data.policy.weights).map((k) => (
              <Field key={k} label={k} id={`w-${k}`}>
                <Input
                  id={`w-${k}`}
                  type="number"
                  step="0.01"
                  min={0}
                  max={1}
                  value={weights[k]}
                  onChange={(e) => setW({ ...w, [k]: e.target.value })}
                />
              </Field>
            ))}
            <div className="space-y-3 sm:col-span-3 lg:col-span-6">
              <Notice tone="warn">
                Saving new weights changes the policy&apos;s fingerprint. In production, live dispatch pauses until
                SAFETY_POLICY_SHA256 and the approval are updated for the new policy.
              </Notice>
              <Btn type="submit" disabled={busy}>
                Save weights
              </Btn>
            </div>
          </form>
        </Card>
        <Card className="p-5">
          <h2 className="font-extrabold text-forest">Adapters (what is real in this environment)</h2>
          <dl className="mt-2 space-y-1 text-[15px]">
            {Object.entries(data.adapters).map(([k, v]) => (
              <div key={k}>
                <dt className="inline font-bold capitalize">{k}: </dt>
                <dd className="inline">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-sm text-charcoal-70">
            Mode: {data.mode} · Node {data.node} · uptime {data.uptimeSeconds}s · routing degraded:{" "}
            {String(data.flags.routingDegraded)}
          </p>
        </Card>
      </div>
    </>
  );
}

// Quick reports from people without an account. A new report notifies admins over the realtime
// stream (60 s polling as a fallback); the admin calls the number, then converts or dismisses.
export function AdminLeads() {
  const [invite, setInvite] = useState(null);
  const [status, setStatus] = useState("new");
  // The queue arrives in pages of 100, newest first; "Show older reports" adds the next page.
  const [paging, setPaging] = useState({ status: "new", cursors: [null] });
  const cursors = paging.status === status ? paging.cursors : [null];
  const pages = useQueries({
    queries: cursors.map((c) => {
      const path = `/admin/leads?status=${status}${c ? `&before=${encodeURIComponent(c)}` : ""}`;
      return { queryKey: [path], queryFn: () => api(path), refetchInterval: 60000 };
    }),
  });
  const { run, busy } = useAction();
  const loaded = pages.every((p) => p.data);
  const rows = loaded ? [...new Map(pages.flatMap((p) => p.data.items).map((l) => [l.id, l])).values()] : undefined;
  const next = loaded ? pages.at(-1).data.next : null;
  return (
    <>
      <PageHeader
        title="Quick reports"
        sub="Food reported by people without an account. Call them, then turn the report into a draft donation or dismiss it."
      />
      <div className="mb-4 flex gap-2" role="group" aria-label="Show reports">
        {[
          ["new", "Waiting"],
          ["converted", "Converted"],
          ["dismissed", "Dismissed"],
        ].map(([k, l]) => (
          <Btn
            key={k}
            size="sm"
            variant={status === k ? "primary" : "ghost"}
            aria-pressed={status === k}
            onClick={() => setStatus(k)}
          >
            {l}
          </Btn>
        ))}
      </div>
      {!rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty title={status === "new" ? "No reports waiting" : "Nothing here yet"}>
          New reports from the public form appear here within a minute.
        </Empty>
      ) : (
        <div className="space-y-3">
          {rows.map((l) => (
            <Card key={l.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="space-y-1">
                <p className="font-extrabold text-forest tabular">
                  #{l.id.slice(0, 8)} · About {l.meals} meals · ready by {fmtDateTime(l.readyBy)}
                </p>
                <p className="text-[15px]">
                  <a className="font-bold underline" href={`tel:+${l.phone}`}>
                    +{l.phone}
                  </a>
                  {l.name ? ` · ${l.name}` : ""}
                  {l.area ? ` · ${l.area}` : ""}
                </p>
                <p>
                  {l.contactStage} {l.operatorName} {l.contactAt && fmtDateTime(l.contactAt)}
                </p>
                {l.address && <p className="text-[15px] text-charcoal-70">{l.address}</p>}
                {l.note && <p className="text-[15px]">“{l.note}”</p>}
                <p className="text-sm text-charcoal-70">
                  Reported {fmtDateTime(l.createdAt)} ·{" "}
                  <a
                    className="underline"
                    href={`https://www.google.com/maps/search/?api=1&query=${l.lat},${l.lng}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    pin on map
                  </a>
                  {l.decidedBy ? ` · handled by ${l.decidedBy}` : ""}
                </p>
              </div>
              {status === "new" ? (
                <div className="flex flex-wrap gap-2">
                  {(l.mine ? ["called", "no answer", "released"] : l.operatorId ? ["takeover"] : ["claimed"]).map(
                    (stage) => (
                      <Btn
                        key={stage}
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          run("/admin/leads/" + l.id + "/contact", { stage }, { invalidate: ["/admin/leads"] })
                        }
                      >
                        {
                          {
                            claimed: "Claim",
                            released: "Release",
                            takeover: "Take over after 15 min",
                            called: "Reached caller",
                            "no answer": "No answer",
                          }[stage]
                        }
                      </Btn>
                    ),
                  )}
                  {l.mine && (
                    <>
                      <Btn
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          run(
                            `/admin/leads/${l.id}/convert`,
                            {},
                            { success: "Draft donation created; verify the donor before it can be sent" },
                          )
                        }
                      >
                        Convert to draft donation
                      </Btn>
                      <Btn
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          run(
                            `/admin/leads/${l.id}/dismiss`,
                            {},
                            { success: "Report dismissed", invalidate: ["/admin/leads"] },
                          )
                        }
                      >
                        Dismiss
                      </Btn>
                    </>
                  )}
                </div>
              ) : (
                l.convertedDonationId && (
                  <div>
                    {l.contactStage !== "registered" && (
                      <Btn
                        size="sm"
                        disabled={busy}
                        onClick={async () => {
                          const res = await run(
                            "/admin/leads/" + l.id + "/invite",
                            {},
                            { invalidate: ["/admin/leads"] },
                          );
                          setInvite(res?.code ? { id: l.id, code: res.code } : null);
                        }}
                      >
                        Issue donor code
                      </Btn>
                    )}
                    {invite?.id === l.id && (
                      <p className="max-w-xs break-all">
                        Only share with the verified caller. Register as donor within 30 minutes using{" "}
                        <code>{invite.code}</code>. <button onClick={() => setInvite(null)}>Hide</button>
                      </p>
                    )}
                    <Btn size="sm" variant="ghost" as={Link} href={`/admin/donation/${l.convertedDonationId}`}>
                      Open draft
                    </Btn>
                  </div>
                )
              )}
            </Card>
          ))}
          {next && (
            <Btn variant="ghost" onClick={() => setPaging({ status, cursors: [...cursors, next] })}>
              Show older reports
            </Btn>
          )}
        </div>
      )}
    </>
  );
}

// Contact-form messages. Deleted automatically 180 days after they arrive.
export function AdminMessages() {
  const [handled, setHandled] = useState(false);
  const { data } = useQ(`/admin/messages${handled ? "?handled=1" : ""}`);
  const { run, busy } = useAction();
  const rows = data?.items;
  return (
    <>
      <PageHeader
        title="Messages"
        sub="Sent through the public contact form. They are deleted 180 days after they arrive."
      />
      <div className="mb-4 flex gap-2" role="group" aria-label="Show messages">
        {[
          [false, "Open"],
          [true, "Handled"],
        ].map(([k, l]) => (
          <Btn
            key={l}
            size="sm"
            variant={handled === k ? "primary" : "ghost"}
            aria-pressed={handled === k}
            onClick={() => setHandled(k)}
          >
            {l}
          </Btn>
        ))}
      </div>
      {!rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty title="No messages">New messages from the contact page appear here.</Empty>
      ) : (
        <div className="space-y-3">
          {rows.map((m) => (
            <Card key={m.id} className="space-y-2 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="font-extrabold text-forest">
                  {m.name} ·{" "}
                  <a className="underline" href={`mailto:${m.email}`}>
                    {m.email}
                  </a>
                  {m.kind ? ` · ${m.kind}` : ""}
                </p>
                <span className="text-sm text-charcoal-70">{fmtDateTime(m.createdAt)}</span>
              </div>
              <p className="whitespace-pre-wrap text-[15px]">{m.message}</p>
              {!m.handledAt && (
                <Btn
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    run(
                      `/admin/messages/${m.id}/handled`,
                      {},
                      { success: "Marked as handled", invalidate: ["/admin/messages"] },
                    )
                  }
                >
                  Mark as handled
                </Btn>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
