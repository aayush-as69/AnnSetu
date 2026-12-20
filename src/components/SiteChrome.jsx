"use client";
import { T } from "@/components/Language";
import Link from "next/link";
import { useState } from "react";
import { Menu, X } from "lucide-react";
import { Logo, Btn } from "./ui";

const LINKS = [
  ["/map", "Map"],
  ["/how-it-works", "How it works"],
  ["/food-safety", "Food safety"],
  ["/partners", "Partner with us"],
  ["/about", "About"],
  ["/contact", "Contact"],
];

export function SiteNav() {
  const [open, setOpen] = useState(false);
  return (
    <header className="public-nav sticky top-0 z-50 border-b border-ivory-300 bg-ivory/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
        <Link href="/" aria-label="AnnSetu home">
          <Logo />
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-7 lg:flex">
          {LINKS.map(([h, l]) => (
            <Link
              key={h}
              href={h}
              className="public-nav-link text-[15px] font-semibold text-charcoal hover:text-terracotta-700"
            >
              <T>{l}</T>
            </Link>
          ))}
        </nav>
        <div className="hidden items-center gap-2 lg:flex">
          <Btn as={Link} href="/login" variant="ghost" size="sm">
            Sign in
          </Btn>
          <Btn as={Link} href="/demo" size="sm">
            Live demo
          </Btn>
        </div>
        <button
          className="lg:hidden"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? <X /> : <Menu />}
        </button>
      </div>
      {open && (
        <nav aria-label="Mobile" className="border-t border-ivory-300 bg-ivory px-4 py-3 lg:hidden">
          <ul className="space-y-1">
            {[...LINKS, ["/login", "Sign in"], ["/demo", "Live demo"]].map(([h, l]) => (
              <li key={h}>
                <Link href={h} onClick={() => setOpen(false)} className="block rounded px-2 py-2.5 font-semibold">
                  <T>{l}</T>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="bg-forest text-ivory">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <Logo light />
          <p className="deva mt-4 text-lg font-semibold">खुशियों से थाली तक।</p>
          <p className="mt-2 max-w-xs text-[15px] opacity-80">
            Bridging Surplus. Nourishing Lives. Coordinating surplus food rescue across Greater Noida and Delhi NCR.
          </p>
        </div>
        <FooterCol
          title="Product"
          items={[
            ["/how-it-works", "How it works"],
            ["/food-safety", "Food safety"],
            ["/partners", "Business partnerships"],
            ["/demo", "Live demo"],
          ]}
        />
        <FooterCol
          title="Company"
          items={[
            ["/about", "About"],
            ["/contact", "Contact"],
            ["/login", "Sign in"],
            ["/register", "Register"],
          ]}
        />
        <FooterCol
          title="Legal"
          items={[
            ["/privacy", "Privacy"],
            ["/terms", "Terms"],
          ]}
        />
      </div>
      <div className="border-t border-white/15">
        <p className="mx-auto max-w-6xl px-4 py-5 text-[13px] opacity-75 sm:px-6">
          AnnSetu is a hackathon-stage prototype built for AWS × WeMakeDevs Winter Hacks. All demo organisations,
          volunteers and records are fictional. Software eligibility screening is not a professional food-safety
          assessment. Photographs: Pexels contributors (RDNE Stock project, Julia M Cameron).
        </p>
      </div>
    </footer>
  );
}

function FooterCol({ title, items }) {
  return (
    <div>
      <h2 className="mb-3 text-sm font-extrabold uppercase tracking-wide opacity-70">{title}</h2>
      <ul className="space-y-2">
        {items.map(([h, l]) => (
          <li key={h}>
            <Link href={h} className="text-[15px] hover:underline">
              <T>{l}</T>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
