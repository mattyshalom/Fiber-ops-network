/**
 * What a device says it is (pure; unit-tested). The vendor comes from the
 * private-enterprise number in sysObjectID (IANA registry), which every SNMP
 * agent reports; the model and version are read from sysDescr only where the
 * format is confirmed by a real device:
 *   MikroTik: "RouterOS CCR2004-16G-2S+ 7.25.1" (CCR2004 walk, 2026-11-17).
 * Everything else keeps sysDescr as reported.
 */

const ENTERPRISES: Record<string, string> = {
  "9": "Cisco", "11": "HP", "171": "D-Link", "259": "Edgecore", "674": "Dell", "1916": "Extreme",
  "2011": "Huawei", "2636": "Juniper", "3902": "ZTE", "4526": "Netgear", "4881": "Ruijie", "8072": "Net-SNMP (Linux)",
  "11863": "TP-Link", "12356": "Fortinet", "14988": "MikroTik", "25506": "H3C", "30065": "Arista", "41112": "Ubiquiti",
};

/** OLT vendors in this network; their ONT tables arrive with N4 (docs/p7-nms.md). */
const OLT_VENDORS = new Set(["Huawei", "ZTE", "VSOL"]);

export type Identity = {
  vendor: string | null;
  model: string | null;
  version: string | null;
  /** How the vendor was recognised. */
  source: "ENTERPRISE" | "DESCRIPTION" | null;
  /** Support FiberOps has for it today, in plain words. */
  support: string;
};

export function enterpriseOf(sysObjectId: string | null | undefined) {
  const match = /^\.?1\.3\.6\.1\.4\.1\.(\d+)(\.|$)/.exec(sysObjectId ?? "");
  return match ? match[1] : null;
}

export function identify(input: { sysObjectId: string | null; sysDescr: string | null }): Identity {
  const enterprise = enterpriseOf(input.sysObjectId);
  const descr = input.sysDescr ?? "";
  let vendor = enterprise ? ENTERPRISES[enterprise] ?? null : null;
  let source: Identity["source"] = vendor ? "ENTERPRISE" : null;
  // VSOL's enterprise number is not confirmed yet; recognise it by name until a walk arrives.
  if (!vendor && /\bV-?SOL\b/i.test(descr)) { vendor = "VSOL"; source = "DESCRIPTION"; }

  let model: string | null = null;
  let version: string | null = null;
  if (vendor === "MikroTik") {
    const m = /^RouterOS\s+(\S+)\s+(\d+(?:\.\d+)+)/.exec(descr.trim());
    if (m) { model = m[1]; version = m[2]; }
  }

  const support = vendor === "MikroTik"
    ? "Full: interfaces, traffic, CPU, memory, storage, temperature and SFP light levels."
    : vendor && OLT_VENDORS.has(vendor)
      ? "Reachability, uplinks and PON ports, traffic, CPU and memory now. ONT status and light levels come with OLT support (N4), once this vendor's walk is in."
      : vendor
        ? "Reachability, interfaces, traffic, and CPU / memory if the device reports them through standard MIBs."
        : "Standard MIBs only (vendor not recognised): reachability, interfaces and traffic.";
  return { vendor, model, version, source, support };
}
