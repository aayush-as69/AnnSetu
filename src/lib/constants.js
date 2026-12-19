export const FSSAI_GUIDANCE = {
  regulationName:
    "Food Safety and Standards (Recovery and Distribution of Surplus Food) Regulations, 2019 (enforced 1 July 2020)",
  initiative: "FSSAI Save Food, Share Food, Share Joy / Indian Food Sharing Alliance (IFSA)",
  disclaimer:
    "Software-based eligibility screening is not a substitute for professional food-safety inspection. All numeric hold times and temperature checks in demonstration mode are illustrative operational rules pending validation by an FSSAI-certified auditor.",
  schedule1Requirements: [
    "Surplus food must be donated before spoilage or expiry and must never be unsafe for human consumption.",
    "Unfit food must be segregated and clearly marked 'Food for Disposal'.",
    "Surplus food distribution agencies must register on the FSSAI FoSCoS portal and maintain clean transport, storage, and reheating facilities.",
    "Food handlers and volunteers in direct contact with food must undergo health and hygiene training (FoSTaC).",
  ],
  schedule2TraceabilityFields: [
    "Donor organisation name, address & FSSAI registration (where applicable)",
    "Surplus food distribution organisation name & address",
    "Date and time of preparation / batch details",
    "Food item categories, dietary & allergen declarations",
    "Recorded temperature & storage condition at handover",
    "Quantity donated, quantity accepted, quantity rejected, and distribution locality",
  ],
};

export const SUBSCRIPTION_TIERS = [
  {
    id: "community",
    name: "Community",
    priceInr: 0,
    billingLabel: "Free forever",
    audience: "Verified NGOs, Shelters & Volunteers",
    hypothesisNote: "Core civic network access",
    features: [
      "Receiving capacity & demand management",
      "Real-time incoming rescue alerts",
      "QR/OTP verified handover receipts",
      "FSSAI Schedule 2 traceability ledger",
    ],
  },
  {
    id: "starter",
    name: "Starter",
    priceInr: 499,
    billingLabel: "INR 499 / month (commercial hypothesis)",
    audience: "Independent restaurants & cafes",
    hypothesisNote: "Unvalidated commercial hypothesis",
    features: [
      "Scheduled evening surplus pickup windows",
      "Automated NGO matching & dispatch",
      "Monthly donation & weight ledger (CSV)",
      "Basic staff handover OTP workflow",
    ],
  },
  {
    id: "professional",
    name: "Professional",
    priceInr: 1499,
    billingLabel: "INR 1,499 / month (commercial hypothesis)",
    audience: "Larger restaurants & banquet kitchens",
    hypothesisNote: "Unvalidated commercial hypothesis",
    features: [
      "Multi-batch split allocations (1-to-many)",
      "Priority volunteer recovery & reassignment",
      "Brandable CSR & sustainability reports (CSV/PDF)",
      "Thermal & safety audit log export",
    ],
  },
  {
    id: "hospitality",
    name: "Hospitality",
    priceInr: 4999,
    billingLabel: "INR 4,999 / month (commercial hypothesis)",
    audience: "Hotels, convention halls & large caterers",
    hypothesisNote: "Unvalidated commercial hypothesis",
    features: [
      "Multi-kitchen venue coordination",
      "Dedicated late-night wedding rescue SLA",
      "Audit-ready compliance & receipt packets",
      "Role-based kitchen supervisor accounts",
    ],
  },
  {
    id: "enterprise",
    name: "Enterprise",
    priceInr: null,
    billingLabel: "Custom pricing (commercial hypothesis)",
    audience: "Hotel chains, corporate campuses & tech parks",
    hypothesisNote: "Unvalidated commercial hypothesis",
    features: [
      "Multi-city Delhi NCR campus dashboard",
      "REST API & webhook ERP integration",
      "Custom FSSAI auditor review workflows",
      "Dedicated operational escalation desk",
    ],
  },
];
