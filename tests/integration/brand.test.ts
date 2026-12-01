import { beforeAll, describe, expect, it } from "vitest";
import { GET, PUT } from "@/app/api/organization/brand/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Brand colour per organization (2026-11-30): administrators pick a preset; others cannot. */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const put = (body: unknown) => PUT(request("/x", { method: "PUT", body }));

beforeAll(async () => { a = await createOrg("Brand A"); b = await createOrg("Brand B"); });

describe("brand colour", () => {
  it("starts as ThinkNet blue and lists the presets", async () => {
    await signInAs(a.users.ENGINEER);
    const r = await readJson<{ current: string; presets: Array<{ key: string }> }>(await GET());
    expect(r.body.current).toBe("thinknet");
    expect(r.body.presets.length).toBeGreaterThanOrEqual(8);
  });

  it("only administrators change it, and only to a preset; other organizations keep theirs", async () => {
    expect((await put({ brandColor: "green" }))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await put({ brandColor: "#ff0000" }))!.status).toBe(400);
    expect((await put({ brandColor: "green" }))!.status).toBe(200);
    expect(((await prisma.organization.findUniqueOrThrow({ where: { id: a.id }, select: { settings: true } })).settings as { brandColor?: string }).brandColor).toBe("green");
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "ORGANIZATION_BRAND_COLOR" } })).toBe(1);
    await signInAs(b.users.ORG_ADMIN);
    expect((await readJson<{ current: string }>(await GET())).body.current).toBe("thinknet");
  });
});
