import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { it, expect, vi } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Timeline, AllocationCard, MetricsGrid, VerificationBanner } from "@/components/views/shared";
import { Field, Loading } from "@/components/ui";
import { Cover, DonationSlip } from "@/components/Overview";
import { LoginForm, RegisterForm, ForgotForm, ResetForm, ContactForm, DemoEntry } from "@/components/AuthForms";
const search = vi.hoisted(() => new URLSearchParams());
vi.mock("next/navigation", () => ({ useRouter: () => ({}), useSearchParams: () => search }));
const render = (component, props = {}) =>
  renderToStaticMarkup(h(QueryClientProvider, { client: new QueryClient() }, h(component, props)));
const at = "2026-12-20T10:00:00Z";
it("hides internal workflow identifiers from partners and identifies simulated transitions", () => {
  const transitions = [
    {
      id: "one",
      at,
      entityType: "allocation",
      from: "RESERVED",
      to: "COMPLETED",
      actorType: "demo-orchestrator",
      correlationId: "internal-id",
      evidence: { evidenceKey: "meal.jpg" },
    },
    { id: "two", at, actor: "Coordinator", entityType: "new-kind", to: "RESERVED" },
  ];
  expect(render(Timeline)).toContain("No transitions");
  const partner = render(Timeline, { transitions });
  expect(partner).toContain("simulated");
  expect(partner).toContain("/api/evidence/meal.jpg");
  expect(partner).toContain("Coordinator");
  expect(partner).not.toContain("internal-id");
  expect(render(Timeline, { transitions, technical: true })).toContain("internal-id");
});
it("limits match scoring to technical views and displays a receipt only after handover", () => {
  const a = {
    id: "food",
    state: "RESERVED",
    meals: 20,
    donation: { title: "Rice", useByAt: at },
    reservedUntil: at,
    donor: { name: "Kitchen Z" },
    recipient: { name: "Shelter B" },
    score: 89,
    explanation: { lines: ["Close by"], parts: { distance: 20 }, degradedRouting: true },
  };
  const proposal = render(AllocationCard, { a });
  expect(proposal).toContain("Close by");
  expect(proposal).toContain("Kitchen Z");
  expect(proposal).not.toContain("Score 89");
  expect(proposal).not.toContain("/api/receipts/");
  const delivered = render(AllocationCard, {
    a: {
      ...a,
      state: "COMPLETED",
      recipientAcceptedAt: at,
      volunteer: { name: "Driver S" },
      distanceKm: 2,
      etaMinutes: 8,
      delayMinutes: 5,
      delayNote: "Traffic",
      acceptedMeals: 18,
      rejectedMeals: 2,
      rejectionReason: "Broken seal",
      receiptNo: "R-1",
    },
    showDonor: false,
    technical: true,
    children: "View",
  });
  expect(delivered).not.toContain("Kitchen Z");
  for (const text of ["Score 89", "degraded routing", "Traffic", "Broken seal", "/api/receipts/food", "Driver S"])
    expect(delivered).toContain(text);
});
it("distinguishes missing impact data from a measured zero", () => {
  expect(render(MetricsGrid)).toBe("");
  expect(render(MetricsGrid, { m: { counts: {} } })).toContain("n/a");
  expect(
    render(MetricsGrid, {
      m: { counts: {}, estimatedCostPerRescueInr: 0, kgRedistributed: 0, mealsAccepted: 2, mealsRejected: 1 },
    }),
  ).toContain("₹0");
  expect(render(MetricsGrid, { m: {}, compact: true })).not.toContain("Avg delivery time");
});
it("shows verification links for pending or rejected profiles only", () => {
  for (const status of ["verified", null]) expect(render(VerificationBanner, { status })).toBe("");
  for (const status of ["pending", "rejected"])
    for (const kind of ["volunteer", "organisation"])
      expect(render(VerificationBanner, { status, kind })).toContain('href="/verification"');
});
it("wires errors and hints to the matching form control", () => {
  const html = render(Field, {
    id: "phone",
    label: "Phone",
    error: "Invalid",
    hint: "Mobile",
    children: [h("input", { key: 1, id: "phone" }), h("input", { key: 2, id: "other" })],
  });
  expect(html).toContain('aria-describedby="phone-error phone-hint"');
  expect(html.match(/aria-invalid/g)).toHaveLength(1);
  for (const kind of ["stats", "list", "slip"])
    expect(render(Loading, { kind, label: "Fetching" })).toContain('aria-label="Fetching"');
});
it("renders the role-specific action and dated donation tracking link", () => {
  for (const [role, path] of Object.entries({
    donor: "/donor/new",
    ngo: "/ngo/review",
    admin: "/admin/map",
    volunteer: "/volunteer/nearby",
  }))
    expect(render(Cover, { role, title: "Home", sub: "Welcome" })).toContain('href="' + path + '"');
  const d = { id: "d1", title: "Rice", dietary: "veg", mealsTotal: 20, state: "RESERVED" };
  expect(render(DonationSlip, { d })).toContain("/donor/track/d1");
  expect(
    render(DonationSlip, {
      d: {
        ...d,
        state: "COMPLETED",
        itemsDescription: "Rice boxes",
        preparedAt: at,
        useByAt: at,
        allocationSummary: [{ state: "COMPLETED", pickedAt: at, deliveredAt: at }],
      },
    }),
  ).toContain("Rice boxes");
});
it("keeps role-specific registration fields separate and rejects an admin role hint", () => {
  for (const role of ["donor", "ngo", "volunteer", "admin"]) {
    search.set("role", role);
    const html = render(RegisterForm);
    expect(html.includes('name="vehicle"')).toBe(role === "volunteer");
    expect(html.includes('name="orgName"')).toBe(role !== "volunteer");
    expect(html.includes('name="inviteCode"')).toBe(["admin", "donor"].includes(role));
    expect(html).not.toContain('value="admin"');
  }
  search.delete("role");
});
it("separates password entry from recovery, contact and demo access", () => {
  expect(render(LoginForm)).toContain("current-password");
  expect(render(ResetForm)).toContain("new-password");
  expect(render(ForgotForm)).toContain('type="email"');
  expect(render(ContactForm)).toContain('name="message"');
  expect(render(DemoEntry)).not.toContain('type="password"');
});
import { NgoDemand, NgoReview, NgoIncoming, NgoCapacity, NgoConfirm, NgoDashboard } from "@/components/views/ngo";
import { VolNearby, VolMission, VolDashboard } from "@/components/views/volunteer";
import { AdminDonations, AdminDonationDetail } from "@/components/views/admin";
import { CreateDonation } from "@/components/views/donor-create";
it.each([
  NgoDemand,
  NgoReview,
  NgoIncoming,
  NgoCapacity,
  NgoConfirm,
  NgoDashboard,
  VolNearby,
  VolMission,
  VolDashboard,
  AdminDonations,
  AdminDonationDetail,
])("exposes an accessible loading status before data arrives for %s", (component) => {
  const html = render(component, { id: "fixture" });
  expect(html).toContain('role="status"');
  expect(html).not.toContain("undefined");
});
it("shows the donor intake flow before a donation has been selected", () => {
  const html = render(CreateDonation);
  expect(html).toContain("meal");
  expect(html).not.toContain("undefined");
});
