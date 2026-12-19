"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowRight, ChevronDown } from "lucide-react";
import { T } from "@/components/Language";

export function HeroActions() {
  return (
    <div className="mt-8 flex flex-wrap items-center gap-4">
      <Link
        href="/report"
        className="inline-flex min-h-12 items-center gap-2 rounded-md bg-forest px-6 py-3.5 text-sm font-semibold text-ivory transition hover:bg-forest-900"
      >
        <span>
          <T>Report surplus food</T>
        </span>
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Link>
      <Link
        href="/demo"
        className="inline-flex min-h-12 items-center gap-2 rounded-md border border-forest/30 bg-white px-6 py-3.5 text-sm font-semibold text-forest transition hover:border-forest hover:bg-ivory-200"
      >
        <span>
          <T>Explore live demo</T>
        </span>
      </Link>
      <Link
        href="/demo"
        className="text-sm font-semibold text-forest underline decoration-forest/40 underline-offset-4"
      >
        <T>Run 10 PM Wedding Rescue →</T>
      </Link>
    </div>
  );
}

export function FaqAccordion({ items }) {
  const [openIdx, setOpenIdx] = useState(0);
  return (
    <div className="divide-y divide-charcoal/15 rounded-xl border border-charcoal/15 bg-white">
      {items.map((item, idx) => {
        const isOpen = idx === openIdx;
        return (
          <div key={idx} className="p-5 sm:p-6">
            <button
              type="button"
              onClick={() => setOpenIdx(isOpen ? -1 : idx)}
              aria-expanded={isOpen}
              className="flex w-full items-center justify-between gap-4 text-left"
            >
              <span className="text-base font-semibold text-forest">{item.q}</span>
              <ChevronDown
                className={`h-5 w-5 shrink-0 text-terracotta-700 transition-transform ${isOpen ? "rotate-180" : ""}`}
              />
            </button>
            {isOpen && <p className="mt-3 text-sm leading-relaxed text-charcoal/80">{item.a}</p>}
          </div>
        );
      })}
    </div>
  );
}
