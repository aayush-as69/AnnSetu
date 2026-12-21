// Static page content for the public site. Claims here are either descriptive of the product
// as built, sourced, or explicitly labelled illustrative.
export const PAGES = {
  about: {
    title: "About AnnSetu",
    lead: "अन्नसेतु — a bridge for food. Built for the AWS × WeMakeDevs Winter Hacks.",
    sections: [
      [
        "Why we are building this",
        "Surplus food is often discovered at the end of an event, when time is shortest. The hard part is not generosity; it is coordination under a clock: who needs it, who can receive it, who can carry it and whether it is still appropriate to serve.",
      ],
      [
        "What this is today",
        "A working prototype with a deterministic allocation engine, a complete rescue lifecycle, role-based access, verified handovers and analytics computed from real records. The greater-Noida and Delhi NCR focus is a starting geography, not a claim of operations.",
      ],
      [
        "What this is not",
        "There are no customers, partners, testimonials or measured impact to report, and none are implied. All demo organisations are fictional. Pricing is a hypothesis. The food-safety policy is illustrative until professionally validated.",
      ],
    ],
  },
  "food-safety": {
    title: "Food safety and compliance",
    lead: "AnnSetu performs software eligibility screening. It does not and cannot certify food as safe.",
    sections: [
      [
        "Policy basis",
        "The screening model is informed by the Food Safety and Standards (Recovery and Distribution of Surplus Food) Regulations, 2019 issued by FSSAI. The regulations require that surplus food is safe, segregated and packed to avoid contamination, handed over early enough to be consumed within shelf life, carried in clean covered containers with date marking, and that prepared food is labelled with its name, source, date of preparation, last date of consumption and veg/non-veg status. Records include food temperature, and refrigerators for surplus food are kept below 7 °C.",
      ],
      [
        "What we deliberately do not invent",
        "The regulations do not specify one universal hours-since-preparation limit. AnnSetu therefore treats the donor-declared last time of consumption as the primary limit, and applies configurable secondary windows (illustrative defaults: hot-held 4 h, ambient 2 h, refrigerated 12 h) that are labelled as illustrative and not professionally validated.",
      ],
      [
        "What screening does",
        "Checks mandatory declarations, flags temperatures outside configured ranges, flags open packaging, compares estimated arrival with the declared last time of consumption and the recipient's operating hours, and blocks dispatch when conditions fail. Missing information creates a hold. Exceptions create a review task for a named human who must record a reason.",
      ],
      [
        "What it never does",
        "A photograph, an AI prediction or a countdown never certifies food. An AI model can only pre-fill draft fields that the donor reviews. Software cannot override eligibility constraints, modify inventory without validation, complete a delivery or verify an organisation.",
      ],
      [
        "Traceability",
        "Each donation keeps preparation and temperature declarations, the screening result with every check, every state transition with actor and reason, verification events and the recipient's accepted/rejected quantities.",
      ],
      [
        "Before real use",
        "A food-safety professional should validate thresholds, labelling and handling procedures for the intended operating context. Reference: FSSAI, Recovery and Distribution of Surplus Food Regulations, 2019 (fssai.gov.in).",
      ],
    ],
  },
  partners: {
    title: "Partner with us",
    lead: "For restaurants, hotels, caterers, corporate cafeterias and event venues that want structured, reportable surplus rescue.",
    sections: [
      [
        "Capabilities (as built)",
        "Organisation analytics, multiple pickup kitchens per organisation, monthly donation reports, CSV and PDF exports, CSR-oriented impact reports, delivery receipts and full rescue history.",
      ],
      ["Cost", "AnnSetu is free for kitchens, NGOs and volunteers during the pilot. No paid plans are sold."],
      [
        "Working with us",
        "We are looking for pilot conversations with kitchens and NGOs in Greater Noida and Delhi NCR, and for a food-safety adviser to validate our policy thresholds. Use the contact page to start a conversation.",
      ],
    ],
  },
  privacy: {
    title: "Privacy",
    lead: "A summary of how this prototype handles personal data.",
    sections: [
      [
        "What we collect",
        "Account details (name, email, hashed password), organisation profile, volunteer profile (vehicle, capacity, coarse area, ID type and last four digits only), donation and delivery records, and an audit trail of actions.",
      ],
      [
        "Data retention (pending legal review)",
        "This is what the software does today, automatically: contact-form messages are deleted 180 days after they arrive. Quick reports (phone number, pin, note) are deleted 180 days after they are sent; if one became a donation, that organisation and donation stay. Sign-in sessions end after 12 hours and expired ones are deleted every night, as are password-reset links once used or expired. Photos and documents that were uploaded but never attached to anything are deleted after 24 hours. Accounts, donations, deliveries, receipts, verification documents and the audit log are kept until an administrator removes them; there is no automatic deletion of these yet, and no self-service account deletion. To ask for your data to be removed, use the contact form. This section has not yet been reviewed by a lawyer.",
      ],
      [
        "Location privacy",
        "Exact addresses of recipients and volunteer positions are visible only to administrators and to parties to a specific delivery, and only while it is active. Everyone else sees coordinates rounded to about one kilometre.",
      ],
      [
        "Optional tools",
        "QR decoding happens on this device. Speech may be processed by your browser provider. WhatsApp alerts go only to a number you entered and opted in for; untick the option to stop them. No payment data is collected.",
      ],
      [
        "Evidence",
        "Photographs are stored privately and are served only through an authorised route. File type and size are checked before storage.",
      ],
      ["Demo data", "Demo mode uses fictional data stored separately from production records."],
      [
        "Status",
        "This is a hackathon prototype and this page is a plain-language summary, not a reviewed legal policy. A formal policy aligned with the Digital Personal Data Protection Act, 2023 is required before real personal data is processed.",
      ],
    ],
  },
  terms: {
    title: "Terms of use",
    lead: "Prototype terms. Not a reviewed legal agreement.",
    sections: [
      ["Prototype status", "AnnSetu is provided for demonstration. It must not be relied on as a food-safety system."],
      [
        "Responsibilities",
        "Donors are responsible for the accuracy of their declarations and for compliance with applicable food-safety law. Recipients decide whether to accept food on delivery. Volunteers must handle food hygienically and follow instructions.",
      ],
      [
        "No guarantees",
        "AnnSetu does not guarantee that food will be matched, collected or delivered, or that any food is safe.",
      ],
      [
        "Payment",
        "AnnSetu is free to use. No plans are sold and no payment details are collected. If paid plans are ever offered, these terms will be updated first and nobody will be charged without agreeing to them.",
      ],
    ],
  },
};

export const HOW_IT_WORKS = {
  title: "How AnnSetu works",
  lead: "From a kitchen with extra food to a shelter that needs it, in five clear steps. Every step is recorded, and a person can step in at any point.",
  sections: [
    [
      "1. The kitchen says what it has",
      "How many meals, when they were made, how they are kept and packed, and what is in them. Anything missing puts the donation on hold until it is added, and unusual readings go to a person to check.",
    ],
    [
      "2. We find shelters that can take it",
      "Shelters that are not verified, are full, are closed when the food would arrive, or are too far are left out, with the reason shown. The rest are ranked by how much they need, how close they are and how much time there is.",
    ],
    [
      "3. The meals are split and held",
      "150 meals can go 90 to one shelter and 60 to another. The meals are held for each shelter for a short time, and nobody else can claim them. If a shelter does not answer in time, the food is offered again.",
    ],
    [
      "4. A volunteer picks it up",
      "Volunteers are chosen by distance, vehicle space and track record. If one drops out, another is found and the timing is checked again.",
    ],
    [
      "5. Both ends confirm the handover",
      "The donor and the shelter each enter a one-time code, and the shelter records how much it accepted. Only confirmed deliveries count in the impact numbers.",
    ],
  ],
};

// Engineering detail for readers who want it; kept off the landing page and role screens.
export const ENGINEERING_FAQ = [
  [
    "How are two shelters or volunteers prevented from claiming the same meals?",
    "Allocations and volunteer assignments run inside PostgreSQL transactions with row-level locks (SELECT … FOR UPDATE) and conditional updates. A concurrent duplicate request is rejected with HTTP 409 Conflict, and the client retries with the same idempotency key so a lost response is never applied twice.",
  ],
  [
    "What happens if a volunteer cancels on the way?",
    "The allocation moves to REASSIGNING, the previous pickup code is withdrawn, and the engine searches for another verified volunteer with enough vehicle capacity who can still arrive before the declared use-by time.",
  ],
  [
    "How does matching decide?",
    "Mandatory constraints first remove recipients that cannot take the food (verification, demand, capacity, dietary rules, opening hours, distance, time left, a reachable volunteer). The rest are ranked by a weighted score of demand fit, distance, time margin, reliability, capacity fit and need; administrators can see and change the weights.",
  ],
  [
    "How are addresses protected?",
    "Exact addresses and coordinates are returned only to administrators and to parties of an active delivery. Everyone else receives coordinates rounded to about 1 km, and donation ids are hidden from non-parties.",
  ],
  [
    "Which cloud services run in the demo?",
    "The demo uses PostgreSQL, local evidence storage and in-app notifications. Optional adapters (S3, WhatsApp, email) need separate configuration and are off by default.",
  ],
];
