"use client";
// Safety holds, volunteers and disputes that need an operator.
import { useState } from "react";
import { useAction, useQ } from "@/lib/api";
import { Btn, Card, Empty, Field, Loading, PageHeader, Pill, Table, Td, Textarea } from "../ui";
import { AllocationCard } from "./shared";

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
