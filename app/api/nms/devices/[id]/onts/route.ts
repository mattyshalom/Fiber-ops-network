import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";
import { refreshOntsNow } from "@/lib/nms/onts";

type Context = { params: Promise<{ id: string }> };
const WEAK = -27; const CRITICAL = -28;

/**
 * GET /api/nms/devices/:id/onts?status=&cause=&light=&unmatched=1&pon=&q=&limit=&offset=
 * The OLT's ONTs (docs/p7-nms.md §26): a summary, per PON port, and a filtered list.
 * Customer names only for NOC, support and administrators.
 */
export async function GET(request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const device = await prisma.nmsDevice.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, kind: true } });
  if (!device) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim();
  const status = url.searchParams.get("status");
  const cause = url.searchParams.get("cause");
  const light = url.searchParams.get("light");
  const pon = Number(url.searchParams.get("pon"));
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit")) || 100));
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);

  const where: Prisma.NmsOntWhereInput = {
    deviceId: id, status: { not: "REMOVED" },
    ...(status === "ONLINE" || status === "OFFLINE" ? { status } : {}),
    ...(cause === "LOS" || cause === "DYING_GASP" ? { status: "OFFLINE", lastDownCause: cause } : {}),
    ...(light === "weak" ? { status: "ONLINE", rxDbm: { lte: WEAK } } : light === "critical" ? { status: "ONLINE", rxDbm: { lte: CRITICAL } } : {}),
    ...(url.searchParams.get("unmatched") === "1" ? { customerId: null } : {}),
    ...(url.searchParams.has("pon") && Number.isFinite(pon) ? { ponIfIndex: pon } : {}),
    ...(q ? { OR: [{ serial: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }, { customer: { OR: [{ name: { contains: q, mode: "insensitive" } }, { accountRef: { contains: q, mode: "insensitive" } }] } }] } : {}),
  };
  const [rows, total, counts, ports, names, lastRead] = await Promise.all([
    prisma.nmsOnt.findMany({ where, orderBy: light ? [{ rxDbm: "asc" }] : [{ ponIfIndex: "asc" }, { ontId: "asc" }], skip: offset, take: limit,
      select: { id: true, ponIfIndex: true, ontId: true, serial: true, description: true, status: true, statusSince: true, lastDownCause: true, lastDownCode: true, rxDbm: true, txDbm: true, temperatureC: true, lightAt: true, matchedBy: true, customer: { select: { id: true, accountRef: true, name: true } } } }),
    prisma.nmsOnt.count({ where }),
    prisma.$queryRaw<Array<Record<string, bigint>>>`
      SELECT count(*) AS total, count(*) FILTER (WHERE status = 'ONLINE') AS online, count(*) FILTER (WHERE status = 'OFFLINE') AS offline,
        count(*) FILTER (WHERE status = 'OFFLINE' AND "lastDownCause" = 'LOS') AS los, count(*) FILTER (WHERE status = 'OFFLINE' AND "lastDownCause" = 'DYING_GASP') AS "dyingGasp",
        count(*) FILTER (WHERE status = 'ONLINE' AND "rxDbm" <= ${WEAK}) AS weak, count(*) FILTER (WHERE status = 'ONLINE' AND "rxDbm" <= ${CRITICAL}) AS critical, count("customerId") AS matched
      FROM "NmsOnt" WHERE "deviceId" = ${id}::uuid AND status <> 'REMOVED'`,
    prisma.$queryRaw<Array<{ pon: number; total: bigint; online: bigint; offline: bigint; los: bigint; worst: number | null }>>`
      SELECT "ponIfIndex" AS pon, count(*) AS total, count(*) FILTER (WHERE status = 'ONLINE') AS online, count(*) FILTER (WHERE status = 'OFFLINE') AS offline,
        count(*) FILTER (WHERE status = 'OFFLINE' AND "lastDownCause" = 'LOS') AS los, min("rxDbm") FILTER (WHERE status = 'ONLINE') AS worst
      FROM "NmsOnt" WHERE "deviceId" = ${id}::uuid AND status <> 'REMOVED' GROUP BY 1 ORDER BY 1`,
    prisma.nmsInterface.findMany({ where: { deviceId: id }, select: { ifIndex: true, name: true, alias: true } }),
    prisma.nmsWorkerState.findMany({ where: { key: { in: [`ont.status.${id}`, `ont.light.${id}`, `ont.config.${id}`] } }, select: { key: true, value: true } }),
  ]);
  const portName = new Map(names.map((n) => [n.ifIndex, n.name || n.alias || `PON ${n.ifIndex}`]));
  const c = counts[0] ?? {};
  const showCustomers = !["ENGINEER", "NETWORK_PLANNER", "FIELD_SUPERVISOR"].includes(session.role);
  const read = (k: string) => lastRead.find((r) => r.key === `ont.${k}.${id}`)?.value ?? null;
  return NextResponse.json({
    isOlt: device.kind === "OLT",
    lastRead: { status: read("status"), light: read("light"), config: read("config") },
    summary: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Number(v)])),
    pons: ports.map((p) => ({ ifIndex: p.pon, name: portName.get(p.pon) ?? `PON ${p.pon}`, total: Number(p.total), online: Number(p.online), offline: Number(p.offline), los: Number(p.los), worstRx: p.worst })),
    total,
    onts: rows.map((o) => ({ ...o, port: portName.get(o.ponIfIndex) ?? `PON ${o.ponIfIndex}`, customer: o.customer ? { id: o.customer.id, accountRef: o.customer.accountRef, name: showCustomers ? o.customer.name : null } : null })),
  });
}

/**
 * POST /api/nms/devices/:id/onts — "Refresh now": the poller reads this OLT's ONT status, light and
 * serials/descriptions within seconds instead of waiting for the next scheduled read (NOC and
 * administrators). Read-only towards the OLT.
 */
export async function POST(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const device = await prisma.nmsDevice.findFirst({ where: { id, organizationId: session.organizationId, kind: "OLT" }, select: { id: true } });
  if (!device) return NextResponse.json({ error: "OLT not found." }, { status: 404 });
  await refreshOntsNow(id);
  return NextResponse.json({ ok: true });
}
