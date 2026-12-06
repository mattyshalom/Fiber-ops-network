import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { hasModule, MODULE_OFF_MESSAGE, moduleForApiPath } from "@/lib/modules";
import { getSession } from "@/lib/session";
export {
  canEditTopology,
  canFieldMap,
  isFieldMapBoxType,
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
  // The route's module must be on for this organization (path stamped by middleware.ts).
  const path = await requestPath();
  if (path) {
    const key = moduleForApiPath(path);
    if (key !== "core" && !(await hasModule(session.organizationId, key))) {
      return { session: null, response: NextResponse.json({ error: MODULE_OFF_MESSAGE }, { status: 404 }) };
    }
  }
  return { session, response: null };
}

export function forbidden() {
  return NextResponse.json({ error: "Your role cannot edit network topology." }, { status: 403 });
}

export function forbiddenAdmin() {
  return NextResponse.json({ error: "Only organization or platform administrators can edit or delete records." }, { status: 403 });
}

async function requestPath(): Promise<string | null> {
  try {
    return (await headers()).get("x-fo-path");
  } catch {
    return null; // outside a request (scripts)
  }
}
