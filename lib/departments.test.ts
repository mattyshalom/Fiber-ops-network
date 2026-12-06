import { describe, expect, it } from "vitest";
import { DEPARTMENTS, departmentOf, departmentWorkspaces } from "@/lib/departments";

// Workspaces app/map-workspace.tsx knows (its Workspace type).
const KNOWN = new Set(["home", "revenue", "overview", "map", "projects", "connections", "records", "audit", "surveys", "incidents", "sla", "reports", "portal", "staff", "inventory", "pop", "closure", "health", "faults", "roi", "webhooks", "nms", "chat", "kpi", "billing", "requests", "platform", "wall", "desk", "accounts", "jobs", "summary"]);

describe("departments", () => {
  it("every role but the administrators has a department; administrators keep the full menu", () => {
    expect(departmentOf("ORG_ADMIN")).toBeNull();
    expect(departmentOf("PLATFORM_ADMIN")).toBeNull();
    expect(["NOC_ENGINEER", "ENGINEER", "CUSTOMER_SUPPORT", "NETWORK_PLANNER", "FIELD_SUPERVISOR", "ACCOUNTS"].map((r) => departmentOf(r)?.key))
      .toEqual(["noc", "engineering", "support", "planning", "field", "accounts"]);
  });

  it("menus name only real screens, each department's home is in its menu, nobody gets admin screens", () => {
    for (const d of Object.values(DEPARTMENTS)) {
      const set = departmentWorkspaces(d);
      for (const w of set) expect(KNOWN.has(w), `${d.key}: ${w}`).toBe(true);
      expect(set.has(d.home), d.key).toBe(true);
      for (const adminOnly of ["staff", "platform", "webhooks", "sla", "overview"]) expect(set.has(adminOnly), `${d.key}: ${adminOnly}`).toBe(false);
    }
  });

  it("money screens are for Accounts; network screens are not", () => {
    expect([...departmentWorkspaces(DEPARTMENTS.accounts)].sort()).toEqual(["accounts", "audit", "billing", "chat", "kpi", "revenue", "summary"]);
    for (const d of ["noc", "engineering", "support", "planning", "field"] as const) {
      expect(departmentWorkspaces(DEPARTMENTS[d]).has("accounts")).toBe(false);
      expect(departmentWorkspaces(DEPARTMENTS[d]).has("revenue")).toBe(false);
    }
    expect(departmentWorkspaces(DEPARTMENTS.support).has("nms")).toBe(false);
    expect(departmentWorkspaces(DEPARTMENTS.engineering).has("billing")).toBe(false);
  });
});
