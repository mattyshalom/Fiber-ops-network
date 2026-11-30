import { NextResponse } from "next/server";
import { jobsSession } from "@/lib/jobs/access";
import { canDispatch } from "@/lib/jobs/service";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ photoId: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET /api/jobs/photos/:photoId — a job photo (the job's technician and dispatchers). DELETE — its uploader, before the job is done. */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const { photoId } = await params;
  if (!UUID.test(photoId)) return NextResponse.json({ error: "Photo not found." }, { status: 404 });
  const p = await prisma.fieldJobPhoto.findFirst({ where: { id: photoId, organizationId: session.organizationId, ...(canDispatch(session.role) ? {} : { job: { assignedToId: session.id } }) }, select: { type: true, name: true, data: true } });
  if (!p) return NextResponse.json({ error: "Photo not found." }, { status: 404 });
  return new NextResponse(new Uint8Array(p.data), { headers: { "Content-Type": p.type, "Content-Disposition": `inline; filename="${p.name.replace(/"/g, "")}"`, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox", "Cache-Control": "private, max-age=3600" } });
}

export async function DELETE(_request: Request, { params }: Context) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const { photoId } = await params;
  if (!UUID.test(photoId)) return NextResponse.json({ error: "Photo not found." }, { status: 404 });
  const r = await prisma.fieldJobPhoto.deleteMany({ where: { id: photoId, organizationId: session.organizationId, uploaderId: session.id, job: { status: { notIn: ["DONE", "CANCELLED"] } } } });
  if (!r.count) return NextResponse.json({ error: "Only your own photos on an open job can be removed." }, { status: 404 });
  return NextResponse.json({ ok: true });
}
