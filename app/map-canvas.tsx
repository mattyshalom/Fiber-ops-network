"use client";

import maplibregl, { type GeoJSONSource, type Map as MapLibreMap } from "maplibre-gl";
import { LocateFixed, LocateOff, MapPin, Satellite, Search, X } from "lucide-react";
import { useTheme } from "@/app/theme";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { parseCoordinates } from "@/lib/coordinates";
import { closureDegradation, closureHealthLevel, customerHealthLevel, type PredictiveHealthFlags } from "@/lib/p5/map-overlay";

export type NetworkAsset = {
  id: string;
  code: string;
  name: string;
  type: string;
  status: string;
  ownership: string;
  geometry: GeoJSON.Geometry;
  properties: Record<string, unknown>;
  strandCount: number | null;
  version: number;
  project?: { id: string; name: string; code: string } | null;
};

/** One colour per kind of box on the map; deployment status is the ring around it. */
export const BOX_TYPE_COLORS: Record<string, string> = {
  POP: "#1f5fbf", FDT: "#7b3fc4", FAT: "#12a150", CLOSURE: "#e07b00", ODF: "#0e9aa7", TERMINAL: "#5b6b7a",
};

export type CustomerMapPoint = {
  id: string;
  accountRef: string;
  name: string;
  address: string | null;
  customerStatus: string;
  latitude: number;
  longitude: number;
  fat: { id: string; code: string; name: string; type: string } | null;
  portNumber: number | null;
  /** Splitter whose port serves the customer, when linked in Box records. */
  splitter?: string | null;
  status: string;
  chain: { id: string; code: string; name: string; type: string }[];
  /** P5 SLA forecast; null when the feature is off. */
  slaRiskScore?: string | null;
};

export type OtdrFaultPoint = {
  id: string;
  reason: string;
  detail: string | null;
  location: string | null;
  distanceKm: number;
  affectedCustomers: number;
  atRiskCustomers: number;
  status: string;
  geometry: { type: "Point"; coordinates: [number, number] };
  trace: { fileName: string };
};

type Props = {
  assets: NetworkAsset[];
  snapAssets: NetworkAsset[];
  allAssets: NetworkAsset[];
  customers: CustomerMapPoint[];
  /** Draw P5 at-risk rings around closures and customers. */
  healthOverlay: boolean;
  predictiveHealth: PredictiveHealthFlags;
  /** Unresolved OTDR faults with a map position (empty to hide). */
  otdrFaults: OtdrFaultPoint[];
  /** Fly here when `key` changes (e.g. "Show on map" from fault localization). */
  focus: { point: [number, number]; key: number } | null;
  drawType: string | null;
  cableColor: string;
  pendingGeometry: GeoJSON.Geometry | null;
  onGeometry: (geometry: GeoJSON.Geometry) => void;
  onSelect: (id: string) => void;
  /** A customer pin was clicked. */
  onSelectCustomer?: (id: string) => void;
  onContextMenu: (menu: { id: string; x: number; y: number } | null) => void;
};

export const CABLE_COLORS = [
  { value: "#19a8b8", label: "Cyan" },
  { value: "#2373b9", label: "Blue" },
  { value: "#17a675", label: "Green" },
  { value: "#f2b21b", label: "Yellow" },
  { value: "#f07f2c", label: "Orange" },
  { value: "#dd6259", label: "Red" },
  { value: "#8d65bf", label: "Violet" },
  { value: "#e0568f", label: "Pink" },
  { value: "#172d42", label: "Black" },
  { value: "#ffffff", label: "White" },
];
export const DEFAULT_CABLE_COLOR = CABLE_COLORS[0].value;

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

function streetStyle(dark: boolean): maplibregl.StyleSpecification | string {
  return process.env.NEXT_PUBLIC_BASEMAP_STYLE_URL || (dark ? darkStyle : defaultStyle);
}

const satelliteStyle: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    imagery: {
      type: "raster",
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      tileSize: 256,
      attribution: "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
    },
  },
  layers: [{ id: "satellite-tiles", type: "raster", source: "imagery" }],
};

// Placement from a GPS fix is only offered when the reported error radius is this small.
const MAX_PLACEMENT_ACCURACY_M = 30;

function accuracyQuality(accuracy: number) {
  if (accuracy <= 15) return "Good";
  if (accuracy <= MAX_PLACEMENT_ACCURACY_M) return "Fair";
  return "Poor";
}

function distanceMeters(a: [number, number], b: [number, number]) {
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

type SnapTarget = { id: string; label: string; coordinate: [number, number] };
const SNAP_RADIUS_PX = 14;

function findSnapTarget(map: MapLibreMap, point: maplibregl.Point, assets: NetworkAsset[]): SnapTarget | null {
  let closest: SnapTarget | null = null;
  let closestDistance = SNAP_RADIUS_PX;

  for (const asset of assets) {
    let coordinates: [number, number][] = [];
    if (asset.geometry.type === "Point" && asset.type !== "CABLE") {
      coordinates = [asset.geometry.coordinates as [number, number]];
    } else if (asset.geometry.type === "LineString") {
      const line = asset.geometry.coordinates as [number, number][];
      if (line.length) coordinates = [line[0], line[line.length - 1]];
    }

    for (const coordinate of coordinates) {
      const projected = map.project(coordinate);
      const distance = Math.hypot(projected.x - point.x, projected.y - point.y);
      if (distance < closestDistance) {
        closestDistance = distance;
        closest = { id: asset.id, label: asset.name || asset.code, coordinate };
      }
    }
  }
  return closest;
}

type SearchPlace = { id: string; label: string; coordinates: [number, number]; bounds: number[] | null };

function networkStatusColors(): Record<string, string> {
  const styles = getComputedStyle(document.documentElement);
  const read = (status: string, fallback: string) =>
    styles.getPropertyValue(`--map-status-${status.toLowerCase()}`).trim() || fallback;
  return {
    PLANNED: read("PLANNED", "#9ba8b7"),
    INSTALLED: read("INSTALLED", "#3278c4"),
    COMMISSIONED: read("COMMISSIONED", "#17a675"),
    DAMAGED: read("DAMAGED", "#dd6259"),
    RETIRED: read("RETIRED", "#667085"),
    WARNING: read("WARNING", "#f2b21b"),
  };
}

export function MapCanvas({ assets, snapAssets, allAssets, customers, healthOverlay, predictiveHealth, otdrFaults, focus, drawType, cableColor, pendingGeometry, onGeometry, onSelect, onSelectCustomer, onContextMenu }: Props) {
  const { theme } = useTheme();
  const darkRef = useRef(theme === "dark");
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const assetsRef = useRef(assets);
  const snapAssetsRef = useRef(snapAssets);
  const allAssetsRef = useRef(allAssets);
  const customersRef = useRef(customers);
  const healthOverlayRef = useRef(healthOverlay);
  const predictiveHealthRef = useRef(predictiveHealth);
  const otdrFaultsRef = useRef(otdrFaults);
  const draftRef = useRef<GeoJSON.FeatureCollection>(emptyDraft);
  const cableColorRef = useRef(cableColor);
  const drawTypeRef = useRef(drawType);
  const onGeometryRef = useRef(onGeometry);
  const onSelectRef = useRef(onSelect);
  const onContextMenuRef = useRef(onContextMenu);
  const initialStyleMounted = useRef(false);
  const initialViewFitted = useRef(false);
  const routeVertices = useRef<[number, number][]>([]);
  const routeAttachments = useRef<(SnapTarget | null)[]>([]);
  const [vertexCount, setVertexCount] = useState(0);
  const [snapLabel, setSnapLabel] = useState("");
  const [routeWarning, setRouteWarning] = useState("");
  const locationRef = useRef<LiveLocation | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const [baseMap, setBaseMap] = useState<"street" | "satellite">("street");
  const [isTracking, setIsTracking] = useState(false);
  const [location, setLocation] = useState<LiveLocation | null>(null);
  const [locationError, setLocationError] = useState("");
  const searchMarkerRef = useRef<maplibregl.Marker | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [results, setResults] = useState<SearchPlace[]>([]);
  const [searchedPlace, setSearchedPlace] = useState<SearchPlace | null>(null);

  assetsRef.current = assets;
  snapAssetsRef.current = snapAssets;
  allAssetsRef.current = allAssets;
  customersRef.current = customers;
  healthOverlayRef.current = healthOverlay;
  predictiveHealthRef.current = predictiveHealth;
  otdrFaultsRef.current = otdrFaults;
  cableColorRef.current = cableColor;

  function setDraft(coordinates: [number, number][], cursor?: [number, number]) {
    draftRef.current = draftToGeoJSON(coordinates, cableColorRef.current, cursor);
    (mapRef.current?.getSource("cable-draft") as GeoJSONSource | undefined)?.setData(draftRef.current);
  }
  const setDraftRef = useRef(setDraft);
  setDraftRef.current = setDraft;

  function setVertices(vertices: [number, number][], attachments = routeAttachments.current.slice(0, vertices.length)) {
    routeVertices.current = vertices;
    routeAttachments.current = attachments;
    setVertexCount(vertices.length);
    setDraftRef.current(vertices);
  }
  const setVerticesRef = useRef(setVertices);
  setVerticesRef.current = setVertices;

  function finishRoute(force = false) {
    const vertices = routeVertices.current;
    if (vertices.length < 2) return;
    const attachments = routeAttachments.current;
    const missing: string[] = [];
    if (!attachments[0]) missing.push("start");
    if (!attachments[vertices.length - 1]) missing.push("end");
    if (missing.length && !force) {
      setRouteWarning(`Route ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not connected to an existing node or cable end. Snap ${missing.length === 1 ? "it" : "them"} to connect, or finish anyway.`);
      return;
    }
    setRouteWarning("");
    routeVertices.current = [];
    routeAttachments.current = [];
    setVertexCount(0);
    setDraftRef.current(vertices);
    onGeometryRef.current({ type: "LineString", coordinates: vertices });
  }
  const finishRouteRef = useRef(finishRoute);
  finishRouteRef.current = finishRoute;

  useEffect(() => {
    drawTypeRef.current = drawType;
    setVerticesRef.current([]);
    setSnapLabel("");
    setRouteWarning("");
  }, [drawType]);

  useEffect(() => {
    if (drawType !== "CABLE") return;
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.key === "Enter") finishRouteRef.current();
      else if (event.key === "Backspace" || (event.key.toLowerCase() === "z" && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        setVerticesRef.current(routeVertices.current.slice(0, -1));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawType]);
  useEffect(() => { onGeometryRef.current = onGeometry; }, [onGeometry]);
  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);
  const onSelectCustomerRef = useRef(onSelectCustomer);
  useEffect(() => { onSelectCustomerRef.current = onSelectCustomer; }, [onSelectCustomer]);
  useEffect(() => { onContextMenuRef.current = onContextMenu; }, [onContextMenu]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: streetStyle(darkRef.current),
      center: [3.59, 6.69],
      zoom: 13,
      minZoom: 3,
      maxZoom: 19,
      attributionControl: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "bottom-right");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: "metric" }), "bottom-left");
    map.on("style.load", () => {
      const colors = networkStatusColors();
      if (!map.getSource("network-assets")) {
        map.addSource("network-assets", { type: "geojson", data: assetsToGeoJSON(assetsRef.current) });
        map.addLayer({
          id: "asset-lines-casing",
          type: "line",
          source: "network-assets",
          filter: ["all", ["==", ["geometry-type"], "LineString"], ["has", "color"]],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 8], "line-opacity": 0.85 },
        });
        map.addLayer({
          id: "asset-lines",
          type: "line",
          source: "network-assets",
          filter: ["==", ["geometry-type"], "LineString"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": ["coalesce", ["get", "color"], ["match", ["get", "status"], "COMMISSIONED", colors.COMMISSIONED, "INSTALLED", colors.INSTALLED, "DAMAGED", colors.DAMAGED, "PLANNED", colors.PLANNED, colors.RETIRED]],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2, 16, 5],
            "line-opacity": 0.9,
          },
        });
        map.addLayer({
          id: "asset-points",
          type: "circle",
          source: "network-assets",
          filter: ["==", ["geometry-type"], "Point"],
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 4, 15, 8],
            // Fill: the kind of box. Ring: its status (white when commissioned, so the kind stays clear).
            "circle-color": ["match", ["get", "type"], ...Object.entries(BOX_TYPE_COLORS).flat(), "#8a99a8"] as unknown as maplibregl.ExpressionSpecification,
            "circle-stroke-color": ["match", ["get", "status"], "COMMISSIONED", "#ffffff", "INSTALLED", colors.INSTALLED, "DAMAGED", colors.DAMAGED, "PLANNED", colors.PLANNED, colors.RETIRED],
            "circle-stroke-width": ["match", ["get", "status"], "COMMISSIONED", 2, 3],
          },
        });
      }
      if (!map.getSource("network-customers")) {
        map.addSource("network-customers", { type: "geojson", data: customersToGeoJSON(customersRef.current, allAssetsRef.current) });
        map.addLayer({
          id: "customer-chains",
          type: "line",
          source: "network-customers",
          filter: ["==", ["get", "kind"], "chain"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": ["match", ["get", "status"], "CONNECTED", colors.COMMISSIONED, "INCOMPLETE", colors.WARNING, "AMBIGUOUS", colors.WARNING, colors.PLANNED],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 16, 3],
            "line-dasharray": [2, 1.6],
            "line-opacity": 0.85,
          },
        });
        map.addLayer({
          id: "customer-points",
          type: "circle",
          source: "network-customers",
          filter: ["==", ["get", "kind"], "customer"],
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 3.5, 15, 6.5],
            "circle-color": ["match", ["get", "status"], "CONNECTED", colors.COMMISSIONED, "INCOMPLETE", colors.WARNING, "AMBIGUOUS", colors.WARNING, colors.PLANNED],
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1.5,
          },
        });
      }
      if (!map.getSource("current-location")) {
        map.addSource("current-location", { type: "geojson", data: locationToGeoJSON(locationRef.current) });
        map.addLayer({
          id: "location-accuracy",
          type: "fill",
          source: "current-location",
          filter: ["==", ["geometry-type"], "Polygon"],
          paint: { "fill-color": "#2373b9", "fill-opacity": 0.12 },
        });
        map.addLayer({
          id: "location-accuracy-outline",
          type: "line",
          source: "current-location",
          filter: ["==", ["geometry-type"], "Polygon"],
          paint: { "line-color": "#2373b9", "line-opacity": 0.45, "line-width": 1 },
        });
        map.addLayer({
          id: "current-location-halo",
          type: "circle",
          source: "current-location",
          filter: ["==", ["geometry-type"], "Point"],
          paint: { "circle-radius": 11, "circle-color": "#2373b9", "circle-opacity": 0.2 },
        });
        map.addLayer({
          id: "current-location-dot",
          type: "circle",
          source: "current-location",
          filter: ["==", ["geometry-type"], "Point"],
          paint: { "circle-radius": 6, "circle-color": "#2373b9", "circle-stroke-color": "#ffffff", "circle-stroke-width": 2.5 },
        });
      }
      if (!map.getSource("cable-draft")) {
        map.addSource("cable-draft", { type: "geojson", data: draftRef.current });
        map.addLayer({
          id: "cable-draft-casing",
          type: "line",
          source: "cable-draft",
          filter: ["==", ["geometry-type"], "LineString"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#ffffff", "line-width": 9, "line-opacity": 0.9 },
        });
        map.addLayer({
          id: "cable-draft-line",
          type: "line",
          source: "cable-draft",
          filter: ["==", ["geometry-type"], "LineString"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": ["get", "color"], "line-width": 5 },
        });
        map.addLayer({
          id: "cable-draft-points",
          type: "circle",
          source: "cable-draft",
          filter: ["==", ["geometry-type"], "Point"],
          paint: { "circle-radius": 7, "circle-color": ["get", "color"], "circle-stroke-color": "#172d42", "circle-stroke-width": 2.5 },
        });
      }
      // Add incident heat map source and layer (inside style.load handler)
      if (!map.getSource("incident-heat")) {
        map.addSource("incident-heat", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "incident-heat-layer",
          type: "heatmap",
          source: "incident-heat",
          layout: { visibility: "none" },
          paint: {
            "heatmap-color": [
              "interpolate", ["linear"], ["heatmap-density"],
              0, "rgba(0,0,255,0)",
              0.2, "rgba(0,255,255,0.4)",
              0.4, "rgba(0,255,0,0.5)",
              0.6, "rgba(255,255,0,0.7)",
              0.8, "rgba(255,165,0,0.85)",
              1, "rgba(255,0,0,0.9)",
            ],
            "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 10, 15, 15, 30],
            "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 10, 0.5, 15, 0.8],
            "heatmap-weight": ["coalesce", ["get", "weight"], 1],
          },
        });
      }
      // P5 at-risk overlay: a soft halo under the network and a ring on top, so the
      // marker keeps its deployment-status fill and the ring carries the risk.
      if (!map.getSource("health-overlay")) {
        const visibility = healthOverlayRef.current ? "visible" : "none";
        const levelColor: maplibregl.ExpressionSpecification = ["match", ["get", "level"], "critical", colors.DAMAGED, colors.WARNING];
        map.addSource("health-overlay", { type: "geojson", data: healthToGeoJSON(assetsRef.current, customersRef.current, predictiveHealthRef.current) });
        map.addLayer({
          id: "health-halo",
          type: "circle",
          source: "health-overlay",
          layout: { visibility },
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 12, 15, 22],
            "circle-color": levelColor,
            "circle-opacity": ["match", ["get", "level"], "medium", 0.12, 0.22],
            "circle-blur": 0.35,
          },
        }, "asset-lines-casing");
        map.addLayer({
          id: "health-ring",
          type: "circle",
          source: "health-overlay",
          layout: { visibility },
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 8, 15, 13],
            "circle-color": "rgba(0,0,0,0)",
            "circle-stroke-color": levelColor,
            "circle-stroke-width": ["match", ["get", "level"], "medium", 1.75, 2.75],
            "circle-stroke-opacity": ["match", ["get", "level"], "medium", 0.7, 1],
          },
        });
      }
      // OTDR faults: dark-outlined red dots on top of everything, distinct from a
      // damaged asset (red fill, white outline).
      if (!map.getSource("otdr-faults")) {
        map.addSource("otdr-faults", { type: "geojson", data: otdrFaultsToGeoJSON(otdrFaultsRef.current) });
        map.addLayer({
          id: "otdr-fault-halo",
          type: "circle",
          source: "otdr-faults",
          paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 12, 16, 20], "circle-color": colors.DAMAGED, "circle-opacity": 0.25, "circle-blur": 0.4 },
        });
        map.addLayer({
          id: "otdr-fault-points",
          type: "circle",
          source: "otdr-faults",
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 5, 16, 8],
            "circle-color": colors.DAMAGED,
            "circle-stroke-color": "#3a0d0d",
            "circle-stroke-width": 2.5,
            "circle-opacity": ["match", ["get", "status"], "REVIEWED", 0.75, 1],
          },
        });
      }
      (map.getSource("otdr-faults") as GeoJSONSource).setData(otdrFaultsToGeoJSON(otdrFaultsRef.current));
      (map.getSource("network-assets") as GeoJSONSource).setData(assetsToGeoJSON(assetsRef.current));
      (map.getSource("network-customers") as GeoJSONSource).setData(customersToGeoJSON(customersRef.current, allAssetsRef.current));
      (map.getSource("health-overlay") as GeoJSONSource).setData(healthToGeoJSON(assetsRef.current, customersRef.current, predictiveHealthRef.current));
      (map.getSource("current-location") as GeoJSONSource).setData(locationToGeoJSON(locationRef.current));
      (map.getSource("cable-draft") as GeoJSONSource).setData(draftRef.current);
    });
    map.on("mousemove", (event) => {
      if (drawTypeRef.current !== "CABLE") return;
      const snap = findSnapTarget(map, event.point, snapAssetsRef.current);
      setSnapLabel(snap?.label ?? "");
      if (routeVertices.current.length) {
        setDraftRef.current(routeVertices.current, snap?.coordinate ?? [event.lngLat.lng, event.lngLat.lat]);
      }
    });
    map.on("dblclick", () => {
      if (drawTypeRef.current === "CABLE") finishRouteRef.current();
    });
    map.on("click", (event) => {
      const mode = drawTypeRef.current;
      if (mode) {
        const coordinate: [number, number] = [event.lngLat.lng, event.lngLat.lat];
        if (mode === "CABLE") {
          const snap = findSnapTarget(map, event.point, snapAssetsRef.current);
          const snappedCoordinate = snap?.coordinate ?? coordinate;
          const vertices = routeVertices.current;
          const last = vertices[vertices.length - 1];
          // The second click of a double-click lands on the same spot; don't add it twice.
          if (last) {
            const a = map.project(last);
            if (Math.hypot(a.x - event.point.x, a.y - event.point.y) < 5) return;
          }
          setRouteWarning("");
          setVerticesRef.current([...vertices, snappedCoordinate], [...routeAttachments.current, snap]);
        } else {
          onGeometryRef.current({ type: "Point", coordinates: coordinate });
        }
        return;
      }
      // A customer pin on top wins the click.
      if (map.getLayer("customer-points")) {
        const hit = map.queryRenderedFeatures(event.point, { layers: ["customer-points"] })[0]?.properties?.id;
        if (typeof hit === "string" && onSelectCustomerRef.current) { onSelectCustomerRef.current(hit); return; }
      }
      const assetLayers = ["asset-points", "asset-lines"].filter((layer) => map.getLayer(layer));
      if (!assetLayers.length) return;
      const features = map.queryRenderedFeatures(event.point, { layers: assetLayers });
      const assetId = features[0]?.properties?.id ?? features[0]?.id;
      if (typeof assetId === "string" || typeof assetId === "number") onSelectRef.current(String(assetId));
    });
    map.on("contextmenu", (event) => {
      event.preventDefault();
      if (drawTypeRef.current) return;
      const assetLayers = ["asset-points", "asset-lines"].filter((layer) => map.getLayer(layer));
      const features = assetLayers.length ? map.queryRenderedFeatures(event.point, { layers: assetLayers }) : [];
      const assetId = features[0]?.properties?.id ?? features[0]?.id;
      if (typeof assetId === "string" || typeof assetId === "number") {
        onContextMenuRef.current({ id: String(assetId), x: event.point.x, y: event.point.y });
      } else {
        onContextMenuRef.current(null);
      }
    });
    const hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12, className: "asset-hover-popup", maxWidth: "280px" });
    const hideHover = () => { hoverPopup.remove(); if (!drawTypeRef.current) map.getCanvas().style.cursor = ""; };
    for (const layer of ["asset-points", "asset-lines"]) {
      map.on("mousemove", layer, (event) => {
        // A point asset (closure, FAT…) drawn on top of a cable wins the hover, matching click behaviour.
        if (layer === "asset-lines" && map.queryRenderedFeatures(event.point, { layers: ["asset-points"] }).length) return;
        const id = event.features?.[0]?.properties?.id;
        const asset = assetsRef.current.find((candidate) => candidate.id === id);
        if (!asset) return hideHover();
        if (!drawTypeRef.current) map.getCanvas().style.cursor = "pointer";
        hoverPopup.setLngLat(event.lngLat).setDOMContent(hoverContent(asset, predictiveHealthRef.current)).addTo(map);
      });
      map.on("mouseleave", layer, hideHover);
    }
    map.on("mousemove", "customer-points", (event) => {
      const id = event.features?.[0]?.properties?.id;
      const customer = customersRef.current.find((candidate) => candidate.id === id);
      if (!customer) return hideHover();
      if (!drawTypeRef.current) map.getCanvas().style.cursor = "pointer";
      hoverPopup.setLngLat(event.lngLat).setDOMContent(customerHoverContent(customer)).addTo(map);
    });
    map.on("mouseleave", "customer-points", hideHover);
    map.on("mousemove", "otdr-fault-points", (event) => {
      const id = event.features?.[0]?.properties?.id;
      const fault = otdrFaultsRef.current.find((candidate) => candidate.id === id);
      if (!fault) return hideHover();
      if (!drawTypeRef.current) map.getCanvas().style.cursor = "pointer";
      hoverPopup.setLngLat(event.lngLat).setDOMContent(otdrFaultHoverContent(fault)).addTo(map);
    });
    map.on("mouseleave", "otdr-fault-points", hideHover);
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!initialStyleMounted.current) {
      initialStyleMounted.current = true;
      return;
    }
    map.setStyle(baseMap === "satellite" ? satelliteStyle : streetStyle(theme === "dark"));
  }, [baseMap, theme]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = drawType ? "crosshair" : "";
    map.doubleClickZoom[drawType ? "disable" : "enable"]();
  }, [drawType]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource("network-assets") as GeoJSONSource | undefined;
    source?.setData(assetsToGeoJSON(assets));
  }, [assets]);

  // Update incident heat map data
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const loadHeatmap = async () => {
      try {
        const r = await fetch("/api/heatmap");
        if (!r.ok) return;
        const text = await r.text();
        if (!text) return;
        let data: { points?: { longitude: number; latitude: number; weight: number }[] } | null = null;
        try {
          data = JSON.parse(text);
        } catch {
          return;
        }
        const currentMap = mapRef.current;
        if (!data || !currentMap || typeof currentMap.getSource !== "function") return;
        const source = currentMap.getSource("incident-heat") as GeoJSONSource | undefined;
        if (!source) return;
        const points = Array.isArray(data.points) ? data.points : [];
        const geojson: GeoJSON.FeatureCollection = {
          type: "FeatureCollection",
          features: points.map((p) => ({
            type: "Feature" as const,
            geometry: { type: "Point" as const, coordinates: [p.longitude, p.latitude] },
            properties: { weight: p.weight },
          })),
        };
        source.setData(geojson);
        if (currentMap.getLayer("incident-heat-layer")) {
          currentMap.setLayoutProperty("incident-heat-layer", "visibility", points.length > 0 ? "visible" : "none");
        }
      } catch (err) {
        console.error("Heat map fetch error:", err);
      }
    };

    // Load after style is ready; if already loaded, fetch now
    if (map.isStyleLoaded()) {
      void loadHeatmap();
    } else {
      map.once("style.load", () => void loadHeatmap());
    }
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource("network-customers") as GeoJSONSource | undefined;
    source?.setData(customersToGeoJSON(customers, allAssets));
  }, [customers, allAssets]);

  useEffect(() => {
    const source = mapRef.current?.getSource("otdr-faults") as GeoJSONSource | undefined;
    source?.setData(otdrFaultsToGeoJSON(otdrFaults));
  }, [otdrFaults]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    // A requested focus wins over the one-time "fit the whole network" view.
    initialViewFitted.current = true;
    map.flyTo({ center: focus.point, zoom: Math.max(map.getZoom(), 16), essential: true });
  }, [focus]);

  useEffect(() => {
    const source = mapRef.current?.getSource("health-overlay") as GeoJSONSource | undefined;
    source?.setData(healthToGeoJSON(assets, customers, predictiveHealth));
  }, [assets, customers, predictiveHealth]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const layer of ["health-halo", "health-ring"]) {
      if (map.getLayer(layer)) map.setLayoutProperty(layer, "visibility", healthOverlay ? "visible" : "none");
    }
  }, [healthOverlay]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !assets.length || initialViewFitted.current) return;
    const fitNetwork = () => {
      if (initialViewFitted.current || mapRef.current !== map) return;
      const bounds = assetsBounds(assets);
      if (!bounds) return;
      const width = map.getCanvas().clientWidth;
      initialViewFitted.current = true;
      map.fitBounds(bounds, {
        padding: { top: 110, right: Math.min(300, width / 3), bottom: 85, left: Math.min(210, width / 3) },
        maxZoom: 15,
        duration: 0,
      });
    };
    if (map.loaded()) fitNetwork();
    else map.once("load", fitNetwork);
    return () => { map.off("load", fitNetwork); };
  }, [assets]);

  // Keep the drawn route visible while its details are being entered, and recolour it on change.
  useEffect(() => {
    if (pendingGeometry?.type === "LineString") {
      setDraftRef.current(pendingGeometry.coordinates as [number, number][]);
    } else if (drawTypeRef.current === "CABLE" && routeVertices.current.length) {
      setDraftRef.current(routeVertices.current);
    } else {
      setDraftRef.current([]);
    }
  }, [pendingGeometry, cableColor]);

  useEffect(() => {
    if (!isTracking) return;
    if (!navigator.geolocation) {
      setLocationError("This browser does not support location access.");
      setIsTracking(false);
      return;
    }

    let shouldCenter = true;
    const startedAt = Date.now();
    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const nextLocation: LiveLocation = {
          coordinates: [position.coords.longitude, position.coords.latitude],
          accuracy: position.coords.accuracy,
        };
        const current = locationRef.current;
        // Ignore a much less certain reading that falls inside the current error radius (jitter).
        if (current && Date.now() - startedAt > 1000 && nextLocation.accuracy > current.accuracy * 2
          && distanceMeters(current.coordinates, nextLocation.coordinates) < current.accuracy) return;
        locationRef.current = nextLocation;
        setLocation(nextLocation);
        setLocationError("");
        const source = mapRef.current?.getSource("current-location") as GeoJSONSource | undefined;
        source?.setData(locationToGeoJSON(nextLocation));
        const map = mapRef.current;
        if (map && shouldCenter) {
          map.easeTo({ center: nextLocation.coordinates, zoom: nextLocation.accuracy <= 100 ? Math.max(map.getZoom(), 17) : 14 });
          // Keep re-centering while the fix is still settling.
          if (nextLocation.accuracy <= MAX_PLACEMENT_ACCURACY_M || Date.now() - startedAt > 20000) shouldCenter = false;
        }
      },
      (error) => {
        setLocationError(locationErrorMessage(error));
        setIsTracking(false);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
    );

    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [isTracking]);

  function toggleLocationTracking() {
    if (isTracking) {
      setIsTracking(false);
      return;
    }
    setLocationError("");
    setIsTracking(true);
  }

  function showPlace(place: SearchPlace) {
    const map = mapRef.current;
    if (!map) return;
    searchMarkerRef.current?.remove();
    searchMarkerRef.current = new maplibregl.Marker({ color: "#dd6259" }).setLngLat(place.coordinates).addTo(map);
    setSearchedPlace(place);
    setResults([]);
    if (place.bounds?.length === 4) {
      const [south, north, west, east] = place.bounds;
      map.fitBounds([[west, south], [east, north]], { padding: 80, maxZoom: 18 });
    } else {
      map.flyTo({ center: place.coordinates, zoom: 17 });
    }
  }

  function clearSearch() {
    searchMarkerRef.current?.remove();
    searchMarkerRef.current = null;
    setSearchedPlace(null);
    setResults([]);
    setSearchError("");
    setQuery("");
  }

  async function runSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = query.trim();
    if (!text) return;
    setSearchError("");
    setResults([]);

    const coordinate = parseCoordinates(text);
    if (coordinate) {
      showPlace({
        id: "coordinate",
        label: `${coordinate.latitude.toFixed(6)}, ${coordinate.longitude.toFixed(6)}`,
        coordinates: [coordinate.longitude, coordinate.latitude],
        bounds: null,
      });
      return;
    }

    setSearching(true);
    try {
      const response = await fetch(`/api/geocode?q=${encodeURIComponent(text)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Address search failed.");
      const places: SearchPlace[] = data.map((item: { id: string; label: string; latitude: number; longitude: number; bounds: number[] | null }) => ({
        id: item.id,
        label: item.label,
        coordinates: [item.longitude, item.latitude] as [number, number],
        bounds: item.bounds,
      }));
      if (!places.length) setSearchError("No matching address found. Try a fuller address or enter coordinates like 6.6918, 3.5912.");
      else if (places.length === 1) showPlace(places[0]);
      else setResults(places);
    } catch (reason) {
      setSearchError(reason instanceof Error ? reason.message : "Address search failed.");
    } finally {
      setSearching(false);
    }
  }

  const gpsPlaceable = location !== null && location.accuracy <= MAX_PLACEMENT_ACCURACY_M;
  const canPlacePoint = drawType !== null && drawType !== "CABLE";

  return <>
    <div className="map-canvas" ref={containerRef} />
    {drawType === "CABLE" && <div className="route-actions">
      <span>{vertexCount} point{vertexCount === 1 ? "" : "s"}</span>
      {vertexCount > 0 && <button type="button" className="soft-button" onClick={() => { setRouteWarning(""); setVertices(routeVertices.current.slice(0, -1)); }}>Undo point</button>}
      <button type="button" className="primary-button" disabled={vertexCount < 2} onClick={() => finishRoute(Boolean(routeWarning))}>{routeWarning ? "Finish anyway" : "Finish route"}</button>
      <span className="route-connectivity" role={routeWarning ? "alert" : "status"}>{routeWarning || (snapLabel ? `Snap to ${snapLabel}` : "Snap endpoints to a node or cable end")}</span>
    </div>}
    <div className="map-view-controls">
      <form className="map-search" onSubmit={runSearch} role="search">
        <Search size={14} />
        <input aria-label="Search address or coordinates" placeholder="Address or lat, lng…" value={query} onChange={(event) => setQuery(event.target.value)} />
        {(query || searchedPlace) && <button type="button" className="map-search-clear" onClick={clearSearch} aria-label="Clear search"><X size={13} /></button>}
        <button type="submit" className="map-search-submit" disabled={searching || !query.trim()}>{searching ? "…" : "Go"}</button>
      </form>
      {results.length > 0 && <ul className="map-search-results">
        {results.map((place) => <li key={place.id}><button type="button" onClick={() => showPlace(place)}><MapPin size={12} /><span>{place.label}</span></button></li>)}
      </ul>}
      {searchError && <div className="map-location-error" role="alert">{searchError}</div>}
      {searchedPlace && <div className="map-location-status"><MapPin size={12} /><span>{searchedPlace.label}</span></div>}
      {searchedPlace && canPlacePoint && <button type="button" className="primary-button map-capture-button" onClick={() => onGeometryRef.current({ type: "Point", coordinates: searchedPlace.coordinates })}>
        <MapPin size={14} /> Place {drawType.toLowerCase()} at searched point
      </button>}
      <div className="basemap-toggle" role="group" aria-label="Map view">
        <button type="button" className={baseMap === "street" ? "active" : ""} aria-pressed={baseMap === "street"} onClick={() => setBaseMap("street")}>Street</button>
        <button type="button" className={baseMap === "satellite" ? "active" : ""} aria-pressed={baseMap === "satellite"} onClick={() => setBaseMap("satellite")}><Satellite size={13} /> Satellite</button>
      </div>
      <button type="button" className={`soft-button map-location-button ${isTracking ? "tracking" : ""}`} onClick={toggleLocationTracking} aria-pressed={isTracking}>
        {isTracking ? <LocateOff size={14} /> : <LocateFixed size={14} />}
        {isTracking ? "Stop live location" : "Use live location"}
      </button>
      {location && <div className="map-location-status" role="status">
        <span className={isTracking ? "tracking-indicator" : ""} />
        <span>{isTracking ? "Live location updating" : "Last location fix"} · ±{Math.round(location.accuracy)} m · {accuracyQuality(location.accuracy)}</span>
      </div>}
      {location && !gpsPlaceable && <div className="map-location-error">
        Accuracy is too low to place assets from GPS (needs ±{MAX_PLACEMENT_ACCURACY_M} m or better). Desktop browsers often estimate location from Wi‑Fi/IP; use a phone with GPS outdoors, or search/click the map to place precisely.
      </div>}
      {locationError && <div className="map-location-error" role="alert">{locationError}</div>}
      {gpsPlaceable && canPlacePoint && <button type="button" className="primary-button map-capture-button" onClick={() => onGeometryRef.current({ type: "Point", coordinates: location.coordinates })}>
        <LocateFixed size={14} /> Place {drawType.toLowerCase()} here (±{Math.round(location.accuracy)} m)
      </button>}
    </div>
  </>;
}

type LiveLocation = { coordinates: [number, number]; accuracy: number };

const emptyDraft: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

function draftToGeoJSON(coordinates: [number, number][], color: string, cursor?: [number, number]): GeoJSON.FeatureCollection {
  if (!coordinates.length) return emptyDraft;
  const features: GeoJSON.Feature[] = coordinates.map((coordinate) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: coordinate },
    properties: { color },
  }));
  const path = cursor ? [...coordinates, cursor] : coordinates;
  if (path.length > 1) {
    features.unshift({ type: "Feature", geometry: { type: "LineString", coordinates: path }, properties: { color } });
  }
  return { type: "FeatureCollection", features };
}

function assetsToGeoJSON(assets: NetworkAsset[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: assets.map((asset) => {
      const color = asset.properties?.color;
      return {
        type: "Feature",
        id: asset.id,
        geometry: asset.geometry,
        properties: {
          id: asset.id, code: asset.code, name: asset.name, type: asset.type, status: asset.status,
          ...(typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? { color } : {}),
        },
      };
    }),
  };
}

function customersToGeoJSON(customers: CustomerMapPoint[], assets: NetworkAsset[]): GeoJSON.FeatureCollection {
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));
  const features: GeoJSON.Feature[] = [];
  for (const customer of customers) {
    if (!Number.isFinite(customer.latitude) || !Number.isFinite(customer.longitude)) continue;
    const coordinate: [number, number] = [customer.longitude, customer.latitude];
    features.push({
      type: "Feature",
      id: customer.id,
      geometry: { type: "Point", coordinates: coordinate },
      properties: { kind: "customer", id: customer.id, status: customer.status },
    });
    const chainCoordinates: [number, number][] = [coordinate];
    for (const box of customer.chain) {
      const asset = assetById.get(box.id);
      if (asset?.geometry.type === "Point") chainCoordinates.push(asset.geometry.coordinates as [number, number]);
    }
    if (chainCoordinates.length > 1) {
      features.push({
        type: "Feature",
        id: `chain-${customer.id}`,
        geometry: { type: "LineString", coordinates: chainCoordinates },
        properties: { kind: "chain", id: customer.id, status: customer.status },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

/** Points for the at-risk overlay: scored closures (WARNING+) and customers (MEDIUM+). */
function healthToGeoJSON(assets: NetworkAsset[], customers: CustomerMapPoint[], flags: PredictiveHealthFlags): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  if (flags.closures) {
    for (const asset of assets) {
      const level = asset.geometry.type === "Point" ? closureHealthLevel(asset.type, asset.properties) : null;
      if (level) features.push({ type: "Feature", geometry: asset.geometry, properties: { level, kind: "closure", id: asset.id } });
    }
  }
  if (flags.customers) {
    for (const customer of customers) {
      const level = customerHealthLevel(customer.slaRiskScore);
      if (level && Number.isFinite(customer.latitude) && Number.isFinite(customer.longitude)) {
        features.push({ type: "Feature", geometry: { type: "Point", coordinates: [customer.longitude, customer.latitude] }, properties: { level, kind: "customer", id: customer.id } });
      }
    }
  }
  return { type: "FeatureCollection", features };
}

function otdrFaultsToGeoJSON(faults: OtdrFaultPoint[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: faults.map((fault) => ({ type: "Feature", geometry: fault.geometry, properties: { id: fault.id, status: fault.status } })),
  };
}

const otdrReasonLabels: Record<string, string> = { MARKED_FAULT: "Marked fault", HIGH_LOSS: "High loss", PREMATURE_END: "Fiber ends early (likely break)" };

function otdrFaultHoverContent(fault: OtdrFaultPoint) {
  const root = document.createElement("div");
  const row = (label: string, value: string, strong = false) => {
    const line = document.createElement("div");
    const key = document.createElement("span");
    key.textContent = `${label} `;
    key.style.opacity = "0.6";
    const text = document.createElement(strong ? "strong" : "span");
    text.textContent = value;
    line.append(key, text);
    root.append(line);
  };
  row("OTDR fault", otdrReasonLabels[fault.reason] ?? fault.reason, true);
  if (fault.location) row("Where", fault.location);
  row("Distance", `${(fault.distanceKm * 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} m from launch`);
  row("Customers", `${fault.affectedCustomers} affected · ${fault.atRiskCustomers} at risk`);
  row("Status", fault.status.charAt(0) + fault.status.slice(1).toLowerCase());
  row("Trace", fault.trace.fileName);
  return root;
}

const slaRiskLabels: Record<string, string> = {
  LOW: "Low", MEDIUM: "Medium", HIGH: "High", CRITICAL: "Critical", UNKNOWN: "Not assessed (no complete path)",
};

const customerStatusLabels: Record<string, string> = {
  CONNECTED: "Documented path to PoP",
  INCOMPLETE: "Path incomplete",
  AMBIGUOUS: "Reaches multiple PoPs",
  UNASSIGNED: "No FAT port assigned",
};

function customerHoverContent(customer: CustomerMapPoint) {
  const root = document.createElement("div");
  const row = (label: string, value: string, strong = false) => {
    const line = document.createElement("div");
    const key = document.createElement("span");
    key.textContent = `${label} `;
    key.style.opacity = "0.6";
    const text = document.createElement(strong ? "strong" : "span");
    text.textContent = value;
    line.append(key, text);
    root.append(line);
  };
  row("Customer", customer.name || customer.accountRef, true);
  row("Account", customer.accountRef);
  if (customer.fat) row("Served by", `${customer.fat.code}${customer.splitter ? ` · ${customer.splitter}` : ""}${customer.portNumber ? ` · port ${customer.portNumber}` : ""}`);
  row("Path", customerStatusLabels[customer.status] ?? customer.status);
  if (customer.slaRiskScore) row("SLA risk", slaRiskLabels[customer.slaRiskScore] ?? customer.slaRiskScore, customerHealthLevel(customer.slaRiskScore) !== null);
  return root;
}

const typeLabels: Record<string, string> = {
  POP: "PoP", CABLE: "Cable", CLOSURE: "Closure", FDT: "FDT", FAT: "FAT", TERMINAL: "Terminal", EQUIPMENT: "Equipment",
};

function formatCoordinate([longitude, latitude]: number[]) {
  return `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
}

// Built with DOM text nodes so asset names are never interpreted as HTML.
function hoverContent(asset: NetworkAsset, predictiveHealth: PredictiveHealthFlags) {
  const root = document.createElement("div");
  const row = (label: string, value: string, strong = false) => {
    const line = document.createElement("div");
    const key = document.createElement("span");
    key.textContent = `${label} `;
    key.style.opacity = "0.6";
    const text = document.createElement(strong ? "strong" : "span");
    text.textContent = value;
    line.append(key, text);
    root.append(line);
  };
  row("Name", asset.name || asset.code, true);
  row("Type", typeLabels[asset.type] ?? asset.type);
  const degradation = predictiveHealth.closures ? closureDegradation(asset.type, asset.properties) : null;
  if (degradation) {
    const band = degradation.band.charAt(0) + degradation.band.slice(1).toLowerCase();
    row("Degradation", `${degradation.pct.toFixed(1)}% · ${band}`, closureHealthLevel(asset.type, asset.properties) !== null);
  }
  const geometry = asset.geometry;
  if (geometry.type === "Point") row("Coordinates", formatCoordinate(geometry.coordinates));
  else if (geometry.type === "LineString" && geometry.coordinates.length) {
    row("Start", formatCoordinate(geometry.coordinates[0]));
    row("End", formatCoordinate(geometry.coordinates[geometry.coordinates.length - 1]));
  }
  return root;
}

function assetsBounds(assets: NetworkAsset[]) {
  const bounds = new maplibregl.LngLatBounds();
  let hasCoordinates = false;
  const extend = (coordinate: number[]) => {
    if (coordinate.length < 2 || !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1])) return;
    bounds.extend([coordinate[0], coordinate[1]]);
    hasCoordinates = true;
  };
  for (const asset of assets) {
    if (asset.geometry.type === "Point") extend(asset.geometry.coordinates);
    else if (asset.geometry.type === "LineString") asset.geometry.coordinates.forEach(extend);
    else if (asset.geometry.type === "Polygon") asset.geometry.coordinates.forEach((ring) => ring.forEach(extend));
  }
  return hasCoordinates ? bounds : null;
}

function locationToGeoJSON(location: LiveLocation | null): GeoJSON.FeatureCollection {
  if (!location) return { type: "FeatureCollection", features: [] };
  const [longitude, latitude] = location.coordinates;
  const earthRadius = 6_371_000;
  const latitudeOffset = (location.accuracy / earthRadius) * (180 / Math.PI);
  const longitudeOffset = latitudeOffset / Math.max(0.000001, Math.cos((latitude * Math.PI) / 180));
  const circleCoordinates = Array.from({ length: 65 }, (_, index) => {
    const angle = (index / 64) * Math.PI * 2;
    return [
      longitude + longitudeOffset * Math.cos(angle),
      latitude + latitudeOffset * Math.sin(angle),
    ];
  });
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Polygon", coordinates: [circleCoordinates] },
        properties: { kind: "accuracy" },
      },
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: location.coordinates },
        properties: { kind: "position" },
      },
    ],
  };
}

function locationErrorMessage(error: GeolocationPositionError): string {
  if (error.code === error.PERMISSION_DENIED) return "Location permission was denied. Allow it in your browser settings to use live location.";
  if (error.code === error.POSITION_UNAVAILABLE) return "Your current location is unavailable. Check your device location settings.";
  if (error.code === error.TIMEOUT) return "Location request timed out. Try again when your device has a clearer GPS signal.";
  return "Unable to read your current location.";
}
