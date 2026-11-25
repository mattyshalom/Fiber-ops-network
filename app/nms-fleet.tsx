"use client";

import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";

/**
 * Fleet health (docs/p12-noc.md N2): every device on one table, each figure coloured against the
 * organization's alarm limits, sortable, filterable by type, state, vendor, site and "needs
 * attention". Figures come from the last poll; devices that do not answer show "—" (not zero), and
 * stale devices are marked.
 */

export type FleetLimits = { cpuAvgPct: number; memoryPct: number; temperatureC: number; lossPct: number; latencyMs: number };
export const DEFAULT_FLEET_LIMITS: FleetLimits = { cpuAvgPct: 85, memoryPct: 90, temperatureC: 75, lossPct: 10, latencyMs: 150 };
/** Jitter has no alarm; these are the usual voice-quality guides. */
const JITTER_WARN_MS = 30;
const JITTER_BAD_MS = 100;

type Sensor = { name: string; value: number; unit: string; verified: boolean };
export type FleetDevice = {
  id: string; name: string; kind: string; vendor: string | null; model: string | null; managementIp: string; state: string; stateSince: string;
  pingEnabled: boolean; lastPolledAt: string | null; lastRttMs: number | null; lastLossPct?: number | null; lastJitterMs?: number | null;
  uptimeSeconds: number | null; cpuPct: number | null; memoryPct: number | null; sensors: Sensor[] | null;
  siteAsset: { id: string; name: string } | null; interfaces: { up: number; total: number }; stale?: boolean; enabled?: boolean;
};

export type Level = "ok" | "warn" | "bad" | "na";
const answering = (d: FleetDevice) => d.state === "UP" || d.state === "DEGRADED";
export const hottest = (d: FleetDevice) => (d.sensors ?? []).filter((s) => s.unit === "C" && s.verified).sort((a, b) => b.value - a.value)[0]?.value ?? null;
const level = (value: number | null | undefined, warnAt: number, badAt: number): Level => (value === null || value === undefined ? "na" : value >= badAt ? "bad" : value >= warnAt ? "warn" : "ok");

/** Each figure's colour against the limits. */
export function cellLevels(d: FleetDevice, t: FleetLimits) {
  const live = answering(d);
  return {
    latency: level(d.lastRttMs, t.latencyMs * 0.66, t.latencyMs),
    loss: d.lastLossPct === null || d.lastLossPct === undefined ? "na" as Level : d.lastLossPct >= t.lossPct ? "bad" as Level : d.lastLossPct > 0 ? "warn" as Level : "ok" as Level,
    jitter: level(d.lastJitterMs, JITTER_WARN_MS, JITTER_BAD_MS),
    cpu: live ? level(d.cpuPct, t.cpuAvgPct - 15, t.cpuAvgPct) : "na" as Level,
    memory: live ? level(d.memoryPct, t.memoryPct - 10, t.memoryPct) : "na" as Level,
    temperature: live ? level(hottest(d), t.temperatureC - 10, t.temperatureC) : "na" as Level,
  };
}

/** A device needs attention when it is not up, its data is stale, or any figure is over its limit. */
export function needsAttention(d: FleetDevice, t: FleetLimits, alarms = 0) {
  if (d.state === "PAUSED") return false;
  if (d.state !== "UP" || d.stale || alarms > 0) return true;
  return Object.values(cellLevels(d, t)).includes("bad");
}

/** Up and answering, but with a figure over its limit (the overview's "performance issues"). */
export function performanceIssue(d: FleetDevice, t: FleetLimits) {
  return answering(d) && !d.stale && Object.values(cellLevels(d, t)).includes("bad");
}

type SortKey = "state" | "name" | "site" | "latency" | "loss" | "jitter" | "cpu" | "memory" | "temperature" | "ports" | "uptime" | "polled";
const STATE_ORDER: Record<string, number> = { DOWN: 0, DEGRADED: 1, UNKNOWN: 2, UP: 3, PAUSED: 4 };
const sortValue = (d: FleetDevice, key: SortKey): number | string | null => {
  const live = answering(d);
  switch (key) {
    case "state": return STATE_ORDER[d.state] ?? 9;
    case "name": return d.name.toLowerCase();
    case "site": return d.siteAsset?.name.toLowerCase() ?? null;
    case "latency": return d.lastRttMs;
    case "loss": return d.lastLossPct ?? null;
    case "jitter": return d.lastJitterMs ?? null;
    case "cpu": return live ? d.cpuPct : null;
    case "memory": return live ? d.memoryPct : null;
    case "temperature": return live ? hottest(d) : null;
    case "ports": return d.interfaces.total ? d.interfaces.up / d.interfaces.total : null;
    case "uptime": return live ? d.uptimeSeconds : null;
    case "polled": return d.lastPolledAt ? new Date(d.lastPolledAt).getTime() : null;
  }
};

const COLUMNS: Array<{ key: SortKey; label: string; num?: boolean; title?: string }> = [
  { key: "state", label: "State" }, { key: "name", label: "Device" }, { key: "site", label: "Site" },
  { key: "latency", label: "Response", num: true, title: "Average round trip of the last ping burst" },
  { key: "loss", label: "Loss", num: true, title: "Share of pings lost in the last burst" },
  { key: "jitter", label: "Jitter", num: true, title: "Variation between replies in the last burst" },
  { key: "cpu", label: "CPU", num: true }, { key: "memory", label: "Memory", num: true },
  { key: "temperature", label: "Temp.", num: true, title: "Hottest confirmed sensor" },
  { key: "ports", label: "Ports up", num: true }, { key: "uptime", label: "Uptime", num: true }, { key: "polled", label: "Last poll" },
];

const ms = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v.toFixed(v < 10 ? 1 : 0)} ms`);
function duration(seconds: number | null) {
  if (seconds === null) return "—";
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}
function ago(iso: string | null, now: number) {
  if (!iso) return "never";
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  return s < 60 ? "just now" : `${duration(s)} ago`;
}

function Meter({ value, lvl }: { value: number | null; lvl: Level }) {
  if (value === null || lvl === "na") return <span className="fl-na">—</span>;
  return <span className={`fl-meter fl-${lvl}`}><span className="fl-meter-bar" aria-hidden><span style={{ width: `${Math.min(100, Math.max(2, value))}%` }} /></span>{Math.round(value)} %</span>;
}

export function FleetTable({ devices, limits, now, selectedId, onOpen, renderState, renderBadges }: {
  devices: FleetDevice[]; limits: FleetLimits; now: number; selectedId: string | null; onOpen: (id: string) => void;
  renderState: (d: FleetDevice) => ReactNode; renderBadges: (d: FleetDevice) => ReactNode;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "state", dir: 1 });
  const rows = useMemo(() => [...devices].sort((a, b) => {
    const va = sortValue(a, sort.key); const vb = sortValue(b, sort.key);
    if (va === null && vb === null) return a.name.localeCompare(b.name);
    if (va === null) return 1; // missing figures always last
    if (vb === null) return -1;
    const c = typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number);
    return c * sort.dir || a.name.localeCompare(b.name);
  }), [devices, sort]);
  const toggle = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === "name" || key === "site" || key === "state" ? 1 : -1 }));

  return <div className="table-wrap"><table className="data-table nms-table fl-table">
    <thead><tr>{COLUMNS.map((c) => <th key={c.key} className={c.num ? "num" : undefined} title={c.title} aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button type="button" className="fl-sort" onClick={() => toggle(c.key)}>{c.label}{sort.key === c.key ? (sort.dir === 1 ? <ArrowUp size={10} aria-hidden /> : <ArrowDown size={10} aria-hidden />) : <ArrowUpDown size={10} aria-hidden className="fl-sort-idle" />}</button>
    </th>)}</tr></thead>
    <tbody>{rows.map((d) => {
      const lv = cellLevels(d, limits);
      const live = answering(d);
      const temp = live ? hottest(d) : null;
      return <tr key={d.id} className={`${d.id === selectedId ? "selected" : ""} ${d.stale ? "fl-stale-row" : ""}`} onClick={() => onOpen(d.id)} tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(d.id); } }}>
        <td>{renderState(d)}{d.stale && <span className="nms-state-stale" title={d.lastPolledAt ? `Last polled ${ago(d.lastPolledAt, now)}` : "Never polled"}>STALE</span>}</td>
        <td><strong className="nms-name">{d.name}</strong>{renderBadges(d)}
          <small className="nms-sub">{d.kind.charAt(0) + d.kind.slice(1).toLowerCase()}{d.vendor ? ` · ${d.vendor}${d.model ? ` ${d.model}` : ""}` : ""} · <span className="nms-mono">{d.managementIp}</span></small></td>
        <td>{d.siteAsset?.name ?? "—"}</td>
        <td className={`num fl-${lv.latency}`}>{d.pingEnabled ? ms(d.lastRttMs) : <span className="fl-na" title="Ping is off for this device">off</span>}</td>
        <td className={`num fl-${lv.loss}`}>{d.lastLossPct === null || d.lastLossPct === undefined ? "—" : `${Math.round(d.lastLossPct)} %`}</td>
        <td className={`num fl-${lv.jitter}`}>{ms(d.lastJitterMs)}</td>
        <td className="num"><Meter value={live ? d.cpuPct : null} lvl={lv.cpu} /></td>
        <td className="num"><Meter value={live ? d.memoryPct : null} lvl={lv.memory} /></td>
        <td className={`num fl-${lv.temperature}`}>{temp === null ? "—" : `${Math.round(temp)} °C`}</td>
        <td className="num">{d.interfaces.total ? `${d.interfaces.up} / ${d.interfaces.total}` : "—"}</td>
        <td className="num">{live ? duration(d.uptimeSeconds) : "—"}</td>
        <td className={d.stale ? "fl-warn" : undefined}>{ago(d.lastPolledAt, now)}</td>
      </tr>;
    })}</tbody>
  </table></div>;
}
