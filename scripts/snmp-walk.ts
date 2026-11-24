/**
 * Read-only SNMP walk of a device that is already in Network monitoring, from
 * whatever machine runs this (Windows is fine; no Linux or snmpwalk needed).
 * Uses the device's stored, encrypted SNMP settings, so no community string is
 * typed or shown. Output is in `snmpwalk -On` style, saved under walks/ (kept
 * out of Git: it contains network details, and ONT descriptions may name
 * customers). Used to build vendor profiles such as OLTs (docs/p7-nms.md §12).
 *
 *   npm run snmp-walk -- "OLT Ikorodu"                 # standard + vendor trees
 *   npm run snmp-walk -- "Alagbole-Core" 1.3.6.1.4.1.14988.1.1.3   # one subtree
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import snmp from "net-snmp";
import { decryptCredentials } from "@/lib/nms/credentials";
import { openSession } from "@/lib/nms/snmp";
import { walkSubtree } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";

const DEFAULT_TREES: Array<[string, string]> = [
  ["1.3.6.1.2.1.1", "system"],
  ["1.3.6.1.2.1.2.2", "interfaces (ifTable)"],
  ["1.3.6.1.2.1.31.1.1", "interfaces (ifXTable)"],
  ["1.3.6.1.2.1.47.1.1.1", "entity (chassis, cards, fans, power)"],
  ["1.3.6.1.2.1.25", "host resources"],
  ["1.3.6.1.4.1", "vendor (enterprise) tables"],
];
const MAX_ROWS = 300_000;

type Varbind = { oid: string; type: number; value: unknown };

const typeName = (t: number) => {
  const names = snmp.ObjectType as unknown as Record<string, number>;
  const name = Object.keys(names).find((k) => names[k] === t) ?? `TYPE${t}`;
  return name.replace(/^OctetString$/, "STRING").replace(/^Integer$/, "INTEGER").replace(/^OID$/, "OID").toUpperCase();
};

function format(vb: Varbind) {
  const v = vb.value;
  if (Buffer.isBuffer(v)) {
    const printable = v.length > 0 && v.every((b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127));
    if (vb.type === snmp.ObjectType.Counter64) return `.${vb.oid} = Counter64: ${v.reduce((t, b) => t * BigInt(256) + BigInt(b), BigInt(0))}`;
    return printable ? `.${vb.oid} = STRING: "${v.toString("latin1")}"` : `.${vb.oid} = Hex-STRING: ${[...v].map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ")}`;
  }
  if (vb.type === snmp.ObjectType.OID) return `.${vb.oid} = OID: .${String(v)}`;
  return `.${vb.oid} = ${typeName(vb.type)}: ${String(v)}`;
}

async function walkTree(session: ReturnType<typeof openSession>, root: string, out: string[]) {
  const r = await walkSubtree(session, root, (vb) => { out.push(format(vb as Varbind)); }, { maxRows: Math.max(1, MAX_ROWS - out.length) });
  if (!r.complete && r.error) throw new Error(`${r.error} (after ${r.rows} values; kept)`);
  return r.rows;
}

async function main() {
  const [name, ...oids] = process.argv.slice(2);
  if (!name) { console.log('Usage: npm run snmp-walk -- "<device name>" [oid ...]'); process.exit(1); }
  const device = await prisma.nmsDevice.findFirst({ where: { name: { equals: name, mode: "insensitive" } } });
  if (!device) { console.log(`No device named "${name}" in Network monitoring. Add it there first (with SNMP).`); process.exit(1); }
  if (!device.snmpCredentials || !device.snmpVersion) { console.log(`"${device.name}" has no SNMP settings: add them in Network monitoring first.`); process.exit(1); }
  const credentials = decryptCredentials(device.snmpCredentials);
  const session = openSession({ address: device.managementIp, port: device.snmpPort, credentials, timeoutMs: 5000, retries: 2 });
  const trees: Array<[string, string]> = oids.length ? oids.map((o) => [o.replace(/^\./, ""), "requested"]) : DEFAULT_TREES;
  const out: string[] = [`# ${device.name} (${device.kind}${device.vendor ? `, ${device.vendor}` : ""}${device.model ? ` ${device.model}` : ""}) walked ${new Date().toISOString()}`, `# sysDescr: ${device.sysDescr ?? "?"}`];
  for (const [oid, label] of trees) {
    const started = Date.now();
    try {
      const n = await walkTree(session, oid, out);
      console.log(`${label.padEnd(36)} .${oid}  ${n} values  ${((Date.now() - started) / 1000).toFixed(1)} s`);
    } catch (error) {
      console.log(`${label.padEnd(36)} .${oid}  failed: ${error instanceof Error ? error.message : error}`);
      out.push(`# .${oid} failed: ${error instanceof Error ? error.message : error}`);
    }
    if (out.length >= MAX_ROWS) { console.log(`Stopped at ${MAX_ROWS} values.`); break; }
  }
  session.close();
  mkdirSync("walks", { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const file = join("walks", `${device.name.replace(/[^A-Za-z0-9._-]+/g, "_")}-${stamp}.txt`);
  writeFileSync(file, out.join("\n") + "\n");
  console.log(`Saved ${out.length - 2} values to ${file}`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
