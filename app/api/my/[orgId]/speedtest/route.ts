import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { RATE_LIMITS } from "@/lib/rate-limit";

/**
 * Speed test between the customer and this server (docs/p9-billing.md §18):
 * GET ?ping=1 (latency), GET ?mb=N (download N MB, at most 25), POST (upload,
 * at most 20 MB). Signed-in customers only, a few tests per 10 minutes, so the
 * test cannot be used to waste bandwidth.
 */
type Context = { params: Promise<{ orgId: string }> };
const CHUNK = randomBytes(1 << 20); // 1 MB of random data, reused (does not compress)
const noStore = { "Cache-Control": "no-store, no-transform", "Content-Encoding": "identity" };

export async function GET(request: Request, { params }: Context) {
  const { orgId } = await params;
  const ping = new URL(request.url).searchParams.get("ping") === "1";
  const blocked = await portalGuard(request, orgId, ping ? RATE_LIMITS.portalLive : RATE_LIMITS.portalSpeedtest);
  if (blocked) return blocked;
  if (!await customerSession(orgId)) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (ping) return new NextResponse(null, { status: 204, headers: noStore });
  const mb = Math.min(25, Math.max(1, Number(new URL(request.url).searchParams.get("mb")) || 10));
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= mb) { controller.close(); return; }
      controller.enqueue(new Uint8Array(CHUNK)); sent += 1;
    },
  });
  return new NextResponse(stream, { headers: { ...noStore, "Content-Type": "application/octet-stream", "Content-Length": String(mb * CHUNK.length) } });
}

export async function POST(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalSpeedtest);
  if (blocked) return blocked;
  if (!await customerSession(orgId)) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const reader = request.body?.getReader();
  let bytes = 0;
  const started = Date.now();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 20 * CHUNK.length) { await reader.cancel(); break; }
  }
  return NextResponse.json({ bytes, serverMs: Date.now() - started }, { headers: noStore });
}
