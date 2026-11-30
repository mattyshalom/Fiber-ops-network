import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { DeviceOperationError, setDeviceWrites } from "@/lib/device-operations";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";
import { cliLoginSchema, oltVendor, sendingEnabled, setCliLogin } from "@/lib/provisioning/service";
import { DEFAULT_TEMPLATES, KIND_LABEL, provisioningSettingsSchema, readProvisioningSettings, TEMPLATE_KEYS, VENDOR_LABEL, VENDORS, VERIFIED, VSOL_TEMPLATES } from "@/lib/provisioning/templates";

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
  // Per make (T12): its profiles, templates, defaults, what was changed, and whether it was ever checked on a real OLT.
  const vendors = Object.fromEntries(VENDORS.map((v) => { const x = readProvisioningSettings(org.settings, v); return [v, { label: VENDOR_LABEL[v], verified: VERIFIED[v], profiles: x.profiles, templates: x.templates, defaults: DEFAULT_TEMPLATES[v], changed: x.changed }]; }));
  return NextResponse.json({
    sending: sendingEnabled(),
    profiles: s.profiles, defaultVlan: s.defaultVlan, templates: s.templates, defaults: VSOL_TEMPLATES, changed: s.changed, vendors,
    kinds: TEMPLATE_KEYS.map((k) => ({ key: k, label: KIND_LABEL[k] })),
    olts: olts.map(({ sysObjectId, kind, ...o }) => { const v = oltVendor({ kind, vendor: o.vendor, sysObjectId }); return { ...o, provisioningVendor: v, supported: !!v, verified: v ? VERIFIED[v] : false }; }),
  });
}

async function twoFactor(userId: string) {
  return !!(await prisma.user.findUnique({ where: { id: userId }, select: { totpEnabledAt: true } }))?.totpEnabledAt;
}

const putSchema = z.object({
  /** Which make's profiles and templates (default VSOL, as the T5 screen sent them). */
  vendor: z.enum(VENDORS).default("VSOL"),
  profiles: z.array(z.string()).max(50).default([]),
  defaultVlan: z.number().int().nullable().default(null),
  templates: z.record(z.string(), z.array(z.string()).max(30)).default({}),
});

export async function PUT(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  if (!(await twoFactor(session.id))) return NextResponse.json({ error: "Changing provisioning needs two-step sign-in on your account." }, { status: 403 });
  const body = putSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: body.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  const { vendor } = body.data;
  const defaults = DEFAULT_TEMPLATES[vendor];
  // Templates equal to the defaults are not stored, so later default fixes still reach them.
  const templates = Object.fromEntries(Object.entries(body.data.templates).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(defaults[k as keyof typeof defaults])));
  try {
    await prisma.$transaction(async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
      const before = readProvisioningSettings(org.settings, vendor);
      const stored = before.stored;
      const merged = vendor === "VSOL"
        ? { ...stored, profiles: body.data.profiles, defaultVlan: body.data.defaultVlan, templates }
        : { ...stored, defaultVlan: body.data.defaultVlan, vendors: { ...stored.vendors, [vendor]: { profiles: body.data.profiles, templates } } };
      const parsed = provisioningSettingsSchema.safeParse(merged);
      if (!parsed.success) throw new Invalid(parsed.error.issues[0]?.message ?? "Invalid settings.");
      await tx.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), provisioning: parsed.data } as Prisma.InputJsonValue } });
      const after = { ...defaults, ...templates } as Record<string, string[]>;
      const changedTemplates = TEMPLATE_KEYS.filter((k) => JSON.stringify(before.templates[k]) !== JSON.stringify(after[k]));
      await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "PROVISIONING_SETTINGS_UPDATED", entityType: "Organization", entityId: session.organizationId,
        details: { label: `ONU provisioning settings (${VENDOR_LABEL[vendor]})`, changes: { profiles: { from: before.profiles, to: body.data.profiles }, defaultVlan: { from: before.defaultVlan, to: body.data.defaultVlan },
          templates: changedTemplates.map((k) => ({ kind: k, from: before.templates[k], to: after[k] })) } } as Prisma.InputJsonValue } });
    });
  } catch (error) {
    if (error instanceof Invalid) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
  return NextResponse.json({ ok: true });
}

class Invalid extends Error {}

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
