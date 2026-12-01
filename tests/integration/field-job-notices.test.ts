import { beforeAll, describe, expect, it } from "vitest";
import { POST as newJob } from "@/app/api/jobs/route";
import { PATCH as patchJob } from "@/app/api/jobs/[id]/route";
import { SEND_DELAY_MS, sendJobNotices } from "@/lib/jobs/notices";
import { syncRequestJobs } from "@/lib/jobs/service";
import type { ChannelSenders, OutgoingMessage } from "@/lib/nms/notify";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** Technicians told about their jobs on Telegram / e-mail (2026-12-01). Fake senders record the messages. */
let a: Awaited<ReturnType<typeof createOrg>>;
let bayo = "";
const sent: Array<{ channel: string; to: string; m: OutgoingMessage }> = [];
const senders: ChannelSenders = {
  TELEGRAM: async (to, m) => { sent.push({ channel: "TELEGRAM", to, m }); },
  EMAIL: async (to, m) => { sent.push({ channel: "EMAIL", to, m }); },
};
/** Send what is due as if `ms` had passed since now. */
const later = (ms = SEND_DELAY_MS + 1000) => sendJobNotices(senders, { now: new Date(Date.now() + ms), appUrl: "https://ops.isp.invalid", organizationId: a.id });
const body = (b: unknown, method = "POST") => request("/x", { method, body: b });

beforeAll(async () => {
  a = await createOrg("Job notices");
  bayo = (await prisma.user.create({ data: { organizationId: a.id, email: `bayo-${a.tag}@it.invalid`, displayName: "Bayo Engineer", role: "ENGINEER", passwordHash: "x" } })).id;
  // The engineer linked Telegram; Bayo did not (e-mail).
  await prisma.nmsAlertPreference.create({ data: { userId: a.users.ENGINEER.id, organizationId: a.id, telegramChatId: "700001" } });
});

describe("job notices", () => {
  it("a new job reaches its technician on Telegram after a minute, with a link that opens it", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ id: string }>(await newJob(body({ kind: "MAINTENANCE", title: "Check UPS at PoP 2", assignedToId: a.users.ENGINEER.id, scheduledAt: "2026-12-02T09:00:00.000Z", address: "PoP 2, Unity Estate" })));
    expect(r.status).toBe(201);
    expect(await sendJobNotices(senders, { organizationId: a.id })).toMatchObject({ sent: 0 }); // not yet: a minute first
    sent.length = 0;
    expect(await later()).toMatchObject({ sent: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: "TELEGRAM", to: "700001" });
    expect(sent[0].m.telegramHtml).toContain(`New job #${r.body.id}: Check UPS at PoP 2 (Wed 2 Dec, 10:00 · PoP 2, Unity Estate)`);
    expect(sent[0].m.telegramHtml).toContain(`https://ops.isp.invalid/field?job=${r.body.id}`);
    expect(await later()).toMatchObject({ sent: 0 }); // once
  });

  it("reassigning tells both, Bayo by e-mail; a dispatcher's own job is not announced to them", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const job = await prisma.fieldJob.findFirstOrThrow({ where: { organizationId: a.id, title: "Check UPS at PoP 2" } });
    expect((await patchJob(body({ assignedToId: bayo }, "PATCH"), params({ id: job.id.toString() })))!.status).toBe(200);
    sent.length = 0;
    expect(await later()).toMatchObject({ sent: 2 });
    expect(sent.map((x) => [x.channel, x.to, x.m.subject])).toEqual(expect.arrayContaining([
      ["TELEGRAM", "700001", `[FiberOps jobs] Taken off your list: job #${job.id} Check UPS at PoP 2`],
      ["EMAIL", `bayo-${a.tag}@it.invalid`, `[FiberOps jobs] New job #${job.id}: Check UPS at PoP 2 (Wed 2 Dec, 10:00 · PoP 2, Unity Estate)`],
    ]));
    // New time, then cancelled within the minute: Bayo hears only of the cancellation.
    expect((await patchJob(body({ scheduledAt: "2026-12-03T09:00:00.000Z" }, "PATCH"), params({ id: job.id.toString() })))!.status).toBe(200);
    expect((await patchJob(body({ cancel: true, reason: "UPS replaced by the vendor" }, "PATCH"), params({ id: job.id.toString() })))!.status).toBe(200);
    sent.length = 0;
    await later();
    expect(sent.map((x) => x.m.subject)).toEqual([`[FiberOps jobs] Cancelled: job #${job.id} Check UPS at PoP 2`]);
    expect(await prisma.fieldJobNotice.findFirst({ where: { jobId: job.id, kind: "RESCHEDULED" } })).toMatchObject({ status: "SKIPPED" });
    // A dispatcher assigning a job to themselves is not told.
    await signInAs(a.users.FIELD_SUPERVISOR);
    await newJob(body({ kind: "MAINTENANCE", title: "Own job", assignedToId: a.users.FIELD_SUPERVISOR.id }));
    expect(await prisma.fieldJobNotice.count({ where: { userId: a.users.FIELD_SUPERVISOR.id } })).toBe(0);
  });

  it("given and taken back within the minute: nothing is sent", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ id: string }>(await newJob(body({ kind: "MAINTENANCE", title: "Wrong person", assignedToId: a.users.ENGINEER.id })));
    await patchJob(body({ assignedToId: null }, "PATCH"), params({ id: r.body.id }));
    sent.length = 0;
    const res = await later();
    expect(sent).toEqual([]);
    expect(res.skipped).toBe(2);
  });

  it("quiet hours hold the message until they end; a day later it is dropped", async () => {
    await prisma.nmsAlertPreference.update({ where: { userId: a.users.ENGINEER.id }, data: { quietStart: "00:00", quietEnd: "23:59" } });
    await signInAs(a.users.NOC_ENGINEER);
    await newJob(body({ kind: "MAINTENANCE", title: "Night job", assignedToId: a.users.ENGINEER.id }));
    sent.length = 0;
    expect(await later()).toMatchObject({ sent: 0, held: 1 });
    await prisma.nmsAlertPreference.update({ where: { userId: a.users.ENGINEER.id }, data: { quietStart: null, quietEnd: null } });
    expect(await later()).toMatchObject({ sent: 1 });
    expect(sent[0].m.subject).toMatch(/New job #\d+: Night job/);
  });

  it("a notice more than a day old (the notifier was not running) is dropped, not sent late", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    await newJob(body({ kind: "MAINTENANCE", title: "Old news", assignedToId: a.users.ENGINEER.id }));
    sent.length = 0;
    expect(await later(25 * 3_600_000)).toMatchObject({ sent: 0, skipped: 1 });
    expect(sent).toEqual([]);
  });

  it("survey and installation jobs set on a connection request are announced too", async () => {
    const req = await prisma.serviceRequest.create({ data: { organizationId: a.id, name: "Chi Eze", phone: "08030000000", address: "5 Ring Road", stage: "SURVEY", surveyorId: bayo, surveyAt: new Date("2026-12-04T08:00:00Z") } });
    await syncRequestJobs(a.id, req.id, undefined, a.users.CUSTOMER_SUPPORT.id);
    sent.length = 0;
    await later();
    expect(sent.map((x) => [x.channel, x.m.subject])).toEqual([["EMAIL", expect.stringMatching(/New job #\d+: Survey: Chi Eze \(Fri 4 Dec, 09:00 · 5 Ring Road\)/)]]);
  });
});
