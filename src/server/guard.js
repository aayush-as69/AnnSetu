import { redirect } from "next/navigation";
import { getServerSession } from "./session";

export async function guard(role) {
  const s = await getServerSession();
  if (!s) redirect("/login");
  if (role && s.role !== role) redirect(`/${s.role}`);
  return s;
}
