// Private uploads and evidence, and the optional draft-only AI helper.
import { z } from "zod";
import { AppError, notFound } from "../errors";
import { rateLimit } from "../ratelimit";
import { getEvidence, evidenceType, extractDonation, MAX_UPLOAD_BYTES } from "../adapters";
import { signedUrl, storageDriver, verifyLocalSignature } from "../storage";
import { PURPOSES, saveUpload, canViewEvidence } from "../evidence";
import { EVIDENCE_KEY } from "../adapters";
import { ok, PUBLIC } from "./shared";

export const evidenceRoutes = [
  // ---- ai (optional, draft-only)
  {
    m: "POST",
    p: "/ai/extract",
    roles: ["donor"],
    h: async ({ body, session }) => {
      await rateLimit(`ai:${session.userId}`, 20, 600000);
      const b = z.object({ text: z.string().min(3).max(800) }).parse(body);
      return ok({
        ...(await extractDonation(b.text, session.mode)),
        note: "Pre-fills the form only. You must review every field; AI output never approves food safety or changes inventory.",
      });
    },
  },
  // ---- uploads & evidence (private)
  {
    m: "POST",
    p: "/uploads",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ req, session, query }) => {
      await rateLimit(`up:${session.userId}`, 20, 600000);
      const purpose = PURPOSES.includes(query.purpose) ? query.purpose : "donation_photo";
      // Refuse oversized uploads from the declared length, before reading a byte of the body.
      const declared = Number(req.headers.get("content-length"));
      if (!Number.isFinite(declared) || declared <= 0)
        throw new AppError("LENGTH_REQUIRED", "Upload size is missing", 411);
      if (declared > MAX_UPLOAD_BYTES + 64 * 1024)
        throw new AppError("FILE_TOO_LARGE", "File must be 3 MB or smaller", 413);
      const form = await req.formData();
      const f = form.get("file");
      if (!f || typeof f === "string") throw new AppError("NO_FILE", "Attach an image file", 400);
      const r = await saveUpload(session, Buffer.from(await f.arrayBuffer()), f.type, purpose);
      return ok({ key: r.key, type: r.type });
    },
  },
  {
    m: "GET",
    p: "/evidence/:key",
    roles: ["donor", "ngo", "volunteer", "admin"],
    raw: true,
    h: async ({ session, ctx, params }) => {
      await canViewEvidence(session, ctx, params.key);
      if (!EVIDENCE_KEY.test(params.key)) throw notFound("Evidence");
      // After the party check, hand out a short-lived signed URL; the bytes never pass through here
      // when a bucket is configured.
      return new Response(null, {
        status: 302,
        headers: {
          Location: signedUrl(params.key, { contentType: evidenceType(params.key) }),
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    },
  },
  // Local storage driver only: the signature from signedUrl() is the credential.
  {
    m: "GET",
    p: "/files/:key",
    roles: PUBLIC,
    raw: true,
    h: async ({ params, query }) => {
      if (storageDriver() !== "local" || !verifyLocalSignature(params.key, query.exp, query.sig))
        throw notFound("File");
      const e = await getEvidence(params.key);
      return new Response(e.body, {
        headers: {
          "Content-Type": e.type,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Disposition": "inline",
        },
      });
    },
  },
];
