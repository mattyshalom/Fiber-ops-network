const ADMIN_ROLES = new Set(["PLATFORM_ADMIN", "ORG_ADMIN"]);
const TOPOLOGY_EDITOR_ROLES = new Set([
  ...ADMIN_ROLES,
  "NETWORK_PLANNER",
  "NOC_ENGINEER",
  "FIELD_SUPERVISOR",
]);
const SURVEY_REVIEWER_ROLES = new Set([...ADMIN_ROLES, "NETWORK_PLANNER", "NOC_ENGINEER"]);
const INCIDENT_QUEUE_ROLES = new Set([...ADMIN_ROLES, "CUSTOMER_SUPPORT", "NOC_ENGINEER", "ENGINEER"]);
const INCIDENT_WORKER_ROLES = new Set([...ADMIN_ROLES, "NOC_ENGINEER", "ENGINEER"]);
const INVENTORY_VIEW_ROLES = new Set([...ADMIN_ROLES, "NETWORK_PLANNER", "NOC_ENGINEER", "FIELD_SUPERVISOR", "ENGINEER"]);
const INVENTORY_MANAGER_ROLES = new Set([...ADMIN_ROLES, "NETWORK_PLANNER", "NOC_ENGINEER", "FIELD_SUPERVISOR"]);
// Reserving a FAT port is a commercial hold, not a topology edit: sales staff
// (CUSTOMER_SUPPORT) may hold and release ports, but cannot edit the network.
const PORT_RESERVATION_ROLES = new Set([...TOPOLOGY_EDITOR_ROLES, "CUSTOMER_SUPPORT"]);

/** The platform operator: runs the server, adds organizations and switches their modules (docs/p11-modules.md §7). */
export function isPlatformAdmin(role: string) {
  return role === "PLATFORM_ADMIN";
}

export function isAdminRole(role: string) {
  return ADMIN_ROLES.has(role);
}

export function canEditTopology(role: string) {
  return TOPOLOGY_EDITOR_ROLES.has(role);
}

/**
 * Field mapping (2026-12-06): Engineers an administrator picked (User.fieldMapper) work in the
 * field with real coordinates, so they may add customers and boxes on the map and correct the
 * position of boxes and customers. They cannot draw cables or PoPs, rename, change status or
 * delete: that stays with topology editors.
 */
export const FIELD_MAP_BOX_TYPES = ["FDT", "FAT", "CLOSURE", "TERMINAL"] as const;

export function canFieldMap(role: string, fieldMapper: boolean | undefined) {
  return role === "ENGINEER" && fieldMapper === true;
}

export function isFieldMapBoxType(type: string) {
  return (FIELD_MAP_BOX_TYPES as readonly string[]).includes(type);
}

export function canReviewSurveys(role: string) {
  return SURVEY_REVIEWER_ROLES.has(role);
}

export function canReservePorts(role: string) {
  return PORT_RESERVATION_ROLES.has(role);
}

export function canManageIncidents(role: string) {
  return isAdminRole(role);
}

export function canWorkAssignedIncidents(role: string) {
  return INCIDENT_WORKER_ROLES.has(role);
}

export function canReportIncidents(role: string) {
  return isAdminRole(role) || role === "CUSTOMER_SUPPORT";
}

export function canViewIncidentQueue(role: string) {
  return INCIDENT_QUEUE_ROLES.has(role);
}

export function canHandleNocIncidents(role: string) {
  return isAdminRole(role) || role === "NOC_ENGINEER";
}

export function canHandleEngineeringIncidents(role: string) {
  return isAdminRole(role) || role === "ENGINEER";
}

export function canViewInventory(role: string) {
  return INVENTORY_VIEW_ROLES.has(role);
}

export function canManageInventory(role: string) {
  return INVENTORY_MANAGER_ROLES.has(role);
}

const POP_MANAGER_ROLES = new Set([...TOPOLOGY_EDITOR_ROLES]);
const CLOSURE_INSPECTOR_ROLES = new Set([...TOPOLOGY_EDITOR_ROLES, "ENGINEER"]);
const PROJECT_CLOSEOUT_ROLES = new Set([...TOPOLOGY_EDITOR_ROLES]);
const GATE_WAIVER_ROLES = new Set([...ADMIN_ROLES, "NETWORK_PLANNER"]);
const SIGNOFF_ROLES = new Set([...ADMIN_ROLES, "NETWORK_PLANNER", "NOC_ENGINEER"]);

export function canManagePop(role: string) {
  return POP_MANAGER_ROLES.has(role);
}
export function canInspectClosure(role: string) {
  return CLOSURE_INSPECTOR_ROLES.has(role);
}
/** Upload OTDR traces and review the faults they find: topology editors and field engineers. */
export function canAnalyzeOtdr(role: string) {
  return CLOSURE_INSPECTOR_ROLES.has(role);
}
export function canManageProjectCloseout(role: string) {
  return PROJECT_CLOSEOUT_ROLES.has(role);
}
export function canWaiveGate(role: string) {
  return GATE_WAIVER_ROLES.has(role);
}
export function canSignOff(role: string) {
  return SIGNOFF_ROLES.has(role);
}
export function canCloseProject(role: string) {
  return ADMIN_ROLES.has(role) || role === "NETWORK_PLANNER";
}

const NMS_OPERATOR_ROLES = new Set([...ADMIN_ROLES, "NOC_ENGINEER"]);
// P9 billing (docs/p9-billing.md): administrators set plans and RADIUS routers; Customer
// Support creates and manages subscribers; NOC sees them (who is online) to help with faults.
const BILLING_OPERATOR_ROLES = new Set([...ADMIN_ROLES, "CUSTOMER_SUPPORT"]);
// Accounts (docs/p11-modules.md §11): payments, wallets, billing reports and refunds; no RADIUS,
// router, plan or network settings and no subscriber changes.
const BILLING_VIEW_ROLES = new Set([...BILLING_OPERATOR_ROLES, "NOC_ENGINEER", "ACCOUNTS"]);
const PAYMENT_ROLES = new Set([...BILLING_OPERATOR_ROLES, "ACCOUNTS"]);
const FINANCE_ROLES = new Set([...ADMIN_ROLES, "ACCOUNTS"]);
/** Record payments, assign unmatched Paystack payments, give a customer a Paystack account or link. */
export function canTakePayments(role: string) {
  return PAYMENT_ROLES.has(role);
}
/** Wallet adjustments and refunds, revenue reports. */
export function canManageFinance(role: string) {
  return FINANCE_ROLES.has(role);
}
export function canViewBilling(role: string) {
  return BILLING_VIEW_ROLES.has(role);
}
export function canOperateBilling(role: string) {
  return BILLING_OPERATOR_ROLES.has(role);
}
export function canManageBilling(role: string) {
  return ADMIN_ROLES.has(role);
}
/** Add, edit and delete monitored devices, credentials and allowed networks. */
export function canManageNms(role: string) {
  return ADMIN_ROLES.has(role);
}
/** Poll a device now and choose which interfaces keep traffic history. */
export function canOperateNms(role: string) {
  return NMS_OPERATOR_ROLES.has(role);
}

/** Who works with field jobs (T10): technicians and the people who send them. */
const FIELD_JOB_ROLES = new Set([...ADMIN_ROLES, "NOC_ENGINEER", "FIELD_SUPERVISOR", "CUSTOMER_SUPPORT", "ENGINEER"]);
export function canUseFieldJobs(role: string) {
  return FIELD_JOB_ROLES.has(role);
}
