import en from "./en";
import hi from "./hi";
import { phrases } from "./phrases-hi";

export const LANG_COOKIE = "annsetu-lang";
export const DICTS = { en, hi };

export function normalizeLang(value) {
  return value === "hi" ? "hi" : "en";
}

export function lookup(dict, key) {
  let node = dict;
  for (const part of key.split(".")) {
    if (node == null || typeof node !== "object") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

function fill(text, vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name) => (vars[name] == null ? m : String(vars[name])));
}

// Hindi first, then English, then the key itself so a missing string is visible, not blank.
export function translate(lang, key, vars) {
  const text = (lang === "hi" && lookup(hi, key)) || lookup(en, key) || key;
  return fill(text, vars);
}

// Every leaf key under an optional prefix, e.g. flatKeys(en, "ngo").
export function flatKeys(dict, prefix = "") {
  const start = prefix ? prefix.split(".").reduce((n, p) => n?.[p], dict) : dict;
  const out = [];
  (function walk(node, path) {
    for (const [k, v] of Object.entries(node || {})) {
      const p = path ? `${path}.${k}` : k;
      if (v && typeof v === "object") walk(v, p);
      else out.push(p);
    }
  })(start, prefix);
  return out;
}

// Legacy sentence-keyed lookup used by <T> for public pages not yet moved to keys.
export function phrase(lang, text) {
  if (lang !== "hi" || typeof text !== "string") return text;
  return phrases[text.trim()] || text;
}
