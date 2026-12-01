/**
 * Brand colour per organization (2026-11-30): an administrator picks one of these presets; the
 * organization's staff app and its customers' pages (portal, sign-up, paused, usage) use it.
 * ThinkNet blue is the default. Every shade was computed from the base colour and checked:
 * text on white and on the tint, white text on buttons, and dark-mode text on the dark panel are
 * all at least 4.5:1 (WCAG AA). The sign-in page stays ThinkNet's (no organization is known yet).
 */

export type BrandPreset = { key: string; label: string; brand: string; strong: string; button: string; buttonEnd: string; tint: string; border: string; glow: string; darkStrong: string; darkTint: string; darkBorder: string };

export const BRAND_PRESETS: readonly BrandPreset[] = [
  { key: "thinknet", label: "ThinkNet blue", brand: "#09aeee", strong: "#06759f", button: "#067aa7", buttonEnd: "#056c93", tint: "#e4f6fd", border: "#b5e7fa", glow: "#ddf4fd", darkStrong: "#3fc4f8", darkTint: "#104d70", darkBorder: "#0d6f9d" },
  { key: "ocean", label: "Ocean blue", brand: "#1d6fd1", strong: "#1b69c6", button: "#1d6fd1", buttonEnd: "#1b65bf", tint: "#e6effa", border: "#bbd4f1", glow: "#dfebf9", darkStrong: "#6ca6eb", darkTint: "#163a67", darkBorder: "#184d8d" },
  { key: "green", label: "Green", brand: "#16a34a", strong: "#117d39", button: "#11813b", buttonEnd: "#0f6f33", tint: "#e5f5eb", border: "#b9e3c9", glow: "#def2e6", darkStrong: "#1bc75a", darkTint: "#14493f", darkBorder: "#156943" },
  { key: "teal", label: "Teal", brand: "#0d9488", strong: "#0b786e", button: "#0b7f75", buttonEnd: "#096c64", tint: "#e4f3f2", border: "#b6dfdb", glow: "#ddf0ee", darkStrong: "#11beaf", darkTint: "#114551", darkBorder: "#106165" },
  { key: "purple", label: "Purple", brand: "#7c3aed", strong: "#7c3aed", button: "#7c3aed", buttonEnd: "#7027eb", tint: "#f1e9fd", border: "#d8c4fa", glow: "#ede3fc", darkStrong: "#b189f4", darkTint: "#322a70", darkBorder: "#4d309c" },
  { key: "magenta", label: "Magenta", brand: "#c026d3", strong: "#b023c2", button: "#bc25cf", buttonEnd: "#ac22be", tint: "#f8e7fa", border: "#ecbef2", glow: "#f6e1f9", darkStrong: "#db78e7", darkTint: "#472468", darkBorder: "#72258e" },
  { key: "orange", label: "Orange", brand: "#ea580c", strong: "#b9460a", button: "#c3490a", buttonEnd: "#b04209", tint: "#fdede4", border: "#f9cdb6", glow: "#fce8dd", darkStrong: "#f6874d", darkTint: "#53332c", darkBorder: "#894021" },
  { key: "red", label: "Red", brand: "#dc2626", strong: "#cd2121", button: "#dc2626", buttonEnd: "#cd2121", tint: "#fbe7e7", border: "#f4bebe", glow: "#fae1e1", darkStrong: "#e97777", darkTint: "#4f2434", darkBorder: "#82252f" },
];
export const DEFAULT_BRAND = "thinknet";
export const BRAND_KEYS = BRAND_PRESETS.map((p) => p.key) as [string, ...string[]];

/** The organization's preset (settings.brandColor), or ThinkNet blue. */
export function brandOf(settings: unknown): BrandPreset {
  const key = (settings as { brandColor?: unknown } | null)?.brandColor;
  return BRAND_PRESETS.find((p) => p.key === key) ?? BRAND_PRESETS[0];
}

/** The CSS variables for a preset (light and dark). Only preset values go in: no user text. */
export function brandCss(p: BrandPreset) {
  return `:root{--brand:${p.brand};--brand-strong:${p.strong};--brand-nav:${p.strong};--brand-button:${p.button};--brand-button-end:${p.buttonEnd};--brand-tint:${p.tint};--brand-border:${p.border};--brand-glow:${p.glow}}`
    + `[data-theme="dark"]{--brand-strong:${p.darkStrong};--brand-nav:${p.darkStrong};--brand-tint:${p.darkTint};--brand-border:${p.darkBorder}}`;
}
