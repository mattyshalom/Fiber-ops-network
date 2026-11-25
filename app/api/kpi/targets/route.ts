import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { requireKpi } from "@/lib/kpi/access";
import { KPI_ROLES, KPI_ROLE_LABEL, metricsForRole, resolveTargets } from "@/lib/kpi/catalog";
import { orgModules } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

const putSchema = z.object({
  role: z.enum(KPI_ROLES),
  metrics: z.array(z.object({ metric: z.string().max(60), target: z.number().min(0).max(100_000), weight: z.number().int().min(0).max(100), enabled: z.boolean() })).max(30),
}).strict();

/** GET /api/kpi/targets — every role's metrics with the organization's targets and weights (everyone may read them). */
export async function GET() {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  const overrides = await prisma.kpiTarget.findMany({ where: { organizationId: viewer.organizationId } });
  const nms = new Set<string>(await orgModules(viewer.organizationId));
  return NextResponse.json(KPI_ROLES.map((role) => {
    const settings = resolveTargets(role, nms, overrides);
    return {
      role, label: KPI_ROLE_LABEL[role],
      metrics: metricsForRole(role, nms).filter((m) => m.kind !== "count").map((m) => ({ metric: m.key, label: m.label, description: m.description, kind: m.kind, default: m.roles[role], ...settings.get(m.key)! })),
    };
  }));
}

/** PUT /api/kpi/targets { role, metrics } — administrators. Rate targets are %, time targets are minutes. */
export async function PUT(request: Request) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  if (!isAdminRole(viewer.role)) return NextResponse.json({ error: "Only an administrator can change KPI targets." }, { status: 403 });
  const parsed = putSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid targets." }, { status: 400 });
  const { role, metrics } = parsed.data;
  const valid = new Map(metricsForRole(role, true).filter((m) => m.kind !== "count").map((m) => [m.key, m]));
  for (const m of metrics) {
    const def = valid.get(m.metric);
    if (!def) return NextResponse.json({ error: `Unknown metric for this role: ${m.metric}` }, { status: 400 });
    if (def.kind === "rate" && m.target > 100) return NextResponse.json({ error: `${def.label}: a percentage target cannot be above 100.` }, { status: 400 });
    if (def.kind === "time" && m.target < 1) return NextResponse.json({ error: `${def.label}: give a time of at least 1 minute.` }, { status: 400 });
  }
  if (metrics.length && !metrics.some((m) => m.enabled && m.weight > 0)) return NextResponse.json({ error: "Keep at least one metric scored (on, with a weight above 0)." }, { status: 400 });
  await prisma.$transaction([
    ...metrics.map((m) => prisma.kpiTarget.upsert({
      where: { organizationId_role_metric: { organizationId: viewer.organizationId, role, metric: m.metric } },
      create: { organizationId: viewer.organizationId, role, metric: m.metric, target: m.target, weight: m.weight, enabled: m.enabled, updatedById: viewer.id },
      update: { target: m.target, weight: m.weight, enabled: m.enabled, updatedById: viewer.id },
    })),
    prisma.auditEvent.create({ data: { organizationId: viewer.organizationId, actorId: viewer.id, action: AUDIT.KPI_TARGETS_UPDATED, entityType: "KpiTarget", entityId: role, details: { label: `KPI targets for ${KPI_ROLE_LABEL[role]}`, metrics } } }),
  ]);
  return NextResponse.json({ ok: true });
}
