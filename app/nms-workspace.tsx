"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity, AlertTriangle, FileClock, BarChart3, BellRing, UserRound, CheckCircle2, CircleHelp, Download, LoaderCircle, PauseCircle, Pencil, Play, Plus,
  Gauge, Globe, KeyRound, Network, Radar, RefreshCw, Search, Server, Settings2, Trash2, Upload, Wrench, X, XCircle,
} from "lucide-react";
import type { NetworkAsset } from "@/app/map-canvas";
import { AlertsPanel } from "@/app/nms-alert-settings";
import { AvailabilityPanel } from "@/app/nms-reports";
import { BandwidthPanel } from "@/app/nms-bandwidth";
import { NetworkOverview } from "@/app/nms-overview";
import { CustomersPanel, PortCustomerPicker } from "@/app/nms-customers";
import { OntPanel } from "@/app/nms-onts";
import { DiscoveryPanel } from "@/app/nms-discovery";
import { IpamPanel } from "@/app/nms-ipam";
import { OltDashboard } from "@/app/nms-olts";
import { ProvisioningPanel } from "@/app/nms-provisioning";
import { ConfigBackupPanel } from "@/app/nms-config-backups";
import { RoutingPanel } from "@/app/nms-routing";
import { DeviceDashboard, type DashboardLimits } from "@/app/nms-dashboard";
import { InterfaceView } from "@/app/nms-interface";
import { AlarmsPanel, alarmsByDevice, MaintenancePanel, SeverityPill, type ActiveAlarms, type MaintenanceWindow } from "@/app/nms-alarms";
import { DesktopAlertsToggle, LIVE_EVENT } from "@/app/nms-alert-watcher";
import { TimeSeriesChart, UtilisationBar } from "@/app/nms-charts";
import { AnalyticsPanel } from "@/app/nms-analytics";
import { PingWatchPanel, type PingCard } from "@/app/nms-ping-watch";
import { DEFAULT_FLEET_LIMITS, FleetTable, needsAttention, performanceIssue, type FleetLimits } from "@/app/nms-fleet";

/** Network monitoring (P7, docs/p7-nms.md): device states, busiest ports, interfaces by type, and graphs. */

type DeviceState = "UP" | "DEGRADED" | "DOWN" | "UNKNOWN" | "PAUSED";
type Kind = "ROUTER" | "SWITCH" | "OLT" | "SERVER" | "OTHER";
type Device = {
  id: string; name: string; kind: Kind; vendor: string | null; model: string | null; managementIp: string; pingEnabled: boolean;
  snmpVersion: "V2C" | "V3" | null; snmpPort: number; snmpCredentialHint: string | null; pollIntervalSec: number; enabled: boolean;
  siteAssetId: string | null; parentId: string | null; state: DeviceState; stateSince: string; lastPolledAt: string | null;
  lastSeenAt: string | null; lastRttMs: number | null; lastLossPct?: number | null; lastJitterMs?: number | null; lastError: string | null; sysName: string | null; sysDescr: string | null;
  uptimeSeconds: number | null; cpuPct: number | null; cpuMaxPct: number | null; memoryPct: number | null; diskPct: number | null; sensors: Sensor[] | null; siteAsset: { id: string; code: string; name: string; type: string } | null;
  parent: { id: string; name: string; state: DeviceState } | null;
};
type ListedDevice = Device & { interfaces: { up: number; total: number }; stale?: boolean; dataAgeSec?: number | null };
type Interface = {
  id: string; ifIndex: number; name: string; alias: string | null; speedMbps: number | null; adminStatus: string; operStatus: string;
  media: string; mediaSource: string | null; mediaDetail: string | null; mediaOverride: string | null;
  lastChangeAt: string | null; monitored: boolean; inBps: number | null; outBps: number | null; inErrorsPerMin: number | null; outErrorsPerMin: number | null;
  optics: Optics | null;
  customer: { id: string; accountRef: string; name: string } | null;
  fiberEndpointId: string | null;
};
type Sensor = { name: string; value: number; unit: "C" | "rpm" | "V" | "A" | "W" | "status" | "unknown"; verified: boolean };
type Optics = { rxLoss: boolean; txFault: boolean; rxDbm: number | null; txDbm: number | null; temperatureC: number | null; voltageV: number | null; biasMa: number | null; wavelengthNm: number | null; vendor: string | null; part: string | null; serial: string | null };
type DeviceDetail = Device & { interfaces: Interface[]; children: Array<{ id: string; name: string; kind: Kind; state: DeviceState }>; limits?: DashboardLimits };
type BusyPort = { id: string; deviceId: string; deviceName: string; name: string; alias: string | null; speedMbps: number; inBps: number | null; outBps: number | null; media: string; monitored: boolean; utilization: number };

const STATES: Array<{ key: DeviceState; label: string; icon: typeof CheckCircle2 }> = [
  { key: "UP", label: "Up", icon: CheckCircle2 },
  { key: "DEGRADED", label: "Degraded", icon: AlertTriangle },
  { key: "DOWN", label: "Down", icon: XCircle },
  { key: "UNKNOWN", label: "Not polled yet", icon: CircleHelp },
  { key: "PAUSED", label: "Paused", icon: PauseCircle },
];
const STATE_INFO = Object.fromEntries(STATES.map((s) => [s.key, s])) as Record<DeviceState, (typeof STATES)[number]>;
const KINDS: Array<{ key: Kind; label: string }> = [
  { key: "ROUTER", label: "Router" }, { key: "SWITCH", label: "Switch" }, { key: "OLT", label: "OLT" }, { key: "SERVER", label: "Server" }, { key: "OTHER", label: "Other" },
];
const KIND_LABEL = Object.fromEntries(KINDS.map((k) => [k.key, k.label])) as Record<Kind, string>;
const REFRESH_MS = 15_000;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const issues = (data as { issues?: Array<{ row: number; message: string }> }).issues;
    const error = new Error((data as { error?: string }).error ?? "Request failed.") as Error & { issues?: typeof issues };
    error.issues = issues;
    throw error;
  }
  return data as T;
}

export function formatBps(value: number | null | undefined) {
  if (value === null || value === undefined) return "—";
  const units = ["b/s", "kb/s", "Mb/s", "Gb/s", "Tb/s"];
  let v = value; let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
function formatDuration(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined) return "—";
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : m ? `${m} min` : `${Math.max(0, Math.floor(seconds))} s`;
}
function since(iso: string | null | undefined, now: number) {
  if (!iso) return "never";
  const seconds = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  return seconds < 60 ? "just now" : `${formatDuration(seconds)} ago`;
}
function speedLabel(mbps: number | null) {
  if (!mbps) return "—";
  return mbps >= 1000 ? `${mbps / 1000} Gb/s` : `${mbps} Mb/s`;
}

function StatePill({ state, detail }: { state: DeviceState; detail?: string }) {
  const info = STATE_INFO[state];
  const Icon = info.icon;
  return <span className={`nms-state nms-state-${state.toLowerCase()}`}><Icon size={11} aria-hidden />{info.label}{detail ? <small> · {detail}</small> : null}</span>;
}

export function NmsWorkspace({ canOperate, canManage, sites, focus, grafanaUrl = null }: {
  canOperate: boolean; canManage: boolean; sites: NetworkAsset[];
  /** Optional Grafana add-on for the platform operator (docs/p12-noc.md N5). */
  grafanaUrl?: string | null;
  /** Open this device (and port) — from an alert toast, a notification or the busiest-ports list. */
  focus?: { deviceId: string; interfaceId?: string | null; at: number } | null;
}) {
  const [devices, setDevices] = useState<ListedDevice[]>([]);
  const [summary, setSummary] = useState<Record<DeviceState, number>>({ UP: 0, DEGRADED: 0, DOWN: 0, UNKNOWN: 0, PAUSED: 0 });
  const [isolatedSince, setIsolatedSince] = useState<string | null>(null);
  const [allowedNetworks, setAllowedNetworks] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"" | Kind>("");
  const [stateFilter, setStateFilter] = useState<"" | DeviceState>("");
  // Fleet filters (docs/p12-noc.md N2).
  const [vendorFilter, setVendorFilter] = useState("");
  const [siteFilter, setSiteFilter] = useState("");
  const [healthFilter, setHealthFilter] = useState<"" | "attention" | "performance" | "stale">("");
  const [totals, setTotals] = useState<{ interfaces: number; interfacesUp: number; monitoredInterfaces: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panel, setPanel] = useState<null | "add" | "edit" | "import" | "settings">(null);
  const [detailKey, setDetailKey] = useState(0);
  const [busiest, setBusiest] = useState<BusyPort[]>([]);
  // Ping watch (docs/p12-noc.md §12): the same addresses as on the NOC wall.
  const [pingWatch, setPingWatch] = useState<PingCard[]>([]);
  const [alarms, setAlarms] = useState<ActiveAlarms | null>(null);
  const [windows, setWindows] = useState<MaintenanceWindow[]>([]);
  const [thresholds, setThresholds] = useState<Thresholds | null>(null);
  const [showMaintenance, setShowMaintenance] = useState(false);
  const [showAlerts, setShowAlerts] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [showBandwidth, setShowBandwidth] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [showCustomers, setShowCustomers] = useState(false);
  const [showDiscovery, setShowDiscovery] = useState(false);
  const [showIpam, setShowIpam] = useState(false);
  const [showOlts, setShowOlts] = useState(false);
  const [showProvisioning, setShowProvisioning] = useState(false);
  const [showBackups, setShowBackups] = useState(false);
  const [showRouting, setShowRouting] = useState(false);
  const [focusInterfaceId, setFocusInterfaceId] = useState<string | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  // Bring the add / edit form into view when it opens.
  useEffect(() => { if (panel === "add" || panel === "edit") window.setTimeout(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 0); }, [panel]);
  const openDevice = useCallback((deviceId: string, interfaceId: string | null = null) => {
    setSelectedId(deviceId);
    setFocusInterfaceId(interfaceId);
    setTimeout(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 300);
  }, []);
  useEffect(() => { if (focus) openDevice(focus.deviceId, focus.interfaceId ?? null); }, [focus, openDevice]);

  const load = useCallback(async () => {
    const [list, settings, active, maintenance] = await Promise.all([
      api<{ pollerIsolatedSince?: string | null; summary: Record<DeviceState, number>; devices: ListedDevice[]; busiest: BusyPort[]; totals?: { interfaces: number; interfacesUp: number; monitoredInterfaces: number } }>("/api/nms/devices"),
      api<{ allowedNetworks: string[]; thresholds: Thresholds }>("/api/nms/settings"),
      api<ActiveAlarms>("/api/nms/alarms"),
      api<MaintenanceWindow[]>("/api/nms/maintenance"),
    ]);
    // Ping watch is extra: if it fails the rest of the screen still loads.
    const targets = await api<Array<{ id: string; name: string; address: string; icon: string; group: string | null; enabled: boolean; state: string; stateSince: string; lastRttMs: number | null; lastLossPct: number | null; lastCheckedAt: string | null; customer: { accountRef: string; name: string } | null; availability24h: number | null; outages24h: number; flapping: boolean }>>("/api/nms/ping-targets").catch(() => []);
    setPingWatch(targets.filter((t) => t.enabled).map((t) => ({ id: t.id, name: t.name, address: t.address, icon: t.icon, group: t.group, state: t.state, since: t.stateSince,
      rttMs: t.lastRttMs, lossPct: t.lastLossPct, checkedAt: t.lastCheckedAt, customer: t.customer ? `${t.customer.accountRef} · ${t.customer.name}` : null,
      availability24h: t.availability24h, outages24h: t.outages24h, flapping: t.flapping })));
    setAlarms(active);
    setWindows(maintenance);
    setThresholds(settings.thresholds);
    setDevices(list.devices);
    setSummary(list.summary);
    setIsolatedSince(list.pollerIsolatedSince ?? null);
    setTotals(list.totals ?? null);
    setBusiest(list.busiest ?? []);
    setAllowedNetworks(settings.allowedNetworks);
    setUpdatedAt(Date.now());
    setError("");
  }, []);

  useEffect(() => { load().catch((e) => setError(e instanceof Error ? e.message : "Unable to load devices.")).finally(() => setLoading(false)); }, [load]);
  // Live view: refresh while the tab is visible (server-sent updates come with alarms in N2).
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible" && !panel) { void load().catch(() => {}); setDetailKey((k) => k + 1); }
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, panel]);

  // Live: the alert watcher passes on every wake-up from the server; refresh at once.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onLive = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; void load().catch(() => {}); setDetailKey((k) => k + 1); }, 300);
    };
    window.addEventListener(LIVE_EVENT, onLive);
    return () => { window.removeEventListener(LIVE_EVENT, onLive); if (timer) clearTimeout(timer); };
  }, [load]);

  const deviceAlarms = useMemo(() => alarmsByDevice(alarms?.alarms ?? []), [alarms]);
  // Devices in an active maintenance window (with downstream devices, or everything at a site).
  const inMaintenance = useMemo(() => {
    const ids = new Set<string>();
    const children = new Map<string, string[]>();
    for (const d of devices) if (d.parentId) children.set(d.parentId, [...(children.get(d.parentId) ?? []), d.id]);
    for (const w of windows.filter((x) => x.status === "ACTIVE")) {
      if (w.siteAssetId) for (const d of devices) if (d.siteAssetId === w.siteAssetId) ids.add(d.id);
      if (w.deviceId) {
        const queue = [w.deviceId];
        while (queue.length) { const id = queue.shift()!; if (ids.has(id)) continue; ids.add(id); if (w.includeDownstream) queue.push(...(children.get(id) ?? [])); }
      }
    }
    return ids;
  }, [devices, windows]);
  const activeWindows = windows.filter((w) => w.status === "ACTIVE").length;

  const fleetLimits: FleetLimits = thresholds ? { cpuAvgPct: thresholds.cpuAvgPct, memoryPct: thresholds.memoryPct, temperatureC: thresholds.temperatureC, lossPct: thresholds.lossPct ?? DEFAULT_FLEET_LIMITS.lossPct, latencyMs: thresholds.latencyMs ?? DEFAULT_FLEET_LIMITS.latencyMs } : DEFAULT_FLEET_LIMITS;
  const vendors = useMemo(() => [...new Set(devices.map((d) => d.vendor).filter((v): v is string => !!v))].sort(), [devices]);
  const siteNames = useMemo(() => [...new Map(devices.flatMap((d) => (d.siteAsset ? [[d.siteAsset.id, d.siteAsset.name] as const] : []))).entries()].sort((a, b) => a[1].localeCompare(b[1])), [devices]);
  const fleet = useMemo(() => ({
    performance: devices.filter((d) => performanceIssue(d, fleetLimits)).length,
    stale: devices.filter((d) => d.stale).length,
    attention: devices.filter((d) => needsAttention(d, fleetLimits, deviceAlarms.get(d.id)?.count ?? 0)).length,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [devices, thresholds, deviceAlarms]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices.filter((d) => (!kindFilter || d.kind === kindFilter) && (!stateFilter || d.state === stateFilter)
      && (!vendorFilter || d.vendor === vendorFilter) && (!siteFilter || d.siteAsset?.id === siteFilter)
      && (!healthFilter || (healthFilter === "stale" ? !!d.stale : healthFilter === "performance" ? performanceIssue(d, fleetLimits) : needsAttention(d, fleetLimits, deviceAlarms.get(d.id)?.count ?? 0)))
      && (!q || d.name.toLowerCase().includes(q) || d.managementIp.includes(q) || (d.sysName ?? "").toLowerCase().includes(q) || (d.siteAsset?.name ?? "").toLowerCase().includes(q) || (d.vendor ?? "").toLowerCase().includes(q)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices, query, kindFilter, stateFilter, vendorFilter, siteFilter, healthFilter, thresholds, deviceAlarms]);
  const selected = devices.find((d) => d.id === selectedId) ?? null;
  const refresh = () => { setLoading(true); load().catch((e) => setError(e instanceof Error ? e.message : "Unable to refresh.")).finally(() => setLoading(false)); setDetailKey((k) => k + 1); };

  return <div className="operations-overview nms-workspace">
    <div className="section-heading">
      <div>
        <span className="eyebrow">NETWORK MONITORING</span>
        <h1>Active equipment</h1>
        <p>Routers, switches and OLTs, checked by ping and SNMP. {updatedAt && <span className="nms-updated">Updated {new Date(updatedAt).toLocaleTimeString()} · live</span>}</p>
      </div>
      <div className="health-actions">
        <DesktopAlertsToggle />
        <button type="button" className="soft-button" onClick={() => setShowAlerts((v) => !v)} aria-expanded={showAlerts}><BellRing size={14} /> Alerts</button>
        <button type="button" className="soft-button" onClick={() => setShowReport((v) => !v)} aria-expanded={showReport}><BarChart3 size={14} /> Availability</button>
        <button type="button" className="soft-button" onClick={() => setShowAnalytics((v) => !v)} aria-expanded={showAnalytics}><Activity size={14} /> Analytics</button>
        {grafanaUrl && <a className="soft-button" href={grafanaUrl} target="_blank" rel="noopener noreferrer" title="Grafana dashboards for your organization's monitoring data (platform operator)"><BarChart3 size={14} /> Grafana</a>}
        <button type="button" className="soft-button" onClick={() => setShowBandwidth((v) => !v)} aria-expanded={showBandwidth}><Gauge size={14} /> Bandwidth</button>
        <button type="button" className="soft-button" onClick={() => setShowCustomers((v) => !v)} aria-expanded={showCustomers}><UserRound size={14} /> Customers</button>
        <button type="button" className="soft-button" onClick={() => setShowOlts((v) => !v)} aria-expanded={showOlts}><Server size={14} /> OLTs</button>
        <button type="button" className="soft-button" onClick={() => setShowDiscovery((v) => !v)} aria-expanded={showDiscovery}><Radar size={14} /> ONU discovery</button>
        <button type="button" className="soft-button" onClick={() => setShowProvisioning((v) => !v)} aria-expanded={showProvisioning}><KeyRound size={14} /> ONU changes</button>
        <button type="button" className="soft-button" onClick={() => setShowBackups((v) => !v)} aria-expanded={showBackups}><FileClock size={14} /> Config backups</button>
        <button type="button" className="soft-button" onClick={() => setShowRouting((v) => !v)} aria-expanded={showRouting}><Network size={14} /> Routing &amp; traps</button>
        <button type="button" className="soft-button" onClick={() => setShowIpam((v) => !v)} aria-expanded={showIpam}><Globe size={14} /> IP addresses</button>
        <button type="button" className={`soft-button ${activeWindows ? "nms-maint-on" : ""}`} onClick={() => setShowMaintenance((v) => !v)} aria-expanded={showMaintenance}><Wrench size={14} /> Maintenance{activeWindows ? ` (${activeWindows} active)` : ""}</button>
        <button type="button" className="soft-button" onClick={refresh} disabled={loading}><RefreshCw size={14} className={loading ? "spin" : ""} /> Refresh</button>
        {canManage && <button type="button" className="soft-button" onClick={() => setPanel(panel === "settings" ? null : "settings")}><Settings2 size={14} /> Settings</button>}
        {canManage && <button type="button" className="soft-button" onClick={() => setPanel(panel === "import" ? null : "import")}><Upload size={14} /> Import CSV</button>}
        {canManage && <button type="button" className="primary-button" onClick={() => setPanel(panel === "add" ? null : "add")}><Plus size={14} /> Add device</button>}
      </div>
    </div>

    {error && <div className="error-banner ops-message" role="alert"><AlertTriangle size={15} />{error}</div>}
    {isolatedSince && <div className="nms-stale" role="status"><AlertTriangle size={14} aria-hidden />
      <span>The monitoring server cannot reach any device since {new Date(isolatedSince).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}: it seems to be off the management network, so readings are paused and no device alarms are raised. They resume by themselves when a device answers. If the server is on the network, check the core router and the link to it.</span></div>}
    {allowedNetworks !== null && allowedNetworks.length === 0 && <div className="panel nms-banner" role="status">
      <AlertTriangle size={15} />
      <span>No management networks are allowed yet, so nothing can be polled. {canManage ? "List the networks your routers, switches and OLTs are managed on." : "An administrator must list them first."}</span>
      {canManage && panel !== "settings" && <button type="button" className="soft-button" onClick={() => setPanel("settings")}>Set networks</button>}
    </div>}

    {panel === "settings" && allowedNetworks && <SettingsForm initial={allowedNetworks} thresholds={thresholds} onClose={() => setPanel(null)} onSaved={async () => { setPanel(null); await load(); }} />}
    {showAlerts && <AlertsPanel canManage={canManage} onClose={() => setShowAlerts(false)} />}
    {showCustomers && <CustomersPanel canOperate={canOperate} onClose={() => setShowCustomers(false)} />}
    {showRouting && <RoutingPanel canOperate={canOperate} onClose={() => setShowRouting(false)} onOpenDevice={(deviceId) => openDevice(deviceId, null)} />}
    {showBackups && <ConfigBackupPanel canOperate={canOperate} onClose={() => setShowBackups(false)} />}
    {showProvisioning && <ProvisioningPanel canManage={canManage} onClose={() => setShowProvisioning(false)} />}
    {showOlts && <OltDashboard canOperate={canOperate} onClose={() => setShowOlts(false)} onOpenDevice={(deviceId, interfaceId) => openDevice(deviceId, interfaceId ?? null)} />}
    {showIpam && <IpamPanel canOperate={canOperate} onClose={() => setShowIpam(false)} />}
    {showDiscovery && <DiscoveryPanel canOperate={canOperate} onClose={() => setShowDiscovery(false)} onOpenDevice={(deviceId) => openDevice(deviceId, null)} />}
    {showAnalytics && <AnalyticsPanel limits={{ latencyMs: fleetLimits.latencyMs, lossPct: fleetLimits.lossPct }} onClose={() => setShowAnalytics(false)} onOpenDevice={(deviceId, interfaceId) => openDevice(deviceId, interfaceId ?? null)} />}
    {showBandwidth && <BandwidthPanel canOperate={canOperate} onClose={() => setShowBandwidth(false)} onOpenPort={(deviceId, interfaceId) => openDevice(deviceId, interfaceId)} />}
    {showReport && <AvailabilityPanel onClose={() => setShowReport(false)} onOpenDevice={(id) => { setSelectedId(id); setDetailKey((k) => k + 1); }} />}
    {showMaintenance && <MaintenancePanel windows={windows} devices={devices} sites={sites} canOperate={canOperate} onChanged={load} onClose={() => setShowMaintenance(false)} />}
    {panel === "import" && <ImportForm onClose={() => setPanel(null)} onImported={async () => { setPanel(null); await load(); }} />}
    {panel === "add" && <div ref={formRef}><DeviceForm
      key="new"
      device={null}
      devices={devices}
      sites={sites}
      onClose={() => setPanel(null)}
      onSaved={async (id) => { setPanel(null); await load(); setSelectedId(id); setDetailKey((k) => k + 1); }}
    /></div>}

    <NetworkOverview summary={summary} deviceCount={devices.length} loading={loading && !updatedAt} stateFilter={stateFilter} onStateFilter={setStateFilter}
      fleet={{ devices: devices.length, interfaces: totals?.interfaces ?? null, interfacesUp: totals?.interfacesUp ?? null, monitoredInterfaces: totals?.monitoredInterfaces ?? null, ...fleet }}
      healthFilter={healthFilter} onHealthFilter={(f) => { setHealthFilter(f); if (f) setStateFilter(""); }}
      alarms={alarms} busiest={busiest} refreshKey={updatedAt} onOpenPort={(deviceId, interfaceId) => openDevice(deviceId, interfaceId)}
      onShowBandwidth={() => setShowBandwidth(true)} onShowAvailability={() => setShowReport(true)} />

    <PingWatchPanel targets={pingWatch} now={now} canManage={canOperate} display={false} onChanged={load} />

    <AlarmsPanel active={alarms} now={now} canOperate={canOperate} onChanged={load} onOpenDevice={(id, interfaceId) => openDevice(id, interfaceId ?? null)} />


    <section className="panel ops-panel">
      <div className="nms-filters">
        <label className="nms-search"><Search size={13} aria-hidden /><input className="text-input" placeholder="Search name, address or site" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search devices" /></label>
        <select className="select-input" value={kindFilter} onChange={(e) => setKindFilter(e.target.value as Kind | "")} aria-label="Device type">
          <option value="">All types</option>
          {KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
        </select>
        <select className="select-input" value={stateFilter} onChange={(e) => setStateFilter(e.target.value as DeviceState | "")} aria-label="State">
          <option value="">All states</option>
          {STATES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        {vendors.length > 0 && <select className="select-input" value={vendorFilter} onChange={(e) => setVendorFilter(e.target.value)} aria-label="Vendor">
          <option value="">All vendors</option>{vendors.map((v) => <option key={v} value={v}>{v}</option>)}</select>}
        {siteNames.length > 0 && <select className="select-input" value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)} aria-label="Site">
          <option value="">All sites</option>{siteNames.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>}
        <select className="select-input" value={healthFilter} onChange={(e) => setHealthFilter(e.target.value as typeof healthFilter)} aria-label="Health">
          <option value="">Any health</option><option value="attention">Needs attention</option><option value="performance">Performance issues</option><option value="stale">Stale data</option>
        </select>
        {(query || kindFilter || stateFilter || vendorFilter || siteFilter || healthFilter) && <button type="button" className="text-action" onClick={() => { setQuery(""); setKindFilter(""); setStateFilter(""); setVendorFilter(""); setSiteFilter(""); setHealthFilter(""); }}>Clear filters</button>}
        <span className="nms-count">{visible.length} of {devices.length}</span>
      </div>
      {loading && !updatedAt ? <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading devices…</div>
        : !devices.length ? <div className="ops-empty">No devices yet.{canManage ? " Add your routers, switches and OLTs, or import them from a CSV file." : ""}</div>
        : !visible.length ? <div className="ops-empty">No devices match these filters.</div>
        : <FleetTable devices={visible} limits={fleetLimits} now={now} selectedId={selectedId}
            onOpen={(id) => (id === selectedId ? setSelectedId(null) : openDevice(id))}
            renderState={(d) => <StatePill state={d.state as DeviceState} detail={d.state !== "UNKNOWN" && d.state !== "PAUSED" ? since(d.stateSince, now).replace(" ago", "") : undefined} />}
            renderBadges={(d) => <>
              {(deviceAlarms.get(d.id) || inMaintenance.has(d.id)) && <span className="nms-badges">
                {deviceAlarms.get(d.id) && <span title={`${deviceAlarms.get(d.id)!.count} active alarm(s)`}><SeverityPill severity={deviceAlarms.get(d.id)!.severity} />{deviceAlarms.get(d.id)!.count > 1 ? <small> ×{deviceAlarms.get(d.id)!.count}</small> : null}</span>}
                {inMaintenance.has(d.id) && <span className="nms-maint-badge"><Wrench size={10} aria-hidden /> Maintenance</span>}
              </span>}
              {(() => { const full = devices.find((x) => x.id === d.id); return full && full.lastError && full.state !== "UP" ? <small className="nms-error">{full.lastError}</small> : null; })()}
            </>} />}
    </section>

    <div ref={detailRef} />
    {/* Edit opens next to the device it belongs to (the Edit button is in the device panel below). */}
    {panel === "edit" && selected && <div ref={formRef}><DeviceForm
      key={`edit-${selected.id}`}
      device={selected}
      devices={devices}
      sites={sites}
      onClose={() => setPanel(null)}
      onSaved={async (id) => { setPanel(null); await load(); setSelectedId(id); setDetailKey((k) => k + 1); }}
    /></div>}
    {selected && <DevicePanel
      key={`device-${selected.id}`}
      reloadKey={detailKey}
      deviceId={selected.id}
      focusInterfaceId={focusInterfaceId}
      alarms={alarms}
      onAlarmsChanged={load}
      now={now}
      canOperate={canOperate}
      canManage={canManage}
      onClose={() => setSelectedId(null)}
      onEdit={() => setPanel("edit")}
      onChanged={load}
      onDeleted={async () => { setSelectedId(null); await load(); }}
      onOpenDevice={(id) => openDevice(id)}
    />}
  </div>;
}

// ---------------------------------------------------------------------------
// Device detail
// ---------------------------------------------------------------------------

type MediaFilter = "PHYSICAL" | "OPTICAL" | "ELECTRICAL" | "VIRTUAL" | "ALL";
const MEDIA_FILTERS: Array<{ key: MediaFilter; label: string }> = [
  { key: "PHYSICAL", label: "Physical" }, { key: "OPTICAL", label: "Optical" }, { key: "ELECTRICAL", label: "Electrical" },
  { key: "VIRTUAL", label: "Virtual" }, { key: "ALL", label: "All" },
];
/** Graph range labels (the range itself is chosen in the device dashboard). */
const rangeLabel = (h: number) => (h >= 8760 ? "1 year" : h >= 168 ? `${h / 24} days` : `${h} h`);

function DevicePanel({ deviceId, focusInterfaceId, alarms, onAlarmsChanged, reloadKey, now, canOperate, canManage, onClose, onEdit, onChanged, onDeleted, onOpenDevice }: {
  deviceId: string; focusInterfaceId?: string | null; alarms: ActiveAlarms | null; onAlarmsChanged: () => Promise<void>; reloadKey: number; now: number; canOperate: boolean; canManage: boolean;
  onClose: () => void; onEdit: () => void; onChanged: () => Promise<void>; onDeleted: () => Promise<void>; onOpenDevice: (id: string) => void;
}) {
  const [device, setDevice] = useState<DeviceDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [graphInterfaceId, setGraphInterfaceId] = useState<string | null>(focusInterfaceId ?? null);
  // One time range for the device and its ports, remembered in this browser across devices (docs/p12-noc.md N4).
  const [hours, setHoursState] = useState(() => {
    try { const v = Number(localStorage.getItem("fo-nms-range")); return v > 0 && v <= 8760 ? v : 1; } catch { return 1; }
  });
  const setHours = (h: number) => { setHoursState(h); try { localStorage.setItem("fo-nms-range", String(h)); } catch { /* storage blocked */ } };
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>("PHYSICAL");
  const [showDisabled, setShowDisabled] = useState(false);
  const [editingMedia, setEditingMedia] = useState<string | null>(null);
  const [lightInterfaceId, setLightInterfaceId] = useState<string | null>(null);
  // An interface opened on its own page (app/nms-interface.tsx); null = the device page.
  const [viewInterfaceId, setViewInterfaceId] = useState<string | null>(focusInterfaceId ?? null);
  const graphRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);

  const load = useCallback(() => api<DeviceDetail>(`/api/nms/devices/${deviceId}`).then((d) => { setDevice(d); setError(""); }).catch((e) => setError(e instanceof Error ? e.message : "Unable to load the device.")), [deviceId]);
  useEffect(() => { void load(); }, [load, reloadKey]);
  useEffect(() => {
    if (!device || graphInterfaceId) return;
    const first = device.interfaces.find((i) => i.monitored);
    if (first) setGraphInterfaceId(first.id);
  }, [device, graphInterfaceId]);
  useEffect(() => { if (focusInterfaceId) { setGraphInterfaceId(focusInterfaceId); setViewInterfaceId(focusInterfaceId); } }, [focusInterfaceId]);
  const openInterface = (id: string) => setViewInterfaceId(id);
  const closeInterface = () => { setViewInterfaceId(null); setTimeout(() => tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); };

  async function act(name: string, action: () => Promise<void>) {
    setBusy(name); setError(""); setNotice("");
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : "Action failed."); } finally { setBusy(null); }
  }
  const pollNow = () => act("poll", async () => {
    const result = await api<{ outcome: { state?: DeviceState; error?: string | null; interfaces?: number } }>(`/api/nms/devices/${deviceId}/poll`, { method: "POST" });
    const o = result.outcome;
    setNotice(o.state === "UP" ? `Answered: ${o.interfaces ?? 0} interface(s) read.` : `${o.state ? STATE_INFO[o.state].label : "Not polled"}${o.error ? `: ${o.error}` : "."}`);
    await Promise.all([load(), onChanged()]);
  });
  const setEnabled = (enabled: boolean) => act("pause", async () => {
    await api(`/api/nms/devices/${deviceId}`, { method: "PATCH", body: JSON.stringify({ enabled }) });
    await Promise.all([load(), onChanged()]);
  });
  const remove = () => {
    if (!device || !window.confirm(`Stop monitoring ${device.name} and delete its interface and graph history?`)) return;
    void act("delete", async () => { await api(`/api/nms/devices/${deviceId}`, { method: "DELETE" }); await onDeleted(); });
  };
  const patchInterface = (item: Interface, body: Record<string, unknown>) => act(item.id, async () => {
    await api(`/api/nms/interfaces/${item.id}`, { method: "PATCH", body: JSON.stringify(body) });
    await load();
  });
  const toggleMonitored = (item: Interface) => patchInterface(item, { monitored: !item.monitored }).then(() => {
    if (!item.monitored) setGraphInterfaceId(item.id);
    else if (graphInterfaceId === item.id) setGraphInterfaceId(null);
  });
  const showGraph = (item: Interface) => { setGraphInterfaceId(item.id); setTimeout(() => graphRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 50); };
  const showLight = (item: Interface) => { setLightInterfaceId(item.id); setTimeout(() => graphRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 50); };

  if (!device) return <section className="panel ops-panel nms-detail">{error ? <div className="form-error" role="alert">{error}</div> : <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading device…</div>}</section>;

  const present = device.interfaces.filter((i) => i.operStatus !== "notPresent");
  const counts = { OPTICAL: 0, ELECTRICAL: 0, VIRTUAL: 0, UNKNOWN: 0 } as Record<Media, number>;
  for (const i of present) counts[effectiveMedia(i)] += 1;
  const matchesMedia = (i: Interface) => {
    const media = effectiveMedia(i);
    return mediaFilter === "ALL" || (mediaFilter === "PHYSICAL" ? media !== "VIRTUAL" : media === mediaFilter);
  };
  // Ports that are administratively down are usually unused; hidden unless asked for.
  const filtered = present.filter(matchesMedia);
  const listed = showDisabled ? filtered : filtered.filter((i) => i.adminStatus !== "down" || i.monitored);
  const hiddenDisabled = filtered.length - listed.length;
  const graphInterface = device.interfaces.find((i) => i.id === graphInterfaceId && i.monitored) ?? null;
  const hasOptics = device.interfaces.some((i) => i.optics);
  const lightInterface = device.interfaces.find((i) => i.id === lightInterfaceId && i.optics) ?? null;
  const viewInterface = device.interfaces.find((i) => i.id === viewInterfaceId) ?? null;
  const temps = (device.sensors ?? []).filter((s) => s.unit === "C" && s.verified);
  const otherSensors = (device.sensors ?? []).filter((s) => !(s.unit === "C" && s.verified));

  return <section className="panel ops-panel nms-detail" aria-label={`${device.name} details`}>
    <div className="nms-detail-head">
      <div>
        <span className="eyebrow">{KIND_LABEL[device.kind].toUpperCase()}{device.vendor ? ` · ${device.vendor}${device.model ? ` ${device.model}` : ""}` : ""}</span>
        <h2>{device.name} <StatePill state={device.state} detail={`since ${new Date(device.stateSince).toLocaleString()}`} /></h2>
      </div>
      <div className="nms-detail-actions">
        {canOperate && device.enabled && <button type="button" className="soft-button" onClick={() => void pollNow()} disabled={!!busy}>{busy === "poll" ? <LoaderCircle size={14} className="spin" /> : <Activity size={14} />} Poll now</button>}
        {canManage && <button type="button" className="soft-button" onClick={onEdit} disabled={!!busy}><Pencil size={14} /> Edit</button>}
        {canManage && <button type="button" className="soft-button" onClick={() => void setEnabled(!device.enabled)} disabled={!!busy}>{device.enabled ? <><PauseCircle size={14} /> Pause</> : <><Play size={14} /> Resume</>}</button>}
        {canManage && <button type="button" className="soft-button danger-action" onClick={remove} disabled={!!busy}><Trash2 size={14} /> Delete</button>}
        <button type="button" className="icon-button small" aria-label="Close device details" onClick={onClose}><X size={14} /></button>
      </div>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {notice && <div className="nms-notice" role="status">{notice}</div>}
    {device.lastError && device.state !== "UP" && <div className="nms-last-error"><AlertTriangle size={13} /> {device.lastError}</div>}

    <AlarmsPanel active={alarms} now={now} canOperate={canOperate} onChanged={onAlarmsChanged} onOpenDevice={(id, interfaceId) => (id === device.id ? (interfaceId ? openInterface(interfaceId) : setViewInterfaceId(null)) : onOpenDevice(id))} deviceId={device.id} compact />

    {viewInterface ? <InterfaceView key={viewInterface.id} device={device} item={viewInterface} hours={hours} onHours={setHours} reloadKey={reloadKey} now={now} canOperate={canOperate}
      busy={busy === viewInterface.id} onBack={closeInterface} onToggleHistory={() => void toggleMonitored(viewInterface)} onChanged={load} /> : <>
    <DeviceDashboard device={device} hours={hours} onHours={setHours} reloadKey={reloadKey} onShowPort={(id) => { const port = device.interfaces.find((i) => i.id === id); if (port) showLight(port); }} />

    <dl className="nms-facts">
      <div><dt>Management address</dt><dd className="nms-mono">{device.managementIp}{device.snmpVersion ? `:${device.snmpPort}` : ""}</dd></div>
      <div><dt>Checked by</dt><dd>{[device.pingEnabled ? "ping" : null, device.snmpCredentialHint ?? null].filter(Boolean).join(" + ") || "—"} · every {device.pollIntervalSec} s</dd></div>
      <div><dt>Last checked</dt><dd>{since(device.lastPolledAt, now)}{device.lastSeenAt && device.state !== "UP" ? ` · last answered ${since(device.lastSeenAt, now)}` : ""}</dd></div>
      <div><dt>Uptime</dt><dd>{device.state === "UP" || device.state === "DEGRADED" ? formatDuration(device.uptimeSeconds) : "—"}</dd></div>
      {temps.length > 1 && <div><dt>All temperatures</dt><dd>{temps.map((s) => `${sensorLabel(s.name)} ${s.value} °C`).join(" · ")}</dd></div>}
      {otherSensors.length > 0 && <div className="nms-fact-wide"><dt>Other sensors</dt><dd>{otherSensors.map((s) => `${sensorLabel(s.name)} ${sensorValue(s)}`).join(" · ")} <small className="nms-sub">(units not yet confirmed on this model)</small></dd></div>}
      <div><dt>Ports</dt><dd>{counts.OPTICAL} optical · {counts.ELECTRICAL} electrical{counts.UNKNOWN ? ` · ${counts.UNKNOWN} not identified` : ""}{counts.VIRTUAL ? ` · ${counts.VIRTUAL} virtual` : ""}</dd></div>
      <div><dt>Site</dt><dd>{device.siteAsset ? `${device.siteAsset.name} (${device.siteAsset.code})` : "—"}</dd></div>
      <div><dt>Upstream device</dt><dd>{device.parent ? <button type="button" className="text-action" onClick={() => onOpenDevice(device.parent!.id)}>{device.parent.name}</button> : "—"}</dd></div>
      {device.children.length > 0 && <div><dt>Downstream</dt><dd>{device.children.map((c, i) => <span key={c.id}>{i > 0 && ", "}<button type="button" className="text-action" onClick={() => onOpenDevice(c.id)}>{c.name}</button></span>)}</dd></div>}
      {device.sysDescr && <div className="nms-fact-wide"><dt>Reported by the device</dt><dd>{device.sysName ? <strong>{device.sysName}: </strong> : null}{device.sysDescr}</dd></div>}
    </dl>

    {device.kind === "OLT" && <OntPanel deviceId={device.id} canOperate={canOperate} reloadKey={reloadKey} />}

    <div className="ops-panel-heading nms-if-heading" ref={tableRef}>
      <div><span className="eyebrow">INTERFACES</span><h2>{present.filter((i) => i.operStatus === "up" && effectiveMedia(i) !== "VIRTUAL").length} of {present.filter((i) => effectiveMedia(i) !== "VIRTUAL").length} physical ports up</h2></div>
    </div>
    {device.interfaces.length > 0 && <div className="nms-media-filter" role="group" aria-label="Port type">
      {MEDIA_FILTERS.map((f) => {
        const n = f.key === "ALL" ? present.length : f.key === "PHYSICAL" ? present.length - counts.VIRTUAL : counts[f.key as Media];
        return <button type="button" key={f.key} className={`nms-chip ${mediaFilter === f.key ? "active" : ""}`} aria-pressed={mediaFilter === f.key} onClick={() => setMediaFilter(f.key)}>
          {f.key !== "ALL" && f.key !== "PHYSICAL" && <MediaGlyph media={f.key as Media} />}{f.label} <span>{n}</span>
        </button>;
      })}
      {(hiddenDisabled > 0 || showDisabled) && <button type="button" className="text-action ops-panel-link" onClick={() => setShowDisabled((v) => !v)}>{showDisabled ? "Hide disabled ports" : `Show ${hiddenDisabled} disabled`}</button>}
    </div>}
    {!device.interfaces.length ? <div className="ops-empty">{device.snmpVersion ? "No interfaces read yet. They appear after the first successful SNMP poll." : "Interfaces need SNMP. This device is checked by ping only."}</div>
      : !listed.length ? <div className="ops-empty">No ports of this type.</div>
      : <div className="table-wrap"><table className="data-table nms-if-table">
        <thead><tr><th>Status</th><th>Interface</th><th>Customer</th><th>Type</th><th className="num">Speed</th><th className="num">In</th><th className="num">Out</th><th>Utilisation</th><th className="num">Errors/min</th>{hasOptics && <th>Light (rx / tx)</th>}<th>Changed</th><th>History</th></tr></thead>
        <tbody>{listed.map((item) => {
          const up = item.operStatus === "up";
          const status = item.adminStatus === "down" ? "disabled" : item.operStatus;
          const media = effectiveMedia(item);
          const utilisation = up && item.speedMbps ? Math.max(item.inBps ?? 0, item.outBps ?? 0) / (item.speedMbps * 1_000_000) : null;
          return <tr key={item.id} className={`nms-if-row ${graphInterface?.id === item.id ? "selected" : ""}`} title="Open this interface"
            onClick={(e) => { if (!(e.target as HTMLElement).closest("button, a, input, select, label, form, .nms-port-customer")) openInterface(item.id); }}>
            <td><span className={`nms-if-status nms-if-${up ? "up" : item.adminStatus === "down" ? "off" : "down"}`}>{up ? <CheckCircle2 size={11} aria-hidden /> : item.adminStatus === "down" ? <PauseCircle size={11} aria-hidden /> : <XCircle size={11} aria-hidden />}{status}</span></td>
            <td><button type="button" className="nms-if-open" onClick={() => openInterface(item.id)} aria-label={`Open interface ${item.name}`}><strong className="nms-name">{item.name}</strong></button>{item.fiberEndpointId && <span className="nms-fibre-tag" title="Linked to the fibre it lights: open the port to see what it feeds">fibre</span>}{item.alias && <small className="nms-sub">{item.alias}</small>}</td>
            <td><PortCustomerPicker portId={item.id} customer={item.customer} canOperate={canOperate} onChanged={load} /></td>
            <td>
              {editingMedia === item.id && canOperate
                ? <select className="select-input compact" autoFocus value={item.mediaOverride ?? ""} aria-label={`Port type for ${item.name}`} disabled={busy === item.id}
                    onChange={(e) => { void patchInterface(item, { mediaOverride: e.target.value || null }).then(() => setEditingMedia(null)); }} onBlur={() => setEditingMedia(null)}>
                    <option value="">Automatic ({MEDIA_LABEL[item.media]})</option>
                    <option value="OPTICAL">Optical</option><option value="ELECTRICAL">Electrical</option><option value="VIRTUAL">Virtual</option>
                  </select>
                : <span className="nms-media-cell">
                    <MediaBadge item={item} />
                    {canOperate && <button type="button" className="text-action nms-media-edit" onClick={() => setEditingMedia(item.id)} aria-label={`Correct the port type of ${item.name}`}>Change</button>}
                  </span>}
            </td>
            <td className="num">{speedLabel(item.speedMbps)}</td>
            <td className="num">{up ? formatBps(item.inBps) : "—"}</td>
            <td className="num">{up ? formatBps(item.outBps) : "—"}</td>
            <td>{media === "VIRTUAL" ? <span className="nms-util nms-util-empty">—</span> : <UtilisationBar value={utilisation} label={item.speedMbps ? `Busiest direction as a share of ${speedLabel(item.speedMbps)}` : undefined} />}</td>
            <td className="num">{item.inErrorsPerMin === null && item.outErrorsPerMin === null ? "—" : ((item.inErrorsPerMin ?? 0) + (item.outErrorsPerMin ?? 0)).toFixed(0)}</td>
            {hasOptics && <td>{item.optics ? <LightCell optics={item.optics} active={lightInterface?.id === item.id} onGraph={() => showLight(item)} /> : <span className="nms-sub">—</span>}</td>}
            <td>{item.lastChangeAt ? since(item.lastChangeAt, now) : "—"}</td>
            <td><span className="nms-history">
              {canOperate ? <label className="nms-switch"><input type="checkbox" checked={item.monitored} disabled={busy === item.id} onChange={() => void toggleMonitored(item)} /> <span>{item.monitored ? "Kept" : "Off"}</span></label> : <span>{item.monitored ? "Kept" : "Off"}</span>}
              {item.monitored && <button type="button" className="text-action" onClick={() => showGraph(item)} aria-pressed={graphInterface?.id === item.id}>Graph</button>}
            </span></td>
          </tr>;
        })}</tbody>
      </table></div>}
    {canOperate && device.interfaces.length > 0 && !device.interfaces.some((i) => i.monitored) && <p className="nms-hint">Turn on history for uplinks and other important ports to keep traffic graphs: every reading for 48 hours, then hourly averages for 90 days and daily averages for 2 years. Ports with history also appear in the availability report.</p>}

    {(graphInterface || lightInterface) && <div className="nms-graphs" ref={graphRef}>
      <div className="nms-range"><span className="eyebrow">PORT GRAPHS · {rangeLabel(hours)} (change the range in the dashboard above)</span></div>
      {graphInterface && <TimeSeriesChart key={graphInterface.id} deviceId={device.id} interfaceId={graphInterface.id} mode="mirror"
        title={`${graphInterface.name}${graphInterface.alias ? ` · ${graphInterface.alias}` : ""}`} eyebrow={`TRAFFIC · ${MEDIA_LABEL[effectiveMedia(graphInterface)].toUpperCase()}`} hours={hours} reloadKey={reloadKey}
        series={[{ key: "in", label: "In", metric: "inBps", tone: "a" }, { key: "out", label: "Out", metric: "outBps", tone: "b" }]} format={formatBps}
        capacity={graphInterface.speedMbps ? graphInterface.speedMbps * 1_000_000 : null} />}
      {lightInterface && <TimeSeriesChart key={`light-${lightInterface.id}`} deviceId={device.id} interfaceId={lightInterface.id} autoRange
        title={`${lightInterface.name}${lightInterface.alias ? ` · ${lightInterface.alias}` : ""}`} eyebrow={`LIGHT · ${lightInterface.optics?.part ?? "SFP"}${lightInterface.optics?.wavelengthNm ? ` · ${lightInterface.optics.wavelengthNm} nm` : ""}`} hours={hours} reloadKey={reloadKey}
        series={[{ key: "rx", label: "Received", metric: "rxDbm", tone: "a" }, { key: "tx", label: "Sent", metric: "txDbm", tone: "b" }]} format={(v) => `${v.toFixed(1)} dBm`} lowIsBad />}
    </div>}
    </>}
  </section>;
}

type Media = "OPTICAL" | "ELECTRICAL" | "VIRTUAL" | "UNKNOWN";
const MEDIA_LABEL: Record<string, string> = { OPTICAL: "Optical", ELECTRICAL: "Electrical", VIRTUAL: "Virtual", UNKNOWN: "Not identified" };
const SOURCE_LABEL: Record<string, string> = { TRANSCEIVER: "reported by the transceiver", IF_TYPE: "from the interface type", NAME: "from the port name" };
const effectiveMedia = (i: { media: string; mediaOverride: string | null }) => (i.mediaOverride ?? i.media) as Media;

function MediaBadge({ item }: { item: Pick<Interface, "media" | "mediaSource" | "mediaDetail" | "mediaOverride"> }) {
  const media = effectiveMedia(item);
  const how = item.mediaOverride ? "set by NOC staff" : item.mediaSource ? SOURCE_LABEL[item.mediaSource] : "could not be determined";
  return <span className={`nms-media nms-media-${media.toLowerCase()}`} title={`${MEDIA_LABEL[media]}${item.mediaDetail ? ` · ${item.mediaDetail}` : ""} (${how})`}>
    <MediaGlyph media={media} />{MEDIA_LABEL[media]}
    {(item.mediaDetail || item.mediaOverride) && <small>{item.mediaOverride ? "corrected" : item.mediaDetail}</small>}
  </span>;
}

/** Small line glyphs: optical = fibre end with light, electrical = RJ45 socket, virtual = dashed box. */
function MediaGlyph({ media }: { media: Media }) {
  const common = { width: 13, height: 13, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (media === "OPTICAL") return <svg {...common}><path d="M2 8h6" /><circle cx="10" cy="8" r="2" /><path d="M13.2 5.2l1.3-1.3M14 8h1.5M13.2 10.8l1.3 1.3" /></svg>;
  if (media === "ELECTRICAL") return <svg {...common}><path d="M3 4h10v7h-2.5v2h-5v-2H3z" /><path d="M6 6.5v1.5M8 6.5v1.5M10 6.5v1.5" /></svg>;
  if (media === "VIRTUAL") return <svg {...common}><rect x="3" y="3" width="10" height="10" rx="2" strokeDasharray="2 2" /></svg>;
  return <svg {...common}><circle cx="8" cy="8" r="5.5" /><path d="M8 10.8v.2M6.6 6.4a1.5 1.5 0 1 1 2 1.4c-.4.2-.6.5-.6.9" /></svg>;
}

/** RouterOS sensor names ("cpu-temperature", "fan1-speed") as words. */
function sensorLabel(name: string) {
  const words = name.replace(/-/g, " ").replace(/\bcpu\b/i, "CPU").replace(/\bpsu(\d*)\b/i, "PSU $1").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
function sensorValue(s: Sensor) {
  return s.unit === "C" ? `${s.value} °C` : s.unit === "rpm" ? `${s.value} rpm` : s.unit === "V" || s.unit === "A" || s.unit === "W" ? `${s.value} ${s.unit}` : `code ${s.value}`;
}

/** Received / sent light of an SFP, with the module details on hover. */
function LightCell({ optics: o, active, onGraph }: { optics: Optics; active: boolean; onGraph: () => void }) {
  const details = [o.vendor, o.part, o.wavelengthNm ? `${o.wavelengthNm} nm` : null, o.temperatureC !== null ? `${o.temperatureC} °C` : null, o.voltageV !== null ? `${o.voltageV} V` : null, o.biasMa !== null ? `bias ${o.biasMa} mA` : null, o.serial ? `serial ${o.serial}` : null].filter(Boolean).join(" · ");
  return <span className="nms-light" title={details}>
    {o.rxLoss ? <span className="nms-light-loss"><XCircle size={11} aria-hidden /> no light</span> : <span className="nms-mono">{o.rxDbm !== null ? o.rxDbm.toFixed(1) : "—"}</span>}
    <span className="nms-sub"> / {o.txFault ? "tx fault" : o.txDbm !== null ? `${o.txDbm.toFixed(1)} dBm` : "—"}</span>
    <button type="button" className="text-action" aria-pressed={active} onClick={onGraph}>Graph</button>
  </span>;
}

// ---------------------------------------------------------------------------
// Forms (administrators)
// ---------------------------------------------------------------------------

type SnmpMode = "none" | "V2C" | "V3";

function DeviceForm({ device, devices, sites, onClose, onSaved }: { device: Device | null; devices: Device[]; sites: NetworkAsset[]; onClose: () => void; onSaved: (id: string) => Promise<void> }) {
  const editing = device !== null;
  const [name, setName] = useState(device?.name ?? "");
  const [kind, setKind] = useState<Kind>(device?.kind ?? "ROUTER");
  const [vendor, setVendor] = useState(device?.vendor ?? "");
  const [model, setModel] = useState(device?.model ?? "");
  const [ip, setIp] = useState(device?.managementIp ?? "");
  const [pingEnabled, setPingEnabled] = useState(device?.pingEnabled ?? true);
  const [interval, setIntervalSec] = useState(device?.pollIntervalSec ?? 60);
  const [siteId, setSiteId] = useState(device?.siteAssetId ?? "");
  const [parentId, setParentId] = useState(device?.parentId ?? "");
  const [snmpMode, setSnmpMode] = useState<SnmpMode>(device?.snmpVersion ?? "V2C");
  const [changeCredentials, setChangeCredentials] = useState(!editing || !device?.snmpVersion);
  const [port, setPort] = useState(device?.snmpPort ?? 161);
  const [community, setCommunity] = useState("");
  const [v3, setV3] = useState({ username: "", securityLevel: "authPriv", authProtocol: "sha256", authKey: "", privProtocol: "aes", privKey: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const siteOptions = useMemo(() => sites.filter((s) => s.type !== "CABLE").sort((a, b) => (a.type === "POP" ? -1 : 0) - (b.type === "POP" ? -1 : 0) || a.name.localeCompare(b.name)), [sites]);

  const [testing, setTesting] = useState(false);
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null);
  const buildSnmp = () => snmpMode === "none" ? null
    : snmpMode === "V2C" ? { version: "V2C", community }
    : { version: "V3", username: v3.username, securityLevel: v3.securityLevel,
      ...(v3.securityLevel !== "noAuthNoPriv" ? { authProtocol: v3.authProtocol, authKey: v3.authKey } : {}),
      ...(v3.securityLevel === "authPriv" ? { privProtocol: v3.privProtocol, privKey: v3.privKey } : {}) };

  /** Ping and read the device without saving; fills in vendor and model when they are empty. */
  async function testConnection() {
    setTesting(true); setError(""); setDiagnosis(null);
    const keepStored = editing && (device!.snmpVersion ?? "none") === snmpMode && !changeCredentials && snmpMode !== "none";
    try {
      const result = await api<Diagnosis>("/api/nms/devices/test", { method: "POST", body: JSON.stringify({
        managementIp: ip, snmpPort: port, pingEnabled,
        ...(keepStored ? { deviceId: device!.id } : { snmp: buildSnmp() }),
      }) });
      setDiagnosis(result);
      if (result.identity?.vendor && !vendor) setVendor(result.identity.vendor);
      if (result.identity?.model && !model) setModel(result.identity.model);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to run the test.");
    } finally {
      setTesting(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError("");
    const snmp = buildSnmp();
    const sameMode = editing && (device!.snmpVersion ?? "none") === snmpMode;
    const body = {
      name, kind, vendor: vendor || null, model: model || null, managementIp: ip, pingEnabled, pollIntervalSec: interval,
      siteAssetId: siteId || null, parentId: parentId || null, snmpPort: port,
      // On edit, credentials are only sent when changed; omitting them keeps the stored ones.
      ...(!editing || !sameMode || changeCredentials ? { snmp } : {}),
    };
    try {
      const saved = await api<{ id: string }>(editing ? `/api/nms/devices/${device!.id}` : "/api/nms/devices", { method: editing ? "PATCH" : "POST", body: JSON.stringify(body) });
      await onSaved(saved.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save the device.");
    } finally {
      setBusy(false);
    }
  }

  const credentialsNeeded = snmpMode !== "none" && (!editing || changeCredentials || (device!.snmpVersion ?? "none") !== snmpMode);
  return <form className="panel ops-panel nms-form" onSubmit={submit}>
    <div className="ops-panel-heading"><div><span className="eyebrow">{editing ? "EDIT DEVICE" : "NEW DEVICE"}</span><h2>{editing ? device!.name : "Add a device"}</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
    <div className="nms-form-grid">
      <label><span className="field-label">Name</span><input className="text-input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="core-rtr-1" /></label>
      <label><span className="field-label">Type</span><select className="select-input" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select></label>
      <label><span className="field-label">Management address (IPv4)</span><input className="text-input nms-mono" required value={ip} onChange={(e) => setIp(e.target.value)} placeholder="10.20.0.1" inputMode="decimal" /></label>
      <label><span className="field-label">Check every</span><select className="select-input" value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))}>{[30, 60, 120, 300, 600].map((s) => <option key={s} value={s}>{s < 60 ? `${s} seconds` : `${s / 60} minute${s === 60 ? "" : "s"}`}</option>)}</select></label>
      <label><span className="field-label">Vendor (optional)</span><input className="text-input" maxLength={60} value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="Huawei, ZTE, MikroTik…" /></label>
      <label><span className="field-label">Model (optional)</span><input className="text-input" maxLength={60} value={model} onChange={(e) => setModel(e.target.value)} /></label>
      <label><span className="field-label">Site (optional)</span><select className="select-input" value={siteId} onChange={(e) => setSiteId(e.target.value)}><option value="">Not recorded</option>{siteOptions.map((s) => <option key={s.id} value={s.id}>{s.type} · {s.name} ({s.code})</option>)}</select></label>
      <label><span className="field-label">Upstream device (optional)</span><select className="select-input" value={parentId} onChange={(e) => setParentId(e.target.value)}><option value="">None</option>{devices.filter((d) => d.id !== device?.id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
    </div>
    <fieldset className="nms-fieldset">
      <legend className="field-label">How to check it</legend>
      <label className="nms-check"><input type="checkbox" checked={pingEnabled} onChange={(e) => setPingEnabled(e.target.checked)} /> Ping</label>
      <div className="nms-form-grid">
        <label><span className="field-label">SNMP (read-only)</span><select className="select-input" value={snmpMode} onChange={(e) => setSnmpMode(e.target.value as SnmpMode)}>
          <option value="V2C">SNMP v2c</option><option value="V3">SNMP v3</option><option value="none">No SNMP (ping only)</option>
        </select></label>
        {snmpMode !== "none" && <label><span className="field-label">SNMP port</span><input className="text-input" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value))} /></label>}
      </div>
      {editing && device!.snmpVersion && (device!.snmpVersion === snmpMode) && <label className="nms-check"><input type="checkbox" checked={changeCredentials} onChange={(e) => setChangeCredentials(e.target.checked)} /> Replace the saved credentials ({device!.snmpCredentialHint})</label>}
      {credentialsNeeded && snmpMode === "V2C" && <label><span className="field-label">Community</span><input className="text-input" type="password" autoComplete="off" required value={community} onChange={(e) => setCommunity(e.target.value)} /></label>}
      {credentialsNeeded && snmpMode === "V3" && <div className="nms-form-grid">
        <label><span className="field-label">User</span><input className="text-input" required autoComplete="off" value={v3.username} onChange={(e) => setV3({ ...v3, username: e.target.value })} /></label>
        <label><span className="field-label">Security level</span><select className="select-input" value={v3.securityLevel} onChange={(e) => setV3({ ...v3, securityLevel: e.target.value })}><option value="authPriv">Authentication and encryption</option><option value="authNoPriv">Authentication only</option><option value="noAuthNoPriv">Neither</option></select></label>
        {v3.securityLevel !== "noAuthNoPriv" && <>
          <label><span className="field-label">Authentication</span><select className="select-input" value={v3.authProtocol} onChange={(e) => setV3({ ...v3, authProtocol: e.target.value })}>{["sha256", "sha512", "sha384", "sha224", "sha", "md5"].map((p) => <option key={p} value={p}>{p.toUpperCase()}</option>)}</select></label>
          <label><span className="field-label">Authentication key</span><input className="text-input" type="password" autoComplete="off" required minLength={8} value={v3.authKey} onChange={(e) => setV3({ ...v3, authKey: e.target.value })} /></label>
        </>}
        {v3.securityLevel === "authPriv" && <>
          <label><span className="field-label">Encryption</span><select className="select-input" value={v3.privProtocol} onChange={(e) => setV3({ ...v3, privProtocol: e.target.value })}>{[["aes", "AES-128"], ["aes256b", "AES-256 (Blumenthal)"], ["aes256r", "AES-256 (Reeder)"], ["des", "DES"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label><span className="field-label">Encryption key</span><input className="text-input" type="password" autoComplete="off" required minLength={8} value={v3.privKey} onChange={(e) => setV3({ ...v3, privKey: e.target.value })} /></label>
        </>}
      </div>}
      <p className="nms-hint">Credentials are stored encrypted and are never shown again. The NMS only reads from devices; use a read-only SNMP view.</p>
    </fieldset>
    {diagnosis && <DiagnosisView diagnosis={diagnosis} />}
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="nms-form-actions">
      <button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={14} className="spin" /> : null} {editing ? "Save changes" : "Add device"}</button>
      <button type="button" className="soft-button" onClick={() => void testConnection()} disabled={busy || testing || !ip.trim()}>{testing ? <LoaderCircle size={14} className="spin" /> : <Activity size={14} />} Test connection</button>
      <button type="button" className="soft-button" onClick={onClose} disabled={busy}>Cancel</button>
    </div>
    <p className="nms-hint">The test runs from the FiberOps server and saves nothing. The poller must be able to reach the same management network.</p>
  </form>;
}

type Diagnosis = {
  allowed: boolean;
  ping: { tried: boolean; ok: boolean; rttMs: number | null };
  snmp: { tried: boolean; ok: boolean; failure: string | null; error: string | null; ms: number | null };
  identity: { vendor: string | null; model: string | null; version: string | null; support: string } | null;
  system: { sysName: string | null; sysDescr: string | null; uptimeSeconds: number | null } | null;
  found: { interfaces: number; up: number; optical: number; electrical: number; virtual: number; cpu: boolean; memory: boolean; disk: boolean; sensors: number; optics: number } | null;
  advice: Array<{ level: "ok" | "warn" | "error"; text: string }>;
};

function DiagnosisView({ diagnosis: d }: { diagnosis: Diagnosis }) {
  const failed = d.advice.some((a) => a.level === "error");
  return <div className={`nms-diagnosis ${failed ? "failed" : "passed"}`} role="status" aria-live="polite">
    <strong>{failed ? "The device could not be monitored as set up" : "Connection test passed"}</strong>
    <ul>{d.advice.map((a, i) => <li key={i} className={`nms-advice nms-advice-${a.level}`}>
      {a.level === "ok" ? <CheckCircle2 size={13} aria-hidden /> : a.level === "warn" ? <AlertTriangle size={13} aria-hidden /> : <XCircle size={13} aria-hidden />}
      <span>{a.text}</span>
    </li>)}</ul>
    {d.found && <dl className="nms-diagnosis-found">
      {d.system?.sysName && <div><dt>Name on device</dt><dd>{d.system.sysName}</dd></div>}
      <div><dt>Ports</dt><dd>{d.found.optical} optical · {d.found.electrical} electrical · {d.found.virtual} virtual</dd></div>
      <div><dt>Readings</dt><dd>{[d.found.cpu && "CPU", d.found.memory && "memory", d.found.disk && "storage", d.found.sensors && `${d.found.sensors} health sensor${d.found.sensors === 1 ? "" : "s"}`, d.found.optics && `${d.found.optics} SFP${d.found.optics === 1 ? "" : "s"} with light levels`].filter(Boolean).join(", ") || "interfaces only"}</dd></div>
      {d.system?.uptimeSeconds !== null && d.system?.uptimeSeconds !== undefined && <div><dt>Uptime</dt><dd>{formatDuration(d.system.uptimeSeconds)}</dd></div>}
    </dl>}
  </div>;
}

type Thresholds = { holdSeconds: number; utilizationPct: number; errorsPerMin: number; cpuAvgPct: number; cpuCorePct: number; memoryPct: number; temperatureC: number; sfpTemperatureC: number; rxLowDbm: number; diskPct: number; lossPct: number; latencyMs: number };
const LIMIT_FIELDS: Array<{ key: keyof Thresholds; label: string; unit: string; min: number; max: number }> = [
  { key: "utilizationPct", label: "Port utilisation", unit: "%", min: 1, max: 100 },
  { key: "cpuAvgPct", label: "CPU average", unit: "%", min: 1, max: 100 },
  { key: "cpuCorePct", label: "Busiest processor", unit: "%", min: 1, max: 100 },
  { key: "memoryPct", label: "Memory", unit: "%", min: 1, max: 100 },
  { key: "errorsPerMin", label: "Port errors", unit: "per min", min: 0, max: 1_000_000 },
  { key: "temperatureC", label: "Device temperature", unit: "°C", min: 20, max: 130 },
  { key: "sfpTemperatureC", label: "SFP temperature", unit: "°C", min: 20, max: 130 },
  { key: "rxLowDbm", label: "Low light on SFP, at or below", unit: "dBm", min: -40, max: 5 },
  { key: "diskPct", label: "Storage", unit: "%", min: 1, max: 100 },
  { key: "lossPct", label: "Packet loss", unit: "%", min: 1, max: 100 },
  { key: "latencyMs", label: "Response time", unit: "ms", min: 1, max: 10_000 },
];

function SettingsForm({ initial, thresholds, onClose, onSaved }: { initial: string[]; thresholds: Thresholds | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [text, setText] = useState(initial.join("\n"));
  const [limits, setLimits] = useState<Thresholds | null>(thresholds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      await api("/api/nms/settings", { method: "PUT", body: JSON.stringify({
        allowedNetworks: text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
        ...(limits ? { thresholds: {
          utilizationPct: limits.utilizationPct, cpuAvgPct: limits.cpuAvgPct, cpuCorePct: limits.cpuCorePct, memoryPct: limits.memoryPct, errorsPerMin: limits.errorsPerMin, holdSeconds: limits.holdSeconds,
          // Each clear level follows its limit, so an alarm can always clear.
          temperatureC: limits.temperatureC, temperatureClearC: Math.max(20, limits.temperatureC - 5),
          sfpTemperatureC: limits.sfpTemperatureC, sfpTemperatureClearC: Math.max(20, limits.sfpTemperatureC - 5),
          rxLowDbm: limits.rxLowDbm, rxLowClearDbm: Math.min(5, limits.rxLowDbm + 1),
          diskPct: limits.diskPct, diskClearPct: Math.max(1, limits.diskPct - 5),
          lossPct: limits.lossPct, lossClearPct: Math.max(0, Math.min(limits.lossPct - 1, limits.lossPct / 5)),
          latencyMs: limits.latencyMs, latencyClearMs: Math.max(1, Math.round(limits.latencyMs * 0.66)),
        } } : {}),
      }) });
      await onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); } finally { setBusy(false); }
  }
  return <form className="panel ops-panel nms-form" onSubmit={submit}>
    <div className="ops-panel-heading"><div><span className="eyebrow">SETTINGS</span><h2>Monitoring settings</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
    <p className="nms-hint">The poller only contacts devices inside these networks, so the device list cannot be used to probe other networks. One per line, e.g. <code>10.20.0.0/16</code>. Nothing wider than /8.</p>
    <textarea className="text-input nms-mono" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={"10.20.0.0/16\n172.16.10.0/24"} aria-label="Allowed management networks" />
    {limits && <fieldset className="nms-fieldset">
      <legend className="field-label">Alarm limits</legend>
      <p className="nms-hint">An alarm opens when a value stays at or above its limit for the hold time, and clears a little below it. Utilisation and error limits apply to ports that keep history; light and SFP temperature apply to every SFP that reports them.</p>
      <div className="nms-form-grid nms-limits">
        {LIMIT_FIELDS.map((field) => <label key={field.key}><span className="field-label">{field.label} ({field.unit})</span>
          <input className="text-input" type="number" min={field.min} max={field.max} required value={limits[field.key]} onChange={(e) => setLimits({ ...limits, [field.key]: Number(e.target.value) })} /></label>)}
        <label><span className="field-label">Hold time (minutes)</span>
          <input className="text-input" type="number" min={0} max={60} required value={Math.round(limits.holdSeconds / 60)} onChange={(e) => setLimits({ ...limits, holdSeconds: Number(e.target.value) * 60 })} /></label>
      </div>
    </fieldset>}
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="nms-form-actions">
      <button type="submit" className="primary-button" disabled={busy}>{busy && <LoaderCircle size={14} className="spin" />} Save networks</button>
      <button type="button" className="soft-button" onClick={onClose} disabled={busy}>Cancel</button>
    </div>
  </form>;
}

function ImportForm({ onClose, onImported }: { onClose: () => void; onImported: () => Promise<void> }) {
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [issues, setIssues] = useState<Array<{ row: number; message: string }>>([]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(""); setIssues([]);
    try {
      await api("/api/nms/devices/import", { method: "POST", body: JSON.stringify({ csv }) });
      await onImported();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed.");
      setIssues((e as { issues?: Array<{ row: number; message: string }> }).issues ?? []);
    } finally { setBusy(false); }
  }
  return <form className="panel ops-panel nms-form" onSubmit={submit}>
    <div className="ops-panel-heading"><div><span className="eyebrow">BULK ADD</span><h2>Import devices from CSV</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
    <p className="nms-hint">Required columns: <code>name</code>, <code>kind</code> (router, switch, olt, other) and <code>ip</code>. Optional: ping, snmp (v2c, v3, none), community, SNMPv3 fields, vendor, model, site (asset code), parent (device name) and poll_seconds. Nothing is imported if any row has a problem. <a className="text-action" href="/api/nms/devices/import" download><Download size={12} /> Download template</a></p>
    <label className="soft-button nms-file"><Upload size={14} /> {fileName || "Choose CSV file"}<input type="file" accept=".csv,text/csv" onChange={(e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setFileName(file.name);
      void file.text().then(setCsv);
    }} /></label>
    <textarea className="text-input nms-mono" rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder="name,kind,ip,snmp,community" aria-label="CSV content" />
    {error && <div className="form-error" role="alert">{error}</div>}
    {issues.length > 0 && <ul className="nms-issues">{issues.map((i, n) => <li key={n}><strong>Row {i.row}</strong> {i.message}</li>)}</ul>}
    <div className="nms-form-actions">
      <button type="submit" className="primary-button" disabled={busy || !csv.trim()}>{busy && <LoaderCircle size={14} className="spin" />} Import</button>
      <button type="button" className="soft-button" onClick={onClose} disabled={busy}>Cancel</button>
    </div>
  </form>;
}
