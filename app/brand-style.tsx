import { brandCss, brandOf, DEFAULT_BRAND } from "@/lib/brand";

/** The organization's brand colour for this page (server component). Nothing for the default. */
export function BrandStyle({ settings }: { settings: unknown }) {
  const preset = brandOf(settings);
  if (preset.key === DEFAULT_BRAND) return null;
  return <style dangerouslySetInnerHTML={{ __html: brandCss(preset) }} />;
}
