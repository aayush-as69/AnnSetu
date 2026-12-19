// /api/health for an uptime monitor: database, storage and outbox backlog.
import { describe, it, expect, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { GET } from "@/app/api/health/route";

const created = [];
afterAll(async () => {
  for (const id of created) await db.delete(s.outbox).where(eq(s.outbox.id, id));
});

describe("health", () => {
  it("reports database, storage and outbox with counts only", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.checks.database.ok).toBe(true);
    expect(body.checks.storage).toMatchObject({ ok: true, driver: "local" });
    expect(body.checks.outbox).toMatchObject({ ok: true });
    expect(typeof body.checks.outbox.pending).toBe("number");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 503 when an alert is stuck past its due time", async () => {
    const [row] = await db
      .insert(s.outbox)
      .values({
        mode: "live",
        kind: "alert.proposal",
        payload: { allocationId: "health-check" },
        due: new Date(Date.now() - 45 * 60000),
      })
      .returning();
    created.push(row.id);
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.status).toBe("degraded");
    expect(body.checks.outbox.ok).toBe(false);
    expect(body.checks.outbox.overdueMinutes).toBeGreaterThanOrEqual(44);
    await db.delete(s.outbox).where(eq(s.outbox.id, row.id));
    expect((await GET()).status).toBe(200);
  });
});
