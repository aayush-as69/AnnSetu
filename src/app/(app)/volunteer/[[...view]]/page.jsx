import ViewRouter from "@/components/ViewRouter";
import { guard } from "@/server/guard";

export const metadata = { title: "volunteer workspace" };

export default async function Page({ params }) {
  await guard("volunteer");
  return <ViewRouter role="volunteer" view={(await params).view || []} />;
}
