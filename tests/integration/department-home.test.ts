import { beforeAll, describe, expect, it } from "vitest";
import { GET as home } from "@/app/api/department/home/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, signInAs } from "./helpers";

/** Department dashboards (2026-12-03): each role's home, from the records, through the API. */
let a: Awaited<ReturnType<typeof createOrg>>;
type Home = { department: string; name: string; sections: Array<{ title: string; figures: Array<{ label: string; value: number | string; open?: string }>; list?: { rows: Array<{ text: string }> } }> };
const get = async () => readJson<Home>((await home())!);
const figure = (h: Home, label: string) => h.sections.flatMap((s) => s.figures).find((f) => f.label === label);

beforeAll(async () => {
  a = await createOrg("Departments");
  const past = new Date(Date.now() - 3 * 3_600_000);
  await prisma.fieldJob.createMany({ data: [
    { organizationId: a.id, kind: "MAINTENANCE", title: "Fix FAT 12", status: "ASSIGNED", assignedToId: a.users.ENGINEER.id, scheduledAt: past },
    { organizationId: a.id, kind: "INSTALL", title: "Install Ada", status: "OPEN" },
    { organizationId: a.id, kind: "MAINTENANCE", title: "Someone else's", status: "ASSIGNED", assignedToId: a.users.NOC_ENGINEER.id },
  ] });
  const customer = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `D-${a.tag}`, name: "Chi Eze" } });
  await prisma.supportTicket.create({ data: { organizationId: a.id, customerId: customer.id, category: "SLOW", subject: "Slow evenings", status: "OPEN" } });
  await prisma.serviceRequest.create({ data: { organizationId: a.id, name: "Bola", phone: "0803", address: "12 Alagbole Rd", stage: "NEW" } });
});

describe("department dashboards", () => {
  it("engineering: my own jobs only, overdue flagged", async () => {
    await signInAs(a.users.ENGINEER);
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.body.department).toBe("engineering");
    expect(figure(r.body, "Open")).toMatchObject({ value: 1, open: "jobs" });
    expect(figure(r.body, "Overdue")?.value).toBe(1);
    expect(r.body.sections[0].list?.rows.map((x) => x.text)).toEqual(["Fix FAT 12"]);
  });

  it("field supervisor: jobs waiting for a technician and overdue", async () => {
    await signInAs(a.users.FIELD_SUPERVISOR);
    const r = await get();
    expect(r.body.department).toBe("field");
    expect(figure(r.body, "Not assigned")?.value).toBe(1);
    expect(figure(r.body, "With technicians")?.value).toBe(2);
    expect(figure(r.body, "Overdue")?.value).toBe(1);
  });

  it("support: tickets and new requests; NOC: field jobs; planning: surveys", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const s = await get();
    expect(s.body.department).toBe("support");
    expect(figure(s.body, "Open tickets")).toMatchObject({ value: 1, open: "desk" });
    expect(figure(s.body, "New connection requests")).toMatchObject({ value: 1, open: "requests" });
    await signInAs(a.users.NOC_ENGINEER);
    const n = await get();
    expect(n.body.department).toBe("noc");
    expect(figure(n.body, "Field jobs open")?.value).toBe(3);
    await signInAs(a.users.NETWORK_PLANNER);
    const p = await get();
    expect(p.body.department).toBe("planning");
    expect(figure(p.body, "Surveys to review")?.value).toBe(0);
  });

  it("administrators and Accounts have their own homes, not this one", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await home())!.status).toBe(404);
    await signInAs(a.users.ACCOUNTS);
    expect((await home())!.status).toBe(404);
  });
});
