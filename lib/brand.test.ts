import { describe, expect, it } from "vitest";
import { BRAND_PRESETS, brandCss, brandOf } from "@/lib/brand";

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const WHITE = "#ffffff"; const DARK_PANEL = "#13233a";

describe("brand colour presets", () => {
  it.each(BRAND_PRESETS.map((p) => [p.label, p] as const))("%s keeps every text readable (at least 4.5:1)", (_label, p) => {
    expect(contrast(p.strong, WHITE)).toBeGreaterThanOrEqual(4.5);      // links and labels on white
    expect(contrast(p.strong, p.tint)).toBeGreaterThanOrEqual(4.5);     // the active tab / menu item
    expect(contrast(WHITE, p.button)).toBeGreaterThanOrEqual(4.5);      // button text
    expect(contrast(WHITE, p.buttonEnd)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.darkStrong, DARK_PANEL)).toBeGreaterThanOrEqual(4.5); // dark mode
    expect(contrast(p.darkStrong, p.darkTint)).toBeGreaterThanOrEqual(4.5);
  });

  it("ThinkNet blue is the default and the first; keys are unique", () => {
    expect(brandOf(null).key).toBe("thinknet");
    expect(brandOf({ brandColor: "nonsense" }).key).toBe("thinknet");
    expect(brandOf({ brandColor: "green" }).label).toBe("Green");
    expect(new Set(BRAND_PRESETS.map((p) => p.key)).size).toBe(BRAND_PRESETS.length);
  });

  it("the CSS holds only colour values, for light and dark", () => {
    const css = brandCss(brandOf({ brandColor: "purple" }));
    expect(css).toMatch(/^:root\{--brand:#7c3aed;.*\}\[data-theme="dark"\]\{.*\}$/);
    expect(css.replace(/--[a-z-]+:#[0-9a-f]{6}/g, "").replace(/[:;{}[\]="a-z-]/g, "")).toBe("");
  });
});
