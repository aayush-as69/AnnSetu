import { NextResponse } from "next/server";
import { buildCsp, isDynamicPage, HSTS } from "@/lib/csp";

// Security headers for every response: a nonce-based CSP on dynamic pages (Next reads the nonce
// from the request's CSP header and puts it on its own scripts), a static-safe CSP on prerendered
// pages, and HSTS in production only.
export function proxy(request) {
  const { pathname } = request.nextUrl;
  const isApi = pathname.startsWith("/api/");
  const nonce = !isApi && isDynamicPage(pathname) ? btoa(crypto.randomUUID()) : null;
  // Files (verification PDFs) are shown in a same-origin frame, so they may be framed by us only.
  const isFile = pathname.startsWith("/api/files/") || pathname.startsWith("/api/evidence/");
  const csp = isApi
    ? isFile
      ? "frame-ancestors 'self'"
      : "default-src 'none'; frame-ancestors 'none'"
    : buildCsp({ nonce });
  const headers = new Headers(request.headers);
  if (nonce) {
    headers.set("x-nonce", nonce);
    headers.set("content-security-policy", csp);
  }
  const res = NextResponse.next({ request: { headers } });
  // API responses are JSON, PDFs and redirects; images served from /api/files still render
  // inside our pages, whose own CSP governs them.
  res.headers.set("Content-Security-Policy", csp);
  if (process.env.ANNSETU_ENV === "production") res.headers.set("Strict-Transport-Security", HSTS);
  return res;
}

export const config = {
  matcher: [{ source: "/((?!_next/static|_next/image|favicon.ico|images/|fonts/).*)" }],
};
