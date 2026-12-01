import { NextResponse } from "next/server";
import { z } from "zod";
import { jobError, jobsSession, present, visibleJob } from "@/lib/jobs/access";
import { vanOf, vanStock } from "@/lib/jobs/complete";
import { jobSelect, moveJob, updateJob } from "@/lib/jobs/service";
import { actionTime, offlineIdOf, once } from "@/lib/jobs/offline";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** GET /api/jobs/:id — the job, its photos, the materials used, and (for the technician) what is in their van. */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const { id } = await params;
  const job = await visibleJob(session, id);
  if (!job) return NextResponse.json({ error: "Job not found." }, { status: 404 });
  const [full, photos, materials] = await Promise.all([
    prisma.fieldJob.findUniqueOrThrow({ where: { id: job.id }, select: jobSelect }),
    prisma.fieldJobPhoto.findMany({ where: { jobId: job.id }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, caption: true, width: true, height: true, createdAt: true } }),
    prisma.inventoryMovement.findMany({ where: { fieldJobId: job.id }, orderBy: { createdAt: "asc" }, select: { id: true, type: true, quantity: true, serialNumber: true, notes: true, item: { select: { sku: true, name: true, unit: true } } } }),
  ]);
  const technician = job.assignedToId ?? session.id;
  const van = await vanOf(session.organizationId, technician);
  return NextResponse.json({
    ...present(full), hasSignature: !!job.signature,
    photos: photos.map((p) => ({ ...p, url: `/api/jobs/photos/${p.id}` })),
    materials: materials.map((m) => ({ ...m, quantity: m.quantity.toString() })),
    van: van ? { ...van, stock: job.status === "DONE" || job.status === "CANCELLED" ? [] : await vanStock(session.organizationId, van.id) } : null,
  });
}

const schema = z.union([
  // at: when the technician pressed it (a phone that was offline sends it later, with X-Offline-Id).
  z.object({ status: z.enum(["ASSIGNED", "EN_ROUTE", "ON_SITE"]), at: z.string().max(40).optional() }).strict(),
  z.object({ assignedToId: z.string().uuid().nullable().optional(), scheduledAt: z.string().datetime().nullable().optional(), details: z.string().trim().max(4000).nullable().optional(), cancel: z.boolean().optional(), reason: z.string().trim().max(300).nullable().optional() }).strict(),
]);

/** PATCH /api/jobs/:id — the technician moves it along { status }; dispatchers reassign, reschedule or cancel. */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const { id } = await params;
  const job = await visibleJob(session, id);
  if (!job) return NextResponse.json({ error: "Job not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid change." }, { status: 400 });
  try {
    if ("status" in parsed.data) {
      const { status, at } = parsed.data;
      return NextResponse.json(await once(session, job.id, `MOVE_${status}`, offlineIdOf(request), async () => { await moveJob(session, job.id, status, at ? actionTime(at, job.createdAt) : undefined); return { ok: true }; }));
    }
    await updateJob(session, job.id, parsed.data);
    return NextResponse.json({ ok: true });
  } catch (error) { return jobError(error); }
}
