"use client";
// Analytics, the audit log and system settings for operators.
import { ImpactBoard } from "../Overview";
import { useState } from "react";
import { useAction, useQ, fmtDateTime } from "@/lib/api";
import { Btn, Card, Field, Input, Loading, Notice, PageHeader, Pill, Stat, Table, Td } from "../ui";
import { BasisNote, useMetrics } from "./shared";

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
