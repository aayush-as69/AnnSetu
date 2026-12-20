"use client";
// Tracking one donation: its allocations, handovers, codes and disputes.
import { T } from "@/components/Language";
import { useState } from "react";
import { useAction, useQ, fmtDateTime, toLocalInput } from "@/lib/api";
import {
  useReasonSheet,
  Btn,
  LinkBtn,
  Card,
  Empty,
  Field,
  Input,
  Loading,
  Notice,
  PageHeader,
  Pill,
  Select,
  Stat,
} from "../ui";
import { AllocationCard, CodeBox, Timeline } from "./shared";

const CHECK_LABEL = { pass: "Passed", fail: "Failed", missing: "Missing", review: "Needs review" };

const DONOR_DISPUTE_REASONS = [
  "The volunteer collected fewer meals than recorded",
  "Nobody came to collect",
  "The wrong person tried to collect",
  "Something else went wrong at pickup",
];

export function Tracking({ id }) {
  const [sheet, ask] = useReasonSheet();
  const { data, error } = useQ(`/donations/${id}`, { refetch: 60000 });
  const { run, busy } = useAction();
  const [patch, setPatch] = useState({});
  const [note, setNote] = useState("");
  if (error) return <Notice tone="bad">{error.message}</Notice>;
  if (!data) return <Loading />;
  const { donation: d, allocations, transitions, conservation } = data;
  const draft = d.state === "DRAFT";
  const missing = draft || (d.state === "ON_HOLD" && d.holdKind === "missing_info");
  const checks = d.screening?.checks || [];
  return (
    <>
      {sheet}
      <PageHeader
        title={d.title}
        eyebrow="Delivery tracking"
        sub={`${d.mealsTotal} meals · prepared ${fmtDateTime(d.preparedAt)} · use by ${fmtDateTime(d.useByAt)}`}
        actions={
          <>
            <Pill state={d.state} />
            {d.state !== "DRAFT" && (
              <LinkBtn href={`/donor/new/${d.id}`} variant="ghost" size="sm">
                <T>Donate this again</T>
              </LinkBtn>
            )}
            {[
              "DRAFT",
              "ELIGIBLE",
              "MATCHING",
              "PARTIALLY_ALLOCATED",
              "RESERVED",
              "VOLUNTEER_ASSIGNED",
              "ON_HOLD",
            ].includes(d.state) && (
              <Btn
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={async () =>
                  (await ask({
                    title: "Cancel this donation?",
                    description: "Any reserved meals are released and recipients are told.",
                    reasons: [],
                    allowOther: false,
                    confirmLabel: "Cancel donation",
                    cancelLabel: "Keep it",
                    tone: "danger",
                  })) && run(`/donations/${id}/actions`, { action: "cancel" }, { success: "Donation cancelled" })
                }
              >
                Cancel donation
              </Btn>
            )}
          </>
        }
      />
      <div className="space-y-6">
        {draft && (
          <Btn
            disabled={busy || Object.keys(patch).length > 0}
            onClick={() => run(`/donations/${id}/actions`, { action: "submit" }, { success: "Submitted" })}
          >
            Submit for screening
          </Btn>
        )}
        {d.state === "ON_HOLD" && (
          <Notice tone="warn">
            <b>On hold:</b> {d.holdReason}
          </Notice>
        )}
        {d.state === "REJECTED" && (
          <Notice tone="bad">
            <b>Rejected:</b> {d.holdReason}
          </Notice>
        )}
        {missing && (
          <Card className="space-y-3 p-5">
            <h2 className="font-extrabold text-forest">Supply the missing information</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              {draft && (
                <>
                  <p>Save changes and finish donor verification before submitting.</p>
                  {Object.entries({
                    storage: ["hot_held", "refrigerated", "ambient"],
                    dietary: ["veg", "nonveg", "jain", "mixed"],
                  }).map(([k, list]) => (
                    <Field key={k} id={k} label={k}>
                      <Select
                        id={k}
                        value={patch[k] ?? d[k] ?? ""}
                        onChange={(e) => setPatch({ ...patch, [k]: e.target.value })}
                      >
                        <option disabled value="">
                          Choose
                        </option>
                        {list.map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </Select>
                    </Field>
                  ))}
                  {["pickupFrom", "pickupUntil"].map((k) => (
                    <Field key={k} id={k} label={k}>
                      <Input
                        id={k}
                        type="datetime-local"
                        defaultValue={d[k] ? toLocalInput(new Date(d[k])) : ""}
                        onChange={(e) =>
                          setPatch({ ...patch, [k]: e.target.value ? new Date(e.target.value).toISOString() : null })
                        }
                      />
                    </Field>
                  ))}
                </>
              )}
              <Field label="Temperature (°C)" id="mt">
                <Input
                  id="mt"
                  type="number"
                  step="0.1"
                  onChange={(e) =>
                    setPatch((p) => ({ ...p, tempC: e.target.value === "" ? undefined : Number(e.target.value) }))
                  }
                />
              </Field>
              <Field label="Prepared at" id="mp">
                <Input
                  id="mp"
                  type="datetime-local"
                  onChange={(e) =>
                    setPatch((p) => ({
                      ...p,
                      preparedAt: e.target.value ? new Date(e.target.value).toISOString() : undefined,
                    }))
                  }
                />
              </Field>
              <Field label="Use by" id="mu">
                <Input
                  id="mu"
                  type="datetime-local"
                  onChange={(e) =>
                    setPatch((p) => ({
                      ...p,
                      useByAt: e.target.value ? new Date(e.target.value).toISOString() : undefined,
                    }))
                  }
                />
              </Field>
              <Field label="Allergens (comma-separated, or 'none')" id="ma">
                <Input
                  id="ma"
                  onChange={(e) =>
                    setPatch((p) => ({
                      ...p,
                      allergens:
                        e.target.value.trim().toLowerCase() === "none"
                          ? []
                          : e.target.value
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean),
                    }))
                  }
                />
              </Field>
              <Field label="Packaging" id="mk">
                <Select
                  id="mk"
                  defaultValue=""
                  onChange={(e) => setPatch((p) => ({ ...p, packaging: e.target.value || undefined }))}
                >
                  <option value="">Unchanged</option>
                  <option value="sealed">Sealed</option>
                  <option value="covered_containers">Covered containers</option>
                  <option value="open">Open</option>
                </Select>
              </Field>
            </div>
            <Btn
              disabled={busy || !Object.keys(patch).length}
              onClick={() =>
                run(
                  `/donations/${id}/actions`,
                  { action: "update", patch },
                  { success: draft ? "Draft saved" : "Updated; re-screening" },
                ).then((out) => {
                  if (out) setPatch({});
                })
              }
            >
              {draft ? "Save draft" : "Update and re-screen"}
            </Btn>
          </Card>
        )}
        <div className="grid gap-4 sm:grid-cols-4">
          <Stat label="Total" value={conservation.total} />
          <Stat label="Reserved / moving" value={conservation.allocated} />
          <Stat label="Unallocated" value={conservation.available} />
          <Stat label="Written off" value={conservation.writtenOff} sub="Shortfalls / unmatched at close" />
        </div>
        <section>
          <h2 className="mb-3 text-lg font-extrabold text-forest">Allocations</h2>
          {!allocations.length ? (
            <Empty title="No allocations yet">
              {d.matchSummary
                ? `Last matching run found ${d.matchSummary.ranked.length} eligible recipient(s).`
                : "Allocations appear after screening and matching."}
            </Empty>
          ) : (
            <div className="space-y-3">
              {allocations.map((a) => (
                <AllocationCard key={a.id} a={a} showDonor={false}>
                  {a.state === "VOLUNTEER_ASSIGNED" && (
                    <div className="w-full">
                      <p className="mb-2 text-sm">
                        Show this one-time code to <b>{a.volunteer?.name}</b> only after checking their identity.
                      </p>
                      <CodeBox allocationId={a.id} kind="pickup" label="Pickup verification code" />
                    </div>
                  )}
                  {["PICKUP_CONFIRMED", "IN_TRANSIT", "HANDOVER_PENDING", "DELIVERED", "COMPLETED"].includes(
                    a.state,
                  ) && (
                    <Btn
                      variant="danger"
                      size="sm"
                      onClick={async () => {
                        const r = await ask({
                          title: "Report a problem",
                          description: "An AnnSetu administrator reviews every report.",
                          reasons: DONOR_DISPUTE_REASONS,
                          minLength: 5,
                          confirmLabel: "Report problem",
                          tone: "danger",
                        });
                        if (r)
                          run(
                            `/allocations/${a.id}/actions`,
                            { action: "dispute", reason: r },
                            { success: "Dispute opened" },
                          );
                      }}
                    >
                      Report a problem
                    </Btn>
                  )}
                </AllocationCard>
              ))}
            </div>
          )}
        </section>
        {d.matchSummary && (
          <section>
            <h2 className="mb-3 text-lg font-extrabold text-forest">Who gets the food, and why</h2>
            <Card className="space-y-3 p-4 text-[15px]">
              {d.matchSummary.ranked.map((r) => (
                <div key={r.orgId}>
                  <p className="font-bold text-forest">{r.name}</p>
                  <ul className="list-disc pl-5">
                    {r.explanation.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {d.matchSummary.excluded.map((e) => (
                <p key={e.orgId} className="text-charcoal-70">
                  <b>Not chosen: {e.name}.</b> {e.reasons.join("; ")}
                </p>
              ))}
              <p className="text-xs text-charcoal-70">
                Policy {d.matchSummary.policyVersion}: illustrative thresholds, not professionally validated.
              </p>
            </Card>
          </section>
        )}
        {checks.length > 0 && (
          <section>
            <h2 className="mb-3 text-lg font-extrabold text-forest">Screening checks</h2>
            <Card className="divide-y divide-ivory-300">
              {checks.map((c) => (
                <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[15px]">
                  <span>
                    <b>{c.label}</b> — {c.detail}
                  </span>
                  <Pill state={c.result === "pass" ? "verified" : c.result === "fail" ? "rejected" : "pending"}>
                    {CHECK_LABEL[c.result] || "Checked"}
                  </Pill>
                </div>
              ))}
            </Card>
            <p className="mt-2 text-xs text-charcoal-70">
              Software eligibility screening only. Not a food-safety assessment.
            </p>
          </section>
        )}
        <section>
          <h2 className="mb-3 text-lg font-extrabold text-forest">Traceability timeline</h2>
          <Card className="p-5">
            <Timeline transitions={transitions} />
          </Card>
        </section>
        {!["COMPLETED", "CANCELLED", "REJECTED", "EXPIRED"].includes(d.state) && d.state !== "DRAFT" && (
          <Card className="p-4">
            <h2 className="font-extrabold text-forest">Raise a food-safety concern</h2>
            <div className="mt-2 flex flex-wrap gap-2">
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Describe the concern"
                aria-label="Safety concern"
              />
              <Btn
                variant="danger"
                disabled={busy || note.length < 5}
                onClick={() =>
                  run(
                    `/donations/${id}/actions`,
                    { action: "raise_safety", note },
                    { success: "Donation placed on hold for review" },
                  )
                }
              >
                Place on hold
              </Btn>
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
