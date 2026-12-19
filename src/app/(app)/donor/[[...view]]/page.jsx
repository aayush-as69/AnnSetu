import ViewRouter from "@/components/ViewRouter";
import { guard } from "@/server/guard";

export const metadata = { title: "donor workspace" };

export default async function Page({ params }) {
  await guard("donor");
  return <ViewRouter role="donor" view={(await params).view || []} />;
}
