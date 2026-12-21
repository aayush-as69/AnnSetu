// Component tests rendered to static HTML in Node (no browser, no extra dependencies).
import { describe, it, expect } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import { Stat, Pill } from "@/components/ui";

describe("palette and stat tiles", () => {
  it("tints stat tiles by semantic tone only, defaulting to neutral", () => {
    expect(renderToStaticMarkup(h(Stat, { label: "Meals offered", value: 10 }))).toContain('data-tone="neutral"');
    for (const tone of ["ok", "warn", "bad"])
      expect(renderToStaticMarkup(h(Stat, { label: "X", value: 1, tone }))).toContain(`data-tone="${tone}"`);
    expect(renderToStaticMarkup(h(Stat, { label: "X", value: 1, tone: "purple" }))).toContain('data-tone="neutral"');
    expect(renderToStaticMarkup(h(Stat, { label: "Queue", value: 3, href: "/admin/safety" }))).toMatch(
      /<a [^>]*href="\/admin\/safety"/,
    );
  });
  it("keeps one palette: no --jade layer, no positional tints, no hex colours in JSX", () => {
    const css = fs.readFileSync("src/app/globals.css", "utf8");
    expect(css).not.toMatch(/--jade/);
    expect(css).not.toMatch(/nth-child\(4n/);
    expect(css).not.toMatch(/\.workspace\s*\{[^}]*--color-forest/);
    const walk = (d) =>
      fs
        .readdirSync(d, { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
    const offenders = walk("src")
      .filter((f) => f.endsWith(".jsx"))
      .filter((f) => /#[0-9a-fA-F]{6}\b/.test(fs.readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
  it("uses palette colours for status pills", () => {
    expect(renderToStaticMarkup(h(Pill, { state: "DISPUTED" }))).toContain("text-terracotta-700");
    expect(renderToStaticMarkup(h(Pill, { state: "ON_HOLD" }))).toContain("text-marigold-700");
  });
});

describe("typography", () => {
  it("self-hosts fonts through next/font and never links Google Fonts", () => {
    const layout = fs.readFileSync("src/app/layout.jsx", "utf8");
    expect(layout).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);
    expect(layout).toMatch(/manrope\.variable/);
    const fonts = fs.readFileSync("src/app/fonts.js", "utf8");
    for (const v of ["--font-manrope", "--font-devanagari", "--font-fraunces"]) expect(fonts).toContain(v);
    for (const f of [
      "manrope-latin-wght-normal.woff2",
      "fraunces-latin-wght-normal.woff2",
      "noto-sans-devanagari-devanagari-wght-normal.woff2",
    ])
      expect(fs.existsSync(`src/app/fonts/${f}`)).toBe(true);
    expect(fs.readFileSync("src/app/(site)/layout.jsx", "utf8")).toMatch(/fraunces\.variable/); // public headings only
  });
  it("uses tabular figures for counts and enlarges Devanagari one step", () => {
    const css = fs.readFileSync("src/app/globals.css", "utf8");
    expect(css).toMatch(/\.stat-value[^{]*\{[^}]*tabular-nums/);
    expect(css).toMatch(/:lang\(hi\)\s*\{[^}]*font-size:\s*1\.0625em/);
  });
});

describe("slip", () => {
  it("shows the four margin steps, empty rules for missing ones, and a countdown that turns urgent under 30 minutes", async () => {
    const { Slip } = await import("@/components/Slip");
    const soon = new Date(Date.now() + 20 * 60000).toISOString();
    const later = new Date(Date.now() + 2 * 3600000).toISOString();
    const html = renderToStaticMarkup(
      h(Slip, {
        title: "Wedding dinner",
        meals: 150,
        summary: "vegetarian",
        state: "VOLUNTEER_ASSIGNED",
        preparedAt: new Date().toISOString(),
        useByAt: soon,
      }),
    );
    for (const step of ["Prepared", "Use by", "Picked up", "Delivered"]) expect(html).toContain(step);
    expect((html.match(/aria-label="not yet"/g) || []).length).toBe(2);
    expect(html).toContain('data-urgent="true"');
    expect(html).toContain("A volunteer is on the way to collect");
    expect(html).not.toContain("VOLUNTEER_ASSIGNED</");
    const calm = renderToStaticMarkup(h(Slip, { title: "Lunch", meals: 40, state: "RESERVED", useByAt: later }));
    expect(calm).toContain('data-urgent="false"');
    const done = renderToStaticMarkup(h(Slip, { title: "Done", meals: 40, state: "COMPLETED", useByAt: soon }));
    expect(done).not.toContain("countdown");
  });
  it("computes countdown text without reading the clock itself", async () => {
    const { countdown } = await import("@/lib/plain");
    const now = Date.parse("2026-12-18T10:00:00Z");
    expect(countdown("2026-12-18T12:05:00Z", now)).toEqual({ text: "2 h 05 min left", urgent: false, passed: false });
    expect(countdown("2026-12-18T10:29:00Z", now)).toMatchObject({ text: "29 min left", urgent: true });
    expect(countdown("2026-12-18T09:59:00Z", now)).toMatchObject({ passed: true, urgent: true });
    expect(countdown(null, now)).toBeNull();
  });
});

describe("plain language on donor, NGO and volunteer screens", () => {
  const JARGON =
    /ridge|score 0\.|SELECT|FOR UPDATE|\b[45]\d\d\b status|VOLUNTEER_ASSIGNED|PICKUP_CONFIRMED|HANDOVER_PENDING|correlation|corr_/;
  const alloc = {
    id: "a1",
    state: "VOLUNTEER_ASSIGNED",
    meals: 90,
    score: 0.684,
    distanceKm: 2.7,
    etaMinutes: 7,
    reservedUntil: new Date().toISOString(),
    recipientAcceptedAt: new Date().toISOString(),
    explanation: {
      lines: ["Requires 90 meals (can take 90 of 150 available)", "2.7 km by estimated road distance"],
      parts: { demandFit: 0.6, distance: 0.8 },
    },
    donation: {
      id: "d1",
      title: "Wedding dinner",
      useByAt: new Date(Date.now() + 3600e3).toISOString(),
      preparedAt: new Date().toISOString(),
    },
    donor: { name: "Anand Vatika" },
    recipient: { name: "Shelter A" },
    volunteer: { name: "Rohit" },
  };
  it("renders cards, reasons, timelines, metrics and the forecast without engineer jargon", async () => {
    const { AllocationCard, Timeline, MetricsGrid } = await import("@/components/views/shared");
    const { Forecast } = await import("@/components/Tools");
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const qc = new QueryClient();
    qc.setQueryData(["/forecast"], { method: "same-weekday average", weeks: 4, meals: 85 });
    const html = [
      renderToStaticMarkup(h(AllocationCard, { a: alloc })),
      renderToStaticMarkup(
        h(Timeline, {
          transitions: [
            {
              id: 1,
              entityType: "allocation",
              from: "RESERVED",
              to: "VOLUNTEER_ASSIGNED",
              actor: "AnnSetu engine",
              reason: "Volunteer assigned",
              correlationId: "corr_abc",
              at: new Date().toISOString(),
            },
          ],
        }),
      ),
      renderToStaticMarkup(
        h(MetricsGrid, {
          m: { mealsOffered: 10, mealsInProgress: 4, mealsAccepted: 6, mealsRejected: 0, counts: {} },
          compact: true,
        }),
      ),
      renderToStaticMarkup(h(QueryClientProvider, { client: qc }, h(Forecast, {}))),
    ]
      .join("\n")
      .replace(/<[^>]+>/g, " ");
    expect(html).not.toMatch(JARGON);
    expect(html).toContain("Best match because");
    expect(html).toContain("Expected surplus today");
    expect(html).toContain("~85 meals");
    expect(html).toContain("In progress now");
    expect(html).toContain("Delivered (verified)");
    expect(html).not.toContain("Meals allocated");
  });
  it("keeps scores and correlation ids for administrators", async () => {
    const { AllocationCard, Timeline } = await import("@/components/views/shared");
    const html =
      renderToStaticMarkup(h(AllocationCard, { a: alloc, technical: true })) +
      renderToStaticMarkup(
        h(Timeline, {
          technical: true,
          transitions: [
            {
              id: 1,
              entityType: "allocation",
              to: "RESERVED",
              correlationId: "corr_abc",
              at: new Date().toISOString(),
              reason: "x",
            },
          ],
        }),
      );
    expect(html).toContain("Score 0.684");
    expect(html).toContain("corr_abc");
  });
  it("forecasts with the same-weekday average of the last four weeks", async () => {
    const { weekdayAverage } = await import("@/lib/engine/planning");
    expect(
      weekdayAverage(
        new Map([
          [7, 80],
          [14, 90],
          [21, 70],
          [28, 100],
          [3, 999],
        ]),
      ),
    ).toMatchObject({ meals: 85, weeks: 4 });
    expect(
      weekdayAverage(
        new Map([
          [7, 80],
          [14, 0],
          [15, 60],
        ]),
      ),
    ).toMatchObject({ meals: 40, weeks: 2 }); // a missing weekday inside history is 0
    expect(
      weekdayAverage(
        new Map([
          [7, 80],
          [10, 50],
        ]),
      ).meals,
    ).toBeNull(); // under two weeks of history
    expect(weekdayAverage(new Map()).meals).toBeNull();
  });
  it("moves the engineering FAQ off the landing page", () => {
    const landing = fs.readFileSync("src/app/(site)/page.jsx", "utf8");
    expect(landing).not.toMatch(/FOR UPDATE|409 Conflict|ACID/);
    expect(fs.readFileSync("src/lib/content.js", "utf8")).toMatch(/FOR UPDATE/);
    expect(fs.existsSync("src/app/(site)/how-it-works/page.jsx")).toBe(true);
  });
});

describe("ReasonSheet", () => {
  it("renders an accessible modal sheet with 48px targets and a disabled confirm until a reason is chosen", async () => {
    const { ReasonSheet } = await import("@/components/ui");
    const html = renderToStaticMarkup(
      h(ReasonSheet, {
        open: true,
        title: "Why can’t you take this food?",
        reasons: ["We are full tonight"],
        confirmLabel: "Reject proposal",
      }),
    );
    expect(html).toMatch(/role="dialog"/);
    expect(html).toMatch(/aria-modal="true"/);
    expect(html).toMatch(/aria-labelledby="reason-sheet-title"/);
    expect(html).toContain("We are full tonight");
    expect(html).toContain("Other (describe)");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Reject proposal<\/button>/);
    expect(html).toMatch(/min-h-12/);
    expect(renderToStaticMarkup(h(ReasonSheet, { open: false, title: "x" }))).toBe("");
    const confirmOnly = renderToStaticMarkup(
      h(ReasonSheet, { open: true, title: "Reset?", reasons: [], allowOther: false, confirmLabel: "Reset scenario" }),
    );
    expect(confirmOnly).not.toMatch(/<button[^>]*disabled[^>]*>Reset scenario/);
  });
  it("leaves no prompt() or confirm() in the source", () => {
    const walk = (d) =>
      fs
        .readdirSync(d, { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
    const hits = walk("src")
      .filter((f) => /\.(jsx?|mjs)$/.test(f))
      .filter((f) => /\b(prompt|confirm)\(/.test(fs.readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
});

describe("form errors", () => {
  it("shows a field's error under it and links it with aria-describedby and aria-invalid", async () => {
    const { Field, Input } = await import("@/components/ui");
    const html = renderToStaticMarkup(
      h(
        Field,
        { label: "Title", id: "title", error: "Too short", hint: "At least 3 characters." },
        h(Input, { id: "title" }),
      ),
    );
    expect(html).toMatch(
      /<input[^>]*aria-describedby="title-error title-hint"[^>]*aria-invalid="true"|<input[^>]*aria-invalid="true"[^>]*aria-describedby="title-error title-hint"/,
    );
    expect(html).toMatch(/<p id="title-error" class="field-error">Too short<\/p>/);
    const clean = renderToStaticMarkup(h(Field, { label: "Title", id: "title" }, h(Input, { id: "title" })));
    expect(clean).not.toMatch(/aria-invalid/);
  });
  it("maps validation issues to one message per field", async () => {
    const { fieldErrorsOf } = await import("@/lib/api");
    expect(
      fieldErrorsOf({
        code: "VALIDATION",
        issues: [
          { path: "title", message: "Too small" },
          { path: "title", message: "second" },
          { path: "pickupLat", message: "Too big" },
        ],
      }),
    ).toEqual({ title: "Too small", pickupLat: "Too big" });
    expect(fieldErrorsOf({ code: "NOT_FOUND", message: "x" })).toBeNull();
  });
});

describe("loading and empty states", () => {
  it("renders skeletons with a status label instead of 'Loading…' text", async () => {
    const { Loading } = await import("@/components/ui");
    for (const kind of ["list", "slip", "stats"]) {
      const html = renderToStaticMarkup(h(Loading, { kind, label: "Loading your donations" }));
      expect(html).toMatch(/role="status"/);
      expect(html).toContain('aria-label="Loading your donations"');
      expect(html).toContain("skeleton");
      expect(html).not.toContain("Loading…");
    }
    expect(fs.readFileSync("src/app/globals.css", "utf8")).toMatch(
      /prefers-reduced-motion[\s\S]*\.skeleton\s*\{\s*animation:\s*none/,
    );
  });
  it("gives every empty state a sentence about what happens next", () => {
    const walk = (d) =>
      fs
        .readdirSync(d, { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
    const bare = walk("src/components")
      .filter((f) => f.endsWith(".jsx"))
      .flatMap((f) => (fs.readFileSync(f, "utf8").match(/<Empty title=[^>]*\/>/g) || []).map((m) => `${f}: ${m}`));
    expect(bare).toEqual([]);
  });
});

describe("accessibility leftovers", () => {
  it("announces the notification count, names the icon-only reset button and underlines map attribution links", () => {
    const shell = fs.readFileSync("src/components/AppShell.jsx", "utf8");
    expect(shell).toMatch(/aria-live="polite"[^>]*>\s*\{notes\?\.notifications\?\.length/);
    expect(shell).toMatch(/aria-label="Reset the guided scenario"/);
    expect(fs.readFileSync("src/app/globals.css", "utf8")).toMatch(
      /\.leaflet-container \.leaflet-control-attribution a\s*\{[^}]*text-decoration:\s*underline/,
    );
  });
});

describe("workspace cleanup", () => {
  const walk = (d) =>
    fs
      .readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  const appFiles = walk("src/components").filter(
    (f) => f.endsWith(".jsx") && !/SiteChrome|Story|LandingInteractive|Language/.test(f),
  );
  it("keeps quick-link rows and decorative photos out of operational lists and forms", () => {
    for (const f of appFiles) {
      const src = fs.readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/<Quick\b|\/images\//);
    }
    expect(fs.readFileSync("src/app/globals.css", "utf8")).not.toMatch(/url\(\/images/);
  });
  it("limits role photography to dashboard banners and demo choices", () => {
    const css = fs.readFileSync("src/app/market.css", "utf8");
    const scenes = [...css.matchAll(/([^{}]+)\{[^{}]*url\(\/images\//g)];
    expect(scenes).toHaveLength(4);
    for (const [, selector] of scenes) {
      expect(selector.trim()).toMatch(
        /^:is\(\.meal-banner,\s*\.demo-choice\)\[data-role="(admin|donor|volunteer|ngo)"\](,\s*\.demo-cover)?$/,
      );
    }
  });
  it("describes delivery status from handover steps, never as live or simulated movement", async () => {
    const { routeStatus } = await import("@/components/views/MapView");
    expect(routeStatus("VOLUNTEER_ASSIGNED")).toBe("Volunteer assigned");
    expect(routeStatus("PICKUP_CONFIRMED")).toBe("Picked up");
    expect(routeStatus("HANDOVER_PENDING")).toBe("Arriving at the recipient");
    const map = fs.readFileSync("src/components/views/MapView.jsx", "utf8");
    expect(map).not.toMatch(/Simulated vehicle|movement is simulated/i);
    for (const f of [...appFiles, "src/app/(site)/map/page.jsx"])
      expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/Live (operations )?map/);
  });
});

describe("landing performance budget", () => {
  const walk = (d) =>
    fs
      .readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  it("keeps the landing page static, five sections, next/image only", () => {
    const page = fs.readFileSync("src/app/(site)/page.jsx", "utf8");
    expect(page).not.toMatch(/force-dynamic/);
    expect((page.match(/<section\b/g) || []).length).toBe(5);
    expect(page).toMatch(/<Image[^>]*priority/);
    const imgTags = walk("src")
      .filter((f) => f.endsWith(".jsx"))
      .filter((f) => /<img\b/.test(fs.readFileSync(f, "utf8")));
    // Only images next/image cannot optimise: the QR data URL and private, cookie-authenticated
    // evidence (verification documents and upload previews).
    expect(imgTags.sort()).toEqual([
      "src/components/UploadField.jsx",
      "src/components/views/admin-verification.jsx",
      "src/components/views/shared.jsx",
    ]);
    expect(fs.readFileSync("next.config.mjs", "utf8")).toMatch(/image\/avif/);
  });
  it("ships no Recharts or Motion", () => {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("recharts");
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("motion");
    expect(
      walk("src")
        .filter((f) => /\.jsx?$/.test(f))
        .filter((f) => /from ["'](recharts|motion)/.test(fs.readFileSync(f, "utf8"))),
    ).toEqual([]);
  });
  it("draws an accessible bar chart with readable labels and a data table", async () => {
    const { BarChart } = await import("@/components/BarChart");
    const html = renderToStaticMarkup(
      h(BarChart, {
        data: [
          { day: "12-01", accepted: 80 },
          { day: "12-02", accepted: 0 },
        ],
        x: "day",
        y: "accepted",
        unit: " meals",
        label: "Verified meals",
      }),
    );
    expect(html).toMatch(/<figure[^>]*aria-label="Verified meals"/);
    expect(html).toContain('aria-label="1 Dec: 80 meals"');
    expect(html).toMatch(/<div class="sr-only"><table>/);
  });
});

describe("terms match billing (step 20)", () => {
  it("says no plans are sold and never shows prices while billing is off", async () => {
    const { PAGES } = await import("@/lib/content");
    const all = JSON.stringify(PAGES);
    expect(all).not.toMatch(/₹\s?\d|per month|\/month/);
    const terms = Object.fromEntries(PAGES.terms.sections);
    expect(terms.Payment).toMatch(/free to use/i);
    expect(terms.Payment).toMatch(/no payment details are collected/i);
  });
  it("hides the subscription card and the word billing when the server says billing is off", () => {
    const src = fs.readFileSync("src/components/Tools.jsx", "utf8");
    expect(src).toMatch(/\{bill\?\.enabled\s*&&\s*\(?\s*<Card/);
    expect(fs.readFileSync("src/components/AppShell.jsx", "utf8")).not.toMatch(/Kitchens & billing/);
  });
});
