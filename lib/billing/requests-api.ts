import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { canViewRequests, isRequestManager } from "@/lib/billing/requests";
import { flags } from "@/lib/feature-flags";

/** Signed-in staff who may see connection requests (a billing feature: they become subscribers). */
export async function requireRequests(manage = false) {
  const { session, response } = await requireSession();
  if (response || !session) return { response };
  if (!flags.billing) return { response: NextResponse.json({ error: "Connection requests are not enabled." }, { status: 404 }) };
  if (!(manage ? isRequestManager(session.role) : canViewRequests(session.role))) return { response: NextResponse.json({ error: "Your role cannot see connection requests." }, { status: 403 }) };
  return { session };
}
