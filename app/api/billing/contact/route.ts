import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { requireBilling } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

/**
 * The support phone and e-mail customers see on their page and on the
 * "service paused" page (organization settings `supportPhone`, `supportEmail`).
 */
type Contact = { supportPhone: string | null; supportEmail: string | null };

const read = (settings: unknown): Contact => {
  const s = (settings as { supportPhone?: unknown; supportEmail?: unknown } | null) ?? {};
  return {
    supportPhone: typeof s.supportPhone === "string" && s.supportPhone ? s.supportPhone : null,
    supportEmail: typeof s.supportEmail === "string" && s.supportEmail ? s.supportEmail : null,
  };
};

/** GET /api/billing/contact */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  return NextResponse.json(read(org.settings));
}

const schema = z.object({
  supportPhone: z.string().trim().max(40).regex(/^[+0-9 ()-]*$/, "The phone number may only contain digits, spaces, +, - and brackets.").transform((v) => v || null).nullable(),
  supportEmail: z.union([z.literal(""), z.string().trim().email("Enter a valid e-mail address.").max(200)]).transform((v) => v || null).nullable(),
}).strict();

/** PUT /api/billing/contact — administrators. Empty values remove the line from customer pages. */
export async function PUT(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid contact." }, { status: 400 });
  const next: Contact = { supportPhone: parsed.data.supportPhone ?? null, supportEmail: parsed.data.supportEmail ?? null };
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  const current = read(org.settings);
  const { supportPhone: _p, supportEmail: _e, ...rest } = (org.settings as Record<string, unknown> | null) ?? {};
  void _p; void _e;
  const settings = { ...rest, ...(next.supportPhone ? { supportPhone: next.supportPhone } : {}), ...(next.supportEmail ? { supportEmail: next.supportEmail } : {}) };
  await prisma.$transaction([
    prisma.organization.update({ where: { id: session.organizationId }, data: { settings: settings as Prisma.InputJsonValue } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "SUPPORT_CONTACT_SAVED", entityType: "Organization", entityId: session.organizationId,
      details: { label: "Customer support contact changed", from: current, to: next } } }),
  ]);
  return NextResponse.json(next);
}
