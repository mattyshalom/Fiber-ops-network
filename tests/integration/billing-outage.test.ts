import { beforeAll, describe, expect, it } from "vitest";
import { GET as getNotices, POST as postNotices } from "@/app/api/incidents/[id]/notices/route";
import { PUT as putSettings } from "@/app/api/billing/outage/route";
import { deliverOutageNotices, planOutageNotices } from "@/lib/billing/outage";
import { saveWhatsApp } from "@/lib/billing/whatsapp";
import type { SmtpConfig } from "@/lib/mailer";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** Outage notices to the customers attached to an incident (docs/p9-billing.md §21). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const NOW = new Date("2026-11-24T10:00:00Z"); // 11:00 in Lagos
const min = (m: number) => new Date(NOW.getTime() + m * 60_000);
const wa: Array<{ to: string; name: string; vars: string[] }> = [];
const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  wa.push({ to: body.to, name: body.template.name, vars: body.template.components[0].parameters.map((p: { text: string }) => p.text) });
  return new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 });
}) as typeof fetch;
const mails: Array<{ to: string; subject: string; text: string }> = [];
const smtp: SmtpConfig = { host: "smtp.example.test", port: 587, secure: false, user: null, password: null, from: "noc@example.test" };
const deliver = () => deliverOutageNotices(100, { config: smtp, send: (async (_c: SmtpConfig, m: { to: string; subject: string; text: string }) => { mails.push(m); }) as never, fetcher, appUrl: "https://ops.example.test" });
const notices = (incidentId: string) => prisma.outageNotice.findMany({ where: { incidentId }, orderBy: { id: "asc" }, include: { customer: { select: { name: true } } } });
const incident = async (title: string, createdAt: Date, customers: string[], category: "CABLE_DAMAGE" | "OTHER" = "CABLE_DAMAGE") =>
  (await prisma.incident.create({ data: { organizationId: a.id, assetId: ids.asset, title, description: "x", category, severity: "HIGH", createdAt, customers: { create: customers.map((c) => ({ organizationId: a.id, customerId: ids[c] })) } } })).id;

beforeAll(async () => {
  a = await createOrg("Outage notices");
  ids.asset = (await prisma.asset.create({ data: { organizationId: a.id, code: `CL-${a.tag}`, name: "Closure", type: "CLOSURE", status: "INSTALLED", geometry: { type: "Point", coordinates: [3.6, 6.7] } } })).id;
  ids.ada = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `OA-${a.tag}`, name: "Ada Obi", phone: "0803 123 4567", whatsappOptIn: true } })).id;
  ids.bayo = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `OB-${a.tag}`, name: "Bayo Ade", email: "bayo@example.test" } })).id;
  ids.chi = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `OC-${a.tag}`, name: "Chi Eze" } })).id;
  await saveWhatsApp(a.id, { provider: "meta", meta: { accessToken: "test-token", phoneNumberId: "1098765432" }, templates: { outage: "fo_outage", restored: "fo_restored" } });
});

describe("settings", () => {
  it("are changed by administrators", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await putSettings(request("/x", { method: "PUT", body: { enabled: true } })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await putSettings(request("/x", { method: "PUT", body: { enabled: true, delayMinutes: 15, quietFrom: "21:00", quietTo: "07:00", restored: true, categories: ["CABLE_DAMAGE", "SERVICE_OUTAGE"] } })))!.status).toBe(200);
  });
});

describe("automatic notices", () => {
  it("wait for the delay, skip other kinds of incident, then tell each customer by WhatsApp or e-mail", async () => {
    ids.cut = await incident("Fibre cut", min(-10), ["ada", "bayo", "chi"]);
    ids.other = await incident("Router slow", min(-60), ["ada"], "OTHER");
    await planOutageNotices(NOW);
    expect(await notices(ids.cut)).toHaveLength(0); // only 10 minutes old
    await planOutageNotices(min(6));
    expect(await notices(ids.other)).toHaveLength(0);
    await deliver();
    const rows = await notices(ids.cut);
    expect(rows.map((r) => [r.customer.name, r.status, r.channel, r.detail])).toEqual([
      ["Ada Obi", "SENT", "WHATSAPP", null],
      ["Bayo Ade", "SENT", "EMAIL", "no WhatsApp consent"],
      ["Chi Eze", "NOT_SENT", null, "no WhatsApp consent; no e-mail address"],
    ]);
    expect(wa.at(-1)).toEqual({ to: "2348031234567", name: "fo_outage", vars: ["Ada", "a fibre cable fault", `https://ops.example.test/my/${a.id}`] });
    expect(mails.at(-1)).toMatchObject({ to: "bayo@example.test", subject: "We are working on a problem affecting your internet" });
    // Once only.
    await planOutageNotices(min(20));
    expect(await notices(ids.cut)).toHaveLength(3);
  });

  it("tell the customers who heard about it when it is fixed", async () => {
    await prisma.incident.update({ where: { id: ids.cut }, data: { status: "AWAITING_CUSTOMER" } });
    await planOutageNotices(min(30));
    await deliver();
    const restored = (await notices(ids.cut)).filter((n) => n.kind === "RESTORED");
    expect(restored.map((r) => [r.customer.name, r.status, r.channel]).sort()).toEqual([["Ada Obi", "SENT", "WHATSAPP"], ["Bayo Ade", "SENT", "EMAIL"]]);
    expect(wa.at(-1)!.name).toBe("fo_restored");
  });

  it("hold notices in quiet hours, and drop them if it is fixed by morning", async () => {
    const night = new Date("2026-11-24T22:00:00Z"); // 23:00 in Lagos
    ids.night = await incident("Night cut", new Date(night.getTime() - 3_600_000), ["ada"]);
    await planOutageNotices(night);
    expect(await notices(ids.night)).toHaveLength(0);
    await prisma.incident.update({ where: { id: ids.night }, data: { status: "RESOLVED" } });
    await planOutageNotices(new Date("2026-11-25T07:00:00Z")); // 08:00
    expect(await notices(ids.night)).toHaveLength(0); // never announced, so no "fixed" either
  });
});

describe("on the incident", () => {
  it("staff can notify at once, and turn it off (which stops what is waiting)", async () => {
    ids.manual = await incident("Cut, just opened", new Date(), ["ada", "bayo"], "OTHER");
    await signInAs(a.users.NOC_ENGINEER);
    expect((await postNotices(request("/x", { method: "POST", body: { action: "notify" } }), params({ id: ids.manual })))!.status).toBe(403);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const r = await readJson<{ notices: Array<{ status: string; manual: boolean }> }>(await postNotices(request("/x", { method: "POST", body: { action: "notify" } }), params({ id: ids.manual })));
    expect(r.body.notices.map((n) => [n.status, n.manual])).toEqual([["PENDING", true], ["PENDING", true]]);
    const off = await readJson<{ off: boolean; notices: Array<{ status: string; detail: string }> }>(await postNotices(request("/x", { method: "POST", body: { action: "off" } }), params({ id: ids.manual })));
    expect(off.body.off).toBe(true);
    expect(off.body.notices.every((n) => n.status === "NOT_SENT" && n.detail === "Turned off for this incident")).toBe(true);
    expect((await postNotices(request("/x", { method: "POST", body: { action: "notify" } }), params({ id: ids.manual })))!.status).toBe(400);
    expect(await prisma.auditEvent.count({ where: { entityId: ids.manual, action: { in: ["OUTAGE_NOTICE_SENT", "OUTAGE_NOTICES_OFF"] } } })).toBe(2);
  });

  it("shows what was sent to staff who can see the incident", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const r = await readJson<{ available: boolean; automatic: boolean; notices: Array<{ kind: string }> }>(await getNotices(request("/x"), params({ id: ids.cut })));
    expect(r.body).toMatchObject({ available: true, automatic: true });
    expect(r.body.notices.map((n) => n.kind)).toEqual(["OUTAGE", "OUTAGE", "OUTAGE", "RESTORED", "RESTORED"]);
  });
});
