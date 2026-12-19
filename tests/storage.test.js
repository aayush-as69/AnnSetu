// Storage: signed URLs for both drivers and the orphan clean-up job.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import {
  presignS3Get,
  signedUrl,
  verifyLocalSignature,
  objectExists,
  storageOrigin,
  SIGNED_URL_SECONDS,
} from "@/server/storage";
import { saveUpload, deleteOrphanUploads, markAttached } from "@/server/evidence";
import { MODE, cleanTest } from "./helpers";

beforeEach(cleanTest);
afterAll(cleanTest);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe("signed URLs", () => {
  it("matches the AWS Signature V4 reference example for a presigned GET", () => {
    // From the AWS S3 documentation, "Authenticating Requests: Using Query Parameters".
    const url = presignS3Get("test.txt", {
      raw: true,
      expires: 86400,
      now: new Date("2013-05-24T00:00:00Z"),
      cfg: {
        host: "examplebucket.s3.amazonaws.com",
        bucket: "examplebucket",
        region: "us-east-1",
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      },
    });
    expect(url).toBe(
      "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });

  it("uses path-style URLs on an R2/MinIO endpoint and reports its origin for the CSP", () => {
    const cfg = {
      endpoint: "https://acct.r2.cloudflarestorage.com",
      bucket: "annsetu",
      region: "auto",
      accessKeyId: "k",
      secretAccessKey: "s",
    };
    const url = new URL(presignS3Get("abc.jpg", { cfg, contentType: "image/jpeg" }));
    expect(url.origin).toBe("https://acct.r2.cloudflarestorage.com");
    expect(url.pathname).toBe("/annsetu/evidence/abc.jpg");
    expect(url.searchParams.get("X-Amz-Expires")).toBe(String(SIGNED_URL_SECONDS));
    expect(storageOrigin({ STORAGE_DRIVER: "s3", S3_ENDPOINT: cfg.endpoint, S3_BUCKET: "annsetu" })).toBe(
      "https://acct.r2.cloudflarestorage.com",
    );
    expect(storageOrigin({ STORAGE_DRIVER: "local" })).toBeNull();
  });

  it("signs local URLs that expire and cannot be altered", () => {
    const now = new Date("2026-12-18T10:00:00Z");
    const u = new URL(signedUrl("11111111-1111-4111-8111-111111111111.png", { now }), "http://x");
    const exp = u.searchParams.get("exp"),
      sig = u.searchParams.get("sig");
    const key = u.pathname.split("/").pop();
    expect(verifyLocalSignature(key, exp, sig, now.getTime())).toBe(true);
    expect(verifyLocalSignature(key, exp, sig, now.getTime() + (SIGNED_URL_SECONDS + 1) * 1000)).toBe(false);
    expect(verifyLocalSignature("22222222-2222-4222-8222-222222222222.png", exp, sig, now.getTime())).toBe(false);
    expect(verifyLocalSignature(key, String(Number(exp) + 3600), sig, now.getTime())).toBe(false);
    expect(verifyLocalSignature(key, exp, sig.slice(0, -1) + "x", now.getTime())).toBe(false);
  });
});

describe("orphan clean-up", () => {
  it("deletes unattached uploads older than a day and keeps everything else", async () => {
    const [u] = await db
      .insert(s.users)
      .values({ mode: MODE, email: `orph-${Date.now()}@example.org`, name: "Uploader", role: "donor" })
      .returning();
    const sess = { mode: MODE, userId: u.id, role: "donor" };
    const old = await saveUpload(sess, PNG, "image/png", "donation_photo");
    const kept = await saveUpload(sess, PNG, "image/png", "donation_photo");
    const fresh = await saveUpload(sess, PNG, "image/png", "donation_photo");
    const yesterday = new Date(Date.now() - 25 * 3600e3);
    await db.update(s.uploads).set({ createdAt: yesterday }).where(eq(s.uploads.key, old.key));
    await db.update(s.uploads).set({ createdAt: yesterday }).where(eq(s.uploads.key, kept.key));
    await markAttached(db, kept.key);
    const out = await deleteOrphanUploads();
    expect(out.deleted).toBe(1);
    expect(await objectExists(old.key)).toBe(false);
    expect(await objectExists(kept.key)).toBe(true);
    expect(await objectExists(fresh.key)).toBe(true);
    expect((await db.select().from(s.uploads).where(eq(s.uploads.key, old.key))).length).toBe(0);
  });
});
