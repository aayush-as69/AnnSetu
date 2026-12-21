"use client";
import { T } from "@/components/Language";
import { useState } from "react";
import MapView from "./MapView";
import Link from "next/link";
import { api, useQ } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Btn, Card, Notice, PageHeader, Pill } from "../ui";

// Plain-language titles for the nine scenario actions, in the order run_all uses.
const STEPS = [
  ["register", "Register the food", "The banquet lists 150 vegetarian meals and the safety checks run."],
  ["preview", "Find shelters", "Rank the shelters that can take the food and show why others can't."],
  ["allocate", "Split the meals", "Reserve 90 meals for Shelter A and 60 for Shelter B, with no double booking."],
  ["accept", "Shelters accept", "Both shelters confirm before their acceptance window closes."],
  ["assign", "Assign volunteers", "Pick volunteers by distance, vehicle space and reliability."],
  ["cancel", "A volunteer drops out", "Simulate a cancellation and watch a replacement get found."],
  ["pickup", "Check the pickup", "The donor's code and the volunteer's count confirm what left the venue."],
  ["deliver", "Check the delivery", "Shelters enter the volunteer's code and record what they accepted."],
  ["impact", "See the impact", "Totals update from verified deliveries only."],
];
const PAST_PICKUP = ["HANDOVER_PENDING", "DELIVERED", "COMPLETED", "FAILED", "REJECTED"];
const PAST_DELIVERY = ["DELIVERED", "COMPLETED", "FAILED", "REJECTED"];

// What the server state proves is done. Steps it cannot see (preview, cancel, impact) come from
// the runs made in this browser, and any later step being done implies the earlier ones are too.
function stepsDone(status, ran) {
  const a = status?.allocations || [];
  const all = (f) => a.length > 0 && a.every(f);
  const seen = {
    register: !!status?.started,
    allocate: a.length > 0,
    accept: all((x) => x.accepted),
    assign: all((x) => x.volunteer),
    pickup: all((x) => PAST_PICKUP.includes(x.state)),
    deliver: all((x) => PAST_DELIVERY.includes(x.state) || x.acceptedMeals != null),
  };
  let last = -1;
  STEPS.forEach(([k], i) => {
    if (seen[k] || ran.includes(k)) last = i;
  });
  return last + 1;
}

const RAN_KEY = "annsetu-rescue-steps";
function readRan() {
  try {
    return JSON.parse(sessionStorage.getItem(RAN_KEY)) || {};
  } catch {
    return {};
  }
}

function GuidedSteps({ status, ran, busy, run }) {
  const done = stepsDone(status, ran);
  const finished = done === STEPS.length;
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-extrabold text-forest">
          <T>Guided steps</T>
        </h2>
        <p className="tabular text-sm font-semibold text-charcoal-70">
          {done} / {STEPS.length} <T>done</T>
        </p>
      </div>
      <div
        className="mt-3 h-1.5 overflow-hidden rounded-full bg-ivory-200"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={STEPS.length}
        aria-valuenow={done}
        aria-label="Guided steps progress"
      >
        <div
          className="h-full rounded-full bg-marigold transition-[width] duration-300"
          style={{ width: `${(done / STEPS.length) * 100}%` }}
        />
      </div>
      <ol className="mt-4">
        {STEPS.map(([k, t, d], i) => {
          const state = i < done ? "done" : i === done ? "next" : "later";
          const last = i === STEPS.length - 1;
          return (
            <li key={k} className="relative flex gap-3" aria-current={state === "next" ? "step" : undefined}>
              {!last && (
                <span
                  aria-hidden="true"
                  className={`absolute left-[13px] top-7 bottom-0 w-0.5 ${i < done ? "bg-forest" : "bg-ivory-300"}`}
                />
              )}
              <span
                aria-hidden="true"
                className={`relative z-10 grid h-7 w-7 shrink-0 place-items-center rounded-full text-[13px] font-extrabold tabular ${
                  state === "done"
                    ? "bg-forest text-white"
                    : state === "next"
                      ? "bg-marigold text-forest-900 ring-4 ring-marigold-100"
                      : "border-2 border-ivory-300 bg-white text-charcoal-70"
                }`}
              >
                {state === "done" ? <Check size={15} strokeWidth={3} /> : i + 1}
              </span>
              <div className={`min-w-0 flex-1 ${last ? "" : "pb-4"}`}>
                <p
                  className={`pt-0.5 leading-snug ${
                    state === "next" ? "font-extrabold text-charcoal" : "font-semibold text-charcoal-70"
                  }`}
                >
                  <span className="sr-only">{state === "done" ? "Done: " : state === "next" ? "Next: " : ""}</span>
                  <T>{t}</T>
                </p>
                {state === "next" && (
                  <>
                    <p className="mt-1 text-sm text-charcoal-70">
                      <T>{d}</T>
                    </p>
                    <Btn size="sm" className="mt-3" disabled={!!busy} onClick={() => run(k)}>
                      {busy === k ? (
                        "Running…"
                      ) : (
                        <>
                          <T>Run step</T> {i + 1}
                        </>
                      )}
                    </Btn>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {finished && (
        <p className="mt-4 rounded-lg bg-forest-50 px-3 py-2 text-sm font-semibold text-forest">
          <T>Rescue complete. Reset the demo to run it again.</T>
        </p>
      )}
    </Card>
  );
}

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
  // Steps run in this tab, per scenario donation, kept across reloads (the server can't see them all).
  const [ranBy, setRanBy] = useState(readRan);
  const ran = ranBy[status?.donationId] || [];
  const markRan = (id, keys) =>
    setRanBy((all) => {
      const next = { [id]: [...new Set([...(all[id] || []), ...keys])] };
      try {
        sessionStorage.setItem(RAN_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  const run = async (action) => {
    setBusy(action);
    try {
      const r = await api("/demo/scenario", { method: "POST", body: { action } });
      setLog((l) => [{ title: r.title, lines: r.lines, ok: true, at: new Date() }, ...l]);
      if (r.status?.donationId) markRan(r.status.donationId, action === "run_all" ? STEPS.map(([k]) => k) : [action]);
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
    setRanBy({});
    try {
      sessionStorage.removeItem(RAN_KEY);
    } catch {}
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
          <GuidedSteps status={status} ran={ran} busy={busy} run={run} />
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
              <p className="text-charcoal-70">Not started yet. Run step 1 to register the food.</p>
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
