import { notFound } from "next/navigation";
import Link from "next/link";
import { PAGES } from "@/lib/content";
import { LinkBtn } from "@/components/ui";

export const dynamicParams = false;
export function generateStaticParams() {
  return Object.keys(PAGES).map((slug) => ({ slug }));
}
export async function generateMetadata({ params }) {
  const p = PAGES[(await params).slug];
  return { title: p?.title };
}

export default async function InfoPage({ params }) {
  const page = PAGES[(await params).slug];
  if (!page) notFound();
  return (
    <article className="mx-auto max-w-3xl px-4 py-14 sm:px-6">
      <h1 className="serif text-5xl font-semibold text-forest">{page.title}</h1>
      <p className="deva mt-4 text-xl text-charcoal-70">{page.lead}</p>
      <div className="mt-10 space-y-8">
        {page.sections.map(([h, b]) => (
          <section key={h}>
            <h2 className="text-xl font-extrabold text-forest">{h}</h2>
            <p className="mt-2 text-[17px] leading-relaxed text-charcoal-70">{b}</p>
          </section>
        ))}
      </div>
      <div className="mt-12 flex flex-wrap gap-3">
        <LinkBtn href="/demo">Explore live demo</LinkBtn>
        <LinkBtn href="/contact" variant="ghost">
          Contact us
        </LinkBtn>
      </div>
    </article>
  );
}
