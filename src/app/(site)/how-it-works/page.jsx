import { HOW_IT_WORKS, ENGINEERING_FAQ } from "@/lib/content";
import { LinkBtn } from "@/components/ui";
import { ClipboardCheck, PackageCheck, Scale, Search, Truck } from "lucide-react";

export const metadata = { title: HOW_IT_WORKS.title };
const ICONS = [ClipboardCheck, Search, Scale, Truck, PackageCheck];

export default function HowItWorks() {
  return (
    <article className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
      <p className="eyebrow">How it works</p>
      <h1 className="serif mt-2 text-4xl font-semibold text-forest sm:text-5xl">{HOW_IT_WORKS.title}</h1>
      <p className="mt-4 text-lg leading-relaxed text-charcoal-70 sm:text-xl">{HOW_IT_WORKS.lead}</p>
      <ol className="how-steps mt-10">
        {HOW_IT_WORKS.sections.map(([h, b], i) => {
          const Icon = ICONS[i] || ClipboardCheck;
          return (
            <li key={h} className="relative flex gap-4 pb-8 last:pb-0">
              <span className="relative z-10 grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-marigold-100 text-marigold-700">
                <Icon size={21} aria-hidden="true" />
              </span>
              <div className="min-w-0 pt-1">
                <h2 className="text-xl font-extrabold text-forest">{h}</h2>
                <p className="mt-1.5 text-[17px] leading-relaxed text-charcoal-70">{b}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="mt-12 flex flex-wrap gap-3">
        <LinkBtn href="/demo">Explore live demo</LinkBtn>
        <LinkBtn href="/contact" variant="ghost">
          Contact us
        </LinkBtn>
      </div>
      <section className="mt-16 border-t border-ivory-300 pt-10" aria-labelledby="eng">
        <h2 id="eng" className="text-2xl font-extrabold text-forest">
          Engineering notes
        </h2>
        <p className="mt-2 text-charcoal-70">
          For technical reviewers. The product screens use plain language instead.
        </p>
        <div className="mt-6 space-y-3">
          {ENGINEERING_FAQ.map(([q, a]) => (
            <details key={q} className="card group p-0">
              <summary className="cursor-pointer list-none px-5 py-4 font-extrabold text-forest">{q}</summary>
              <p className="border-t border-ivory-300 px-5 py-4 text-[16px] leading-relaxed text-charcoal-70">{a}</p>
            </details>
          ))}
        </div>
      </section>
    </article>
  );
}
