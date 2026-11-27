import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, forbidden, forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { jointDetail, listJoints, proposeRange, reviewGroup, SpliceError } from "@/lib/splicing";

/**
 * Splicing by joint (records only; nothing is sent to any device).
 *   GET  /api/splicing                 every joint with the cables ending there, plus all cables
 *   GET  /api/splicing?jointId=…       one joint: each core's state and the splices grouped into ranges
 *   POST /api/splicing { action: "propose", jointId, cableAId, startA, cableBId, startB, count }
 *   POST /api/splicing { action: "commission" | "discard", ids }   commission: administrators
 */
const proposeSchema = z.object({
  action: z.literal("propose"),
  jointId: z.uuid(), cableAId: z.uuid(), cableBId: z.uuid(),
  startA: z.number().int().min(1).max(1728), startB: z.number().int().min(1).max(1728),
  count: z.number().int().min(1).max(432),
});
const reviewSchema = z.object({ action: z.enum(["commission", "discard"]), ids: z.array(z.uuid()).min(1).max(1728) });

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const jointId = new URL(request.url).searchParams.get("jointId");
  try {
    if (jointId) {
      if (!z.uuid().safeParse(jointId).success) return NextResponse.json({ error: "Joint not found." }, { status: 404 });
      return NextResponse.json(await jointDetail(session.organizationId, jointId));
    }
    return NextResponse.json(await listJoints(session.organizationId));
  } catch (error) {
    if (error instanceof SpliceError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canEditTopology(session.role)) return forbidden();
  const body = await request.json().catch(() => null);
  try {
    if (body?.action === "propose") {
      const parsed = proposeSchema.safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Choose the joint, both cables, their first cores and how many to splice." }, { status: 400 });
      return NextResponse.json(await proposeRange(session.organizationId, session.id, parsed.data), { status: 201 });
    }
    const parsed = reviewSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Unknown splicing action." }, { status: 400 });
    if (parsed.data.action === "commission" && !isAdminRole(session.role)) return forbiddenAdmin();
    return NextResponse.json(await reviewGroup(session.organizationId, session.id, parsed.data.ids, parsed.data.action));
  } catch (error) {
    if (error instanceof SpliceError) return NextResponse.json({ error: error.message, details: error.details }, { status: error.status });
    throw error;
  }
}
