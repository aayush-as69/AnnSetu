import "./globals.css";
import "./market.css";
import { TOKENS } from "@/lib/tokens";
import { manrope, devanagari } from "./fonts";
import { Language } from "@/components/Language";
import Providers from "@/components/Providers";

export const metadata = {
  title: { default: "AnnSetu — Bridging Surplus. Nourishing Lives.", template: "%s · AnnSetu" },
  description:
    "AnnSetu coordinates surplus food rescue in Greater Noida and Delhi NCR: screening, explainable matching, volunteers and verified handovers.",
};

export const viewport = { themeColor: TOKENS.forest };

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={`${manrope.variable} ${devanagari.variable}`}>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <Providers>
          <Language>{children}</Language>
        </Providers>
      </body>
    </html>
  );
}
