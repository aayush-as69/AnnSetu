"use client";
import { Kitchens } from "./Tools";
import { Empty } from "./ui";
import * as D from "./views/donor";
import * as N from "./views/ngo";
import * as V from "./views/volunteer";
import * as A from "./views/admin";

const R = {
  donor: {
    kitchens: () => <Kitchens />,
    "": () => <D.DonorDashboard />,
    new: (id) => <D.CreateDonation fromId={id} />,
    active: () => <D.DonationList scope="active" />,
    history: () => <D.DonationList scope="history" />,
    impact: () => <D.ImpactReports />,
    map: () => <A.MapForRole />,
    track: (id) => <D.Tracking id={id} />,
  },
  ngo: {
    "": () => <N.NgoDashboard />,
    review: () => <N.NgoReview />,
    incoming: () => <N.NgoIncoming />,
    confirm: () => <N.NgoConfirm />,
    demand: () => <N.NgoDemand />,
    capacity: () => <N.NgoCapacity />,
    history: () => <N.NgoHistory />,
    map: () => <A.MapForRole />,
  },
  volunteer: {
    "": () => <V.VolDashboard />,
    nearby: () => <V.VolNearby />,
    mission: () => <V.VolMission />,
    pickup: () => <V.VolMission section="pickup" />,
    navigation: () => <V.VolMission section="navigation" />,
    delivery: () => <V.VolMission section="delivery" />,
    history: () => <V.VolHistory />,
    map: () => <A.MapForRole />,
  },
  admin: {
    "": () => <A.AdminOps />,
    map: () => <A.AdminMap />,
    donations: () => <A.AdminDonations />,
    donation: (id) => <A.AdminDonationDetail id={id} />,
    verification: () => <A.AdminVerification />,
    leads: () => <A.AdminLeads />,
    messages: () => <A.AdminMessages />,
    safety: () => <A.AdminSafety />,
    volunteers: () => <A.AdminVolunteers />,
    disputes: () => <A.AdminDisputes />,
    analytics: () => <A.AdminAnalytics />,
    audit: () => <A.AdminAudit />,
    system: () => <A.AdminSystem />,
  },
};

export default function ViewRouter({ role, view }) {
  const [name = "", id] = view;
  const render = R[role]?.[name];
  if (!render) return <Empty title="Page not found">This page does not exist for your role.</Empty>;
  return render(id);
}
