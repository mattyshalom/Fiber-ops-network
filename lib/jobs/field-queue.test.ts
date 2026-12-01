import { describe, expect, it } from "vitest";
import { isStale, makeAction, outcomeOf, pendingView, requestFor, waiting, type QueuedAction } from "@/lib/jobs/field-queue";

const U = "11111111-2222-4333-8444-555555555555";
const at = new Date("2026-12-01T10:42:00Z");
const move = (seq: number, status: "EN_ROUTE" | "ON_SITE", state: "waiting" | "failed" = "waiting") => ({ ...makeAction({ kind: "MOVE", jobId: "7", status }, U, seq, at), state }) as QueuedAction;

describe("offline job queue", () => {
  it("what an answer means: sent, try later, signed out, or refused", () => {
    expect([200, 201].map(outcomeOf)).toEqual(["sent", "sent"]);
    expect(["network", 0, 408, 429, 500, 502, 503, 504].map((s) => outcomeOf(s as number | "network"))).toEqual(Array(8).fill("retry"));
    expect(outcomeOf(401)).toBe("signed-out");
    expect([400, 403, 404, 409, 413, 415].map(outcomeOf)).toEqual(Array(6).fill("failed"));
  });

  it("requests carry the phone's id and the time the button was pressed", async () => {
    const m = move(1, "ON_SITE");
    const r = requestFor(m);
    expect(r.url).toBe("/api/jobs/7");
    expect(r.init.method).toBe("PATCH");
    expect((r.init.headers as Record<string, string>)["X-Offline-Id"]).toBe(m.id);
    expect(JSON.parse(r.init.body as string)).toEqual({ status: "ON_SITE", at: "2026-12-01T10:42:00.000Z" });
    const done = requestFor(makeAction({ kind: "COMPLETE", jobId: "7", body: { outcome: "Fixed", materials: [] } }, U, 2, at));
    expect(done.url).toBe("/api/jobs/7/complete");
    expect(JSON.parse(done.init.body as string)).toEqual({ outcome: "Fixed", materials: [], at: "2026-12-01T10:42:00.000Z" });
    const photo = requestFor(makeAction({ kind: "PHOTO", jobId: "7", photo: new Blob(["x"]), name: "a.jpg" }, U, 3, at));
    expect(photo.url).toBe("/api/jobs/7/photos");
    const form = photo.init.body as FormData;
    expect([form.get("at"), (form.get("file") as File).name]).toEqual(["2026-12-01T10:42:00.000Z", "a.jpg"]);
    expect(makeAction({ kind: "MOVE", jobId: "7", status: "EN_ROUTE" }, U, 1).id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("the job as the technician left it: unsent moves and finishing applied, photos counted, refusals counted", () => {
    const job = { id: "7", status: "ASSIGNED", outcome: null, _count: { photos: 1, materials: 0 } };
    const photo = makeAction({ kind: "PHOTO", jobId: "7", photo: new Blob(["x"]), name: "a.jpg" }, U, 3, at);
    const other = { ...move(9, "EN_ROUTE"), jobId: "8" } as QueuedAction;
    expect(pendingView(job, [move(2, "ON_SITE"), move(1, "EN_ROUTE"), photo, other])).toMatchObject({ status: "ON_SITE", unsent: 3, failed: 0, _count: { photos: 2 } });
    const finish = makeAction({ kind: "COMPLETE", jobId: "7", body: { outcome: "Spliced" } }, U, 4, at);
    expect(pendingView(job, [move(1, "EN_ROUTE"), finish])).toMatchObject({ status: "DONE", outcome: "Spliced" });
    // A refused move does not change what is shown; it is counted for the warning.
    expect(pendingView(job, [move(1, "EN_ROUTE", "failed")])).toMatchObject({ status: "ASSIGNED", unsent: 0, failed: 1 });
    expect(pendingView(job, [])).toEqual({ ...job, unsent: 0, failed: 0 });
  });

  it("sends in the order made, skipping refused ones; saved jobs are dropped after 14 days", () => {
    expect(waiting([move(3, "ON_SITE"), move(1, "EN_ROUTE"), move(2, "ON_SITE", "failed")]).map((a) => a.seq)).toEqual([1, 3]);
    const now = Date.parse("2026-12-15T12:00:00Z");
    expect([isStale("2026-12-01T13:00:00Z", now), isStale("2026-12-01T11:00:00Z", now)]).toEqual([false, true]);
  });
});
