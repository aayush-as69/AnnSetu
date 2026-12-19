import Link from "next/link";
import { fraunces } from "../fonts";
import { Logo } from "@/components/ui";
export default function AuthLayout({ children }) {
  return (
    <div className={`min-h-screen ${fraunces.variable}`}>
      <header className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
        <Link href="/" aria-label="AnnSetu home">
          <Logo />
        </Link>
        <Link href="/" className="text-sm font-bold text-forest underline">
          Back to site
        </Link>
      </header>
      <main id="main">{children}</main>
    </div>
  );
}
