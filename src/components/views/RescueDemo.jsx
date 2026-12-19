"use client";
import { T } from "@/components/Language";
import { useState } from "react";
import MapView from "./MapView";
import Link from "next/link";
import { api, useQ } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import { Btn, Card, Notice, PageHeader, Pill } from "../ui";

const STEPS = [
  ["register", "1–2. Register & screen", "Create the 150-meal donation and run the configured screening checks."],
  ["preview", "3–4. Find & explain matches", "Rank eligible recipients and show why others are excluded (read-only)."],
  ["allocate", "5. Allocate atomically", "Reserve 90 and 60 meals with conditional writes."],
  ["accept", "Recipients accept", "Both shelters confirm inside their acceptance window."],
  ["assign", "6–7. Assign volunteers", "Pick feasible volunteers by range, capacity and reliability."],
  [
    "cancel",
    "8–10. Volunteer cancels",
    "Simulate a cancellation; the engine finds a replacement and rechecks feasibility.",
  ],
  ["pickup", "11a. Verify pickup", "Donor code + volunteer count; dispatch gate re-checked."],
  ["deliver", "11b. Verify delivery", "Recipients enter the volunteer's code and record accepted/rejected."],
  ["impact", "12. Impact", "Update verified impact from the records."],
];
const SIMS = [
  ["sim:volunteer_cancel", "Volunteer cancellation"],
  ["sim:recipient_reject", "Recipient rejection"],
  ["sim:duplicate_claim", "Duplicate claims (concurrent)"],
  ["sim:expire_window", "Expired acceptance window"],
  ["sim:partial_delivery", "Partial delivery"],
  ["sim:network_interruption", "Network interruption (retry)"],
  ["sim:routing_unavailable", "Toggle routing unavailable"],
];

export default function RescueDemo() {
  const qc = useQueryClient();
  const { data: status, refetch } = useQ("/demo/scenario", { refetch: 6000 });
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(null);
  const run = async (action) => {
    setBusy(action);
    try {
      const r = await api("/demo/scenario", { method: "POST", body: { action } });
      setLog((l) => [{ title: r.title, lines: r.lines, ok: true, at: new Date() }, ...l]);
    } catch (e) {
      setLog((l) => [{ title: `Blocked: ${action}`, lines: [e.message], ok: false, at: new Date() }, ...l]);
    }
    setBusy(null);
    refetch();
    qc.invalidateQueries();
  };
  const reset = async () => {
    setBusy("reset");
    await api("/demo/reset", { method: "POST" });
    setLog([]);
    setBusy(null);
    refetch();
    qc.invalidateQueries();
  };
  return (
    <>
      <PageHeader
        eyebrow="Signature demonstration"
        title="The 10 PM Wedding Rescue"
        sub="A winter wedding in Greater Noida has 150 surplus meals. Shelter A needs 90, Shelter B needs 60. Every step calls the same services real users call; the orchestrator only supplies labelled actors."
        actions={
          <>
            <Btn variant="accent" disabled={!!busy} onClick={() => run("run_all")}>
              {busy === "run_all" ? "Running…" : "Run everything"}
            </Btn>
            <Btn variant="ghost" disabled={!!busy} onClick={reset}>
              Reset demo
            </Btn>
          </>
        }
      />
      <Notice tone="warn">
        Simulation: fictional organisations, volunteers and events. Failures are simulated and nobody is GPS-tracked.
        This copy of the demo is yours alone: other visitors never see your changes, and Reset restores the seeded
        starting state.
      </Notice>
      <div className="mt-6 grid gap-6 lg:grid-cols-[360px_1fr]">
        <div className="space-y-6">
          <Card className="p-4">
            <h2 className="mb-3 font-extrabold text-forest">
              <T>Guided steps</T>
            </h2>
            <ol className="space-y-2">
              {STEPS.map(([k, t, d]) => (
                <li key={k} className="rounded-lg border border-ivory-300 p-3">
                  <p className="font-bold text-forest">
                    <T>{t}</T>
                  </p>
                  <p className="text-sm text-charcoal-70">
                    <T>{d}</T>
                  </p>
                  <Btn size="sm" variant="ghost" className="mt-2" disabled={!!busy} onClick={() => run(k)}>
                    {busy === k ? "Running…" : "Run step"}
                  </Btn>
                </li>
              ))}
            </ol>
          </Card>
          <Card className="p-4">
            <h2 className="mb-1 font-extrabold text-forest">
              <T>Simulate problems</T>
            </h2>
            <p className="mb-3 text-sm text-charcoal-70">Run these between steps to see recovery behaviour.</p>
            <div className="flex flex-wrap gap-2">
              {SIMS.map(([k, t]) => (
                <Btn key={k} size="sm" variant="ghost" disabled={!!busy} onClick={() => run(k)}>
                  {t}
                </Btn>
              ))}
            </div>
          </Card>
        </div>
        <div className="space-y-6">
          <Card className="p-4">
            <h2 className="mb-3 font-extrabold text-forest">
              <T>Scenario state</T>
            </h2>
            {!status?.started ? (
              <p className="text-charcoal-70">Not started. Run step 1.</p>
            ) : (
              <div className="space-y-2">
                <p className="flex flex-wrap items-center gap-2">
                  <Pill state={status.state} />
                  <span className="tabular text-[15px]">
                    {status.mealsTotal} meals · {status.mealsAvailable} unallocated
                  </span>
                  {status.flags.routingDegraded && <Pill state="ON_HOLD">routing degraded</Pill>}
                  {status.flags.partialDelivery && <Pill state="RESERVED">partial delivery armed</Pill>}
                </p>
                {status.allocations.map((a) => (
                  <div
                    key={a.id}
                    className="flex flex-wrap items-center gap-x-3 rounded border border-ivory-300 px-3 py-2 text-[15px]"
                  >
                    <b className="tabular">{a.meals}</b> → {a.recipient}
                    <Pill state={a.state} />
                    <span className="text-charcoal-70">
                      {a.volunteer || "no volunteer"}
                      {a.accepted ? " · accepted" : ""}
                      {a.acceptedMeals != null ? ` · ${a.acceptedMeals} verified` : ""}
                    </span>
                  </div>
                ))}
                <p className="pt-1 text-sm">
                  <Link className="font-bold text-forest underline" href={`/admin/donation/${status.donationId}`}>
                    Open full timeline
                  </Link>{" "}
                  ·{" "}
                  <Link className="font-bold text-forest underline" href="/admin/map">
                    Map
                  </Link>
                </p>
              </div>
            )}
          </Card>
          <MapView endpoint="/map" height={330} />
          <Card className="p-4">
            <h2 className="mb-3 font-extrabold text-forest">
              <T>Event log</T>
            </h2>
            {!log.length ? (
              <p className="text-charcoal-70">Results appear here with the engine&apos;s reasoning.</p>
            ) : (
              <div className="space-y-4" aria-live="polite">
                {log.map((e, i) => (
                  <div key={i} className={`border-l-4 pl-3 ${e.ok ? "border-forest" : "border-terracotta"}`}>
                    <p className="font-extrabold">{e.title}</p>
                    <ul className="mt-1 space-y-1 text-[14px] text-charcoal-70">
                      {e.lines.map((l, j) => (
                        <li key={j} className="break-words">
                          {l}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
