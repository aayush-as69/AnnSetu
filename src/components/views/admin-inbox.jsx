"use client";
// Quick reports from people without accounts, and contact messages.
import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import Link from "next/link";
import { api, useAction, useQ, fmtDateTime } from "@/lib/api";
import { Btn, Card, Empty, Loading, PageHeader } from "../ui";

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
