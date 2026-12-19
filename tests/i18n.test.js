// Hindi coverage for the NGO and volunteer flows, and server rendering in the chosen language.
import { describe, it, expect } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import fs from "node:fs";
import en from "@/lib/i18n/en";
import hi from "@/lib/i18n/hi";
import { flatKeys, lookup, translate } from "@/lib/i18n";
import { LocaleProvider } from "@/components/Language";
import { NgoReview, NgoConfirm } from "@/components/views/ngo";
import { VolMission } from "@/components/views/volunteer";
import { AllocationCard } from "@/components/views/shared";
import { Slip } from "@/components/Slip";

const placeholders = (s) => (s.match(/\{\w+\}/g) || []).sort().join(",");

describe("dictionary parity", () => {
  for (const ns of ["ngo", "volunteer"]) {
    it(`every ${ns}.* key in en.js exists in hi.js with the same placeholders`, () => {
      const keys = flatKeys(en, ns);
      expect(keys.length).toBeGreaterThan(20);
      const missing = keys.filter((k) => !lookup(hi, k));
      expect(missing).toEqual([]);
      const mismatched = keys.filter((k) => placeholders(lookup(en, k)) !== placeholders(lookup(hi, k)));
      expect(mismatched).toEqual([]);
    });
  }
  it("covers the shared strings the NGO and volunteer screens use", () => {
    const missing = flatKeys(en, "common")
      .concat(flatKeys(en, "nav"))
      .filter((k) => !lookup(hi, k));
    expect(missing).toEqual([]);
  });
  it("t() interpolates, falls back to English, then to the key", () => {
    expect(translate("hi", "ngo.review.accept", { meals: 90 })).toBe("90 भोजन स्वीकार करें");
    expect(translate("en", "ngo.review.accept", { meals: 90 })).toBe("Accept 90 meals");
    expect(translate("hi", "no.such.key")).toBe("no.such.key");
  });
  it("NGO and volunteer views have no hard-coded English sentences left", () => {
    for (const f of ["src/components/views/ngo.jsx", "src/components/views/volunteer.jsx"]) {
      const src = fs.readFileSync(f, "utf8");
      // Text between tags that starts with a capital letter and has a space, e.g. >Accept meals<
      expect(src.match(/>\s*[A-Z][a-z]+ [a-z][^<{]*</g) || []).toEqual([]);
      expect(src.match(/(?:title|sub|label|success|description|confirmLabel)="[A-Z]/g) || []).toEqual([]);
    }
  });
});

const alloc = {
  id: 7,
  state: "RESERVED",
  meals: 40,
  distanceKm: 3.2,
  etaMinutes: 12,
  reservedUntil: "2026-12-18T17:30:00Z",
  recipientAcceptedAt: null,
  donation: { title: "Dal makhani and rice", useByAt: "2026-12-18T19:00:00Z", pickupArea: "Alpha 1" },
  donor: { name: "Sharma Banquets" },
  recipient: { name: "Udaan Shelter", area: "Knowledge Park" },
  volunteer: null,
};

function render(lang, el, seed = {}) {
  const qc = new QueryClient();
  for (const [k, v] of Object.entries(seed)) qc.setQueryData([k], v);
  return renderToStaticMarkup(h(QueryClientProvider, { client: qc }, h(LocaleProvider, { lang }, el)));
}

describe("server render in Hindi", () => {
  it("renders the NGO review screen in Hindi, body text and buttons included", () => {
    const html = render("hi", h(NgoReview), {
      "/allocations?states=RESERVED,VOLUNTEER_ASSIGNED,REASSIGNING": { allocations: [alloc] },
    });
    expect(html).toContain("आवंटन समीक्षा");
    expect(html).toContain("40 भोजन स्वीकार करें");
    expect(html).toContain("अस्वीकार करें");
    expect(html).toContain("स्वीकार करने की अंतिम सीमा");
    expect(html).toContain("आरक्षित"); // status pill
    expect(html).not.toMatch(/Accept 40 meals|Allocation review|Acceptance due/);
  });
  it("renders empty states and the volunteer mission screen in Hindi", () => {
    expect(render("hi", h(NgoConfirm), { "/allocations?states=HANDOVER_PENDING": { allocations: [] } })).toContain(
      "पुष्टि के लिए कोई डिलीवरी नहीं",
    );
    const mission = render("hi", h(VolMission, { section: "pickup" }), {
      "/allocations?states=VOLUNTEER_ASSIGNED,PICKUP_CONFIRMED,IN_TRANSIT,HANDOVER_PENDING": {
        allocations: [{ ...alloc, state: "VOLUNTEER_ASSIGNED" }],
      },
    });
    expect(mission).toContain("पिकअप की पुष्टि करें");
    expect(mission).toContain("अभी नहीं उठा सकते");
    expect(mission).not.toMatch(/Confirm pickup|Donor's code/);
  });
  it("keeps English as the default and for shared pieces", () => {
    expect(render("en", h(AllocationCard, { a: alloc }))).toContain("Acceptance due");
    const slip = render("hi", h(Slip, { title: "Dal", meals: 40, state: "IN_TRANSIT", useByAt: null }));
    expect(slip).toContain("प्राप्तकर्ता की ओर रास्ते में");
    expect(slip).toContain("बना");
  });
});

describe("navigation labels", () => {
  it("never shows a raw key for an NGO or volunteer page without a translation", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("src/components/AppShell.jsx", "utf8");
    expect(src).toMatch(/label === key \? fallback : label/);
  });
});
