"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, CheckCircle2, LoaderCircle, PauseCircle, XCircle } from "lucide-react";
import { TimeSeriesChart } from "@/app/nms-charts";
import { ArcMeter, type DashboardLimits } from "@/app/nms-dashboard";
import { formatRate } from "@/app/nms-bandwidth";
import { PortCustomerPicker } from "@/app/nms-customers";
import { PortFibre } from "@/app/nms-fibre";

/**
 * One interface on its own page (docs/p7-nms.md §24), opened by clicking a port
 * on a device: live bandwidth against the port speed, what kind of connection it
 * is, how long it has been up and its availability, traffic history with the
 * range's figures, light levels for optical ports, errors, and recent events.
 *
 * Live values come with the device (refreshed on every poll); availability,
 * range figures and events come from /api/nms/interfaces/:id/summary.
 */

type Optics = { rxLoss: boolean; txFault: boolean; rxDbm: number | null; txDbm: number | null; temperatureC: number | null; voltageV: number | null; biasMa: number | null; wavelengthNm: number | null; vendor: string | null; part: string | null; serial: string | null };
export type InterfaceItem = {
  id: string; ifIndex: number; name: string; alias: string | null; speedMbps: number | null; adminStatus: string; operStatus: string;
  media: string; mediaSource: string | null; mediaDetail: string | null; mediaOverride: string | null;
  lastChangeAt: string | null; monitored: boolean; inBps: number | null; outBps: number | null; inErrorsPerMin: number | null; outErrorsPerMin: number | null;
  optics: Optics | null; customer: { id: string; accountRef: string; name: string } | null;
};
type DeviceInfo = { id: string; name: string; state: string; pollIntervalSec: number; lastPolledAt: string | null; limits?: DashboardLimits };
type Availability = { monitoredMs: number; unplannedMs: number; availabilityPct: number | null; outages: number; longestMs: number };
type Summary = {
  availability: Array<{ key: string; hours: number; summary: Availability }>;
  traffic: null | { hours: number; avgInBps: number | null; avgOutBps: number | null; p95InBps: number | null; p95OutBps: number | null; peakInBps: number | null; peakOutBps: number | null; p95Pct: number | null; peakPct: number | null; bytesIn: number; bytesOut: number };
  events: Array<{ at: string; kind: string; type: string; severity: string; title: string; detail: string | null }>;
};

const RANGES = [1, 6, 24, 168, 720, 8760];
const rangeLabel = (h: number) => (h >= 8760 ? "1 year" : h >= 168 ? `${h / 24} days` : `${h} h`);
const MEDIA_LABEL: Record<string, string> = { OPTICAL: "Optical (fibre)", ELECTRICAL: "Electrical (copper)", VIRTUAL: "Virtual", UNKNOWN: "Not identified" };
const SOURCE_LABEL: Record<string, string> = { TRANSCEIVER: "reported by the transceiver", IF_TYPE: "from the interface type", NAME: "from the port name" };
const EVENT_LABEL: Record<string, string> = { INTERFACE_DOWN: "Port down", LOW_LIGHT: "Low light", HIGH_UTILIZATION: "High utilisation", INTERFACE_ERRORS: "Errors", HIGH_TEMPERATURE: "SFP hot", PON_LOS: "ONTs lost signal", PON_POWER: "ONTs lost power" };
const bytes = (b: number) => (b >= 1e12 ? `${(b / 1e12).toFixed(2)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(0)} MB` : `${Math.round(b / 1e3)} kB`);
const speed = (mbps: number | null) => (!mbps ? "—" : mbps >= 1000 ? `${mbps / 1000} Gb/s` : `${mbps} Mb/s`);
function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86_400), h = Math.floor((s % 86_400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`;
}
const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Received light against the alarm limit: words and icon, never colour alone. */
function lightStatus(o: Optics, limit: number) {
  if (o.rxLoss) return { tone: "bad", label: "No light received (loss of signal)" } as const;
  if (o.rxDbm === null) return null;
  if (o.rxDbm <= limit) return { tone: "bad", label: `At or below the ${limit} dBm alarm limit` } as const;
  if (o.rxDbm <= limit + 3) return { tone: "warn", label: `Within 3 dB of the ${limit} dBm limit` } as const;
  return { tone: "ok", label: `Above the ${limit} dBm alarm limit` } as const;
}
const ToneIcon = ({ tone }: { tone: "ok" | "warn" | "bad" }) => (tone === "ok" ? <CheckCircle2 size={12} aria-hidden /> : tone === "warn" ? <AlertTriangle size={12} aria-hidden /> : <XCircle size={12} aria-hidden />);

export function InterfaceView({ device, item, hours, onHours, reloadKey, now, canOperate, busy, onBack, onToggleHistory, onChanged }: {
  device: DeviceInfo; item: InterfaceItem; hours: number; onHours: (h: number) => void; reloadKey: number; now: number; canOperate: boolean; busy: boolean;
  onBack: () => void; onToggleHistory: () => void; onChanged: () => Promise<unknown>;
}) {
  const limits = device.limits;
  const utilLimit = limits?.utilizationPct ?? 85;
  const rxLimit = limits?.rxLowDbm ?? -18;
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const lastLoad = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => { headingRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [item.id]);
  // Availability and range figures change slowly: reload on a new range, else at most once a minute.
  useEffect(() => {
    const key = `${item.id}:${hours}:${item.monitored}`;
    const same = lastLoad.current.key === key;
    if (same && Date.now() - lastLoad.current.at < 60_000) return;
    lastLoad.current = { key, at: Date.now() };
    if (!same) setSummary(null);
    fetch(`/api/nms/interfaces/${item.id}/summary?hours=${hours}`, { credentials: "include" })
      .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? "Unable to load the interface."); setSummary(d); setError(""); })
      .catch((e) => setError(e instanceof Error ? e.message : "Unable to load the interface."));
  }, [item.id, hours, item.monitored, reloadKey]);

  const media = (item.mediaOverride ?? item.media) as string;
  const up = item.operStatus === "up";
  const disabled = item.adminStatus === "down";
  const utilisation = up && item.speedMbps ? (Math.max(item.inBps ?? 0, item.outBps ?? 0) / (item.speedMbps * 1e6)) * 100 : null;
  const state = disabled ? { tone: "none", label: "Disabled", Icon: PauseCircle } : up ? { tone: "ok", label: "Up", Icon: CheckCircle2 } : { tone: "bad", label: item.operStatus === "lowerLayerDown" ? "Down (link below is down)" : "Down", Icon: XCircle };
  const changedMs = item.lastChangeAt ? now - new Date(item.lastChangeAt).getTime() : null;
  const light = item.optics ? lightStatus(item.optics, rxLimit) : null;
  const customerPort = !!item.customer;
  // For a customer's port, traffic leaving our port is their download.
  const inLabel = customerPort ? "In (customer upload)" : "In";
  const outLabel = customerPort ? "Out (customer download)" : "Out";
  const how = item.mediaOverride ? "set by NOC staff" : item.mediaSource ? SOURCE_LABEL[item.mediaSource] : "could not be determined";
  const errorsNow = item.inErrorsPerMin === null && item.outErrorsPerMin === null ? null : (item.inErrorsPerMin ?? 0) + (item.outErrorsPerMin ?? 0);
  const t = summary?.traffic ?? null;

  return <div className="nms-ifview" aria-label={`Interface ${item.name}`}>
    <div className="nms-ifview-head">
      <div>
        <button type="button" className="text-action nms-ifview-back" onClick={onBack}><ArrowLeft size={12} aria-hidden /> All interfaces on {device.name}</button>
        <span className="eyebrow">INTERFACE · {device.name.toUpperCase()} · ifIndex {item.ifIndex}</span>
        <h2 ref={headingRef}>{item.name} <span className={`nms-ifview-state tone-${state.tone}`}><state.Icon size={12} aria-hidden /> {state.label}</span></h2>
        {item.alias && <p className="nms-ifview-alias">{item.alias}</p>}
      </div>
      <div className="nms-ifview-customer"><span className="field-label">Customer</span><PortCustomerPicker portId={item.id} customer={item.customer} canOperate={canOperate} onChanged={onChanged} /></div>
    </div>

    <div className="nms-dash-head">
      <span className="eyebrow">LIVE · updated {device.lastPolledAt ? duration(now - new Date(device.lastPolledAt).getTime()) : "—"} ago · every {device.pollIntervalSec} s</span>
      <div className="nms-range" role="group" aria-label="Time range for the history">
        {RANGES.map((h) => <button type="button" key={h} className={`nms-chip ${hours === h ? "active" : ""}`} aria-pressed={hours === h} onClick={() => onHours(h)}>{rangeLabel(h)}</button>)}
      </div>
    </div>

    <div className="nms-ifview-grid">
      {/* Live bandwidth */}
      {utilisation !== null
        ? <ArcMeter title="Bandwidth utilisation" value={utilisation} limit={utilLimit} caption={`Busier direction of ${speed(item.speedMbps)}`} />
        : <section className="nms-widget nms-tile"><h3>Bandwidth utilisation</h3><p className="nms-stat-value">—</p><p className="nms-meter-caption">{!up ? "The port is not up." : "Port speed not reported."}</p></section>}
      <section className="nms-widget nms-tile nms-ifview-live">
        <h3>Live bandwidth</h3>
        <p className="nms-ifview-rate"><ArrowDown size={14} aria-hidden className="nms-in-ink" /><span><small>{inLabel}</small>{up ? formatRate(item.inBps) : "—"}</span></p>
        <p className="nms-ifview-rate"><ArrowUp size={14} aria-hidden className="nms-out-ink" /><span><small>{outLabel}</small>{up ? formatRate(item.outBps) : "—"}</span></p>
        <p className="nms-meter-caption">Errors {errorsNow === null ? "—" : `${errorsNow.toFixed(0)} per minute`}</p>
      </section>
      {/* Connection type */}
      <section className="nms-widget nms-tile">
        <h3>Connection</h3>
        <dl className="nms-ifview-facts">
          <div><dt>Type</dt><dd>{MEDIA_LABEL[media] ?? media}{item.mediaDetail ? ` · ${item.mediaDetail}` : ""}</dd></div>
          <div><dt>Speed</dt><dd>{speed(item.speedMbps)}</dd></div>
          <div><dt>Admin / link</dt><dd>{item.adminStatus} / {item.operStatus}</dd></div>
          {item.optics && (item.optics.part || item.optics.wavelengthNm) && <div><dt>Module</dt><dd>{[item.optics.vendor, item.optics.part, item.optics.wavelengthNm ? `${item.optics.wavelengthNm} nm` : null].filter(Boolean).join(" · ")}</dd></div>}
        </dl>
        <p className="nms-meter-caption" title={`Port type ${how}`}>Type {how}</p>
      </section>
      {/* Connection uptime */}
      <section className={`nms-widget nms-uptime tone-${state.tone}`}>
        <h3>{disabled ? "State" : up ? "Connection up for" : "Connection down for"}</h3>
        <p className="nms-uptime-value">{disabled ? "Disabled" : changedMs !== null ? duration(changedMs) : "—"}</p>
        <p className="nms-uptime-state"><state.Icon size={14} aria-hidden /> {item.lastChangeAt ? `${state.label} since ${when(item.lastChangeAt)}` : `${state.label} · time of last change not reported`}</p>
      </section>
    </div>

    {/* Availability */}
    <section className="nms-widget nms-ifview-avail">
      <h3>Availability</h3>
      {!summary ? <p className="nms-meter-caption">{error || <><LoaderCircle size={11} className="spin" aria-hidden /> Loading…</>}</p>
        : <div className="nms-ifview-avail-row">{summary.availability.map((a) => {
          const pct = a.summary.availabilityPct;
          return <div key={a.key}>
            <span className="field-label">{a.hours === 24 ? "Last 24 hours" : a.hours === 168 ? "Last 7 days" : "Last 30 days"}</span>
            <strong>{pct === null ? "—" : `${pct.toFixed(pct === 100 ? 0 : 2)} %`}</strong>
            <small>{a.summary.outages ? `${a.summary.outages} outage${a.summary.outages > 1 ? "s" : ""} · ${duration(a.summary.unplannedMs)} down · longest ${duration(a.summary.longestMs)}` : "No outages"}{a.summary.monitoredMs < a.hours * 3_600_000 - 60_000 ? ` · monitored ${duration(a.summary.monitoredMs)}` : ""}</small>
          </div>;
        })}</div>}
      <p className="nms-meter-caption nms-ifview-wrap">Down while a port-down alarm is open or the whole device is down; planned maintenance is not counted.</p>
    </section>

    <PortFibre interfaceId={item.id} onChanged={onChanged} />

    {/* Traffic history */}
    {item.monitored
      ? <>
        <section className="nms-widget nms-graph-widget">
          <TimeSeriesChart deviceId={device.id} interfaceId={item.id} mode="mirror" title="Traffic" eyebrow={`HISTORY · ${rangeLabel(hours)}`} hours={hours} reloadKey={reloadKey}
            series={[{ key: "in", label: inLabel, metric: "inBps", tone: "a" }, { key: "out", label: outLabel, metric: "outBps", tone: "b" }]} format={(v) => formatRate(v)}
            capacity={item.speedMbps ? item.speedMbps * 1e6 : null} />
        </section>
        {t && <section className="nms-widget">
          <h3>Over the last {rangeLabel(hours)}</h3>
          <div className="table-wrap"><table className="data-table nms-ifview-figures">
            <thead><tr><th></th><th className="num">Average</th><th className="num">95th percentile</th><th className="num">Highest</th><th className="num">Data</th></tr></thead>
            <tbody>
              <tr><th scope="row">{inLabel}</th><td className="num">{formatRate(t.avgInBps)}</td><td className="num">{formatRate(t.p95InBps)}</td><td className="num">{formatRate(t.peakInBps)}</td><td className="num">{bytes(t.bytesIn)}</td></tr>
              <tr><th scope="row">{outLabel}</th><td className="num">{formatRate(t.avgOutBps)}</td><td className="num">{formatRate(t.p95OutBps)}</td><td className="num">{formatRate(t.peakOutBps)}</td><td className="num">{bytes(t.bytesOut)}</td></tr>
            </tbody>
          </table></div>
          {t.p95Pct !== null && <p className="nms-meter-caption">95th percentile {t.p95Pct} % of the port speed · highest {t.peakPct ?? "—"} %</p>}
        </section>}
      </>
      : <section className="nms-widget nms-ifview-nohistory">
        <h3>Traffic history is off for this port</h3>
        <p className="nms-meter-caption nms-ifview-wrap">Turn it on to keep graphs: every reading for 48 hours, hourly averages for 90 days and daily averages for 2 years. Live figures above work either way.</p>
        {canOperate && <button type="button" className="soft-button" disabled={busy} onClick={onToggleHistory}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Keep history for {item.name}</button>}
      </section>}

    {/* Optical power */}
    {item.optics && <>
      <div className="nms-ifview-optics">
        <section className="nms-widget nms-tile">
          <h3>Received power (Rx)</h3>
          <p className="nms-stat-value">{item.optics.rxLoss ? "No light" : item.optics.rxDbm !== null ? item.optics.rxDbm.toFixed(2) : "—"}{!item.optics.rxLoss && item.optics.rxDbm !== null && <span className="nms-stat-unit"> dBm</span>}</p>
          {light && <p className={`nms-meter-status tone-${light.tone}`}><ToneIcon tone={light.tone} /> {light.label}</p>}
        </section>
        <section className="nms-widget nms-tile">
          <h3>Transmit power (Tx)</h3>
          <p className="nms-stat-value">{item.optics.txFault ? "Fault" : item.optics.txDbm !== null ? item.optics.txDbm.toFixed(2) : "—"}{!item.optics.txFault && item.optics.txDbm !== null && <span className="nms-stat-unit"> dBm</span>}</p>
          {item.optics.txFault && <p className="nms-meter-status tone-bad"><XCircle size={12} aria-hidden /> The module reports a transmit fault</p>}
        </section>
        <section className="nms-widget nms-tile">
          <h3>Module</h3>
          <dl className="nms-ifview-facts">
            <div><dt>Temperature</dt><dd>{item.optics.temperatureC !== null ? `${item.optics.temperatureC} °C` : "—"}</dd></div>
            <div><dt>Voltage</dt><dd>{item.optics.voltageV !== null ? `${item.optics.voltageV} V` : "—"}</dd></div>
            <div><dt>Bias</dt><dd>{item.optics.biasMa !== null ? `${item.optics.biasMa} mA` : "—"}</dd></div>
            {item.optics.serial && <div><dt>Serial</dt><dd className="nms-mono">{item.optics.serial}</dd></div>}
          </dl>
        </section>
      </div>
      <section className="nms-widget nms-graph-widget">
        <TimeSeriesChart deviceId={device.id} interfaceId={item.id} autoRange lowIsBad title="Light levels" eyebrow={`OPTICAL POWER · ${rangeLabel(hours)}`} hours={hours} reloadKey={reloadKey}
          series={[{ key: "rx", label: "Received", metric: "rxDbm", tone: "a" }, { key: "tx", label: "Sent", metric: "txDbm", tone: "b" }]} format={(v) => `${v.toFixed(1)} dBm`}
          limit={{ value: rxLimit, label: `Alarm at ${rxLimit} dBm` }} />
      </section>
    </>}

    {!item.optics && media === "OPTICAL" && <section className="nms-widget">
      <h3>Optical power</h3>
      <p className="nms-meter-caption nms-ifview-wrap">This device has not reported light levels for this port. Power levels appear here once the device&apos;s optical diagnostics are read over SNMP (supported models: docs/p7-nms.md §14); a copper module in an SFP slot has none.</p>
    </section>}

    {item.monitored && <section className="nms-widget nms-graph-widget">
      <TimeSeriesChart deviceId={device.id} interfaceId={item.id} title="Errors" eyebrow={`ERRORS PER MINUTE · ${rangeLabel(hours)}`} hours={hours} reloadKey={reloadKey} compact height={150}
        series={[{ key: "ein", label: "In", metric: "inErrorsPerMin", tone: "a" }, { key: "eout", label: "Out", metric: "outErrorsPerMin", tone: "b" }]} format={(v) => v.toFixed(v < 10 ? 1 : 0)} />
    </section>}

    {/* Recent events */}
    <section className="nms-widget">
      <h3>Recent events</h3>
      {!summary ? <p className="nms-meter-caption">Loading…</p>
        : !summary.events.length ? <p className="nms-meter-caption">No alarms on this port yet.</p>
        : <ol className="nms-ifview-events">{summary.events.map((e, i) => <li key={`${e.at}-${i}`} className={e.kind === "CLEARED" ? "cleared" : "opened"}>
          <time dateTime={e.at}>{when(e.at)}</time>
          <span>{e.kind === "CLEARED" ? <CheckCircle2 size={11} aria-hidden /> : <AlertTriangle size={11} aria-hidden />} <strong>{EVENT_LABEL[e.type] ?? e.type}</strong> {e.kind === "CLEARED" ? "cleared" : e.kind === "REOPENED" ? "came back" : "raised"}</span>
          {e.detail && <small>{e.detail}</small>}
        </li>)}</ol>}
    </section>
  </div>;
}
