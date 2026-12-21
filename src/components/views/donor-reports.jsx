"use client";
// Monthly CSR statements and the impact report for a donor.
import { Download } from "lucide-react";
import { useQ, usePagedAllocations, fmtDateTime } from "@/lib/api";
import { Btn, Empty, Loading, PageHeader, Table, Td } from "../ui";
import { BasisNote, DownloadLinks, useMetrics } from "./shared";
import { ImpactBoard } from "../Overview";

// Monthly statements for CSR records: one PDF per closed IST month with confirmed handovers.
function Statements() {
  const { data } = useQ("/csr", { refetch: false });
  return (
    <section>
      <h2 className="mb-1 text-lg font-extrabold text-forest">Monthly statements</h2>
      <p className="mb-3 text-[15px] text-charcoal-70">
        For your CSR records: meals per kitchen, who received them and when. A new one appears on the 1st of each month{" "}
        and is emailed to you when email is set up.
      </p>
      {!data ? (
        <Loading kind="list" />
      ) : data.items.length ? (
        <ul className="divide-y divide-ivory-300 rounded-lg border border-ivory-300 bg-white">
          {data.items.map((x) => (
            <li key={x.month} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className="font-semibold tabular">
                {new Date(`${x.month}-15T00:00:00Z`).toLocaleString("en-IN", {
                  month: "long",
                  year: "numeric",
                  timeZone: "UTC",
                })}{" "}
                · {x.summary.accepted} verified meals
              </span>
              <Btn as="a" size="sm" variant="ghost" href={`/api/csr?month=${x.month}`}>
                <Download size={15} aria-hidden="true" /> PDF
              </Btn>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No statements yet">
          Your first statement appears after a month with confirmed handovers ends.
        </Empty>
      )}
    </section>
  );
}

export function ImpactReports() {
  const { data: m } = useMetrics();
  const list = usePagedAllocations("states=COMPLETED");
  return (
    <>
      <PageHeader
        title="Impact reports"
        sub="Track verified meals, delivery times and the communities you serve."
        actions={<DownloadLinks />}
      />
      <div className="space-y-6">
        <ImpactBoard m={m} />
        <BasisNote m={m} />
        <Statements />
        <section>
          <h2 className="mb-3 text-lg font-extrabold text-forest">Delivery receipts</h2>
          {/* Phones get one card per receipt; the five-column table needs a wider screen. */}
          <ul className="grid gap-3 sm:hidden">
            {(list.rows || []).map((a) => (
              <li key={a.id} className="card p-4">
                <div className="flex items-start justify-between gap-3">
                  <p className="font-extrabold leading-snug">{a.donation.title}</p>
                  <p className="tabular shrink-0 font-extrabold">
                    {a.acceptedMeals} / {a.meals}
                  </p>
                </div>
                <p className="mt-1 text-[15px] text-charcoal-70">{a.recipient.name}</p>
                <div className="mt-2 flex items-center justify-between gap-3 text-sm text-charcoal-70">
                  <span>{fmtDateTime(a.completedAt)}</span>
                  {a.receiptNo && (
                    <a
                      className="font-bold text-marigold-700 underline"
                      href={`/api/receipts/${a.id}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {a.receiptNo}
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden sm:block">
            <Table head={["Date", "Food", "Recipient", "Accepted", "Receipt"]}>
              {(list.rows || []).map((a) => (
                <tr key={a.id}>
                  <Td>{fmtDateTime(a.completedAt)}</Td>
                  <Td>{a.donation.title}</Td>
                  <Td>{a.recipient.name}</Td>
                  <Td className="tabular">
                    {a.acceptedMeals} / {a.meals}
                  </Td>
                  <Td>
                    {a.receiptNo ? (
                      <a
                        className="font-bold text-forest underline"
                        href={`/api/receipts/${a.id}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {a.receiptNo}
                      </a>
                    ) : (
                      "—"
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          </div>
          {list.more && (
            <Btn variant="ghost" size="sm" className="mt-3" disabled={list.loading} onClick={list.loadMore}>
              Show older receipts
            </Btn>
          )}
        </section>
      </div>
    </>
  );
}
