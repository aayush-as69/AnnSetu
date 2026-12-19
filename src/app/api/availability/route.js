import { demoEnabled } from "@/server/config";
export const dynamic = "force-dynamic";
export function GET() {
  return Response.json({ demo: demoEnabled() }, { headers: { "Cache-Control": "no-store" } });
}
