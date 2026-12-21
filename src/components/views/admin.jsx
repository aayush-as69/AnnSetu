"use client";
import { Cover } from "../Overview";
import dynamic from "next/dynamic";
import { useQ } from "@/lib/api";
import { Card, Empty, Loading, Notice, PageHeader, Pill, Stat } from "../ui";
import { AllocationCard, MetricsGrid, Timeline, useMetrics } from "./shared";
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
        <section aria-labelledby="ops-action">
          <h2 id="ops-action" className="section-label">
            Needs attention
          </h2>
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
            <Stat
              href="/admin/map"
              label="Active rescues"
              value={act?.allocations?.length}
              sub="Allocations in flight"
            />
          </div>
        </section>
        <section aria-labelledby="ops-totals">
          <h2 id="ops-totals" className="section-label">
            Totals so far
          </h2>
          <MetricsGrid m={m} compact />
        </section>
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

export { AdminVerification } from "./admin-verification";
export { AdminSafety, AdminVolunteers, AdminDisputes } from "./admin-people";
export { AdminAnalytics, AdminAudit, AdminSystem } from "./admin-system";
export { AdminLeads, AdminMessages } from "./admin-inbox";
