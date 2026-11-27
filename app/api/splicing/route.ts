import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, forbidden, forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { coreMap, jointDetail, listJoints, planRoute, proposeRange, proposeRoute, reviewGroup, SpliceError } from "@/lib/splicing";

/**
 * Splicing by joint (records only; nothing is sent to any device).
 *   GET  /api/splicing                 every joint with the cables ending there, plus all cables
 *   GET  /api/splicing?jointId=…       one joint: each core's state and the splices grouped into ranges
 *   POST /api/splicing { action: "propose", jointId, cableAId, startA, cableBId, startB, count }
 *   POST /api/splicing { action: "commission" | "discard", ids }   commission: administrators
 *   GET  /api/splicing?cableId=…       core map: where every core of the cable goes
 *   POST /api/splicing { action: "plan-route" | "propose-route", fromBoxId, toBoxId, cableId?, core, cores?, pathIndex? }
 */
const routeSchema = z.object({
  action: z.enum(["plan-route", "propose-route"]),
  fromBoxId: z.uuid(), toBoxId: z.uuid(), cableId: z.uuid().optional(),
  core: z.number().int().min(1).max(1728),
  cores: z.array(z.number().int().min(1).max(1728)).max(40).optional(),
  pathIndex: z.number().int().min(0).max(2).optional(),
});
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
  const url = new URL(request.url);
  const jointId = url.searchParams.get("jointId");
  const cableId = url.searchParams.get("cableId");
  try {
    if (cableId) {
      if (!z.uuid().safeParse(cableId).success) return NextResponse.json({ error: "Cable not found." }, { status: 404 });
      return NextResponse.json(await coreMap(session.organizationId, cableId));
    }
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
    if (body?.action === "plan-route" || body?.action === "propose-route") {
      const r = routeSchema.safeParse(body);
      if (!r.success) return NextResponse.json({ error: "Choose where the core starts (box, cable, core) and the box it should reach." }, { status: 400 });
      if (r.data.action === "plan-route") return NextResponse.json(await planRoute(session.organizationId, r.data));
      return NextResponse.json(await proposeRoute(session.organizationId, session.id, { ...r.data, cores: r.data.cores ?? [], pathIndex: r.data.pathIndex ?? 0 }), { status: 201 });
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
