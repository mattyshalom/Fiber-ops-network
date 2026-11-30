import { z } from "zod";
import { requestOperation, DeviceOperationError, type Actor } from "@/lib/device-operations";
import { profileFor } from "@/lib/nms/onts";
import { prisma } from "@/lib/prisma";
import { encryptSecret, decryptSecret } from "@/lib/webhooks/crypto";
import { DESTRUCTIVE, KIND_LABEL, OPERATION_KINDS, ponPath, readProvisioningSettings, render, suggestName, valuesSchema, type OperationKind } from "@/lib/provisioning/templates";

/**
 * ONU provisioning on VSOL OLTs (docs/p13-operations-platform-plan.md T5). Builds the operation
 * on the server from validated values — never from commands sent by a browser — and hands it to
 * the device-operation path (lib/device-operations.ts): request, approval, then the runner.
 *
 * PREVIEW STAGE (IFB's decision, 2026-11-30): nothing is sent to an OLT. Operations can be
 * previewed, requested and approved; they wait until sending is switched on after the test on a
 * spare PON port (FIBEROPS_DEVICE_SEND=true and the runner started; see lib/provisioning/runner.ts).
 */

export const sendingEnabled = () => process.env.FIBEROPS_DEVICE_SEND === "true";

export const operationInputSchema = z.object({
  deviceId: z.string().uuid(),
  kind: z.enum(OPERATION_KINDS),
  /** The ONT record (NmsOnt) for everything but registering. */
  ontId: z.string().uuid().optional(),
  /** Registering: a waiting ONU from discovery (T2), or a PON port's ifIndex and a serial. */
  discoveryId: z.string().uuid().optional(),
  ponIfIndex: z.number().optional(),
  serial: z.string().max(32).optional(),
  onu: z.number().int().optional(),
  profile: z.string().max(32).optional(),
  name: z.string().max(64).optional(),
  vlan: z.number().int().nullable().optional(),
  customerId: z.string().uuid().nullable().optional(),
}).strict();
export type OperationInput = z.infer<typeof operationInputSchema>;

export type Built = {
  kind: OperationKind; summary: string; commands: string[]; destructive: boolean;
  target: Record<string, unknown>;
  impact: { customer: { id: string; accountRef: string; name: string } | null; place: string };
  warnings: string[];
};

const fail = (message: string, status = 400): never => { throw new DeviceOperationError(message, status); };

async function vsolOlt(organizationId: string, deviceId: string) {
  const d = await prisma.nmsDevice.findFirst({ where: { id: deviceId, organizationId }, select: { id: true, name: true, kind: true, vendor: true, sysObjectId: true, writeEnabled: true, cliCredentials: true } });
  if (!d) return fail("Device not found.", 404);
  if (d.kind !== "OLT") return fail(`${d.name} is not an OLT.`);
  if (profileFor(d)?.vendor !== "VSOL") return fail("ONU provisioning is built for VSOL OLTs first; Huawei and ZTE follow later (T12).", 409);
  return d;
}

async function ponOf(deviceId: string, ponIfIndex: number) {
  const port = await prisma.nmsInterface.findFirst({ where: { deviceId, ifIndex: ponIfIndex }, select: { name: true } });
  const pon = port ? ponPath(port.name) : null;
  if (!port || !pon) return fail("FiberOps does not know this PON port's number on the OLT (its interface name has no 0/N).");
  return { pon, name: port.name };
}

/** Builds the exact commands for an operation, with what it affects. Reads the database only. */
export async function buildOperation(organizationId: string, input: OperationInput): Promise<Built> {
  const d = await vsolOlt(organizationId, input.deviceId);
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const settings = readProvisioningSettings(org.settings);
  const warnings: string[] = [];
  const kind = input.kind;

  if (kind === "ONU_AUTHORIZE") {
    let serial = input.serial; let ponIfIndex = input.ponIfIndex; let customerId = input.customerId ?? null;
    if (input.discoveryId) {
      const found = await prisma.ontDiscovery.findFirst({ where: { id: input.discoveryId, organizationId, deviceId: d.id } });
      if (!found) return fail("This waiting ONU is not on this OLT.", 404);
      if (found.stage !== "UNREGISTERED") return fail("This ONU is no longer waiting to be registered.", 409);
      serial = found.serial; ponIfIndex = found.ponIfIndex ?? undefined;
      if (input.customerId === undefined) customerId = found.intendedCustomerId;
    }
    if (ponIfIndex === undefined || !serial) return fail("Choose the PON port and enter the ONU's serial.");
    const sn = valuesSchema.serial.safeParse(serial);
    if (!sn.success) return fail(sn.error.issues[0]?.message ?? "Invalid serial.");
    const { pon, name: portName } = await ponOf(d.id, ponIfIndex);
    const dup = await prisma.nmsOnt.findFirst({ where: { organizationId, serial: { equals: sn.data, mode: "insensitive" }, status: { not: "REMOVED" } }, select: { ontId: true, ponIfIndex: true, device: { select: { name: true } } } });
    if (dup) return fail(`${sn.data} is already registered on ${dup.device.name} (PON ${dup.ponIfIndex}, ONU ${dup.ontId}).`, 409);
    const used = new Set((await prisma.nmsOnt.findMany({ where: { deviceId: d.id, ponIfIndex, status: { not: "REMOVED" } }, select: { ontId: true } })).map((o) => o.ontId));
    let onu = input.onu;
    if (onu === undefined) { onu = 1; while (used.has(onu) && onu <= 128) onu++; if (onu > 128) return fail(`${portName} has no free ONU number (128 in use).`, 409); }
    else if (used.has(onu)) return fail(`ONU ${onu} is already used on ${portName}.`, 409);
    if (!input.profile) return fail("Choose the ONU profile.");
    if (settings.profiles.length && !settings.profiles.includes(input.profile)) return fail("Choose one of your organization's ONU profiles.");
    const customer = customerId ? await prisma.customer.findFirst({ where: { id: customerId, organizationId }, select: { id: true, accountRef: true, name: true } }) : null;
    if (customerId && !customer) return fail("Customer not found.", 404);
    const name = input.name?.trim() || suggestName([customer?.accountRef ?? sn.data]);
    const vlan = input.vlan === undefined ? settings.defaultVlan : input.vlan;
    if (vlan === null) warnings.push("No VLAN: the ONU is registered without an internet service port.");
    if (!customer) warnings.push("No customer chosen: link it on the ONU list afterwards.");
    const r = render(kind, { pon, onu, serial: sn.data, profile: input.profile, name, ...(vlan !== null ? { vlan } : {}) }, settings.templates);
    if ("error" in r) return fail(r.error);
    return {
      kind, commands: r.commands, destructive: false, warnings,
      summary: `${KIND_LABEL[kind]} ${sn.data} on ${d.name} ${portName} as ONU ${onu}${customer ? ` for ${customer.accountRef}` : ""}`,
      target: { pon, ponIfIndex, onu, serial: sn.data, profile: input.profile, name, vlan, customerId: customer?.id ?? null, discoveryId: input.discoveryId ?? null },
      impact: { customer, place: `${d.name} ${portName} ONU ${onu}` },
    };
  }

  if (!input.ontId) return fail("Choose the ONU.");
  const ont = await prisma.nmsOnt.findFirst({ where: { id: input.ontId, deviceId: d.id, status: { not: "REMOVED" } }, select: { id: true, ponIfIndex: true, ontId: true, serial: true, description: true, status: true, customer: { select: { id: true, accountRef: true, name: true } } } });
  if (!ont) return fail("This ONU is not on this OLT.", 404);
  const { pon, name: portName } = await ponOf(d.id, ont.ponIfIndex);
  const name = kind === "ONU_RENAME" ? (input.name?.trim() ?? "") : undefined;
  const r = render(kind, { pon, onu: ont.ontId, ...(name !== undefined ? { name } : {}) }, settings.templates);
  if ("error" in r) return fail(r.error);
  const who = ont.customer ? `${ont.customer.accountRef} ${ont.customer.name}` : "the customer on it";
  if (kind === "ONU_REMOVE") warnings.push(`${who} loses service; the ONU must be registered again to come back.`);
  if (kind === "ONU_DISABLE") warnings.push(`${who} loses service until it is enabled again.`);
  if (kind === "ONU_REBOOT") warnings.push(`${who} is offline for 1–3 minutes.`);
  if (kind === "ONU_RENAME" && name === ont.description) warnings.push("The name is unchanged.");
  return {
    kind, commands: r.commands, destructive: DESTRUCTIVE.has(kind), warnings,
    summary: `${KIND_LABEL[kind]} ${ont.serial ?? ""} on ${d.name} ${portName} ONU ${ont.ontId}${name ? ` → ${name}` : ""}${ont.customer ? ` (${ont.customer.accountRef})` : ""}`.replace(/\s+/g, " "),
    target: { pon, ponIfIndex: ont.ponIfIndex, onu: ont.ontId, serial: ont.serial, ontRecordId: ont.id, customerId: ont.customer?.id ?? null, ...(name ? { name, previousName: ont.description } : {}) },
    impact: { customer: ont.customer, place: `${d.name} ${portName} ONU ${ont.ontId}` },
  };
}

/** Request it: built again here, then the usual request (two-step sign-in, changes allowed on the OLT). */
export async function requestProvisioning(actor: Actor, input: OperationInput) {
  const built = await buildOperation(actor.organizationId, input);
  // One open request per ONU at a time, so two people do not queue conflicting changes.
  const same = [
    ...(built.target.ontRecordId ? [{ target: { path: ["ontRecordId"], equals: built.target.ontRecordId as string } }] : []),
    ...(built.target.serial ? [{ target: { path: ["serial"], equals: built.target.serial as string } }] : []),
  ];
  const open = same.length ? await prisma.deviceOperation.findFirst({ where: { deviceId: input.deviceId, status: { in: ["AWAITING_APPROVAL", "APPROVED", "RUNNING"] }, OR: same } }) : null;
  if (open) fail(`There is already an open request for this ONU: "${open.summary}".`, 409);
  const op = await requestOperation(actor, { deviceId: input.deviceId, kind: built.kind, target: built.target, summary: built.summary, commands: built.commands, destructive: built.destructive });
  return { op, built };
}

/* ---------- Command-line login per OLT ---------- */

export const cliLoginSchema = z.object({
  /** TELNET / SSH command line; REST = the RouterOS v7 REST API (configuration backup, T7). */
  protocol: z.enum(["TELNET", "SSH", "REST"]),
  port: z.number().int().min(1).max(65535).optional(),
  username: z.string().trim().min(1, "Enter the user name.").max(64),
  password: z.string().min(1, "Enter the password.").max(128),
  enablePassword: z.string().max(128).optional().nullable(),
  /** REST over HTTPS: accept the router's own (self-signed) certificate, the usual MikroTik setup. */
  insecureTls: z.boolean().optional(),
}).strict();
export type CliLoginInput = z.infer<typeof cliLoginSchema>;
type StoredLogin = { username: string; password: string; enablePassword?: string | null; insecureTls?: boolean };
const DEFAULT_PORT = { TELNET: 23, SSH: 22, REST: 443 } as const;
const PROTOCOL_NAME = { TELNET: "Telnet", SSH: "SSH", REST: "REST API" } as const;

export async function setCliLogin(organizationId: string, deviceId: string, login: CliLoginInput | null) {
  const d = await prisma.nmsDevice.findFirst({ where: { id: deviceId, organizationId }, select: { id: true, name: true } });
  if (!d) return fail("Device not found.", 404);
  const stored: StoredLogin | null = login ? { username: login.username, password: login.password, enablePassword: login.enablePassword || null, ...(login.protocol === "REST" ? { insecureTls: login.insecureTls ?? true } : {}) } : null;
  await prisma.nmsDevice.update({ where: { id: d.id }, data: login ? {
    cliProtocol: login.protocol, cliPort: login.port ?? DEFAULT_PORT[login.protocol], cliCredentials: encryptSecret(JSON.stringify(stored)),
    cliCredentialHint: `${PROTOCOL_NAME[login.protocol]} user ${login.username}${login.enablePassword ? " + enable password" : ""}`,
  } : { cliProtocol: null, cliPort: null, cliCredentials: null, cliCredentialHint: null } });
  return d;
}

export function readCliLogin(stored: string): StoredLogin {
  return JSON.parse(decryptSecret(stored)) as StoredLogin;
}
