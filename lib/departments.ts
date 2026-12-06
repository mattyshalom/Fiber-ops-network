/**
 * Departments (2026-12-03): what each role sees after signing in. Every role except the
 * administrators belongs to one department, with its own home dashboard and a menu of only the
 * screens its work needs. Administrators keep the full menu. Screens a department's menu does not
 * list cannot be opened by its staff (the app's menu and screen switch follow this list; each
 * screen's API keeps its own permission checks as well).
 *
 * Menu items are workspace keys of app/map-workspace.tsx; "accounts:overview" and "accounts:desk"
 * are the two views of the accounts screen. An item still shows only when the organization has
 * its module and the role has the right (the same checks as before), so a section can be shorter.
 */

export type DepartmentKey = "noc" | "engineering" | "support" | "planning" | "field" | "accounts";
export type Department = {
  key: DepartmentKey;
  name: string;
  /** The screen they land on: their dashboard. */
  home: string;
  sections: Array<{ label: string; items: string[] }>;
};

const GENERAL = { label: "GENERAL", items: ["chat", "kpi"] };

export const DEPARTMENTS: Record<DepartmentKey, Department> = {
  noc: {
    key: "noc", name: "Network operations (NOC)", home: "home",
    sections: [
      { label: "NETWORK OPERATIONS", items: ["home", "wall", "nms", "incidents", "portal", "reports"] },
      { label: "NETWORK AND FIELD", items: ["map", "connections", "jobs", "inventory"] },
      { label: "CUSTOMERS", items: ["billing"] },
      GENERAL,
    ],
  },
  engineering: {
    key: "engineering", name: "Engineering", home: "home",
    sections: [
      { label: "MY WORK", items: ["home", "jobs", "portal", "incidents"] },
      { label: "NETWORK", items: ["map", "closure", "inventory"] },
      GENERAL,
    ],
  },
  support: {
    key: "support", name: "Customer support", home: "home",
    sections: [
      { label: "CUSTOMERS", items: ["home", "desk", "billing", "requests"] },
      { label: "SERVICE", items: ["incidents", "reports", "jobs", "map"] },
      GENERAL,
    ],
  },
  planning: {
    key: "planning", name: "Network planning", home: "home",
    sections: [
      { label: "PLANNING", items: ["home", "map", "projects", "connections", "records", "surveys"] },
      { label: "SITES", items: ["pop", "closure"] },
      { label: "ANALYSIS", items: ["health", "faults", "roi"] },
      { label: "STOCK", items: ["inventory"] },
      GENERAL,
    ],
  },
  field: {
    key: "field", name: "Field operations", home: "home",
    sections: [
      { label: "FIELD WORK", items: ["home", "jobs", "surveys", "map", "projects"] },
      { label: "NETWORK RECORDS", items: ["connections", "records", "pop", "closure"] },
      { label: "STOCK", items: ["inventory"] },
      GENERAL,
    ],
  },
  accounts: {
    key: "accounts", name: "Accounts", home: "accounts",
    sections: [
      { label: "FINANCE", items: ["accounts:overview", "accounts:desk", "revenue", "billing", "summary", "audit"] },
      GENERAL,
    ],
  },
};

const ROLE_DEPARTMENT: Record<string, DepartmentKey> = {
  NOC_ENGINEER: "noc",
  ENGINEER: "engineering",
  CUSTOMER_SUPPORT: "support",
  NETWORK_PLANNER: "planning",
  FIELD_SUPERVISOR: "field",
  ACCOUNTS: "accounts",
};

/** The role's department, or null for administrators (full menu). */
export function departmentOf(role: string): Department | null {
  const key = ROLE_DEPARTMENT[role];
  return key ? DEPARTMENTS[key] : null;
}

/** Workspaces a department may open (menu items without their ":view" part). */
export function departmentWorkspaces(d: Department) {
  return new Set(d.sections.flatMap((s) => s.items.map((i) => i.split(":")[0])));
}
