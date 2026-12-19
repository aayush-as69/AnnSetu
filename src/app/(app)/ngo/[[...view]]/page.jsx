import ViewRouter from "@/components/ViewRouter";
import { guard } from "@/server/guard";

export const metadata = { title: "ngo workspace" };

export default async function Page({ params }) {
  await guard("ngo");
  return <ViewRouter role="ngo" view={(await params).view || []} />;
}
