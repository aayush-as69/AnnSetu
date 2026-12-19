import ProfileView from "@/components/views/ProfileView";
import { guard } from "@/server/guard";
export const metadata = { title: "Verification status" };
export default async function Page() {
  await guard();
  return <ProfileView mode="verification" />;
}
