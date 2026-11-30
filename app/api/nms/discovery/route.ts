import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms } from "@/lib/nms/api";
import { duplicateSerials, needsAttentionWhere, syncDiscoveryAlarm, vendorFromSerial } from "@/lib/nms/onu-discovery";
import { profileFor, refreshOntsNow } from "@/lib/nms/onts";
import { prisma } from "@/lib/prisma";

/**
 * ONU discovery (docs/p13-operations-platform-plan.md T2). Reads only: nothing here changes an OLT.
 *   GET   OLTs and whether their waiting list can be read; ONUs waiting unregistered; new ONTs
 *         with no customer; duplicate serials; the ONT list's history (registered, replaced,
 *         moved, removed).
 *   POST  { action: "dismiss", id, note? } | { action: "restore", id }
 *         { action: "intend", id, customerId | null }   who a waiting ONU is for (provisioning, T5)
 *         { action: "refresh", deviceId }               read the OLT's lists now
 */
const LIFECYCLE = ["REGISTERED", "SERIAL_CHANGED", "MOVED", "REMOVED"];
const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("dismiss"), id: z.uuid(), note: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal("restore"), id: z.uuid() }),
  z.object({ action: z.literal("intend"), id: z.uuid(), customerId: z.uuid().nullable() }),
  z.object({ action: z.literal("refresh"), deviceId: z.uuid() }),
]);

export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const org = session.organizationId;
  const [olts, discoveries, events, duplicates, ports] = await Promise.all([
    prisma.nmsDevice.findMany({ where: { organizationId: org, kind: "OLT" }, select: { id: true, name: true, kind: true, vendor: true, sysObjectId: true, state: true }, orderBy: { name: "asc" } }),
    prisma.ontDiscovery.findMany({
      where: { organizationId: org, OR: [{ stage: "UNREGISTERED" }, { stage: "REGISTERED", updatedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } }, { reviewedAt: null, stage: "REGISTERED" }] },
      orderBy: [{ lastSeenAt: "desc" }], take: 300,
      select: { id: true, deviceId: true, serial: true, source: true, stage: true, ponIfIndex: true, findIndex: true, findState: true, vendorCode: true, model: true, firmware: true, loid: true,
        firstSeenAt: true, lastSeenAt: true, reviewedAt: true, reviewNote: true, device: { select: { name: true } },
        intendedCustomer: { select: { id: true, accountRef: true, name: true } },
        ont: { select: { id: true, ponIfIndex: true, ontId: true, status: true, rxDbm: true, description: true, customer: { select: { id: true, accountRef: true, name: true } } } } },
    }),
    prisma.nmsOntEvent.findMany({ where: { organizationId: org, kind: { in: LIFECYCLE } }, orderBy: { id: "desc" }, take: 100,
      select: { id: true, kind: true, at: true, detail: true, ont: { select: { id: true, serial: true, ponIfIndex: true, ontId: true, device: { select: { id: true, name: true } }, customer: { select: { accountRef: true, name: true } } } } } }),
    duplicateSerials(org),
    prisma.nmsInterface.findMany({ where: { organizationId: org, device: { kind: "OLT" } }, select: { deviceId: true, ifIndex: true, name: true } }),
  ]);
  const portName = (deviceId: string, ifIndex: number | null) => (ifIndex === null ? null : ports.find((p) => p.deviceId === deviceId && p.ifIndex === ifIndex)?.name ?? `PON ${ifIndex}`);
  const lastRead = new Map((await prisma.nmsWorkerState.findMany({ where: { key: { in: olts.flatMap((o) => [`ont.discover.${o.id}`, `ont.discovery.since.${o.id}`]) } } })).map((w) => [w.key, w.value]));
  const attention = (d: (typeof discoveries)[number]) => !d.reviewedAt && (d.stage === "UNREGISTERED" || (d.stage === "REGISTERED" && !!d.ont && !d.ont.customer && d.ont.status !== "REMOVED"));
  return NextResponse.json({
    olts: olts.map((o) => {
      const profile = profileFor(o);
      return { id: o.id, name: o.name, state: o.state, make: profile?.vendor ?? o.vendor ?? null, waitingList: !!profile?.autofind, newOnts: !!profile,
        lastRead: lastRead.get(`ont.discover.${o.id}`) ?? null, watchingSince: lastRead.get(`ont.discovery.since.${o.id}`) ?? null };
    }),
    discoveries: discoveries.map((d) => ({
      ...d, maker: vendorFromSerial(d.serial).name, port: portName(d.deviceId, d.ont?.ponIfIndex ?? d.ponIfIndex), needsAttention: attention(d),
    })),
    duplicates: duplicates.map((g) => ({ serial: g.serial, onts: g.onts.map((o) => ({ id: o.id, device: o.device.name, deviceId: o.device.id, port: portName(o.device.id, o.ponIfIndex), ontId: o.ontId, status: o.status, seenAt: o.seenAt, customer: o.customer })) })),
    history: events.map((e) => ({ id: String(e.id), kind: e.kind, at: e.at, detail: e.detail, serial: e.ont.serial, device: e.ont.device.name, deviceId: e.ont.device.id, port: portName(e.ont.device.id, e.ont.ponIfIndex), ontId: e.ont.ontId, customer: e.ont.customer })),
    attention: await prisma.ontDiscovery.count({ where: needsAttentionWhere(org) }),
  });
}

export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const parsed = postSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Unknown discovery action." }, { status: 400 });
  const input = parsed.data;
  const org = session.organizationId;

  if (input.action === "refresh") {
    const device = await prisma.nmsDevice.findFirst({ where: { id: input.deviceId, organizationId: org, kind: "OLT" }, select: { id: true } });
    if (!device) return NextResponse.json({ error: "OLT not found." }, { status: 404 });
    await refreshOntsNow(device.id);
    return NextResponse.json({ ok: true });
  }

  const d = await prisma.ontDiscovery.findFirst({ where: { id: input.id, organizationId: org }, select: { id: true, serial: true, deviceId: true, device: { select: { id: true, organizationId: true, name: true } } } });
  if (!d) return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (input.action === "intend") {
    if (input.customerId && !(await prisma.customer.findFirst({ where: { id: input.customerId, organizationId: org }, select: { id: true } }))) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
    await prisma.ontDiscovery.update({ where: { id: d.id }, data: { intendedCustomerId: input.customerId } });
  } else {
    const dismiss = input.action === "dismiss";
    await prisma.$transaction([
      prisma.ontDiscovery.update({ where: { id: d.id }, data: dismiss ? { reviewedAt: new Date(), reviewedById: session.id, reviewNote: input.note || null } : { reviewedAt: null, reviewedById: null, reviewNote: null } }),
      prisma.auditEvent.create({ data: { organizationId: org, actorId: session.id, action: dismiss ? "ONU_DISCOVERY_DISMISSED" : "ONU_DISCOVERY_RESTORED", entityType: "OntDiscovery", entityId: d.id,
        details: { label: `${d.serial} on ${d.device.name}`, searchText: `${d.serial} ${d.device.name} ${dismiss ? input.note ?? "" : ""}` } } }),
    ]);
  }
  await syncDiscoveryAlarm(d.device);
  return NextResponse.json({ ok: true });
}
