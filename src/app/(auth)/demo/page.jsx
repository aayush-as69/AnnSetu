import { redirect } from "next/navigation";
import { demoEnabled } from "@/server/config";
export const dynamic = "force-dynamic";
import { T } from "@/components/Language";
import { DemoEntry } from "@/components/AuthForms";
export const metadata = { title: "Live demo" };
export default function Page() {
  if (!demoEnabled()) redirect("/");
  return (
    <div className="mx-auto max-w-5xl px-5 py-9">
      <p className="eyebrow">Demo environment · fictional data</p>
      <h1 className="serif mt-2 text-4xl font-semibold text-forest sm:text-5xl">
        <T>Explore AnnSetu</T>
      </h1>
      <p className="mb-8 mt-3 text-lg text-charcoal-70">Choose a role or follow a rescue from pickup to delivery.</p>
      <DemoEntry />
    </div>
  );
}
