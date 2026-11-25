import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { isKpiRole } from "@/lib/kpi/catalog";
import { hasModule } from "@/lib/modules";
import { isAdminRole } from "@/lib/roles";

/**
 * Who sees and appraises whom (docs/kpi.md):
 *  - Everyone with a KPI role sees their own scorecard and their role's average.
 *  - Administrators appraise everyone; field supervisors also appraise the field engineers
 *    assigned to them, and any field engineer not yet assigned to a supervisor.
 *  - Nobody appraises themselves. Administrators have no KPIs of their own.
 */
export type KpiViewer = { id: string; organizationId: string; role: string; name: string };

export async function requireKpi() {
  const { session, response } = await requireSession();
  if (response || !session) return { response: response! };
  if (!(await hasModule(session.organizationId, "kpi"))) return { response: NextResponse.json({ error: "Staff KPIs are not enabled." }, { status: 404 }) };
  return { viewer: { id: session.id, organizationId: session.organizationId, role: session.role, name: session.name } as KpiViewer };
}

export type KpiTarget = { id: string; role: string; supervisorId?: string | null };

export function canAppraise(viewer: { id: string; role: string }, target: KpiTarget) {
  if (viewer.id === target.id || !isKpiRole(target.role)) return false;
  if (isAdminRole(viewer.role)) return true;
  return viewer.role === "FIELD_SUPERVISOR" && target.role === "ENGINEER" && (!target.supervisorId || target.supervisorId === viewer.id);
}

export const isAppraiser = (role: string) => isAdminRole(role) || role === "FIELD_SUPERVISOR";

export function canViewScorecard(viewer: { id: string; role: string }, target: KpiTarget) {
  return (viewer.id === target.id && isKpiRole(target.role)) || canAppraise(viewer, target);
}
