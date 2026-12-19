import OneTap from "./OneTap";
import { TOKENS } from "@/lib/tokens";

export const metadata = { title: "Food offered to you · AnnSetu", robots: { index: false, follow: false } };
// The token is a credential: never cache or prerender this page, and never leak it as a referrer.
export const dynamic = "force-dynamic";
export const viewport = { themeColor: TOKENS.forest };

export default async function OneTapPage({ params }) {
  const { token } = await params;
  return (
    <>
      <meta name="referrer" content="no-referrer" />
      <OneTap token={token} />
    </>
  );
}
