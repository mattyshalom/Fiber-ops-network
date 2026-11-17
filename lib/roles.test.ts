import { describe, expect, it } from "vitest";
import {
  canEditTopology,
  canHandleEngineeringIncidents,
  canHandleNocIncidents,
  canManageIncidents,
  canReportIncidents,
  canReviewSurveys,
  canViewIncidentQueue,
  canWorkAssignedIncidents,
  canManageInventory,
  canViewInventory,
  isAdminRole,
} from "@/lib/roles";

describe("network roles", () => {
  it("grants record management only to organization and platform admins", () => {
    expect(isAdminRole("ORG_ADMIN")).toBe(true);
    expect(isAdminRole("PLATFORM_ADMIN")).toBe(true);
    expect(isAdminRole("NETWORK_PLANNER")).toBe(false);
    expect(isAdminRole("NOC_ENGINEER")).toBe(false);
    expect(isAdminRole("FIELD_SUPERVISOR")).toBe(false);
  });

  it("preserves topology creation access for non-admin editors", () => {
    expect(canEditTopology("NETWORK_PLANNER")).toBe(true);
    expect(canEditTopology("NOC_ENGINEER")).toBe(true);
    expect(canEditTopology("FIELD_SUPERVISOR")).toBe(true);
  });

  it("allows coordinators and administrators to review submitted surveys", () => {
    expect(canReviewSurveys("PLATFORM_ADMIN")).toBe(true);
    expect(canReviewSurveys("ORG_ADMIN")).toBe(true);
    expect(canReviewSurveys("NETWORK_PLANNER")).toBe(true);
    expect(canReviewSurveys("NOC_ENGINEER")).toBe(true);
    expect(canReviewSurveys("FIELD_SUPERVISOR")).toBe(false);
  });

  it("limits incident management to administrators and separates the incident teams", () => {
    expect(canManageIncidents("PLATFORM_ADMIN")).toBe(true);
    expect(canManageIncidents("ORG_ADMIN")).toBe(true);
    expect(canManageIncidents("NETWORK_PLANNER")).toBe(false);
    expect(canManageIncidents("NOC_ENGINEER")).toBe(false);
    expect(canReportIncidents("CUSTOMER_SUPPORT")).toBe(true);
    expect(canReportIncidents("ENGINEER")).toBe(false);
    expect(canHandleNocIncidents("NOC_ENGINEER")).toBe(true);
    expect(canHandleNocIncidents("ENGINEER")).toBe(false);
    expect(canHandleEngineeringIncidents("ENGINEER")).toBe(true);
    expect(canHandleEngineeringIncidents("NOC_ENGINEER")).toBe(false);
    expect(canViewIncidentQueue("CUSTOMER_SUPPORT")).toBe(true);
    expect(canViewIncidentQueue("NETWORK_PLANNER")).toBe(false);
    expect(canWorkAssignedIncidents("ENGINEER")).toBe(true);
    expect(canWorkAssignedIncidents("READ_ONLY")).toBe(false);
  });

  it("allows operational roles to view inventory and authorized roles to manage it", () => {
    expect(canViewInventory("ORG_ADMIN")).toBe(true);
    expect(canViewInventory("NETWORK_PLANNER")).toBe(true);
    expect(canViewInventory("NOC_ENGINEER")).toBe(true);
    expect(canViewInventory("FIELD_SUPERVISOR")).toBe(true);
    expect(canViewInventory("ENGINEER")).toBe(true);
    expect(canViewInventory("CUSTOMER_SUPPORT")).toBe(false);
    expect(canManageInventory("ORG_ADMIN")).toBe(true);
    expect(canManageInventory("NETWORK_PLANNER")).toBe(true);
    expect(canManageInventory("NOC_ENGINEER")).toBe(true);
    expect(canManageInventory("FIELD_SUPERVISOR")).toBe(true);
    expect(canManageInventory("ENGINEER")).toBe(false);
  });
});
