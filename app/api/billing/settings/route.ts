import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { requireBilling } from "@/lib/billing/api";
import { billingSettingsSchema, readBillingSettings } from "@/lib/billing/cycle";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/** GET /api/billing/settings — the billing cycle's settings (mode, grace, suspension hours, circuit breaker). */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  return NextResponse.json({ ...readBillingSettings(org.settings), timeZone: rollupTimeZone() });
}

const putSchema = billingSettingsSchema.partial().extend({
  /** Switching to LIVE must be confirmed by typing LIVE: it starts charging wallets and suspending. */
  confirm: z.string().optional(),
}).strict();

/** PUT /api/billing/settings — administrators. */
export async function PUT(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const raw = await request.json().catch(() => null) as Record<string, unknown> | null;
  const parsed = putSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  // Only the fields that were sent: a partial schema with defaults would otherwise fill the rest
  // with defaults (e.g. saving the hours would switch a live organization back to dry run).
  const { confirm, ...all } = parsed.data;
  const changes = Object.fromEntries(Object.entries(all).filter(([k]) => raw && Object.prototype.hasOwnProperty.call(raw, k))) as Partial<typeof all>;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  const current = readBillingSettings(org.settings);
  if (changes.mode === "LIVE" && current.mode !== "LIVE" && confirm !== "LIVE") {
    return NextResponse.json({ error: "Type LIVE to confirm: the billing cycle will start charging wallets and suspending unpaid services." }, { status: 400 });
  }
  const next = billingSettingsSchema.parse({ ...current, ...changes });
  if (next.suspendFrom >= next.suspendTo) return NextResponse.json({ error: "Suspension hours must start before they end." }, { status: 400 });
  await prisma.$transaction([
    prisma.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), billing: next } as Prisma.InputJsonValue } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: next.mode !== current.mode ? "BILLING_MODE_CHANGED" : "BILLING_SETTINGS_SAVED", entityType: "Organization", entityId: session.organizationId,
      details: { label: next.mode !== current.mode ? `Billing switched to ${next.mode === "LIVE" ? "live" : "dry run"}` : "Billing settings changed", from: current, to: next } } }),
  ]);
  return NextResponse.json({ ...next, timeZone: rollupTimeZone() });
}
