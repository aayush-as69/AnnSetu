import ViewRouter from "@/components/ViewRouter";
import { guard } from "@/server/guard";

export const metadata = { title: "admin workspace" };

export default async function Page({ params }) {
  await guard("admin");
  return <ViewRouter role="admin" view={(await params).view || []} />;
}
