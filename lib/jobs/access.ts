import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { canDispatch, JobError } from "@/lib/jobs/service";
import { prisma } from "@/lib/prisma";

/** Shared checks for the jobs API (T10): signed in; a job is visible to dispatchers and to the person it is assigned to. */
export async function jobsSession() {
  const { session, response } = await requireSession();
  if (response || !session) return { response: response! };
  return { session: { id: session.id, organizationId: session.organizationId, role: session.role, name: session.name } };
}

export const ID = /^\d{1,18}$/;

export async function visibleJob(actor: { id: string; organizationId: string; role: string }, id: string) {
  if (!ID.test(id)) return null;
  const job = await prisma.fieldJob.findFirst({ where: { id: BigInt(id), organizationId: actor.organizationId, ...(canDispatch(actor.role) ? {} : { assignedToId: actor.id }) } });
  return job;
}

export function jobError(error: unknown) {
  if (error instanceof JobError) return NextResponse.json({ error: error.message }, { status: error.status });
  throw error;
}

/** BigInt-safe JSON for a job row. */
export const present = <T extends { id: bigint; serviceRequestId?: bigint | null; serviceRequest?: { id: bigint } | null }>(j: T) =>
  ({ ...j, id: j.id.toString(), serviceRequestId: j.serviceRequestId?.toString() ?? null, ...(j.serviceRequest ? { serviceRequest: { ...j.serviceRequest, id: j.serviceRequest.id.toString() } } : {}) });
