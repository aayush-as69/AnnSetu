// Browser checks (Playwright + axe-core). Not part of `npm test`: Playwright is installed outside the
// project. Run: NODE_PATH=/path/to/node_modules node tests/e2e/ui-check.mjs  (server on :3100)
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
const BASE = process.env.TEST_BASE_URL || "http://localhost:3100";
const OUT = process.env.SHOTS || "/tmp/shots";
const browser = await chromium.launch();
const results = [];
const errors = [];
async function check(page, name, { axe = true } = {}) {
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  let violations = [];
  if (axe)
    violations = (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations
      .filter((v) => ["serious", "critical"].includes(v.impact))
      .map((v) => `${v.id}(${v.nodes.length})`);
  results.push({ name, overflow, violations });
}
for (const [label, vp] of [
  ["desktop", { width: 1366, height: 900 }],
  ["mobile", { width: 390, height: 844 }],
]) {
  const ctx = await browser.newContext({ viewport: vp });
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" && !/tile\.openstreetmap|Failed to load resource|fonts\./.test(m.text()))
      errors.push(`${label}: ${m.text().slice(0, 200)}`);
  });
  page.on("pageerror", (e) => errors.push(`${label} pageerror: ${e.message.slice(0, 200)}`));
  await page.goto(`${BASE}/`);
  await check(page, `${label}-landing`);
  for (const p of ["/how-it-works", "/food-safety", "/login", "/register", "/demo"]) {
    await page.goto(`${BASE}${p}`);
    await check(page, `${label}-${p.slice(1)}`);
  }
  if (label === "desktop") {
    await page.goto(`${BASE}/demo`);
    await page.getByRole("button", { name: /Start the guided scenario/ }).click();
    await page.waitForURL("**/rescue-demo");
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Run everything" }).click();
    await page.waitForSelector("text=Full 10 PM Wedding Rescue completed", { timeout: 30000 });
    await check(page, "desktop-rescue-demo");
  } else {
    await page.goto(`${BASE}/demo`);
    await page.getByRole("button", { name: /Start the guided scenario/ }).click();
    await page.waitForURL("**/rescue-demo");
  }
  for (const [role, paths] of [
    ["admin", ["/admin", "/admin/map", "/admin/analytics", "/admin/safety", "/admin/system", "/admin/audit"]],
    ["donor", ["/donor", "/donor/new", "/donor/history"]],
    ["ngo", ["/ngo", "/ngo/demand", "/ngo/confirm"]],
    ["volunteer", ["/volunteer", "/volunteer/nearby", "/volunteer/mission"]],
  ]) {
    await page.request.post(`${BASE}/api/demo/enter`, { data: { role } });
    for (const p of paths) {
      await page.goto(`${BASE}${p}`);
      await check(page, `${label}-${role}-${p.split("/").slice(2).join("-") || "home"}`);
    }
  }
  await ctx.close();
}
await browser.close();
for (const r of results) console.log(`${r.overflow ? "OVERFLOW " : "ok       "} ${r.name} ${r.violations.join(" ")}`);
console.log("console/page errors:", errors.length);
errors.slice(0, 15).forEach((e) => console.log(" ", e));
