import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ClipboardCheck, ShieldCheck, Route, PackageCheck } from "lucide-react";
import { T } from "@/components/Language";
import { FaqAccordion } from "@/components/Story";
import { AllocationDemo } from "@/components/LandingInteractive";
import { FSSAI_GUIDANCE } from "@/lib/constants";
import FoodHome from "./FoodHome";
import shelter from "../../../public/images/shelter-meal.jpg";

// Static page: no request-time data, so it is prerendered and served from cache.

// Plain-language answers; the engineering detail lives on /how-it-works.
const FAQ_ITEMS = [
  {
    q: "Does AnnSetu decide whether food is safe?",
    a: "No. It checks that the donor has recorded what the FSSAI rules ask for (when the food was made, how it was kept, its temperature, packaging and allergens) and holds anything incomplete or out of range for a person to review. The recipient always decides whether to accept.",
  },
  {
    q: "Can two shelters be promised the same meals?",
    a: "No. Each meal can be reserved for only one recipient at a time, and a volunteer can only take one pickup at a time.",
  },
  {
    q: "What if a volunteer cancels late at night?",
    a: "AnnSetu looks for another nearby volunteer with enough space who can still arrive before the food's use-by time, and tells the donor and shelter.",
  },
  {
    q: "Who can see addresses?",
    a: "Only the people involved in a delivery, and only while it is happening. Everyone else sees an area accurate to about a kilometre.",
  },
  {
    q: "What does it cost?",
    a: "It is free for NGOs, shelters and volunteers. Plans for restaurants, hotels and caterers are still being tested with pilot partners; see Partner with us.",
  },
  {
    q: "Is the demo using real organisations?",
    a: "No. Every organisation, volunteer and record in the demo is fictional.",
  },
];

const STEPS = [
  [
    ClipboardCheck,
    "Record the surplus",
    "The kitchen says what it has, when it was made and how it was kept, by typing or speaking in English or Hindi.",
  ],
  [
    ShieldCheck,
    "Check it",
    "Missing details or out-of-range readings pause the donation for a person to look at. Nothing is passed as safe by software alone.",
  ],
  [
    Route,
    "Match and dispatch",
    "Nearby shelters that need this food and are open when it arrives are offered it. A volunteer is sent once a shelter accepts.",
  ],
  [
    PackageCheck,
    "Confirm the handover",
    "One-time codes confirm pickup and delivery. The shelter records what it accepted, and only that counts.",
  ],
];

const TRUST = [
  [
    "Records before dispatch",
    "Preparation time, use-by, storage temperature, packaging, dietary type and allergens are recorded for every batch.",
  ],
  [
    "People review exceptions",
    "Incomplete or borderline batches wait for a named reviewer who records the reason for any release.",
  ],
  ["Recipients can refuse", "Shelters can reject any portion at handover. Rejected meals never count as impact."],
  [
    "Honest numbers",
    "Offered meals are estimates; delivered meals are confirmed by the recipient. The two are never mixed, and no multipliers are invented.",
  ],
];

export default function Home() {
  return (
    <>
      <section aria-label="Food rescue">
        <FoodHome>
          <Image src="/images/feast.webp" alt="" fill unoptimized priority />
        </FoodHome>
      </section>
      {/* 2. How it works */}
      <section className="border-b border-charcoal/10 bg-white py-16 lg:py-20" aria-labelledby="how">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="max-w-2xl">
              <p className="eyebrow">How it works</p>
              <h2 id="how" className="mt-2 font-editorial text-3xl font-medium text-forest sm:text-4xl">
                <T>Every minute after a banquet closes matters.</T>
              </h2>
              <p className="mt-3 text-base text-charcoal">
                Surplus food rarely goes to waste for lack of goodwill. It goes to waste because finding a shelter, a
                driver and a safe time takes calls that nobody has time for at 10 PM.
              </p>
            </div>
            <Link
              href="/how-it-works"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-forest underline underline-offset-4"
            >
              How it works, in detail <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
          <ol className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map(([Icon, title, body], i) => (
              <li key={title} className="card flex gap-4 p-5 sm:block sm:p-6">
                <span className="relative grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-marigold-100 text-marigold-700">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <span className="tabular absolute -right-1.5 -top-1.5 grid h-6 w-6 place-items-center rounded-full bg-marigold-700 text-xs font-extrabold text-white">
                    {i + 1}
                  </span>
                </span>
                <div className="min-w-0">
                  <h3 className="text-[17px] font-extrabold text-forest sm:mt-4">{title}</h3>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-charcoal-70">{body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* 3. Try the matching */}
      <section className="border-b border-charcoal/10 bg-ivory py-16 lg:py-20" aria-label="Try the matching">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <AllocationDemo />
        </div>
      </section>

      {/* 4. Safety and honest numbers */}
      <section className="border-b border-charcoal/10 bg-white py-16 lg:py-20" aria-labelledby="trust">
        <div className="mx-auto grid max-w-7xl items-start gap-12 px-4 sm:px-6 lg:grid-cols-12 lg:px-8">
          <div className="lg:col-span-5">
            <p className="eyebrow">Food safety and trust</p>
            <h2 id="trust" className="mt-2 font-editorial text-3xl font-medium text-forest sm:text-4xl">
              <T>Grounded in India&apos;s FSSAI Surplus Food Regulations.</T>
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-charcoal">
              {FSSAI_GUIDANCE.regulationName} sets out how surplus food is recovered and distributed. AnnSetu follows
              its record-keeping and leaves every decision about food to people.
            </p>
            <p className="mt-4 rounded-lg border border-terracotta/30 bg-terracotta-100 p-4 text-xs leading-relaxed text-charcoal">
              {FSSAI_GUIDANCE.disclaimer}
            </p>
            <div className="mt-6 overflow-hidden rounded-xl border border-charcoal/15">
              <Image
                src={shelter}
                alt="A volunteer serving a meal"
                placeholder="blur"
                sizes="(min-width: 1024px) 34vw, 100vw"
                className="h-64 w-full object-cover"
              />
            </div>
          </div>
          <ul className="grid gap-4 sm:grid-cols-2 lg:col-span-7">
            {TRUST.map(([title, body]) => (
              <li key={title} className="rounded-lg border border-charcoal/15 bg-ivory p-6">
                <h3 className="text-base font-semibold text-forest">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-charcoal">{body}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* 5. Questions and next step */}
      <section className="bg-ivory py-16 lg:py-20" aria-labelledby="faq">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
          <h2 id="faq" className="font-editorial text-3xl font-medium text-forest sm:text-4xl">
            <T>Frequently asked questions</T>
          </h2>
          <div className="mt-8">
            <FaqAccordion items={FAQ_ITEMS} />
          </div>
          <div className="mt-12 rounded-xl border border-forest/20 bg-white p-6 text-center">
            <h3 className="font-editorial text-2xl font-medium text-forest">
              <T>See the 10 PM Wedding Rescue in action.</T>
            </h3>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              <Link href="/demo" className="btn btn-primary">
                Explore live demo
              </Link>
              <Link href="/partners" className="btn btn-ghost">
                Partner with us
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
