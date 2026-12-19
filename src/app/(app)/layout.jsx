import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServerSession } from "@/server/session";
import AppShell from "@/components/AppShell";
import { Language } from "@/components/Language";
import { LANG_COOKIE, normalizeLang } from "@/lib/i18n";

export const dynamic = "force-dynamic";

// Signed-in pages are already dynamic, so the language cookie is read here and the server
// renders the chosen language. The root layout stays static so public pages keep prerendering.
export default async function AppLayout({ children }) {
  const s = await getServerSession();
  if (!s) redirect("/login");
  const lang = normalizeLang((await cookies()).get(LANG_COOKIE)?.value);
  return (
    <Language initialLang={lang} showButton={false}>
      {/* lang on the wrapper makes :lang(hi) styles and screen readers right in the first paint;
          the provider then mirrors it onto <html>. */}
      <div lang={lang}>
        <AppShell session={{ role: s.role, name: s.name, email: s.email, isDemo: s.isDemo }}>{children}</AppShell>
      </div>
    </Language>
  );
}
