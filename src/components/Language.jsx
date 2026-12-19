"use client";
import { createContext, useCallback, useContext, useEffect, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { LANG_COOKIE, normalizeLang, phrase, translate } from "@/lib/i18n";

// The language lives in a cookie so the server can render signed-in pages in Hindi with no
// flash of English. The cookie is the external store; the server snapshot is the value the
// server read (initialLang), so server HTML and the first client render agree.
const LANG_EVENT = "annsetu-lang-change";
const Locale = createContext("en");
const SwitchLocale = createContext(() => {});

function readCookie() {
  try {
    const m = document.cookie.match(new RegExp(`(?:^|; )${LANG_COOKIE}=([^;]*)`));
    return normalizeLang(m?.[1]);
  } catch {
    return "en";
  }
}
function subscribe(onChange) {
  window.addEventListener(LANG_EVENT, onChange);
  return () => window.removeEventListener(LANG_EVENT, onChange);
}

export function Language({ children, initialLang = "en", showButton = true }) {
  const router = useRouter();
  const lang = useSyncExternalStore(subscribe, readCookie, () => normalizeLang(initialLang));
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const toggle = useCallback(() => {
    const next = readCookie() === "en" ? "hi" : "en";
    document.cookie = `${LANG_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
    window.dispatchEvent(new Event(LANG_EVENT));
    router.refresh();
  }, [router]);
  return (
    <Locale.Provider value={lang}>
      {showButton && (
        <button
          type="button"
          className="locale-btn fixed bottom-4 right-4 z-[1100] rounded-full border border-forest bg-ivory px-4 py-2 font-bold text-forest shadow-md"
          onClick={toggle}
          lang={lang === "en" ? "hi" : "en"}
        >
          {lang === "en" ? "हिन्दी" : "English"}
        </button>
      )}
      <SwitchLocale.Provider value={toggle}>{children}</SwitchLocale.Provider>
    </Locale.Provider>
  );
}

export function HeaderLanguage() {
  const toggle = useContext(SwitchLocale);
  const lang = useContext(Locale);
  return (
    <button type="button" className="header-language" onClick={toggle} lang={lang === "en" ? "hi" : "en"}>
      {lang === "en" ? "हिन्दी" : "English"}
    </button>
  );
}

// For tests and non-routed renders: provides a fixed language with no toggle.
export function LocaleProvider({ lang = "en", children }) {
  return <Locale.Provider value={normalizeLang(lang)}>{children}</Locale.Provider>;
}

export function useLang() {
  return useContext(Locale);
}

// t("ngo.review.accept", { meals: 90 })
export function useT() {
  const lang = useContext(Locale);
  return useCallback((key, vars) => translate(lang, key, vars), [lang]);
}

export function T({ children }) {
  const lang = useContext(Locale);
  return phrase(lang, children);
}
