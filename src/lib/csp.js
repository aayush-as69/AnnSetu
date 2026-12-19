// Content-Security-Policy for documents. Dynamic pages get a per-request nonce with
// 'strict-dynamic', so only scripts Next renders with that nonce run. Prerendered public pages
// are the same HTML for everyone and cannot carry a nonce, so they allow inline scripts but keep
// every other directive; they hold no user data and need no sign-in.
export const DYNAMIC_PREFIXES = [
  "/admin",
  "/donor",
  "/ngo",
  "/volunteer",
  "/a/",
  "/map",
  "/onboarding",
  "/rescue-demo",
  "/verification",
  // Sign-in, registration and password pages handle credentials, so they get the nonce policy too.
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/demo",
];
export const isDynamicPage = (pathname) =>
  DYNAMIC_PREFIXES.some((p) => pathname === p.replace(/\/$/, "") || pathname.startsWith(p.endsWith("/") ? p : `${p}/`));

const TILES = "https://tile.openstreetmap.org";

export function storageOriginFromEnv(env = process.env) {
  if (env.STORAGE_DRIVER !== "s3") return null;
  if (env.S3_ENDPOINT) return new URL(env.S3_ENDPOINT).origin;
  const bucket = env.S3_BUCKET || env.EVIDENCE_BUCKET;
  return bucket ? `https://${bucket}.s3.${env.S3_REGION || "ap-south-1"}.amazonaws.com` : null;
}

export function buildCsp({
  nonce,
  storage = storageOriginFromEnv(),
  dev = process.env.NODE_ENV !== "production",
} = {}) {
  const files = storage ? ` ${storage}` : "";
  const script = nonce
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`
    : `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`;
  return [
    "default-src 'self'",
    script,
    "style-src 'self' 'unsafe-inline'", // React style props and Leaflet's positioning
    `img-src 'self' data: blob: ${TILES}${files}`,
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`, // SSE and API are same-origin
    `frame-src 'self'${files}`, // PDF verification documents
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

export const HSTS = "max-age=31536000; includeSubDomains";
