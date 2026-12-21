"use client";
import { T } from "@/components/Language";
import Link from "next/link";
import { useQ, fmtDateTime } from "@/lib/api";
import { Btn, Empty, LinkBtn, Loading, PageHeader, Pill, Table, Td } from "../ui";
import { DownloadLinks } from "./shared";
import { KitchenHome } from "../Overview";

export const DonorDashboard = KitchenHome;

function DonationTable({ rows, base = "/donor/track" }) {
  return (
    <Table head={["Donation", "Meals", "State", "Allocations", ""]}>
      {rows.map((d) => (
        <tr key={d.id}>
          <Td>
            <p className="font-bold">{d.title}</p>
            <p className="text-sm text-charcoal-70">
              {d.donorName ? `${d.donorName} · ` : ""}
              {fmtDateTime(d.createdAt)}
            </p>
          </Td>
          <Td className="tabular">
            <b>{d.mealsTotal}</b>
            <br />
            <span className="text-sm text-charcoal-70">{d.mealsAvailable} unallocated</span>
          </Td>
          <Td>
            <Pill state={d.state} />
            {d.holdReason && <p className="mt-1 max-w-xs text-sm text-terracotta-700">{d.holdReason}</p>}
          </Td>
          <Td className="text-sm">
            {d.allocationSummary.length
              ? d.allocationSummary.map((a) => (
                  <div key={a.id}>
                    <span className="tabular">{a.meals}</span> · <Pill state={a.state} />
                  </div>
                ))
              : "—"}
          </Td>
          <Td>
            <Link className="font-bold text-forest underline" href={`${base}/${d.id}`}>
              Track
            </Link>
          </Td>
        </tr>
      ))}
    </Table>
  );
}
export { DonationTable };

export function DonationList({ scope }) {
  const { data } = useQ(`/donations?scope=${scope}`);
  return (
    <>
      <PageHeader
        title={scope === "active" ? "Active donations" : "Donation history"}
        sub={
          scope === "active"
            ? "Donations that are still being screened, matched or delivered."
            : "Completed, cancelled, rejected and expired donations."
        }
        actions={
          scope === "history" ? (
            <DownloadLinks />
          ) : (
            <Btn as={Link} href="/donor/new">
              New donation
            </Btn>
          )
        }
      />
      {!data ? (
        <Loading />
      ) : data.donations.length === 0 ? (
        <Empty
          title={scope === "active" ? "No active donations" : "No finished donations yet"}
          action={
            scope === "active" ? (
              <LinkBtn href="/donor/new" size="sm">
                <T>Create donation</T>
              </LinkBtn>
            ) : null
          }
        >
          {scope === "active"
            ? "When you submit food, it is checked and matched straight away. You’ll follow each step here."
            : "Delivered, cancelled and expired donations move here, with receipts for completed ones."}
        </Empty>
      ) : (
        <DonationTable rows={data.donations} />
      )}
    </>
  );
}

export { CreateDonation } from "./donor-create";
export { Tracking } from "./donor-tracking";
export { ImpactReports } from "./donor-reports";
