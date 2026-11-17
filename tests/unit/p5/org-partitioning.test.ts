import { describe, expect, it } from "vitest";
import { withOrgScope } from "@/lib/org-partitioning";

const session = { organizationId: "11111111-1111-4111-8111-111111111111" };

describe("withOrgScope", () => {
  it("adds the session organization to a where clause", () => {
    expect(withOrgScope(session, { status: "ACTIVE" })).toEqual({ status: "ACTIVE", organizationId: session.organizationId });
    expect(withOrgScope(session)).toEqual({ organizationId: session.organizationId });
  });

  it("overrides any organizationId supplied in the where clause", () => {
    const attacker = { organizationId: "22222222-2222-4222-8222-222222222222", status: "ACTIVE" };
    expect(withOrgScope(session, attacker).organizationId).toBe(session.organizationId);
  });

  it("refuses to build a query without an organization", () => {
    expect(() => withOrgScope({ organizationId: "" }, {})).toThrow();
  });
});
