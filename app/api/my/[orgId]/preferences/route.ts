import { NextResponse } from "next/server";
import { z } from "zod";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };
const schema = z.object({
  email: z.string().trim().email("Enter a valid e-mail address.").max(160).optional(),
  whatsappOptIn: z.boolean().optional(),
  /** false: disconnect Telegram (connecting is done in the bot by sharing the phone number). */
  telegram: z.literal(false).optional(),
}).strict();

/** PATCH /api/my/:orgId/preferences — the customer's e-mail and WhatsApp consent (audited). */
export async function PATCH(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalAction);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (session.preview) return NextResponse.json({ error: "This is a staff preview: paying and changing settings are turned off." }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid change." }, { status: 400 });
  const { telegram, ...fields } = parsed.data;
  const customer = await prisma.customer.update({ where: { id: session.customerId }, data: { ...fields, ...(telegram === false ? { telegramChatId: null } : {}) }, select: { email: true, whatsappOptIn: true, accountRef: true } });
  const what = [parsed.data.whatsappOptIn === undefined ? null : parsed.data.whatsappOptIn ? "agreed to WhatsApp messages" : "stopped WhatsApp messages", parsed.data.email ? "changed e-mail" : null, telegram === false ? "disconnected Telegram" : null].filter(Boolean).join(", ");
  await prisma.auditEvent.create({ data: { organizationId: orgId, actorId: null, action: "CUSTOMER_PREFERENCES", entityType: "Customer", entityId: session.customerId, details: { label: `${customer.accountRef}: ${what} (by the customer)` } } });
  return NextResponse.json({ email: customer.email, whatsappOptIn: customer.whatsappOptIn });
}
