import { cookies } from "next/headers";
import { lookupSession } from "./auth";

export async function getServerSession() {
  const jar = await cookies();
  return lookupSession(jar.get("annsetu_session")?.value);
}
