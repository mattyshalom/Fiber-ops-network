import { isAdminRole } from "@/lib/roles";

/** Who works connection requests (docs/p10-requests.md). Safe to use in the browser. */
export const isRequestManager = (role: string) => isAdminRole(role) || role === "CUSTOMER_SUPPORT" || role === "FIELD_SUPERVISOR";
export const canViewRequests = (role: string) => isRequestManager(role) || role === "ENGINEER" || role === "NETWORK_PLANNER";
