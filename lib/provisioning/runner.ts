import type { DeviceOperation } from "@prisma/client";
import { claimNextOperation, finishOperation } from "@/lib/device-operations";
import { decryptCredentials } from "@/lib/nms/credentials";
import { profileFor, readConfig, readStatus } from "@/lib/nms/onts";
import { openSession } from "@/lib/nms/snmp";
import type { Session } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";
import { readCliLogin, sendingEnabled } from "@/lib/provisioning/service";
import { CLI_ERROR } from "@/lib/provisioning/templates";
import { openCli, type Cli, type CliLogin } from "@/lib/provisioning/telnet";

/**
 * Runs approved ONU operations on the OLT (T5): log in over Telnet, send the previewed commands
 * one at a time (stopping at the first the OLT refuses), log out, then read the OLT back over
 * SNMP. DONE only when the read-back confirms the change; nothing is ever retried.
 *
 * SWITCHED OFF in the preview stage: does nothing unless FIBEROPS_DEVICE_SEND=true, and no worker
 * calls it yet. Turning it on is a decision for the spare-PON-port test, not a setting.
 */

type Target = { pon: string; ponIfIndex: number; onu: number; serial?: string | null; name?: string; customerId?: string | null; discoveryId?: string | null; ontRecordId?: string };
export type Dependencies = {
  cli?: (login: CliLogin) => Promise<Pick<Cli, "run" | "close">>;
  snmp?: () => Session;
  /** Pauses between read-backs (tests pass 0). */
  waitMs?: number;
};

export async function runNextOperation(deps: Dependencies = {}, now = new Date()) {
  if (!sendingEnabled()) return null;
  const op = await claimNextOperation(now);
  if (!op) return null;
  return { id: op.id, status: await runOperation(op, deps) };
}

export async function runOperation(op: DeviceOperation, deps: Dependencies = {}) {
  const d = await prisma.nmsDevice.findUniqueOrThrow({ where: { id: op.deviceId }, select: { id: true, organizationId: true, name: true, kind: true, vendor: true, sysObjectId: true, managementIp: true, snmpPort: true, snmpCredentials: true, cliProtocol: true, cliPort: true, cliCredentials: true } });
  if (!d.cliCredentials || d.cliProtocol !== "TELNET") return finishOperation(op.id, { output: "", ran: false, verified: false, verifyNote: "No Telnet login is saved for this OLT; nothing was sent." });
  if (!d.snmpCredentials) return finishOperation(op.id, { output: "", ran: false, verified: false, verifyNote: "The OLT has no SNMP, so the change could not be checked; nothing was sent." });
  const login = readCliLogin(d.cliCredentials);
  const commands = op.preview.split("\n").filter(Boolean);
  const out: string[] = [];
  let refused = false; let sent = 0;
  let cli: Pick<Cli, "run" | "close"> | null = null;
  try {
    cli = await (deps.cli ?? openCli)({ host: d.managementIp, port: d.cliPort ?? 23, username: login.username, password: login.password, enablePassword: login.enablePassword });
    for (const command of commands) {
      const answer = await cli.run(command);
      sent++;
      out.push(`> ${command}${answer ? `\n${answer}` : ""}`);
      if (CLI_ERROR.test(answer)) { refused = true; break; }
    }
  } catch (error) {
    out.push(`! ${error instanceof Error ? error.message : String(error)}`);
    if (!sent) return finishOperation(op.id, { output: out.join("\n"), ran: false, verified: false, verifyNote: "Could not log in to the OLT; nothing was sent." });
    refused = true;
  } finally { cli?.close(); }
  if (refused) return finishOperation(op.id, { output: out.join("\n"), ran: true, verified: false, verifyNote: `The OLT refused or stopped answering after ${sent} of ${commands.length} commands. Check the OLT before asking again; nothing was retried.` });

  const profile = profileFor(d);
  // ZTE: FiberOps cannot read its ONU list yet, so the change cannot be confirmed (it stays FAILED for a person to check).
  const check = profile ? await readBack(op, d as typeof d & { snmpCredentials: string }, profile, deps) : { ok: false, note: "The commands were accepted, but FiberOps cannot read this OLT's ONU list to confirm the change. Check it on the OLT." };
  const status = await finishOperation(op.id, { output: out.join("\n"), ran: true, verified: check.ok, verifyNote: check.note });
  if (status === "DONE") await afterDone(op);
  return status;
}

/** Read the OLT again (status and serials / names) and check the change is there. */
async function readBack(op: DeviceOperation, d: { id: string; organizationId: string; name: string; managementIp: string; snmpPort: number; snmpCredentials: string }, profile: NonNullable<ReturnType<typeof profileFor>>, deps: Dependencies) {
  const t = op.target as unknown as Target;
  const wait = deps.waitMs ?? 20_000;
  const tries = op.kind === "ONU_REBOOT" || op.kind === "ONU_ENABLE" ? 9 : op.kind === "ONU_AUTHORIZE" ? 3 : 1;
  const started = op.startedAt ?? new Date();
  let note = "";
  for (let i = 0; i < tries; i++) {
    if (i || op.kind === "ONU_REBOOT") await new Promise((r) => setTimeout(r, wait));
    const s = deps.snmp ? deps.snmp() : openSession({ address: d.managementIp, port: d.snmpPort, credentials: decryptCredentials(d.snmpCredentials), timeoutMs: 10_000, retries: 1 });
    try { await readStatus(d, s, profile); await readConfig(d, s, profile); } finally { s.close(); }
    const ont = await prisma.nmsOnt.findFirst({ where: { deviceId: d.id, ponIfIndex: t.ponIfIndex, ontId: t.onu } });
    switch (op.kind) {
      case "ONU_AUTHORIZE":
        if (ont && ont.status !== "REMOVED" && ont.serial?.toUpperCase() === t.serial?.toUpperCase()) return { ok: true, note: `The OLT lists ${t.serial} as ONU ${t.onu}.` };
        note = `The OLT does not list ${t.serial} as ONU ${t.onu}.`; break;
      case "ONU_RENAME":
        if (ont?.description === t.name) return { ok: true, note: `The OLT shows the name ${t.name}.` };
        note = `The OLT shows "${ont?.description ?? ""}", not ${t.name}.`; break;
      case "ONU_REMOVE":
        if (!ont || ont.status === "REMOVED") return { ok: true, note: "The OLT no longer lists the ONU." };
        note = "The OLT still lists the ONU."; break;
      case "ONU_DISABLE":
        if (ont?.status === "OFFLINE") return { ok: true, note: "The ONU is offline on the OLT." };
        note = `The ONU is ${ont?.status?.toLowerCase() ?? "missing"} on the OLT.`; break;
      case "ONU_ENABLE":
        if (ont?.status === "ONLINE") return { ok: true, note: "The ONU is online again." };
        note = "The ONU has not come online."; break;
      case "ONU_REBOOT":
        if (ont?.status === "ONLINE" && ont.statusSince > started) return { ok: true, note: "The ONU restarted and is online." };
        note = ont?.status === "ONLINE" ? "The OLT accepted the reboot, but FiberOps did not see the ONU restart." : "The ONU has not come back online."; break;
      default: note = "This kind of change cannot be checked.";
    }
  }
  return { ok: false, note };
}

/** After a confirmed registration: the ONU serves the chosen customer, and the waiting entry is done. */
async function afterDone(op: DeviceOperation) {
  const t = op.target as unknown as Target;
  if (op.kind !== "ONU_AUTHORIZE") return;
  const ont = await prisma.nmsOnt.findFirst({ where: { deviceId: op.deviceId, ponIfIndex: t.ponIfIndex, ontId: t.onu } });
  if (ont && t.customerId) await prisma.nmsOnt.update({ where: { id: ont.id }, data: { customerId: t.customerId, matchedBy: "MANUAL" } });
  if (t.discoveryId) await prisma.ontDiscovery.updateMany({ where: { id: t.discoveryId }, data: { stage: "REGISTERED", ontRecordId: ont?.id ?? null, reviewedAt: new Date(), reviewNote: `Registered by FiberOps (${op.summary})`.slice(0, 300) } });
}
