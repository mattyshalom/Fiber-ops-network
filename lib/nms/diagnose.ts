import type { SnmpCredentials } from "@/lib/nms/credentials";
import { identify, type Identity } from "@/lib/nms/identify";
import { classifyMedia } from "@/lib/nms/media";
import { isAllowedAddress } from "@/lib/nms/net";
import type { PingResult } from "@/lib/nms/ping";
import type { SnmpReading, SnmpTarget } from "@/lib/nms/snmp";

/**
 * "Test connection" for a device before (or after) it is added: ping and one
 * SNMP read, nothing saved. Reports what was found and, when something fails,
 * the likely cause in plain words. The advice is pure and unit-tested.
 */

export type SnmpFailure = "TIMEOUT" | "AUTH" | "OTHER";

export type Diagnosis = {
  allowed: boolean;
  ping: { tried: boolean; ok: boolean; rttMs: number | null };
  snmp: { tried: boolean; ok: boolean; failure: SnmpFailure | null; error: string | null; ms: number | null };
  identity: Identity | null;
  system: { sysName: string | null; sysDescr: string | null; uptimeSeconds: number | null } | null;
  found: { interfaces: number; up: number; optical: number; electrical: number; virtual: number; cpu: boolean; memory: boolean; disk: boolean; sensors: number; optics: number } | null;
  advice: Array<{ level: "ok" | "warn" | "error"; text: string }>;
};

/** net-snmp error text → what went wrong. v2c with a wrong community simply times out. */
export function classifySnmpError(message: string): SnmpFailure {
  if (/timed? ?out/i.test(message)) return "TIMEOUT";
  if (/usmStats|authenticat|unknown ?user|wrong ?digest|decrypt|not ?in ?time ?window/i.test(message)) return "AUTH";
  return "OTHER";
}

export function adviceFor(d: Omit<Diagnosis, "advice">, snmpVersion: "V2C" | "V3" | null): Diagnosis["advice"] {
  const out: Diagnosis["advice"] = [];
  if (!d.allowed) {
    out.push({ level: "error", text: "This address is outside the allowed management networks, so it was not contacted. An administrator can add its network under Settings." });
    return out;
  }
  const pingOk = d.ping.tried && d.ping.ok;
  const snmpOk = d.snmp.tried && d.snmp.ok;
  if (d.ping.tried && !pingOk && !snmpOk) {
    out.push({ level: "error", text: "No answer to ping or SNMP. Check the address, that the device is on, and that the machine running FiberOps has a route to the management network (try ping from that machine)." });
  } else if (d.ping.tried && !pingOk && snmpOk) {
    out.push({ level: "warn", text: "Answers SNMP but not ping: ICMP is probably blocked on the way or on the device. Either allow ICMP from this server or turn ping off for this device (SNMP alone then decides up / down)." });
  } else if (pingOk) {
    out.push({ level: "ok", text: `Answers ping${d.ping.rttMs !== null ? ` (${d.ping.rttMs} ms)` : ""}.` });
  }
  if (d.snmp.tried && !snmpOk) {
    if (d.snmp.failure === "AUTH") {
      out.push({ level: "error", text: "SNMPv3 refused the credentials: check the user name, both passwords and the protocols (MikroTik RouterOS: SHA1 and AES)." });
    } else if (d.snmp.failure === "TIMEOUT") {
      out.push({ level: "error", text: snmpVersion === "V3"
        ? "SNMP did not answer. Check that SNMP is enabled, that the device accepts requests from this server's address, that UDP 161 is allowed, and the SNMPv3 user and passwords."
        : "SNMP did not answer. Usual causes: a wrong community (the device stays silent rather than refusing), SNMP not enabled, this server's address missing from the community's allowed addresses (MikroTik: /snmp community set … addresses=<server IP>/32), or UDP 161 blocked by a firewall." });
    } else {
      out.push({ level: "error", text: `SNMP failed: ${d.snmp.error ?? "unknown error"}.` });
    }
  } else if (snmpOk && d.found) {
    out.push({ level: "ok", text: `SNMP works${d.snmp.ms !== null ? ` (read in ${(d.snmp.ms / 1000).toFixed(1)} s)` : ""}: ${d.found.interfaces} interfaces, ${d.found.up} up.` });
    if (d.found.interfaces === 0) out.push({ level: "warn", text: "SNMP answered but listed no interfaces: the community's view may be restricted. Allow at least the IF-MIB (1.3.6.1.2.1.2 and 1.3.6.1.2.1.31)." });
    if (!d.found.cpu && !d.found.memory) out.push({ level: "warn", text: "No CPU or memory figures: the device does not report HOST-RESOURCES-MIB, or the view hides it. Monitoring still works without them." });
    if (d.identity?.vendor === "MikroTik" && d.found.sensors === 0) out.push({ level: "warn", text: "No health readings from this MikroTik: check that the SNMP view includes 1.3.6.1.4.1.14988." });
    if (d.snmp.ms !== null && d.snmp.ms > 5000) out.push({ level: "warn", text: "SNMP is slow to answer (over 5 s). Consider a longer poll interval for this device." });
  } else if (!d.snmp.tried) {
    out.push({ level: "warn", text: "No SNMP set: only reachability is monitored. Add a read-only community or SNMPv3 user to see interfaces and traffic." });
  }
  if (d.identity) out.push({ level: "ok", text: `${[d.identity.vendor ?? "Unknown vendor", d.identity.model, d.identity.version].filter(Boolean).join(" ")}. ${d.identity.support}` });
  return out;
}

export type DiagnoseDeps = {
  ping: (address: string) => Promise<PingResult>;
  readDevice: (target: SnmpTarget) => Promise<SnmpReading>;
};

export async function diagnose(input: { address: string; port: number; pingEnabled: boolean; credentials: SnmpCredentials | null; allowedNetworks: string[] }, deps: DiagnoseDeps): Promise<Diagnosis> {
  const allowed = isAllowedAddress(input.address, input.allowedNetworks);
  const base: Omit<Diagnosis, "advice"> = {
    allowed,
    ping: { tried: false, ok: false, rttMs: null },
    snmp: { tried: false, ok: false, failure: null, error: null, ms: null },
    identity: null, system: null, found: null,
  };
  if (!allowed) return { ...base, advice: adviceFor(base, input.credentials?.version ?? null) };

  const started = performance.now();
  const [ping, reading] = await Promise.all([
    input.pingEnabled ? deps.ping(input.address) : Promise.resolve(null),
    input.credentials
      ? deps.readDevice({ address: input.address, port: input.port, credentials: input.credentials, timeoutMs: 2500, retries: 1 })
        .then((r) => ({ ok: true as const, r }))
        .catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }))
      : Promise.resolve(null),
  ]);
  const ms = Math.round(performance.now() - started);
  const result: Omit<Diagnosis, "advice"> = {
    ...base,
    ping: ping ? { tried: true, ok: ping.ok, rttMs: ping.rttMs === null ? null : Math.round(ping.rttMs * 10) / 10 } : base.ping,
    snmp: reading === null ? base.snmp : reading.ok
      ? { tried: true, ok: true, failure: null, error: null, ms }
      : { tried: true, ok: false, failure: classifySnmpError(reading.error), error: reading.error, ms: null },
  };
  if (reading?.ok) {
    const r = reading.r;
    const media = r.interfaces.map((i) => classifyMedia({ ifType: i.ifType, name: i.name, mauTypeOid: i.mauTypeOid }).media);
    result.identity = identify({ sysObjectId: r.sysObjectId, sysDescr: r.sysDescr });
    result.system = { sysName: r.sysName, sysDescr: r.sysDescr, uptimeSeconds: r.uptimeSeconds };
    result.found = {
      interfaces: r.interfaces.length,
      up: r.interfaces.filter((i) => i.operStatus === 1).length,
      optical: media.filter((m) => m === "OPTICAL").length,
      electrical: media.filter((m) => m === "ELECTRICAL").length,
      virtual: media.filter((m) => m === "VIRTUAL").length,
      cpu: r.cpuPct !== null, memory: r.memoryPct !== null, disk: r.diskPct !== null,
      sensors: r.sensors?.length ?? 0, optics: r.optics.length,
    };
  }
  return { ...result, advice: adviceFor(result, input.credentials?.version ?? null) };
}
