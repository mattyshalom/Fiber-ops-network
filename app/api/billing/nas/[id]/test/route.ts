import { NextResponse } from "next/server";
import { requireBilling, UUID } from "@/lib/billing/api";
import { routerIdentity } from "@/lib/billing/routeros";
import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/webhooks/crypto";

type Context = { params: Promise<{ id: string }> };

/** POST /api/billing/nas/:id/test — log in to the router's REST API (static-IP suspension) and report its name and version. */
export async function POST(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Router not found." }, { status: 404 });
  const nas = await prisma.radiusNas.findFirst({ where: { id, organizationId: session.organizationId } });
  if (!nas) return NextResponse.json({ error: "Router not found." }, { status: 404 });
  if (!nas.apiUrl || !nas.apiUser || !nas.apiSecret) return NextResponse.json({ error: "Set the API address, user and password first." }, { status: 400 });
  try {
    const who = await routerIdentity({ url: nas.apiUrl, user: nas.apiUser, password: decryptSecret(nas.apiSecret), insecureTls: nas.apiInsecureTls });
    return NextResponse.json({ ok: true, ...who });
  } catch (error) {
    const text = error instanceof Error ? error.message : "Unable to reach the router.";
    const hint = /self[- ]signed|certificate/i.test(text) ? " Tick “accept the router's own certificate”, or use http:// on a trusted network." : /ECONNREFUSED/.test(text) ? " Is /ip service www-ssl (or www) enabled on the router?" : "";
    return NextResponse.json({ ok: false, error: `${text}${hint}` }, { status: 502 });
  }
}
