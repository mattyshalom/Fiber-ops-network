import { NextResponse } from "next/server";
import { z } from "zod";
import { setCustomerCookie, verifyCode } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };
const schema = z.object({ accountRef: z.string().trim().min(1).max(60), code: z.string().trim() });

/** POST /api/my/:orgId/verify — check the code and sign the customer in. */
export async function POST(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalVerify);
  if (blocked) return blocked;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter your account number and the code." }, { status: 400 });
  const token = await verifyCode(orgId, parsed.data.accountRef, parsed.data.code.replace(/\s/g, ""));
  if (!token) return NextResponse.json({ error: "That code is not right or has expired. Ask for a new one." }, { status: 400 });
  await setCustomerCookie(token);
  return NextResponse.json({ ok: true });
}
