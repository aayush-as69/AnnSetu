import { NCR_AREAS } from "@/lib/areas";
import { foods } from "@/lib/food";
import { ReportForm } from "@/components/ReportForm";

export const metadata = {
  title: "Report surplus food",
  description: "Have cooked food left over? Tell us where and when; AnnSetu calls you back and arranges a pickup.",
};

export default async function ReportPage({ searchParams }) {
  const { area, food } = await searchParams;
  const locality = NCR_AREAS.find((a) => a.name === area);
  const category = foods.find((f) => f[1] === food);
  return (
    <div className="mx-auto max-w-xl px-4 py-14 sm:px-6">
      <div>
        <ReportForm key={JSON.stringify([locality?.name, category?.[1]])} locality={locality} category={category} />
      </div>
    </div>
  );
}
