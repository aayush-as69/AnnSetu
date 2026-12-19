/** @type {import('next').NextConfig} */
const nextConfig = {
  // A self-contained server in .next/standalone; the Docker image copies only that, static
  // assets, public files and the migrations.
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  // The migration runner (scripts/migrate.mjs) runs from the same image.
  outputFileTracingIncludes: {
    "/*": ["./drizzle/**/*", "./scripts/migrate.mjs", "./node_modules/drizzle-orm/**/*", "./node_modules/dotenv/**/*"],
  },
  experimental: { cpus: 2 },
  serverExternalPackages: ["pdfkit", "pg"],
  poweredByHeader: false,
  images: { formats: ["image/avif", "image/webp"] },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" }, // frame-ancestors in the CSP is the real rule
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "geolocation=(self), microphone=(self), camera=(self)" },
        ],
      },
    ];
  },
};
export default nextConfig;
