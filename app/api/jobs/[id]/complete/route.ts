import { NextResponse } from "next/server";
import { jobError, jobsSession, visibleJob } from "@/lib/jobs/access";
import { completeJob, completeSchema } from "@/lib/jobs/complete";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/jobs/:id/complete { outcome, signedByName?, signature?, materials[], newSerial?, oldSerial? }
 * The technician (or a dispatcher) finishes the job (T10). Materials leave the technician's van.
 */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const { id } = await params;
  const job = await visibleJob(session, id);
  if (!job) return NextResponse.json({ error: "Job not found." }, { status: 404 });
  const parsed = completeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  try {
    return NextResponse.json(await completeJob(session, job.id, parsed.data));
  } catch (error) { return jobError(error); }
}
