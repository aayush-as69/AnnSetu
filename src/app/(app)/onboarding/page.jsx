import ProfileView from "@/components/views/ProfileView";
import { guard } from "@/server/guard";
export const metadata = { title: "Organisation onboarding" };
export default async function Page() {
  await guard();
  return <ProfileView mode="onboarding" />;
}
