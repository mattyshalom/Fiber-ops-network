import { beforeAll, describe, expect, it } from "vitest";
import { GET as audit } from "@/app/api/audit/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** The Accounts role's audit trail is the money side only (2026-12-03), enforced by the API. */
let a: Awaited<ReturnType<typeof createOrg>>;
type Page = { events: Array<{ action: string }> };
const list = async (q = "") => (await readJson<Page>((await audit(request(`/api/audit${q}`)))!)).body.events.map((e) => e.action).sort();

beforeAll(async () => {
  a = await createOrg("Finance audit");
  const ev = (action: string, entityType: string) => ({ organizationId: a.id, actorId: a.users.ORG_ADMIN.id, action, entityType, entityId: a.id, details: { label: action } });
  await prisma.auditEvent.createMany({ data: [ev("BILLING_ADJUSTMENT", "Customer"), ev("BILLING_DAY_CLOSED", "BillingDayClose"), ev("ASSET_CREATED", "Asset"), ev("USER_ROLE_CHANGED", "User")] });
});

describe("financial audit trail", () => {
  it("Accounts staff see only money actions, whatever they ask for", async () => {
    await signInAs(a.users.ACCOUNTS);
    expect(await list()).toEqual(["BILLING_ADJUSTMENT", "BILLING_DAY_CLOSED"]);
    expect(await list("?action=ASSET_CREATED")).toEqual(["BILLING_ADJUSTMENT", "BILLING_DAY_CLOSED"]);
    expect(await list("?action=BILLING_DAY_CLOSED")).toEqual(["BILLING_DAY_CLOSED"]);
  });

  it("administrators see everything, or the money side with scope=finance", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect(await list()).toEqual(["ASSET_CREATED", "BILLING_ADJUSTMENT", "BILLING_DAY_CLOSED", "USER_ROLE_CHANGED"]);
    expect(await list("?scope=finance")).toEqual(["BILLING_ADJUSTMENT", "BILLING_DAY_CLOSED"]);
  });
});
