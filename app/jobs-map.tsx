"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import { mapWorkerUrl, streetStyle } from "@/lib/map-style";

/**
 * Field jobs on a map (2026-12-01): where every open job is, its status and who has it. Pins show the
 * job number, coloured by status (not assigned / assigned / on the way / on site) with the status in
 * words in the tooltip, legend and popup. Click: a summary with "Open job". Jobs without a location
 * are listed under the map. Loaded only when someone opens the map (not part of the offline phone page).
 */

maplibregl.setWorkerUrl(mapWorkerUrl(maplibregl.getVersion()));

export type MapJob = {
  id: string; kind: string; status: string; title: string; scheduledAt: string | null; address: string | null;
  latitude: number | null; longitude: number | null; assignedTo: { id: string; displayName: string } | null;
};

export const PIN_STATUS: Record<string, { label: string; color: string }> = {
  OPEN: { label: "Not assigned", color: "#b42318" },
  ASSIGNED: { label: "Assigned", color: "#1d5fa8" },
  EN_ROUTE: { label: "On the way", color: "#a15c00" },
  ON_SITE: { label: "On site", color: "#0f7a52" },
};
const ORDER = ["OPEN", "ASSIGNED", "EN_ROUTE", "ON_SITE"];

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");

/** Text-only DOM for the popup (job titles and addresses are never treated as HTML). */
function popupContent(j: MapJob, onOpen: (id: string) => void) {
  const box = document.createElement("div");
  box.className = "jobs-map-popup";
  const add = (tag: string, text: string, cls?: string) => { const el = document.createElement(tag); el.textContent = text; if (cls) el.className = cls; box.appendChild(el); return el; };
  add("small", `#${j.id} · ${PIN_STATUS[j.status]?.label ?? j.status}`);
  add("strong", j.title);
  const facts = [when(j.scheduledAt), j.address, j.assignedTo ? `Technician: ${j.assignedTo.displayName}` : "Nobody assigned yet"].filter(Boolean) as string[];
  for (const f of facts) add("span", f);
  const button = add("button", "Open job", "soft-button") as HTMLButtonElement;
  button.type = "button";
  button.addEventListener("click", () => onOpen(j.id));
  return box;
}

export default function JobsMap({ jobs, onOpen, showTechnician }: { jobs: MapJob[]; onOpen: (id: string) => void; showTechnician: boolean }) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const fitted = useRef("");
  const [technician, setTechnician] = useState("");
  const technicians = useMemo(() => [...new Map(jobs.flatMap((j) => (j.assignedTo ? [[j.assignedTo.id, j.assignedTo.displayName] as const] : []))).entries()].sort((a, b) => a[1].localeCompare(b[1])), [jobs]);
  const shown = useMemo(() => jobs.filter((j) => PIN_STATUS[j.status] && (!technician || (technician === "none" ? !j.assignedTo : j.assignedTo?.id === technician))), [jobs, technician]);
  const placed = useMemo(() => shown.filter((j) => j.latitude !== null && j.longitude !== null), [shown]);
  const unplaced = useMemo(() => shown.filter((j) => j.latitude === null || j.longitude === null), [shown]);
  const counts = ORDER.map((s) => [s, shown.filter((j) => j.status === s).length] as const);

  useEffect(() => {
    if (!container.current || mapRef.current) return;
    const dark = document.documentElement.dataset.theme === "dark";
    const map = new maplibregl.Map({ container: container.current, style: streetStyle(dark), center: [3.59, 6.69], zoom: 11, minZoom: 3, maxZoom: 19, attributionControl: false });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");
    mapRef.current = map;
    return () => { markers.current.forEach((m) => m.remove()); markers.current = []; map.remove(); mapRef.current = null; };
  }, []);

  useEffect(() => {
    const map = mapRef.current; if (!map) return;
    markers.current.forEach((m) => m.remove());
    markers.current = placed.map((j) => {
      const s = PIN_STATUS[j.status];
      const el = document.createElement("button");
      el.type = "button";
      el.className = "jobs-pin";
      el.style.setProperty("--pin", s.color);
      el.title = `#${j.id} ${j.title} · ${s.label}${j.assignedTo ? ` · ${j.assignedTo.displayName}` : ""}`;
      el.setAttribute("aria-label", el.title);
      el.textContent = showTechnician && j.assignedTo ? initials(j.assignedTo.displayName) : j.id.length <= 4 ? j.id : "•";
      return new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([j.longitude!, j.latitude!])
        .setPopup(new maplibregl.Popup({ offset: 16, closeButton: true, maxWidth: "260px" }).setDOMContent(popupContent(j, onOpen))).addTo(map);
    });
    // Fit to the pins when the set of jobs changes (not on every refresh of the same jobs).
    const key = placed.map((j) => j.id).sort().join(",");
    if (placed.length && key !== fitted.current) {
      fitted.current = key;
      const bounds = new maplibregl.LngLatBounds();
      for (const j of placed) bounds.extend([j.longitude!, j.latitude!]);
      map.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 0 });
    }
  }, [placed, onOpen, showTechnician]);

  return <div className="jobs-map-wrap">
    <div className="jobs-map-bar">
      <ul className="jobs-map-legend" aria-label="Legend">{counts.map(([s, n]) => <li key={s}><span className="jobs-map-dot" style={{ background: PIN_STATUS[s].color }} aria-hidden />{PIN_STATUS[s].label} <strong>{n}</strong></li>)}</ul>
      {technicians.length > 0 && <label className="jobs-map-filter"><span className="field-label">Technician</span>
        <select className="select-input" value={technician} onChange={(e) => setTechnician(e.target.value)}>
          <option value="">Everyone</option><option value="none">Not assigned</option>{technicians.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>}
    </div>
    <div ref={container} className="jobs-map" role="region" aria-label="Map of open jobs" />
    {!placed.length && <p className="nms-hint">None of these jobs has a location on the map yet. Jobs take it from the customer, the incident&apos;s asset or the connection request.</p>}
    {unplaced.length > 0 && <div className="jobs-map-unplaced"><span className="field-label">Not on the map (no location): {unplaced.length}</span>
      <ul>{unplaced.map((j) => <li key={j.id}><button type="button" className="text-action" onClick={() => onOpen(j.id)}>#{j.id} {j.title}</button>
        <small className="nms-sub"> · {PIN_STATUS[j.status].label}{j.assignedTo ? ` · ${j.assignedTo.displayName}` : ""}{j.address ? ` · ${j.address}` : ""}</small></li>)}</ul></div>}
  </div>;
}
