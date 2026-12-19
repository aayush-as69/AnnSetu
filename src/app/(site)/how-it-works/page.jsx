import { HOW_IT_WORKS, ENGINEERING_FAQ } from "@/lib/content";
import { LinkBtn } from "@/components/ui";

export const metadata = { title: HOW_IT_WORKS.title };

export default function HowItWorks() {
  return (
    <article className="mx-auto max-w-3xl px-4 py-14 sm:px-6">
      <h1 className="serif text-5xl font-semibold text-forest">{HOW_IT_WORKS.title}</h1>
      <p className="mt-4 text-xl text-charcoal-70">{HOW_IT_WORKS.lead}</p>
      <div className="mt-10 space-y-8">
        {HOW_IT_WORKS.sections.map(([h, b]) => (
          <section key={h}>
            <h2 className="text-xl font-extrabold text-forest">{h}</h2>
            <p className="mt-2 text-[17px] leading-relaxed text-charcoal-70">{b}</p>
          </section>
        ))}
      </div>
      <section className="mt-14" aria-labelledby="eng">
        <h2 id="eng" className="serif text-3xl font-semibold text-forest">
          Engineering notes
        </h2>
        <p className="mt-2 text-charcoal-70">
          For technical reviewers. The product screens use plain language instead.
        </p>
        <dl className="mt-6 space-y-6">
          {ENGINEERING_FAQ.map(([q, a]) => (
            <div key={q}>
              <dt className="font-extrabold text-forest">{q}</dt>
              <dd className="mt-1 text-[16px] leading-relaxed text-charcoal-70">{a}</dd>
            </div>
          ))}
        </dl>
      </section>
      <div className="mt-12 flex flex-wrap gap-3">
        <LinkBtn href="/demo">Explore live demo</LinkBtn>
        <LinkBtn href="/contact" variant="ghost">
          Contact us
        </LinkBtn>
      </div>
    </article>
  );
}
