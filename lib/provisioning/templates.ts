import { z } from "zod";

/**
 * ONU provisioning commands (docs/p13-operations-platform-plan.md T5). Commands are built only
 * from templates and validated values: a serial, a PON port, an ONU number, a profile name from
 * the organization's list, a name, a VLAN. No free-text commands.
 *
 * The VSOL defaults follow the V1600G-series CLI as documented, but are NOT YET CHECKED on
 * IFB's firmware: an administrator can correct each template (Provisioning settings) before
 * the first test on a spare PON port. Placeholders: {pon} {onu} {serial} {profile} {name} {vlan};
 * the line {service} in "authorize" expands to the service lines when a VLAN is given.
 */

export const OPERATION_KINDS = ["ONU_AUTHORIZE", "ONU_RENAME", "ONU_REBOOT", "ONU_DISABLE", "ONU_ENABLE", "ONU_REMOVE"] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];
export const TEMPLATE_KEYS = [...OPERATION_KINDS, "ONU_SERVICE"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

/** Disconnect a customer: wait for a second person's approval. */
export const DESTRUCTIVE: ReadonlySet<OperationKind> = new Set(["ONU_DISABLE", "ONU_REMOVE"]);

export const KIND_LABEL: Record<TemplateKey, string> = {
  ONU_AUTHORIZE: "Register ONU", ONU_RENAME: "Rename ONU", ONU_REBOOT: "Reboot ONU", ONU_DISABLE: "Disable ONU",
  ONU_ENABLE: "Enable ONU", ONU_REMOVE: "Remove ONU", ONU_SERVICE: "Internet service (VLAN), part of registering",
};

const enterPon = ["configure terminal", "interface gpon {pon}"];
const leave = ["exit", "exit"];
export const VSOL_TEMPLATES: Record<TemplateKey, string[]> = {
  ONU_AUTHORIZE: [...enterPon, "onu add {onu} profile {profile} sn {serial}", "onu {onu} desc {name}", "{service}", ...leave, "write"],
  ONU_SERVICE: ["onu {onu} service-port 1 gemport 1 uservlan {vlan} vlan {vlan}", "onu {onu} portvlan veip 1 mode tag vlan {vlan}"],
  ONU_RENAME: [...enterPon, "onu {onu} desc {name}", ...leave, "write"],
  ONU_REBOOT: [...enterPon, "onu {onu} reboot", ...leave],
  ONU_DISABLE: [...enterPon, "onu {onu} deactivate", ...leave, "write"],
  ONU_ENABLE: [...enterPon, "onu {onu} activate", ...leave, "write"],
  ONU_REMOVE: [...enterPon, "no onu {onu}", ...leave, "write"],
};

type Placeholder = "pon" | "onu" | "serial" | "profile" | "name" | "vlan";
/** Which values each operation has; a template may only use these. */
const USES: Record<TemplateKey, readonly Placeholder[]> = {
  ONU_AUTHORIZE: ["pon", "onu", "serial", "profile", "name"], ONU_SERVICE: ["onu", "vlan"], ONU_RENAME: ["pon", "onu", "name"],
  ONU_REBOOT: ["pon", "onu"], ONU_DISABLE: ["pon", "onu"], ONU_ENABLE: ["pon", "onu"], ONU_REMOVE: ["pon", "onu"],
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
export const valuesSchema = {
  pon: z.string().regex(/^\d{1,2}\/\d{1,2}$/, "Unknown PON port."),
  onu: z.number().int().min(1, "ONU numbers are 1 to 128.").max(128, "ONU numbers are 1 to 128."),
  serial: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4}[0-9A-F]{8}$/, "A GPON serial is 4 letters and 8 hex digits, e.g. VSOL12AB34CD."),
  profile: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,32}$/, "Choose an ONU profile."),
  name,
  vlan: z.number().int().min(1, "VLANs are 1 to 4094.").max(4094, "VLANs are 1 to 4094."),
};
export type Values = Partial<Record<Placeholder, string | number>>;

/** A name the OLT accepts, from a customer's account number and name: "IFB231-Ada-Obi". */
export function suggestName(parts: Array<string | null | undefined>) {
  return parts.filter(Boolean).join("-").replace(/\s+/g, "-").replace(/[^A-Za-z0-9_.@-]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
}

/** "GPON0/1", "gpon 0/2", "PON 0/3" → "0/1" (the CLI's interface gpon <frame/port>). */
export function ponPath(interfaceName: string) {
  const m = /(\d{1,2})\s*\/\s*(\d{1,2})\s*$/.exec(interfaceName);
  return m ? `${Number(m[1])}/${Number(m[2])}` : null;
}

/** The exact commands, or an error. Values are validated here, whatever the caller checked. */
export function render(kind: OperationKind, values: Values, templates: Record<TemplateKey, string[]> = VSOL_TEMPLATES): { commands: string[] } | { error: string } {
  const clean: Record<string, string> = {};
  for (const p of USES[kind]) {
    const parsed = valuesSchema[p].safeParse(values[p]);
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? `Invalid ${p}.` };
    clean[p] = String(parsed.data);
  }
  let service: string[] = [];
  if (kind === "ONU_AUTHORIZE" && values.vlan !== undefined && values.vlan !== null && values.vlan !== "") {
    const vlan = valuesSchema.vlan.safeParse(values.vlan);
    if (!vlan.success) return { error: vlan.error.issues[0]?.message ?? "Invalid VLAN." };
    service = templates.ONU_SERVICE.map((l) => l.replace(/\{onu\}/g, clean.onu).replace(/\{vlan\}/g, String(vlan.data)));
  }
  const commands: string[] = [];
  for (const line of templates[kind]) {
    if (line.trim() === "{service}") { commands.push(...service); continue; }
    commands.push(line.replace(/\{(pon|onu|serial|profile|name)\}/g, (_m, p: string) => clean[p]));
  }
  if (commands.some((c) => /[{}\r\n]/.test(c))) return { error: "A template has a value this operation does not have." };
  return { commands };
}

/** Organization settings (settings.provisioning). Templates left out use the defaults. */
export const provisioningSettingsSchema = z.object({
  profiles: z.array(valuesSchema.profile).max(50).default([]),
  defaultVlan: valuesSchema.vlan.nullable().default(null),
  templates: z.partialRecord(z.enum(TEMPLATE_KEYS), z.array(z.string()).max(30)).default({}),
}).superRefine((s, ctx) => {
  for (const [key, lines] of Object.entries(s.templates) as Array<[TemplateKey, string[]]>) {
    const problem = templateProblem(key, lines);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  }
});
export type ProvisioningSettings = z.infer<typeof provisioningSettingsSchema>;

export function readProvisioningSettings(settings: unknown) {
  const parsed = provisioningSettingsSchema.safeParse((settings as { provisioning?: unknown } | null)?.provisioning ?? {});
  const s = parsed.success ? parsed.data : provisioningSettingsSchema.parse({});
  const templates = { ...VSOL_TEMPLATES, ...s.templates } as Record<TemplateKey, string[]>;
  return { ...s, templates, changed: TEMPLATE_KEYS.filter((k) => s.templates[k] && JSON.stringify(s.templates[k]) !== JSON.stringify(VSOL_TEMPLATES[k])) };
}

/** What the OLT answers when it refuses a command (VSOL, Huawei and ZTE styles). */
export const CLI_ERROR = /(%\s*(unknown|invalid|incomplete|ambiguous|error)|\berror\b[:\s]|invalid input|unrecognized command|command not found|failed)/i;
