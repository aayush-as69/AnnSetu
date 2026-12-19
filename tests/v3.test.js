import { expect, it, describe, vi } from "vitest";
import { createHmac } from "node:crypto";
import { forecast } from "@/lib/engine/planning";
import { qrCode } from "@/lib/qr";
import { validSignature, subscribe } from "@/server/integrations";
import { monthly } from "@/server/operations";
import { resolveBranch } from "@/server/extensions";
import { db } from "@/db";
import { branches, organizations } from "@/db/schema";
import { eq } from "drizzle-orm";
it("does not invent an estimate without history", () => expect(forecast([1, 2]).meals).toBeNull());
it("uses a transparent baseline for short histories", () => expect(forecast([1, 2, 3, 4, 5, 6, 7]).meals).toBe(4));
it("fits a weekly ridge model on constant data and picks up positive trends", () => {
  expect(forecast(Array(28).fill(62)).meals).toBe(62);
  expect(forecast(Array.from({ length: 42 }, (_, i) => i * 2)).meals).toBeGreaterThan(65);
});
it("only accepts matching handover, allocation and six digits", () => {
  const uri = "annsetu://verify?a=abc&k=delivery&c=000023";
  expect(qrCode(uri, "abc", "delivery")).toBe("000023");
  expect(qrCode(uri, "abc", "pickup")).toBeNull();
  expect(qrCode(uri, "other", "delivery")).toBeNull();
  expect(qrCode(uri + "x", "abc", "delivery")).toBeNull();
  expect(qrCode("https://example.org", "abc", "delivery")).toBeNull();
});
it("checks raw webhook bytes", () => {
  const key = "test",
    raw = '{"a":1}',
    sig = createHmac("sha256", key).update(raw).digest("hex");
  expect(validSignature(raw, sig, key)).toBe(true);
  expect(validSignature(raw + " ", sig, key)).toBe(false);
  expect(validSignature(raw, "invalid", key)).toBe(false);
});
it("blocks payments in demo", async () => {
  // Billing is off by default: the endpoint does not exist.
  await expect(subscribe({ mode: "demo" })).rejects.toMatchObject({ status: 404 });
  vi.stubEnv("BILLING_ENABLED", "true");
  await expect(subscribe({ mode: "demo" })).rejects.toMatchObject({ status: 403 });
  vi.unstubAllEnvs();
});
it("constrains kitchen selection by organisation, mode and archive state", async () => {
  // Kitchens reference a real organisation (foreign key).
  const [org] = await db
    .insert(organizations)
    .values({ mode: "test", kind: "donor", subtype: "restaurant", name: "Kitchen test donor" })
    .returning();
  const orgId = org.id,
    ctx = { mode: "test", actor: { orgId } };
  const [row] = await db
    .insert(branches)
    .values({
      mode: "test",
      name: "North",
      area: "Pari Chowk, Greater Noida",
      orgId,
    })
    .returning();
  try {
    expect((await resolveBranch(ctx, row.id)).pickupLat).toBe(28.464);
    await expect(resolveBranch({ ...ctx, mode: "demo" }, row.id)).rejects.toMatchObject({ status: 404 });
    await expect(resolveBranch({ ...ctx, actor: { orgId: crypto.randomUUID() } }, row.id)).rejects.toMatchObject({
      status: 404,
    });
    await db.update(branches).set({ active: false }).where(eq(branches.id, row.id));
    await expect(resolveBranch(ctx, row.id)).rejects.toMatchObject({
      status: 404,
    });
  } finally {
    await db.delete(branches).where(eq(branches.id, row.id));
    await db.delete(organizations).where(eq(organizations.id, orgId));
  }
});
const base = process.env.TEST_BASE_URL;
describe.skipIf(!base)("V3 live local HTTP", () => {
  const get = (p, cookie = "", body) =>
    fetch(base + "/api" + p, {
      method: body ? "POST" : "GET",
      headers: { cookie, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
  async function enter(role) {
    const r = await get("/demo/enter", "", { role });
    expect(r.status).toBe(200);
    return r.headers.get("set-cookie").split(";")[0];
  }
  it("renders home, public map and redacted fictional records", async () => {
    expect((await fetch(base)).status).toBe(200);
    expect((await fetch(base + "/map")).status).toBe(200);
    const data = await (await get("/demo/map")).json();
    expect(data.markers.length).toBeGreaterThan(0);
    expect(data.markers.some((m) => m.type === "volunteer" || m.name.includes("Anand"))).toBe(false);
  });
  it("runs both forecasts and downloads repeatable closed-month PDFs", async () => {
    const cookie = await enter("donor");
    for (const c of [cookie, await enter("ngo")]) {
      const f = await (await get("/forecast", c)).json();
      expect(f.method).toBe("same-weekday average");
      expect(f.meals).toBeGreaterThanOrEqual(0);
    }
    expect(await monthly("demo")).toBe(0);
    const { items } = await (await get("/csr", cookie)).json();
    expect(items[0].summary.accepted).toBeGreaterThan(0);
    const r = await get("/csr?month=" + items[0].month, cookie);
    expect(
      Buffer.from(await r.arrayBuffer())
        .subarray(0, 4)
        .toString(),
    ).toBe("%PDF");
    expect((await get("/csr", await enter("ngo"))).status).toBe(403);
  });
  it("registers a donation at a second location and archives it", async () => {
    const c = await enter("donor");
    const kitchen = await (
      await get("/kitchens", c, {
        name: crypto.randomUUID(),
        area: "Pari Chowk, Greater Noida",
      })
    ).json();
    const d = { title: "Wedding dinner", mealsTotal: 85, branchId: kitchen.id };
    const result = await (await get("/donations", c, d)).json();
    expect(result.donation.pickupLat).toBe(28.464);
    expect(result.donation.branchId).toBe(kitchen.id);
    expect((await get("/kitchens/" + kitchen.id, c, { active: false })).status).toBe(200);
    expect((await get("/donations", c, d)).status).toBe(404);
    // BILLING_ENABLED is false by default: no checkout, no webhook, and GET says disabled.
    expect((await get("/billing", c, {})).status).toBe(404);
    expect((await get("/razorpay/webhook", "", {})).status).toBe(404);
    expect(await (await get("/billing", c)).json()).toEqual({ enabled: false });
  });
});
