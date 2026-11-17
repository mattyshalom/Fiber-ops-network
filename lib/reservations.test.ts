import { describe, expect, it, vi } from "vitest";
import { expirePortReservations } from "./reservations";
import { canReservePorts } from "./roles";

describe("port reservation roles", () => {
  it("lets sales staff hold capacity without granting topology edits", async () => {
    const { canEditTopology } = await import("./roles");
    expect(canReservePorts("CUSTOMER_SUPPORT")).toBe(true);
    expect(canEditTopology("CUSTOMER_SUPPORT")).toBe(false);
    expect(canReservePorts("NETWORK_PLANNER")).toBe(true);
    expect(canReservePorts("ENGINEER")).toBe(false);
  });
});

describe("expirePortReservations", () => {
  it("lapses only OPEN rows past expiry and audits each release", async () => {
    const now = new Date("2026-11-08T12:00:00Z");
    const stale = [
      { id: "r1", portNumber: 3, fat: { code: "FAT-01", name: "Fat 01" } },
      { id: "r2", portNumber: 5, fat: { code: "FAT-01", name: "Fat 01" } },
    ];
    const audits: unknown[] = [];
    const client = {
      portReservation: {
        findMany: vi.fn(async () => stale),
        updateMany: vi.fn(async ({ where }: { where: { id: string } }) => ({
          count: where.id === "r1" ? 1 : 0,
        })),
      },
      auditEvent: { create: vi.fn(async ({ data }: { data: unknown }) => { audits.push(data); }) },
    };
    // @ts-expect-error test double
    const expired = await expirePortReservations("org-1", client, now);
    expect(expired).toBe(1);
    expect(client.portReservation.findMany).toHaveBeenCalledWith({
      where: { organizationId: "org-1", status: "OPEN", expiresAt: { lt: now } },
      select: expect.anything(),
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "PORT_RESERVATION_EXPIRED" });
  });

  it("is idempotent when nothing is stale", async () => {
    const client = {
      portReservation: {
        findMany: vi.fn(async () => []),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      auditEvent: { create: vi.fn() },
    };
    // @ts-expect-error test double
    await expect(expirePortReservations("org-1", client)).resolves.toBe(0);
    expect(client.auditEvent.create).not.toHaveBeenCalled();
  });
});
