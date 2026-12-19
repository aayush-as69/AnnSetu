import { dispatch } from "@/server/routes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const handle =
  (method) =>
  async (req, { params }) =>
    dispatch(method, (await params).path || [], req);
export const GET = handle("GET");
export const POST = handle("POST");
export const PATCH = handle("PATCH");
export const DELETE = handle("DELETE");
