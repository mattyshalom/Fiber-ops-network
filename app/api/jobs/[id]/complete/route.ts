import { NextResponse } from "next/server";
import { jobError, jobsSession, visibleJob } from "@/lib/jobs/access";
import { completeJob, completeSchema } from "@/lib/jobs/complete";
import { actionTime, offlineIdOf, once } from "@/lib/jobs/offline";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/jobs/:id/complete { outcome, signedByName?, signature?, materials[], newSerial?, oldSerial?, at? }
 * The technician (or a dispatcher) finishes the job (T10). Materials leave the technician's van.
 * From a phone that was offline: X-Offline-Id makes a repeat harmless; `at` is when it was finished.
 */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const { id } = await params;
  const job = await visibleJob(session, id);
  if (!job) return NextResponse.json({ error: "Job not found." }, { status: 404 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const { at, ...rest } = body ?? {};
  const parsed = completeSchema.safeParse(body ? rest : null);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  try {
    const when = typeof at === "string" && at ? actionTime(at, job.createdAt) : undefined;
    return NextResponse.json(await once(session, job.id, "COMPLETE", offlineIdOf(request), () => completeJob(session, job.id, parsed.data, when)));
  } catch (error) { return jobError(error); }
}
