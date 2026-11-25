import { NextResponse } from "next/server";
import { z } from "zod";
import { requestCode } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };
const schema = z.object({ accountRef: z.string().trim().min(1).max(60) });

/** POST /api/my/:orgId/code — send a sign-in code. Always the same answer, whether or not the account exists. */
export async function POST(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalCode);
  if (blocked) return blocked;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter your account number." }, { status: 400 });
  await requestCode(orgId, parsed.data.accountRef).catch(() => null);
  return NextResponse.json({ ok: true, message: "If this account number is ours, a 6-digit code is on its way to the Telegram, WhatsApp or e-mail we have for it. It expires in 10 minutes." });
}
