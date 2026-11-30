import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { jobError, jobsSession, present } from "@/lib/jobs/access";
import { vanOf } from "@/lib/jobs/complete";
import { canBeAssigned, canDispatch, createJob, createJobSchema, jobSelect, OPEN_STATUSES } from "@/lib/jobs/service";
import { prisma } from "@/lib/prisma";

/**
 * Technician jobs (docs/p13-operations-platform-plan.md T10).
 *   GET ?scope=mine|all&state=open|closed&kind=   technicians see their own; dispatchers all
 *   POST { kind, ... }                            dispatchers create (fault, ONU replacement, maintenance)
 */
export async function GET(request: Request) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const q = new URL(request.url).searchParams;
  const dispatcher = canDispatch(session.role);
  const mine = !dispatcher || q.get("scope") !== "all";
  const closed = q.get("state") === "closed";
  const kind = q.get("kind");
  const where: Prisma.FieldJobWhereInput = {
    organizationId: session.organizationId, ...(mine ? { assignedToId: session.id } : {}),
    status: closed ? { in: ["DONE", "CANCELLED"] } : { in: OPEN_STATUSES },
    ...(kind && ["INCIDENT", "SURVEY", "INSTALL", "ONU_REPLACEMENT", "MAINTENANCE"].includes(kind) ? { kind: kind as Prisma.FieldJobWhereInput["kind"] } : {}),
    ...(closed ? { updatedAt: { gt: new Date(Date.now() - 60 * 86_400_000) } } : {}),
  };
  const [jobs, van, staff] = await Promise.all([
    prisma.fieldJob.findMany({ where, select: jobSelect, orderBy: closed ? [{ doneAt: "desc" }, { updatedAt: "desc" }] : [{ scheduledAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }], take: 200 }),
    vanOf(session.organizationId, session.id),
    dispatcher ? prisma.user.findMany({ where: { organizationId: session.organizationId, isActive: true }, select: { id: true, displayName: true, role: true }, orderBy: { displayName: "asc" } }) : [],
  ]);
  return NextResponse.json({
    me: { id: session.id, canDispatch: dispatcher, van },
    technicians: staff.filter((u) => canBeAssigned(u.role)).map(({ id, displayName, role }) => ({ id, displayName, role })),
    jobs: jobs.map(present),
  });
}

export async function POST(request: Request) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const parsed = createJobSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the job." }, { status: 400 });
  try {
    const job = await createJob(session, parsed.data);
    return NextResponse.json({ id: job.id.toString() }, { status: 201 });
  } catch (error) { return jobError(error); }
}
