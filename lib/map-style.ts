import type * as maplibregl from "maplibre-gl";

/** The street basemap every map uses (OpenStreetMap raster, dimmed for dark mode), or NEXT_PUBLIC_BASEMAP_STYLE_URL. */
const defaultStyle: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    "open-street-map": {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [{ id: "base-tiles", type: "raster", source: "open-street-map" }],
};

const darkStyle: maplibregl.StyleSpecification = {
  ...defaultStyle,
  layers: [{
    id: "base-tiles",
    type: "raster",
    source: "open-street-map",
    paint: { "raster-brightness-max": 0.55, "raster-saturation": -0.55, "raster-contrast": 0.25, "raster-hue-rotate": 200 },
  }],
};

export function streetStyle(dark: boolean): maplibregl.StyleSpecification | string {
  return process.env.NEXT_PUBLIC_BASEMAP_STYLE_URL || (dark ? darkStyle : defaultStyle);
}
