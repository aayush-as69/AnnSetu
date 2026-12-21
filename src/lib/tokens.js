// JS mirror of the theme colours in globals.css, for libraries that need a literal colour
// (Leaflet markers, QR codes, <meta name="theme-color">). In the browser the live CSS custom
// property wins, so globals.css stays the single source of truth.
export const TOKENS = {
  forest: "#2a211b",
  "forest-700": "#4a3c32",
  charcoal: "#29231f",
  "charcoal-70": "#5e554e",
  "terracotta-700": "#a3341f",
  "marigold-700": "#b84a00",
  marigold: "#fc8019",
  leaf: "#1f7a4d",
  "ivory-300": "#ebe2d9",
};

export function token(name) {
  if (typeof window !== "undefined") {
    const live = getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
    if (live) return live;
  }
  return TOKENS[name];
}
