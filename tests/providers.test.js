import { expect, it, vi, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { subscriptions, organizations } from "@/db/schema";
import { subscribe } from "@/server/integrations";
import { extractWithRules } from "@/server/adapters";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("parses a Hindi meal count from a dictated transcript", () => {
  expect(extractWithRules("१५० थाली शाकाहारी गर्म भोजन")).toMatchObject({
    mealsTotal: 150,
    dietary: "veg",
    storage: "hot_held",
  });
});
it("keeps rules as default and isolates optional AWS providers", async () => {
  const fs = await import("node:fs");
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  expect(Object.keys(pkg.dependencies).filter((d) => d.startsWith("@aws-sdk/"))).toEqual(
    expect.arrayContaining([
      "@aws-sdk/client-s3",
      "@aws-sdk/client-sfn",
      "@aws-sdk/client-sns",
      "@aws-sdk/client-bedrock-runtime",
      "@aws-sdk/client-eventbridge",
    ]),
  );
  const { extractDonation } = await import("@/server/adapters");
  expect((await extractDonation("40 veg meals, hot")).source).toBe("rules");
  const src = ["src/server/extensions.js", "src/server/integrations.js", "src/components/Tools.jsx"]
    .map((f) => fs.readFileSync(f, "utf8"))
    .join("\n");
  expect(src).not.toMatch(/routes\.googleapis|EventBridge|StartExecution|Bedrock/);
});
it("prevents double subscription creation with a local provider stub", async () => {
  vi.stubEnv("BILLING_ENABLED", "true");
  for (const k of ["KEY_ID", "KEY_SECRET", "PLAN_ID", "WEBHOOK_SECRET"]) vi.stubEnv("RAZORPAY_" + k, "fake");
  // Subscriptions reference a real organisation (foreign key); a throwaway live-mode row.
  const [org] = await db
    .insert(organizations)
    .values({ mode: "live", kind: "donor", subtype: "restaurant", name: `Billing test ${randomUUID()}` })
    .returning();
  const orgId = org.id,
    session = { orgId, mode: "live" };
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      id: "sub_abc123",
      notes: { orgId },
      plan_id: "fake",
      short_url: "https://rzp.io/test",
      status: "created",
    }),
  );
  vi.stubGlobal("fetch", fetch);
  try {
    const results = await Promise.allSettled([subscribe(session), subscribe(session)]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    await db.delete(subscriptions).where(eq(subscriptions.orgId, orgId));
    await db.delete(organizations).where(eq(organizations.id, orgId));
  }
});
import { reconcile, planAccess, webhook } from "@/server/integrations";
import { createHmac } from "node:crypto";
it("recovers timed-out creation, binds the org, tolerates duplicate callbacks and revokes access", async () => {
  vi.stubEnv("BILLING_ENABLED", "true");
  for (const k of ["KEY_ID", "KEY_SECRET", "PLAN_ID", "WEBHOOK_SECRET"]) vi.stubEnv("RAZORPAY_" + k, "fake");
  const [org] = await db
    .insert(organizations)
    .values({ mode: "live", kind: "donor", subtype: "restaurant", name: "Test " + randomUUID() })
    .returning();
  const session = { mode: "live", orgId: org.id },
    id = "sub_timeout";
  const sub = { id, plan_id: "fake", notes: { orgId: org.id }, status: "active" };
  const provider = vi
    .fn()
    .mockRejectedValueOnce(Error("timeout"))
    .mockImplementation(async (url) =>
      Response.json({ ...sub, status: url.endsWith("/cancel") ? "cancelled" : sub.status }),
    );
  vi.stubGlobal("fetch", provider);
  try {
    await expect(subscribe(session)).rejects.toThrow("timeout");
    await expect(subscribe(session)).rejects.toThrow();
    expect(provider).toHaveBeenCalledTimes(1);
    sub.notes.orgId = randomUUID();
    await expect(reconcile(session, id)).rejects.toThrow();
    sub.notes.orgId = org.id;
    const body = JSON.stringify({ payload: { subscription: { entity: { id } } } });
    const event = () =>
      webhook(
        new Request("https://example.org", {
          method: "POST",
          body,
          headers: { "x-razorpay-signature": createHmac("sha256", "fake").update(body).digest("hex") },
        }),
      );
    expect((await event()).status).toBe("active");
    expect(planAccess((await event()).status)).toBe("subscribed");
    sub.status = "halted";
    expect(planAccess((await reconcile(session)).status)).toBe("free");
    expect((await reconcile(session, null, true)).status).toBe("cancelled");
    sub.status = "active";
    expect((await event()).status).toBe("cancelled");
  } finally {
    await db.delete(subscriptions).where(eq(subscriptions.orgId, org.id));
    await db.delete(organizations).where(eq(organizations.id, org.id));
  }
});
