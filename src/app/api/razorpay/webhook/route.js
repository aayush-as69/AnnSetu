import { webhook } from "@/server/integrations";
import { billingEnabled } from "@/server/config";
export async function POST(req) {
  if (!billingEnabled()) return Response.json({ error: "Not found" }, { status: 404 });
  try {
    return Response.json(await webhook(req));
  } catch (e) {
    return Response.json({ error: "Webhook rejected" }, { status: e.status || 500 });
  }
}
