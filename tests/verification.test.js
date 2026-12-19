// Real verification: documents owned by the uploader, admins must open the current document
// before approving, and raising a volunteer's capacity after approval re-opens review (BUG-15).
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import { makeCtx } from "@/server/core";
import { saveUpload, ownedUpload, canViewEvidence } from "@/server/evidence";
import { MODE, cleanTest, mkOrg, mkVol } from "./helpers";

beforeEach(cleanTest);
afterAll(cleanTest);

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
async function user(role, extra = {}) {
  const [u] = await db
    .insert(s.users)
    .values({
      mode: MODE,
      email: `${role}-${Math.random().toString(36).slice(2)}@example.org`,
      name: `${role} user`,
      role,
      ...extra,
    })
    .returning();
  return u;
}
const sess = (u, extra = {}) => ({ mode: MODE, userId: u.id, role: u.role, name: u.name, ...extra });
const ctxOf = (u, extra = {}) => makeCtx(MODE, { type: "user", id: u.id, role: u.role, label: u.name, ...extra });

async function ngoWithDoc() {
  const org = await mkOrg({ kind: "ngo", subtype: "ngo", name: "Review Trust", verification: "pending" });
  const owner = await user("ngo", { orgId: org.id });
  const doc = await saveUpload(sess(owner, { orgId: org.id }), PDF, "application/pdf", "verification");
  await R.updateNgoProfile(ctxOf(owner, { orgId: org.id }), {
    verificationDocKey: doc.key,
    darpanId: "UP/2017/0123456",
  });
  return { org, owner, doc };
}

describe("verification documents", () => {
  it("accepts PDFs only for verification and keeps them private to the uploader and admins", async () => {
    const { org, owner, doc } = await ngoWithDoc();
    expect(doc.type).toBe("application/pdf");
    const stranger = await user("donor");
    await expect(saveUpload(sess(stranger), PDF, "application/pdf", "donation_photo")).rejects.toMatchObject({
      status: 415,
    });
    expect(await canViewEvidence(sess(owner, { orgId: org.id }), ctxOf(owner), doc.key)).toBe(true);
    await expect(canViewEvidence(sess(stranger), ctxOf(stranger), doc.key)).rejects.toMatchObject({ status: 404 });
    await expect(ownedUpload(sess(stranger), doc.key, "verification")).rejects.toMatchObject({ status: 404 });
    const photo = await saveUpload(sess(owner), PNG, "image/png", "donation_photo");
    await expect(ownedUpload(sess(owner), photo.key, "verification")).rejects.toMatchObject({ status: 404 });
    const [row] = await db.select().from(s.organizations).where(eq(s.organizations.id, org.id));
    expect(row).toMatchObject({
      verificationDocKey: doc.key,
      verificationDocKind: "ngo_registration",
      darpanId: "UP/2017/0123456",
      verification: "pending",
    });
  });

  it("refuses approval until the admin has opened the current document, then records which one", async () => {
    const admin = await user("admin");
    const bare = await mkOrg({ kind: "donor", subtype: "restaurant", name: "No Docs Dhaba", verification: "pending" });
    await expect(R.verifyEntity(ctxOf(admin), "organization", bare.id, "verified")).rejects.toMatchObject({
      code: "NO_DOCUMENT",
    });
    expect(await R.verifyEntity(ctxOf(admin), "organization", bare.id, "rejected", "No licence")).toMatchObject({
      verification: "rejected",
    });

    const { org, doc } = await ngoWithDoc();
    await expect(R.verifyEntity(ctxOf(admin), "organization", org.id, "verified", "", doc.key)).rejects.toMatchObject({
      code: "DOCUMENT_NOT_OPENED",
    });
    const other = await user("admin");
    await canViewEvidence(sess(other), ctxOf(other), doc.key); // a different admin opening it does not count
    await expect(R.verifyEntity(ctxOf(admin), "organization", org.id, "verified", "", doc.key)).rejects.toMatchObject({
      code: "DOCUMENT_NOT_OPENED",
    });
    await canViewEvidence(sess(admin), ctxOf(admin), doc.key);
    await expect(
      R.verifyEntity(ctxOf(admin), "organization", org.id, "verified", "", "00000000-0000-4000-8000-000000000000.pdf"),
    ).rejects.toMatchObject({ code: "DOCUMENT_CHANGED" });
    expect(
      await R.verifyEntity(ctxOf(admin), "organization", org.id, "verified", "Licence matches", doc.key),
    ).toMatchObject({ verification: "verified" });
    const [row] = await db.select().from(s.organizations).where(eq(s.organizations.id, org.id));
    expect(row.reviewedDocKey).toBe(doc.key);
    expect(row.reviewedAt).toBeTruthy();
    const logs = await db.select().from(s.auditLogs).where(eq(s.auditLogs.resourceId, org.id));
    expect(logs.find((l) => l.action === "verification.verified").details).toMatchObject({ reviewedDocKey: doc.key });
  });

  it("sends an organisation back to review when it uploads a new document", async () => {
    const { org, owner } = await ngoWithDoc();
    await db.update(s.organizations).set({ verification: "verified" }).where(eq(s.organizations.id, org.id));
    const next = await saveUpload(sess(owner, { orgId: org.id }), PDF, "application/pdf", "verification");
    await R.updateNgoProfile(ctxOf(owner, { orgId: org.id }), { verificationDocKey: next.key });
    expect((await db.select().from(s.organizations).where(eq(s.organizations.id, org.id)))[0].verification).toBe(
      "pending",
    );
  });

  it("re-opens review when a verified volunteer raises capacity above what was approved (BUG-15)", async () => {
    const admin = await user("admin");
    const u = await user("volunteer");
    const v = await mkVol({
      name: "Ravi",
      vehicle: "scooter",
      capacityMeals: 25,
      verification: "pending",
      available: true,
      userId: u.id,
    });
    const vctx = ctxOf(u, { volunteerId: v.id });
    const lic = await saveUpload(sess(u, { volunteerId: v.id }), PNG, "image/png", "verification");
    await R.updateVolunteerProfile(vctx, { licenceDocKey: lic.key });
    await canViewEvidence(sess(admin), ctxOf(admin), lic.key);
    await R.verifyEntity(ctxOf(admin), "volunteer", v.id, "verified", "", lic.key);
    let [row] = await db.select().from(s.volunteers).where(eq(s.volunteers.id, v.id));
    expect(row).toMatchObject({ verification: "verified", verifiedCapacityMeals: 25, reviewedDocKey: lic.key });

    await R.updateVolunteerProfile(vctx, { capacityMeals: 20, available: true }); // lowering is fine
    [row] = await db.select().from(s.volunteers).where(eq(s.volunteers.id, v.id));
    expect(row.verification).toBe("verified");

    await R.updateVolunteerProfile(vctx, { capacityMeals: 120, vehicle: "van" });
    [row] = await db.select().from(s.volunteers).where(eq(s.volunteers.id, v.id));
    expect(row).toMatchObject({ verification: "pending", available: false, capacityMeals: 120 });
    expect(row.verificationNote).toMatch(/25 to 120/);
  });
});
