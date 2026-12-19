import { redirect } from "next/navigation";
import RescueDemo from "@/components/views/RescueDemo";
import { guard } from "@/server/guard";
export const metadata = { title: "The 10 PM Wedding Rescue" };
export default async function Page() {
  const s = await guard();
  if (!s.isDemo) redirect(`/${s.role}`);
  return <RescueDemo />;
}
