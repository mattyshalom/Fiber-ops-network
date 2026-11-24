import { beforeAll, describe, expect, it } from "vitest";
import { GET as cutoverStatus, POST as cutoverCommands } from "@/app/api/billing/import/cutover/route";
import { POST as importRoute } from "@/app/api/billing/import/route";
import { ntHash } from "@/lib/billing/nt-hash";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** P9 B6: importing existing PPPoE subscribers with their own passwords, and switching them to RADIUS (docs/p9-billing.md §19). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const T = () => a.tag;
const exportText = () => `# RouterOS 7.16.1
/ppp secret
add comment="Ada Obi" name=imp-ada-${T()} password=AdaPass#1 profile=Net-Starter \\
    remote-address=100.64.7.7 service=pppoe
add name=imp-bayo-${T()} password=BayoPass2 profile=net_plus service=pppoe
add disabled=yes name=imp-old-${T()} password=OldPass3 profile=Net-Starter service=pppoe
add name=imp-chi-${T()} password=ChiPass4 profile=Unknown-Profile service=pppoe
add name=imp-nopw-${T()} profile=Net-Starter service=pppoe
add name=imp-hs-${T()} password=x profile=Net-Starter service=l2tp
`;
const call = (body: Record<string, unknown>) => importRoute(request("/api/billing/import", { method: "POST", body: { format: "routeros", text: exportText(), defaultPaidUntil: "2026-12-31T22:59:59.000Z", ...body } }));
type Preview = { rows: Array<{ username: string; action: string; reason: string | null; status: string | null; plan: string | null }>; profiles: Array<{ key: string; label: string; planId: string | null }>; summary: { create: number; skip: number; errors: number } };

beforeAll(async () => {
  a = await createOrg("Import B6");
  ids.starter = (await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Starter", downloadKbps: 15000, uploadKbps: 15000, priceKobo: 1_375_000 } })).id;
  ids.plus = (await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } })).id;
});

describe("importing existing subscribers", () => {
  it("is for administrators", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await call({ action: "preview" }))!.status).toBe(403);
  });

  it("previews: matches profiles to plans, says what needs fixing, never returns passwords", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const res = await readJson<Preview>(await call({ action: "preview" }));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/AdaPass|BayoPass|OldPass|ChiPass/);
    expect(res.body.profiles.find((p) => p.label === "Net-Starter")?.planId).toBe(ids.starter);
    expect(res.body.profiles.find((p) => p.label === "net_plus")?.planId).toBe(ids.plus);
    const by = Object.fromEntries(res.body.rows.map((r) => [r.username.replace(`-${T()}`, ""), r]));
    expect(by["imp-ada"]).toMatchObject({ action: "CREATE", status: "ACTIVE", plan: "Net Starter" });
    expect(by["imp-old"]).toMatchObject({ action: "CREATE", status: "SUSPENDED" });
    expect(by["imp-chi"]).toMatchObject({ action: "ERROR", reason: 'Choose a plan for "Unknown-Profile"' });
    expect(by["imp-nopw"]).toMatchObject({ action: "ERROR", reason: "No password (export with show-sensitive)" });
    expect(by["imp-hs"]).toMatchObject({ action: "SKIP", reason: "Service l2tp (only PPPoE is imported)" });
    expect(res.body.summary).toEqual(expect.objectContaining({ create: 3, skip: 1, errors: 2 }));
  });

  it("imports with the same passwords, touches no router, and skips them the second time", async () => {
    const key = (await readJson<Preview>(await call({ action: "preview" }))).body.profiles.find((p) => p.label === "Unknown-Profile")!.key;
    const res = await readJson<{ created: number; customersCreated: number }>(await call({ action: "apply", mapping: { [key]: ids.plus } }));
    expect(res.body).toMatchObject({ created: 4, customersCreated: 4 });
    const ada = await prisma.subscription.findUniqueOrThrow({ where: { username: `imp-ada-${T()}` }, include: { customer: true } });
    expect(ada).toMatchObject({ ntHash: ntHash("AdaPass#1"), staticIp: "100.64.7.7", status: "ACTIVE", customer: { name: "Ada Obi", accountRef: `imp-ada-${T()}` } });
    // What FreeRADIUS will be told: the same password (as its hash), so the customer's device needs no change.
    expect(await prisma.$queryRaw`SELECT value FROM radius.radcheck WHERE username = ${`imp-ada-${T()}`} AND attribute = 'NT-Password'`).toEqual([{ value: `0x${ntHash("AdaPass#1")}` }]);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { username: `imp-old-${T()}` } })).status).toBe("SUSPENDED");
    expect(await prisma.radiusAction.count({ where: { organizationId: a.id } })).toBe(0); // nothing sent to routers
    const again = await readJson<Preview>(await call({ action: "preview", mapping: { [key]: ids.plus } }));
    expect(again.body.summary.create).toBe(0);
    expect(again.body.rows.find((r) => r.username === `imp-ada-${T()}`)?.reason).toBe("Already in the app");
  });

  it("imports a CSV with account numbers, paid-up dates and opening balances", async () => {
    const csv = `account,name,phone,username,password,plan,paid_until,balance\nTN-${T()},Dupe Ade,08051234567,csv-dupe-${T()},CsvPass5,Net Plus,2026-12-15,"5,000"\n`;
    const res = await readJson<{ created: number }>(await importRoute(request("/x", { method: "POST", body: { action: "apply", format: "csv", text: csv } })));
    expect(res.body.created).toBe(1);
    const s = await prisma.subscription.findUniqueOrThrow({ where: { username: `csv-dupe-${T()}` }, include: { customer: true } });
    expect(s).toMatchObject({ planId: ids.plus, customer: { accountRef: `TN-${T()}`, phone: "08051234567" } });
    expect(s.paidUntil!.toISOString()).toBe("2026-12-15T22:59:59.000Z"); // end of day, Lagos
    expect((await prisma.ledgerEntry.findFirstOrThrow({ where: { customerId: s.customerId } })).amountKobo).toBe(500_000);
  });
});

describe("switching to RADIUS", () => {
  it("shows who already logs in through RADIUS and gives the commands to move or undo", async () => {
    let st = await readJson<{ rows: Array<{ username: string; onRadius: boolean }>; onRadius: number }>(await cutoverStatus());
    expect(st.body.rows).toHaveLength(5);
    expect(st.body.onRadius).toBe(0);
    await prisma.$executeRaw`INSERT INTO radius.radpostauth (username, reply) VALUES (${`imp-ada-${T()}`}, 'Access-Accept')`;
    st = await readJson(await cutoverStatus());
    expect(st.body.rows.find((r) => r.username === `imp-ada-${T()}`)?.onRadius).toBe(true);
    const cmds = await readJson<{ move: string; undo: string }>(await cutoverCommands(request("/x", { method: "POST", body: { usernames: [`imp-bayo-${T()}`], mode: "NOW" } })));
    expect(cmds.body.move).toBe(`/ppp secret disable [find name="imp-bayo-${T()}"]\n/ppp active remove [find name="imp-bayo-${T()}"]`);
    expect(cmds.body.undo).toContain(`/ppp secret enable [find name="imp-bayo-${T()}"]`);
    expect((await cutoverCommands(request("/x", { method: "POST", body: { usernames: ['x"; /system reboot'] } })))!.status).toBe(400); // only real user names
  });
});
