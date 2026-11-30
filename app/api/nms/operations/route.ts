import { NextResponse } from "next/server";
import { canApproveDeviceChanges, DeviceOperationError } from "@/lib/device-operations";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";
import { buildOperation, operationInputSchema, requestProvisioning, sendingEnabled } from "@/lib/provisioning/service";
import { canOperateNms } from "@/lib/roles";

/**
 * Changes on network equipment (docs/p13-operations-platform-plan.md T1 / T5).
 *   GET ?deviceId=                         the operations (newest first) and what you may do
 *   POST { action: "preview", ...input }   the exact commands it would send, and what it affects
 *   POST { action: "request", ...input }   ask for it (two-step sign-in, changes allowed on the OLT)
 * Commands are always built here from validated values. In the preview stage nothing is sent.
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const deviceId = new URL(request.url).searchParams.get("deviceId");
  if (deviceId && !UUID.test(deviceId)) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const [ops, me] = await Promise.all([
    prisma.deviceOperation.findMany({
      where: { organizationId: session.organizationId, ...(deviceId ? { deviceId } : {}) }, orderBy: { createdAt: "desc" }, take: 100,
      select: { id: true, kind: true, summary: true, preview: true, destructive: true, status: true, createdAt: true, approvedAt: true, decisionNote: true, startedAt: true, finishedAt: true,
        output: true, verified: true, verifyNote: true, target: true, requestedById: true,
        device: { select: { id: true, name: true } }, requestedBy: { select: { displayName: true } }, approvedBy: { select: { displayName: true } } },
    }),
    prisma.user.findUnique({ where: { id: session.id }, select: { totpEnabledAt: true } }),
  ]);
  return NextResponse.json({
    sending: sendingEnabled(),
    me: { id: session.id, canRequest: canOperateNms(session.role), canApprove: canApproveDeviceChanges(session.role), twoFactor: !!me?.totpEnabledAt },
    operations: ops.map(({ requestedById, ...o }) => ({ ...o, mine: requestedById === session.id })),
  });
}

export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const body = await request.json().catch(() => null) as { action?: string } | null;
  const { action, ...rest } = body ?? {};
  const parsed = operationInputSchema.safeParse(rest);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  try {
    if (action === "preview") return NextResponse.json({ ...(await buildOperation(session.organizationId, parsed.data)), sending: sendingEnabled() });
    if (action === "request") {
      const { op, built } = await requestProvisioning({ id: session.id, organizationId: session.organizationId, role: session.role }, parsed.data);
      return NextResponse.json({ id: op.id, status: op.status, summary: op.summary, warnings: built.warnings, sending: sendingEnabled() }, { status: 201 });
    }
    return NextResponse.json({ error: "Choose preview or request." }, { status: 400 });
  } catch (error) {
    if (error instanceof DeviceOperationError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
