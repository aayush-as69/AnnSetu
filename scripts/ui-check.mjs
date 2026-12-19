// Browser check for the built app: every page below at desktop and phone width must have no
// horizontal overflow, no serious or critical axe violations (WCAG 2 A/AA), no uncaught page
// errors, and donor/NGO/volunteer pages must not show engineering jargon.
// Usage: npm run build && npm run test:ui   (set UI_BASE_URL to test an already running app)
import "dotenv/config";
import { spawn } from "node:child_process";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

const PORT = 3200;
const BASE = process.env.UI_BASE_URL || `http://127.0.0.1:${PORT}`;
const PUBLIC = ["/", "/report", "/how-it-works", "/partners", "/map", "/login", "/register", "/demo", "/contact"];
const ROLES = [
  ["admin", ["/admin", "/admin/map", "/admin/safety", "/admin/verification", "/admin/leads", "/admin/system"]],
  ["donor", ["/donor", "/donor/new", "/donor/impact", "/donor/kitchens"]],
  ["ngo", ["/ngo", "/ngo/review", "/ngo/confirm", "/ngo/demand"]],
  ["volunteer", ["/volunteer", "/volunteer/nearby", "/volunteer/mission"]],
];
const VIEWPORTS = [
  ["desktop", { width: 1366, height: 900 }],
  ["mobile", { width: 390, height: 844 }],
];
const JARGON =
  /ridge|score 0\.|\bSELECT\b|FOR UPDATE|\b[45]\d\d\b status|VOLUNTEER_ASSIGNED|PICKUP_CONFIRMED|HANDOVER_PENDING|correlation/;
// Third-party hosts that may be unreachable in a sandbox; their failures are not app errors.
const NETWORK_NOISE = /tile\.openstreetmap|ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED|Failed to load resource/;

async function startServer() {
  if (process.env.UI_BASE_URL) return null;
  const child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(PORT)],
    { stdio: "ignore" },
  );
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 300));
    if (child.exitCode !== null) throw Error("Next failed to start; run `npm run build` first");
    try {
      if ((await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) })).ok) return child;
    } catch {}
  }
  child.kill();
  throw Error("Server or database unavailable");
}

async function check(page, name, { role } = {}) {
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(400);
  const problems = [];
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2))
    problems.push("horizontal overflow");
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  for (const v of axe.violations.filter((x) => ["serious", "critical"].includes(x.impact)))
    problems.push(`axe ${v.id} (${v.nodes.length}): ${v.nodes[0]?.target?.join(" ")}`);
  if (["donor", "ngo", "volunteer"].includes(role)) {
    const text = await page
      .locator("main")
      .innerText()
      .catch(() => "");
    const hit = text.match(JARGON);
    if (hit) problems.push(`jargon "${hit[0]}"`);
  }
  return { name, problems };
}

const server = await startServer();
const browser = await chromium.launch();
const results = [];
const errors = [];
try {
  for (const [label, viewport] of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${label} ${page.url()}: ${e.message.slice(0, 200)}`));
    page.on("console", (m) => {
      if (m.type() === "error" && !NETWORK_NOISE.test(m.text()))
        errors.push(`${label} ${page.url()}: ${m.text().slice(0, 200)}`);
    });
    for (const p of PUBLIC) {
      await page.goto(`${BASE}${p}`, { waitUntil: "domcontentloaded" });
      results.push(await check(page, `${label} ${p}`));
    }
    // A category may suggest a dish and a neighbourhood, never an exact address.
    await page.goto(BASE);
    await page.getByLabel("Pickup area").selectOption({ label: "Pari Chowk, Greater Noida" });
    await page.getByRole("link", { name: "Paneer", exact: true }).click();
    await page.waitForURL(/\/report\?area=/);
    await page.getByText(/Pari Chowk, Greater Noida/).waitFor();
    if ((await page.locator("#note").inputValue()) !== "Paneer") throw Error("Lost the selected food category");
    await page.locator("#note").fill("Paneer and naan");
    results.push(await check(page, label + " pickup handoff"));
    for (const [role, paths] of ROLES) {
      const res = await page.request.post(`${BASE}/api/demo/enter`, { data: { role }, headers: { origin: BASE } });
      if (!res.ok()) throw Error(`Could not enter the demo as ${role} (${res.status()}); is DEMO_ENABLED set?`);
      for (const p of paths) {
        await page.goto(`${BASE}${p}`, { waitUntil: "domcontentloaded" });
        results.push(await check(page, `${label} ${p}`, { role }));
      }
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  server?.kill();
}

const failed = results.filter((r) => r.problems.length);
for (const r of results)
  console.log(
    `${r.problems.length ? "FAIL" : "ok  "} ${r.name}${r.problems.length ? `\n       ${r.problems.join("\n       ")}` : ""}`,
  );
const uniqueErrors = [...new Set(errors)];
if (uniqueErrors.length) console.log(`\nPage errors:\n  ${uniqueErrors.slice(0, 20).join("\n  ")}`);
console.log(`\n${results.length} page checks, ${failed.length} failed, ${uniqueErrors.length} page errors`);
process.exitCode = failed.length || uniqueErrors.length ? 1 : 0;
