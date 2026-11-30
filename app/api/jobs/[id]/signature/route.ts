import { NextResponse } from "next/server";
import { jobsSession, visibleJob } from "@/lib/jobs/access";

type Context = { params: Promise<{ id: string }> };

/** GET /api/jobs/:id/signature — the customer's drawn sign-off (PNG). */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const { id } = await params;
  const job = await visibleJob(session, id);
  if (!job?.signature) return NextResponse.json({ error: "No signature." }, { status: 404 });
  return new NextResponse(new Uint8Array(job.signature), { headers: { "Content-Type": "image/png", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox", "Cache-Control": "private, no-store" } });
}
