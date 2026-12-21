"use client";
// Reviewing organisation and volunteer documents.
import { useState } from "react";
import { useAction, useQ, fmtDateTime } from "@/lib/api";
import { FileText, Lock, ShieldCheck } from "lucide-react";
import { Btn, Card, Empty, Input, Loading, PageHeader } from "../ui";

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
            {seen ? <ShieldCheck size={16} aria-hidden="true" /> : <Lock size={15} aria-hidden="true" />}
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
          className="rounded-xl border border-ivory-300 bg-ivory"
          onToggle={(e) => e.currentTarget.open && onOpen(x.docKey)}
        >
          <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 px-3 py-2 font-bold text-forest">
            <FileText size={16} aria-hidden="true" className="text-marigold-700" />
            Open {DOC[x.docKind] || "document"}
            {seen ? (
              <span className="rounded-full bg-leaf-100 px-2 py-0.5 text-[13px] text-leaf-700">Opened</span>
            ) : (
              <span id={`why-${x.id}`} className="text-sm font-normal text-charcoal-70">
                Open it to unlock Verify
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
