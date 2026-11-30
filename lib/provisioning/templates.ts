import { z } from "zod";

/**
 * ONU provisioning commands (docs/p13-operations-platform-plan.md T5, T12). Commands are built
 * only from templates and validated values: a serial, a PON port, an ONU number, a profile name from
 * the organization's list, a name, a VLAN. No free-text commands.
 *
 * One set of templates per make: VSOL (T5), Huawei MA5600T / MA5800 and ZTE C300 / C320 (T12). The
 * defaults follow each vendor's documented CLI but are NOT CHECKED on a real OLT: every make is
 * shown as unverified, and an administrator can correct each template before a test on a spare
 * port. Placeholders: {pon} (the port as the OLT writes it: 0/1 or 0/1/0), {frame} {slot} {port}
 * (its parts), {onu}, {serial} (VSOL12AB34CD), {serialhex} (56534F4C12AB34CD), {profile}, {name},
 * {vlan}; the line {service} in "register" expands to the service lines when a VLAN is given.
 */

export const OPERATION_KINDS = ["ONU_AUTHORIZE", "ONU_RENAME", "ONU_REBOOT", "ONU_DISABLE", "ONU_ENABLE", "ONU_REMOVE"] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];
export const TEMPLATE_KEYS = [...OPERATION_KINDS, "ONU_SERVICE"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];
export const VENDORS = ["VSOL", "HUAWEI", "ZTE"] as const;
export type Vendor = (typeof VENDORS)[number];
export const VENDOR_LABEL: Record<Vendor, string> = { VSOL: "VSOL", HUAWEI: "Huawei (MA5600T / MA5800)", ZTE: "ZTE (C300 / C320)" };
/** Checked on a real OLT of this make (a person ran every operation on a spare port). None yet. */
export const VERIFIED: Record<Vendor, boolean> = { VSOL: false, HUAWEI: false, ZTE: false };

/** Disconnect a customer: wait for a second person's approval. */
export const DESTRUCTIVE: ReadonlySet<OperationKind> = new Set(["ONU_DISABLE", "ONU_REMOVE"]);

export const KIND_LABEL: Record<TemplateKey, string> = {
  ONU_AUTHORIZE: "Register ONU", ONU_RENAME: "Rename ONU", ONU_REBOOT: "Reboot ONU", ONU_DISABLE: "Disable ONU",
  ONU_ENABLE: "Enable ONU", ONU_REMOVE: "Remove ONU", ONU_SERVICE: "Internet service (VLAN), part of registering",
};

const vsolPon = ["configure terminal", "interface gpon {pon}"];
const leave = ["exit", "exit"];
const huaweiPon = ["config", "interface gpon {frame}/{slot}"];
const huaweiLeave = ["quit", "quit"];
const zteOnu = ["configure terminal", "interface gpon-onu_{frame}/{slot}/{port}:{onu}"];

export const DEFAULT_TEMPLATES: Record<Vendor, Record<TemplateKey, string[]>> = {
  VSOL: {
    ONU_AUTHORIZE: [...vsolPon, "onu add {onu} profile {profile} sn {serial}", "onu {onu} desc {name}", "{service}", ...leave, "write"],
    ONU_SERVICE: ["onu {onu} service-port 1 gemport 1 uservlan {vlan} vlan {vlan}", "onu {onu} portvlan veip 1 mode tag vlan {vlan}"],
    ONU_RENAME: [...vsolPon, "onu {onu} desc {name}", ...leave, "write"],
    ONU_REBOOT: [...vsolPon, "onu {onu} reboot", ...leave],
    ONU_DISABLE: [...vsolPon, "onu {onu} deactivate", ...leave, "write"],
    ONU_ENABLE: [...vsolPon, "onu {onu} activate", ...leave, "write"],
    ONU_REMOVE: [...vsolPon, "no onu {onu}", ...leave, "write"],
  },
  // Huawei: the profile is used as both the line and the service profile name (name them alike).
  HUAWEI: {
    ONU_AUTHORIZE: [...huaweiPon, "ont add {port} {onu} sn-auth {serialhex} omci ont-lineprofile-name {profile} ont-srvprofile-name {profile} desc {name}", "quit", "{service}", "quit", "save"],
    ONU_SERVICE: ["service-port vlan {vlan} gpon {frame}/{slot}/{port} ont {onu} gemport 1 multi-service user-vlan {vlan} tag-transform translate"],
    ONU_RENAME: [...huaweiPon, "ont modify {port} {onu} desc {name}", ...huaweiLeave, "save"],
    ONU_REBOOT: [...huaweiPon, "ont reset {port} {onu}", ...huaweiLeave],
    ONU_DISABLE: [...huaweiPon, "ont deactivate {port} {onu}", ...huaweiLeave, "save"],
    ONU_ENABLE: [...huaweiPon, "ont activate {port} {onu}", ...huaweiLeave, "save"],
    ONU_REMOVE: ["config", "undo service-port port {frame}/{slot}/{port} ont {onu}", "interface gpon {frame}/{slot}", "ont delete {port} {onu}", ...huaweiLeave, "save"],
  },
  // ZTE ZXAN: the profile is the ONU type as defined on the OLT (show onu-type).
  ZTE: {
    ONU_AUTHORIZE: ["configure terminal", "interface gpon-olt_{frame}/{slot}/{port}", "onu {onu} type {profile} sn {serial}", "exit", "interface gpon-onu_{frame}/{slot}/{port}:{onu}", "name {name}", "{service}", ...leave, "write"],
    ONU_SERVICE: ["tcont 1 profile default", "gemport 1 tcont 1", "service-port 1 vport 1 user-vlan {vlan} vlan {vlan}"],
    ONU_RENAME: [...zteOnu, "name {name}", ...leave, "write"],
    ONU_REBOOT: ["configure terminal", "pon-onu-mng gpon-onu_{frame}/{slot}/{port}:{onu}", "reboot", ...leave],
    ONU_DISABLE: [...zteOnu, "shutdown", ...leave, "write"],
    ONU_ENABLE: [...zteOnu, "no shutdown", ...leave, "write"],
    ONU_REMOVE: ["configure terminal", "interface gpon-olt_{frame}/{slot}/{port}", "no onu {onu}", ...leave, "write"],
  },
};
export const VSOL_TEMPLATES = DEFAULT_TEMPLATES.VSOL;

type Placeholder = "pon" | "frame" | "slot" | "port" | "onu" | "serial" | "serialhex" | "profile" | "name" | "vlan";
const PORT: readonly Placeholder[] = ["pon", "frame", "slot", "port"];
/** Which values each operation has; a template may only use these. */
const USES: Record<TemplateKey, readonly Placeholder[]> = {
  ONU_AUTHORIZE: [...PORT, "onu", "serial", "serialhex", "profile", "name"], ONU_SERVICE: [...PORT, "onu", "vlan"], ONU_RENAME: [...PORT, "onu", "name"],
  ONU_REBOOT: [...PORT, "onu"], ONU_DISABLE: [...PORT, "onu"], ONU_ENABLE: [...PORT, "onu"], ONU_REMOVE: [...PORT, "onu"],
};

/** One template line: printable ASCII, known placeholders only. */
export function templateProblem(key: TemplateKey, lines: string[]): string | null {
  if (!lines.length || lines.length > 30) return `${KIND_LABEL[key]}: 1 to 30 lines.`;
  const services = lines.filter((l) => l.trim() === "{service}").length;
  if (key === "ONU_AUTHORIZE" && services !== 1) return `${KIND_LABEL[key]}: keep the line {service} once (where the VLAN lines go).`;
  if (key !== "ONU_AUTHORIZE" && services) return `${KIND_LABEL[key]}: {service} belongs only in Register ONU.`;
  for (const line of lines) {
    if (!line.trim() || line.length > 200) return `${KIND_LABEL[key]}: empty or over-long line.`;
    if (!/^[\x20-\x7e]+$/.test(line)) return `${KIND_LABEL[key]}: only plain characters (no line breaks or tabs).`;
    for (const m of line.matchAll(/\{([^}]*)\}/g)) {
      if (m[1] === "service" && key === "ONU_AUTHORIZE") continue;
      if (!USES[key].includes(m[1] as Placeholder)) return `${KIND_LABEL[key]}: {${m[1]}} cannot be used here (use ${USES[key].map((p) => `{${p}}`).join(" ")}).`;
    }
    if (/[{}]/.test(line.replace(/\{[a-z]+\}/g, ""))) return `${KIND_LABEL[key]}: unmatched { or }.`;
  }
  return null;
}

const name = z.string().trim().min(1, "Enter a name.").max(32, "Names are at most 32 characters.").regex(/^[A-Za-z0-9_.@-]+$/, "Names use letters, digits, - _ . @ only (no spaces).");
const part = z.string().regex(/^\d{1,3}$/, "Unknown PON port.");
export const valuesSchema = {
  pon: z.string().regex(/^\d{1,3}\/\d{1,3}(\/\d{1,3})?$/, "Unknown PON port."),
  frame: part, slot: part, port: part,
  onu: z.number().int().min(0, "ONU numbers start at 0 or 1.").max(255, "ONU numbers are at most 128."),
  serial: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4}[0-9A-F]{8}$/, "A GPON serial is 4 letters and 8 hex digits, e.g. VSOL12AB34CD."),
  serialhex: z.string().regex(/^[0-9A-F]{16}$/, "Invalid serial."),
  profile: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,32}$/, "Choose an ONU profile."),
  name,
  vlan: z.number().int().min(1, "VLANs are 1 to 4094.").max(4094, "VLANs are 1 to 4094."),
};
export type Values = Partial<Record<Placeholder, string | number>>;

/** ONU numbers each make uses on a PON port: Huawei counts from 0, VSOL and ZTE from 1. */
export const ONU_RANGE: Record<Vendor, [number, number]> = { VSOL: [1, 128], HUAWEI: [0, 127], ZTE: [1, 128] };

/** A name the OLT accepts, from a customer's account number and name: "IFB231-Ada-Obi". */
export function suggestName(parts: Array<string | null | undefined>) {
  return parts.filter(Boolean).join("-").replace(/\s+/g, "-").replace(/[^A-Za-z0-9_.@-]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
}

/**
 * A PON port's address from its interface name: "GPON0/1" (VSOL: slot/port) → pon 0/1;
 * "GPON 0/1/0" (Huawei), "gpon-olt_1/2/3" (ZTE: frame/slot/port) → pon 0/1/0 with its parts.
 */
export function portParts(interfaceName: string): { pon: string; frame: string; slot: string; port: string } | null {
  const m = /(\d{1,3})\s*\/\s*(\d{1,3})(?:\s*\/\s*(\d{1,3}))?\s*$/.exec(interfaceName);
  if (!m) return null;
  const [a, b, c] = [m[1], m[2], m[3]].map((x) => (x === undefined ? undefined : String(Number(x))));
  return c === undefined ? { pon: `${a}/${b}`, frame: "0", slot: a!, port: b! } : { pon: `${a}/${b}/${c}`, frame: a!, slot: b!, port: c };
}
/** "GPON0/1" → "0/1" (kept for the VSOL screens). */
export const ponPath = (interfaceName: string) => portParts(interfaceName)?.pon ?? null;

/** VSOL12AB34CD → 56534F4C12AB34CD (the vendor letters as hex, as Huawei's sn-auth takes it). */
export const serialHex = (serial: string) => Buffer.from(serial.slice(0, 4), "latin1").toString("hex").toUpperCase() + serial.slice(4).toUpperCase();

/** The exact commands, or an error. Values are validated here, whatever the caller checked. */
export function render(kind: OperationKind, values: Values, templates: Record<TemplateKey, string[]> = VSOL_TEMPLATES, vendor: Vendor = "VSOL"): { commands: string[] } | { error: string } {
  const v: Values = { ...values };
  if (typeof v.pon === "string" && (v.frame === undefined || v.slot === undefined || v.port === undefined)) {
    const p = portParts(v.pon);
    if (p) Object.assign(v, { frame: v.frame ?? p.frame, slot: v.slot ?? p.slot, port: v.port ?? p.port });
  }
  if (typeof v.serial === "string" && v.serialhex === undefined) {
    const sn = valuesSchema.serial.safeParse(v.serial);
    if (sn.success) v.serialhex = serialHex(sn.data);
  }
  const clean: Record<string, string> = {};
  for (const p of USES[kind]) {
    const parsed = valuesSchema[p].safeParse(v[p]);
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? `Invalid ${p}.` };
    clean[p] = String(parsed.data);
  }
  const [lo, hi] = ONU_RANGE[vendor];
  if (Number(clean.onu) < lo || Number(clean.onu) > hi) return { error: `ONU numbers on this OLT are ${lo} to ${hi}.` };
  const fill = (line: string, extra: Record<string, string> = {}) => line.replace(/\{(pon|frame|slot|port|onu|serial|serialhex|profile|name|vlan)\}/g, (m, p: string) => extra[p] ?? clean[p] ?? m);
  let service: string[] = [];
  if (kind === "ONU_AUTHORIZE" && v.vlan !== undefined && v.vlan !== null && v.vlan !== "") {
    const vlan = valuesSchema.vlan.safeParse(v.vlan);
    if (!vlan.success) return { error: vlan.error.issues[0]?.message ?? "Invalid VLAN." };
    service = templates.ONU_SERVICE.map((l) => fill(l, { vlan: String(vlan.data) }));
  }
  const commands: string[] = [];
  for (const line of templates[kind]) {
    if (line.trim() === "{service}") { commands.push(...service); continue; }
    commands.push(fill(line));
  }
  if (commands.some((c) => /[{}\r\n]/.test(c))) return { error: "A template has a value this operation does not have." };
  return { commands };
}

const templatesSchema = z.partialRecord(z.enum(TEMPLATE_KEYS), z.array(z.string()).max(30)).default({});
const vendorSettingsSchema = z.object({ profiles: z.array(valuesSchema.profile).max(50).default([]), templates: templatesSchema });

/**
 * Organization settings (settings.provisioning). VSOL's profiles and templates sit at the top
 * (as T5 stored them); Huawei's and ZTE's under vendors. Templates left out use the defaults.
 */
export const provisioningSettingsSchema = z.object({
  profiles: z.array(valuesSchema.profile).max(50).default([]),
  defaultVlan: valuesSchema.vlan.nullable().default(null),
  templates: templatesSchema,
  vendors: z.object({ HUAWEI: vendorSettingsSchema.optional(), ZTE: vendorSettingsSchema.optional() }).default({}),
}).superRefine((s, ctx) => {
  const all = [s.templates, s.vendors.HUAWEI?.templates ?? {}, s.vendors.ZTE?.templates ?? {}];
  for (const set of all) for (const [key, lines] of Object.entries(set) as Array<[TemplateKey, string[]]>) {
    const problem = templateProblem(key, lines);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  }
});
export type ProvisioningSettings = z.infer<typeof provisioningSettingsSchema>;

export function readProvisioningSettings(settings: unknown, vendor: Vendor = "VSOL") {
  const parsed = provisioningSettingsSchema.safeParse((settings as { provisioning?: unknown } | null)?.provisioning ?? {});
  const s = parsed.success ? parsed.data : provisioningSettingsSchema.parse({});
  const own = vendor === "VSOL" ? { profiles: s.profiles, templates: s.templates } : s.vendors[vendor] ?? { profiles: [], templates: {} };
  const defaults = DEFAULT_TEMPLATES[vendor];
  const templates = { ...defaults, ...own.templates } as Record<TemplateKey, string[]>;
  return {
    vendor, profiles: own.profiles, defaultVlan: s.defaultVlan, templates, stored: s,
    changed: TEMPLATE_KEYS.filter((k) => own.templates[k] && JSON.stringify(own.templates[k]) !== JSON.stringify(defaults[k])),
  };
}

/** What the OLT answers when it refuses a command (VSOL, Huawei and ZTE styles). */
export const CLI_ERROR = /(%\s*(unknown|invalid|incomplete|ambiguous|error)|\berror\b[:\s]|invalid input|unrecognized command|command not found|failed|parameter error|unknown command|failure\s*:)/i;
