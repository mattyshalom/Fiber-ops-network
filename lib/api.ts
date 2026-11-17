import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
export {
  canEditTopology,
  canHandleEngineeringIncidents,
  canHandleNocIncidents,
  canManageIncidents,
  canManagePop,
  canInspectClosure,
  canAnalyzeOtdr,
  canManageProjectCloseout,
  canWaiveGate,
  canSignOff,
  canCloseProject,
  canReportIncidents,
  canReservePorts,
  canReviewSurveys,
  canViewIncidentQueue,
  canWorkAssignedIncidents,
  isAdminRole,
} from "@/lib/roles";

export async function requireSession() {
  const session = await getSession();
  if (!session) {
    return { session: null, response: NextResponse.json({ error: "Sign in required." }, { status: 401 }) };
  }
  return { session, response: null };
}

export function forbidden() {
  return NextResponse.json({ error: "Your role cannot edit network topology." }, { status: 403 });
}

export function forbiddenAdmin() {
  return NextResponse.json({ error: "Only organization or platform administrators can edit or delete records." }, { status: 403 });
}
