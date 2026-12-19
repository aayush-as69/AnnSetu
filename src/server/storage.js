// Private file storage behind one interface, with two drivers:
//   local  files under .data/evidence (development; served by /api/files after an HMAC check)
//   s3     any S3-compatible bucket (Cloudflare R2, AWS S3, MinIO) through @aws-sdk/client-s3
// Reads are always: party check in the app, then a short-lived signed URL. The URL is the only
// way to the bytes; it expires after SIGNED_URL_SECONDS.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { tokenSecret } from "./config";

export const SIGNED_URL_SECONDS = 300;
const LOCAL_DIR = path.join(process.cwd(), ".data", "evidence");
const PREFIX = "evidence/";

export const storageDriver = (env = process.env) => (env.STORAGE_DRIVER === "s3" ? "s3" : "local");
export function s3Config(env = process.env) {
  return {
    endpoint: env.S3_ENDPOINT || undefined, // e.g. https://<account>.r2.cloudflarestorage.com
    bucket: env.S3_BUCKET || env.EVIDENCE_BUCKET,
    region: env.S3_REGION || (env.S3_ENDPOINT ? "auto" : "ap-south-1"),
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  };
}

let client;
async function s3() {
  if (client) return client;
  const { S3Client } = await import("@aws-sdk/client-s3");
  const c = s3Config();
  client = new S3Client({
    region: c.region,
    endpoint: c.endpoint,
    forcePathStyle: !!c.endpoint,
    credentials: c.accessKeyId ? { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } : undefined,
  });
  return client;
}

export async function putObject(key, body, contentType) {
  if (storageDriver() === "s3") {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    await (
      await s3()
    ).send(
      new PutObjectCommand({ Bucket: s3Config().bucket, Key: PREFIX + key, Body: body, ContentType: contentType }),
    );
    return;
  }
  await fs.mkdir(LOCAL_DIR, { recursive: true });
  await fs.writeFile(path.join(LOCAL_DIR, key), body);
}

export async function getObject(key) {
  if (storageDriver() === "s3") {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const out = await (await s3()).send(new GetObjectCommand({ Bucket: s3Config().bucket, Key: PREFIX + key }));
    return Buffer.from(await out.Body.transformToByteArray());
  }
  return fs.readFile(path.join(LOCAL_DIR, key));
}

export async function deleteObject(key) {
  if (storageDriver() === "s3") {
    const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    await (await s3()).send(new DeleteObjectCommand({ Bucket: s3Config().bucket, Key: PREFIX + key }));
    return;
  }
  await fs.rm(path.join(LOCAL_DIR, key), { force: true });
}

export async function objectExists(key) {
  try {
    await getObject(key);
    return true;
  } catch {
    return false;
  }
}

// ---- signed URLs
const hmac = (k, v, enc) => crypto.createHmac("sha256", k).update(v).digest(enc);
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");
const rfc3986 = (s) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

// AWS Signature V4 query presigning for GET, which is what R2 and S3 accept. Written out here so
// the only storage dependency stays @aws-sdk/client-s3.
export function presignS3Get(
  key,
  { expires = SIGNED_URL_SECONDS, now = new Date(), contentType, cfg = s3Config(), raw = false } = {},
) {
  const host = cfg.host || (cfg.endpoint ? new URL(cfg.endpoint).host : `${cfg.bucket}.s3.${cfg.region}.amazonaws.com`);
  const objectPath =
    (cfg.endpoint ? `/${cfg.bucket}/` : "/") + ((raw ? "" : PREFIX) + key).split("/").map(rfc3986).join("/");
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${cfg.region}/s3/aws4_request`;
  const params = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": "host",
    ...(contentType ? { "response-content-type": contentType } : {}),
    ...(raw ? {} : { "response-cache-control": "private, no-store" }),
  };
  const query = Object.keys(params)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(params[k])}`)
    .join("&");
  const canonical = ["GET", objectPath, query, `host:${host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha(canonical)].join("\n");
  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, day);
  const signature = hmac(hmac(hmac(hmac(kDate, cfg.region), "s3"), "aws4_request"), toSign, "hex");
  return `https://${host}${objectPath}?${query}&X-Amz-Signature=${signature}`;
}

// Local driver: /api/files/<key>?exp=<unix>&sig=<hmac>, checked by verifyLocalSignature.
const localSig = (key, exp) => hmac(tokenSecret(), `file:${key}:${exp}`, "base64url");
export function verifyLocalSignature(key, exp, sig, now = Date.now()) {
  if (!/^\d+$/.test(String(exp)) || Number(exp) * 1000 < now) return false;
  const want = Buffer.from(localSig(key, exp)),
    got = Buffer.from(String(sig || ""));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

export function signedUrl(key, { contentType, now = new Date() } = {}) {
  if (storageDriver() === "s3") return presignS3Get(key, { contentType, now });
  const exp = Math.floor(now.getTime() / 1000) + SIGNED_URL_SECONDS;
  return `/api/files/${key}?exp=${exp}&sig=${localSig(key, exp)}`;
}

// Origin of signed URLs, for the Content-Security-Policy img-src list.
export function storageOrigin(env = process.env) {
  if (storageDriver(env) !== "s3") return null;
  const c = s3Config(env);
  return c.endpoint ? new URL(c.endpoint).origin : `https://${c.bucket}.s3.${c.region}.amazonaws.com`;
}

// Health probe: can we reach the store? Local: the folder is writable. S3: HeadBucket.
export async function storageHealth() {
  const started = Date.now();
  try {
    if (storageDriver() === "s3") {
      const { HeadBucketCommand } = await import("@aws-sdk/client-s3");
      await (await s3()).send(new HeadBucketCommand({ Bucket: s3Config().bucket }));
    } else {
      await fs.mkdir(LOCAL_DIR, { recursive: true });
      await fs.access(LOCAL_DIR, fs.constants.W_OK);
    }
    return { ok: true, driver: storageDriver(), ms: Date.now() - started };
  } catch (err) {
    return { ok: false, driver: storageDriver(), ms: Date.now() - started, error: err?.name || "unreachable" };
  }
}
