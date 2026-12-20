// JS mirror of the theme colours in globals.css, for libraries that need a literal colour
// (Leaflet markers, QR codes, <meta name="theme-color">). In the browser the live CSS custom
// property wins, so globals.css stays the single source of truth.
export const TOKENS = {
  forest: "#123c32",
  "forest-700": "#1b5144",
  charcoal: "#202824",
  "charcoal-70": "#4a534e",
  "terracotta-700": "#9f4423",
  "marigold-700": "#A84300",
  "ivory-300": "#e6e0cf",
};

export function token(name) {
  if (typeof window !== "undefined") {
    const live = getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
    if (live) return live;
  }
  return TOKENS[name];
}
