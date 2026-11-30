import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { DeviceOperationError, setDeviceWrites } from "@/lib/device-operations";
import { requireNms } from "@/lib/nms/api";
import { profileFor } from "@/lib/nms/onts";
import { prisma } from "@/lib/prisma";
import { cliLoginSchema, sendingEnabled, setCliLogin } from "@/lib/provisioning/service";
import { KIND_LABEL, provisioningSettingsSchema, readProvisioningSettings, TEMPLATE_KEYS, VSOL_TEMPLATES } from "@/lib/provisioning/templates";

/**
 * ONU provisioning settings (docs/p13-operations-platform-plan.md T5).
 *   GET                                                       settings, templates, OLTs
 *   PUT { profiles, defaultVlan, templates }                   administrators with two-step sign-in
 *   POST { action: "writes", deviceId, enabled }               allow / stop changes on an OLT
 *   POST { action: "login", deviceId, login | null }           save / remove the OLT's command-line login
 * The login is stored encrypted and never returned; only a hint is shown.
 */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const [org, olts] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } }),
    prisma.nmsDevice.findMany({ where: { organizationId: session.organizationId, kind: "OLT" }, orderBy: { name: "asc" },
      select: { id: true, name: true, kind: true, vendor: true, model: true, sysObjectId: true, state: true, writeEnabled: true, writeEnabledAt: true, cliProtocol: true, cliPort: true, cliCredentialHint: true } }),
  ]);
  const s = readProvisioningSettings(org.settings);
  return NextResponse.json({
    sending: sendingEnabled(),
    profiles: s.profiles, defaultVlan: s.defaultVlan, templates: s.templates, defaults: VSOL_TEMPLATES, changed: s.changed,
    kinds: TEMPLATE_KEYS.map((k) => ({ key: k, label: KIND_LABEL[k] })),
    olts: olts.map(({ sysObjectId, kind, ...o }) => ({ ...o, supported: profileFor({ kind, vendor: o.vendor, sysObjectId })?.vendor === "VSOL" })),
  });
}

async function twoFactor(userId: string) {
  return !!(await prisma.user.findUnique({ where: { id: userId }, select: { totpEnabledAt: true } }))?.totpEnabledAt;
}

export async function PUT(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  if (!(await twoFactor(session.id))) return NextResponse.json({ error: "Changing provisioning needs two-step sign-in on your account." }, { status: 403 });
  const parsed = provisioningSettingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
    const before = readProvisioningSettings(org.settings);
    // Templates equal to the defaults are not stored, so later default fixes still reach them.
    const templates = Object.fromEntries(Object.entries(parsed.data.templates).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(VSOL_TEMPLATES[k as keyof typeof VSOL_TEMPLATES])));
    const next = { ...parsed.data, templates };
    await tx.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), provisioning: next } as Prisma.InputJsonValue } });
    const changedTemplates = TEMPLATE_KEYS.filter((k) => JSON.stringify(before.templates[k]) !== JSON.stringify({ ...VSOL_TEMPLATES, ...templates }[k]));
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "PROVISIONING_SETTINGS_UPDATED", entityType: "Organization", entityId: session.organizationId,
      details: { label: "ONU provisioning settings", changes: { profiles: { from: before.profiles, to: next.profiles }, defaultVlan: { from: before.defaultVlan, to: next.defaultVlan },
        templates: changedTemplates.map((k) => ({ kind: k, from: before.templates[k], to: { ...VSOL_TEMPLATES, ...templates }[k] })) } } as Prisma.InputJsonValue } });
  });
  return NextResponse.json({ ok: true });
}

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("writes"), deviceId: z.string().uuid(), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal("login"), deviceId: z.string().uuid(), login: cliLoginSchema.nullable() }).strict(),
]);

export async function POST(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const parsed = postSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  const body = parsed.data;
  try {
    if (body.action === "writes") {
      await setDeviceWrites({ id: session.id, organizationId: session.organizationId, role: session.role }, body.deviceId, body.enabled);
      return NextResponse.json({ ok: true });
    }
    if (!(await twoFactor(session.id))) return NextResponse.json({ error: "Saving a device login needs two-step sign-in on your account." }, { status: 403 });
    const d = await setCliLogin(session.organizationId, body.deviceId, body.login);
    await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: body.login ? "DEVICE_CLI_LOGIN_SAVED" : "DEVICE_CLI_LOGIN_REMOVED", entityType: "NmsDevice", entityId: d.id,
      details: { label: `${d.name} command-line login ${body.login ? `saved (${body.login.protocol}, user ${body.login.username})` : "removed"}` } } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof DeviceOperationError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
