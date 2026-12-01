import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { readAddressesNow } from "@/lib/ipam/collect";
import { classify, formatIp, parseIp, parsePrefix } from "@/lib/ipam/ip";
import { findProblems, PREFIX_USES, prefixSuggestions, prefixTree, routerPools, search, usedAddresses, vlanSightings } from "@/lib/ipam/service";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

/**
 * IP address management (docs/p13-operations-platform-plan.md T6). Records only: nothing here
 * changes a router.
 *   GET            prefixes (tree, use, utilisation), VLANs, problems, prefixes seen on routers
 *   GET ?q=…       one address, a network, or a word: everything known about it
 *   POST { action, … }   NOC staff and administrators:
 *     prefix-create { cidr, use, description?, siteAssetId?, vlanId?, gateway?, asn?, announced? }
 *     prefix-update { id, … }      prefix-delete { id }
 *     vlan-create { vid, name, description?, siteAssetId? }   vlan-update { id, … }   vlan-delete { id }
 *     assign { address, kind, customerId?, deviceId?, description? }   unassign { id }
 *     read-now { deviceId? }       read the routers' addresses, ARP tables and (MikroTik REST) DHCP leases and pools now
 */
const prefixFields = z.object({
  use: z.enum(PREFIX_USES), description: z.string().trim().max(200).nullable().optional(), siteAssetId: z.uuid().nullable().optional(), vlanId: z.uuid().nullable().optional(),
  gateway: z.string().trim().max(45).nullable().optional(), asn: z.number().int().min(1).max(4294967295).nullable().optional(), announced: z.boolean().optional(),
});
const vlanFields = z.object({ vid: z.number().int().min(1).max(4094), name: z.string().trim().min(1).max(60), description: z.string().trim().max(200).nullable().optional(), siteAssetId: z.uuid().nullable().optional() });
const schema = z.discriminatedUnion("action", [
  prefixFields.extend({ action: z.literal("prefix-create"), cidr: z.string().trim().max(60) }),
  prefixFields.partial().extend({ action: z.literal("prefix-update"), id: z.uuid() }),
  z.object({ action: z.literal("prefix-delete"), id: z.uuid() }),
  vlanFields.extend({ action: z.literal("vlan-create") }),
  vlanFields.partial().extend({ action: z.literal("vlan-update"), id: z.uuid() }),
  z.object({ action: z.literal("vlan-delete"), id: z.uuid() }),
  z.object({ action: z.literal("assign"), address: z.string().trim().max(45), kind: z.enum(["STATIC", "RESERVED", "GATEWAY"]), customerId: z.uuid().nullable().optional(), deviceId: z.uuid().nullable().optional(), description: z.string().trim().max(200).nullable().optional() }),
  z.object({ action: z.literal("unassign"), id: z.uuid() }),
  z.object({ action: z.literal("read-now"), deviceId: z.uuid().optional() }),
]);
/** The record's fields without the request's own keys. */
function fields<T extends Record<string, unknown>>(input: T, ...drop: string[]) {
  return Object.fromEntries(Object.entries(input).filter(([k]) => !["action", ...drop].includes(k)));
}

const prefixSelect = { id: true, cidr: true, use: true, description: true, siteAssetId: true, vlanId: true, gateway: true, asn: true, announced: true } as const;

export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const org = session.organizationId;
  const q = new URL(request.url).searchParams.get("q");
  const [prefixes, used] = await Promise.all([prisma.ipPrefix.findMany({ where: { organizationId: org }, select: prefixSelect }), usedAddresses(org)]);
  if (q !== null) {
    if (!q.trim()) return NextResponse.json({ within: [], results: [], truncated: false });
    return NextResponse.json(search(used, prefixes, q.slice(0, 100)));
  }
  const [vlans, sightings, suggestions, pops, assignments, devices, pools] = await Promise.all([
    prisma.ipVlan.findMany({ where: { organizationId: org }, orderBy: [{ vid: "asc" }], select: { id: true, vid: true, name: true, description: true, siteAssetId: true, _count: { select: { prefixes: true } } } }),
    vlanSightings(org),
    prefixSuggestions(org, prefixes),
    prisma.asset.findMany({ where: { organizationId: org, type: "POP" }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }),
    prisma.ipAssignment.findMany({ where: { organizationId: org }, orderBy: { address: "asc" }, select: { id: true, address: true, kind: true, description: true, updatedAt: true, customer: { select: { id: true, accountRef: true, name: true } }, device: { select: { id: true, name: true } } } }),
    prisma.nmsDevice.findMany({ where: { organizationId: org, OR: [{ snmpCredentials: { not: null } }, { cliProtocol: "REST", cliCredentials: { not: null } }] }, select: { id: true, name: true, cliProtocol: true, cliCredentials: true }, orderBy: { name: "asc" } }),
    routerPools(org, prefixes),
  ]);
  const reads = new Map((await prisma.nmsWorkerState.findMany({ where: { key: { in: devices.flatMap((d) => [`ipam.read.${d.id}`, `ipam.dhcp.${d.id}`]) } } })).map((w) => [w.key, w.value]));
  const recorded = new Set(vlans.map((v) => v.vid));
  return NextResponse.json({
    uses: PREFIX_USES,
    prefixes: prefixTree(prefixes, used),
    vlans: vlans.map((v) => ({ ...v, prefixes: v._count.prefixes, seenOn: sightings.get(v.vid) ?? [] })),
    vlanSuggestions: [...sightings.entries()].filter(([vid]) => !recorded.has(vid)).map(([vid, seenOn]) => ({ vid, seenOn })).sort((a, b) => a.vid - b.vid),
    assignments,
    problems: findProblems(prefixes, used, new Date(), pools),
    pools,
    suggestions,
    counts: { addresses: new Set(used.map((u) => u.address)).size, bySource: Object.fromEntries(["ASSIGNMENT", "SUBSCRIPTION", "SESSION", "INTERFACE", "ARP", "DHCP"].map((s) => [s, used.filter((u) => u.source === s).length])) },
    devices: devices.map(({ cliProtocol, cliCredentials, ...d }) => ({ ...d, lastRead: reads.get(`ipam.read.${d.id}`) ?? null, dhcp: cliProtocol === "REST" && !!cliCredentials, lastDhcpRead: reads.get(`ipam.dhcp.${d.id}`) ?? null })),
    pops,
  });
}

export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const org = session.organizationId;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  const input = parsed.data;
  const audit = (action: string, entityType: string, entityId: string, label: string, extra: Record<string, unknown> = {}) =>
    prisma.auditEvent.create({ data: { organizationId: org, actorId: session.id, action, entityType, entityId, details: { label, searchText: label, ...extra } as Prisma.InputJsonValue } });
  const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
  const checkRefs = async (v: { siteAssetId?: unknown; vlanId?: unknown; customerId?: unknown; deviceId?: unknown }) => {
    if (typeof v.siteAssetId === "string" && !(await prisma.asset.findFirst({ where: { id: v.siteAssetId, organizationId: org, type: "POP" }, select: { id: true } }))) return "PoP not found.";
    if (typeof v.vlanId === "string" && !(await prisma.ipVlan.findFirst({ where: { id: v.vlanId, organizationId: org }, select: { id: true } }))) return "VLAN not found.";
    if (typeof v.customerId === "string" && !(await prisma.customer.findFirst({ where: { id: v.customerId, organizationId: org }, select: { id: true } }))) return "Customer not found.";
    if (typeof v.deviceId === "string" && !(await prisma.nmsDevice.findFirst({ where: { id: v.deviceId, organizationId: org }, select: { id: true } }))) return "Device not found.";
    return null;
  };
  try {
    switch (input.action) {
      case "prefix-create": {
        const prefix = parsePrefix(input.cidr);
        if (!prefix) return bad("Write the network as 10.20.0.0/16 or 2001:db8::/32 (the network address, not a host in it).");
        const refError = await checkRefs(input); if (refError) return bad(refError, 404);
        if (input.gateway && !parseIp(input.gateway)) return bad("The gateway is not an IP address.");
        const rest = fields(input, "cidr");
        const row = await prisma.ipPrefix.create({ data: { organizationId: org, cidr: prefix.text, family: prefix.family, createdById: session.id, ...rest, announced: input.announced ?? false } as Prisma.IpPrefixUncheckedCreateInput, select: prefixSelect });
        await audit("IPAM_PREFIX_CREATED", "IpPrefix", row.id, `${row.cidr} (${row.use.toLowerCase()})`, { class: classify(prefix) });
        return NextResponse.json(row, { status: 201 });
      }
      case "prefix-update": {
        const row = await prisma.ipPrefix.findFirst({ where: { id: input.id, organizationId: org } });
        if (!row) return bad("Prefix not found.", 404);
        const refError = await checkRefs(input); if (refError) return bad(refError, 404);
        if (typeof input.gateway === "string" && input.gateway && !parseIp(input.gateway)) return bad("The gateway is not an IP address.");
        const rest = fields(input, "id");
        const updated = await prisma.ipPrefix.update({ where: { id: row.id }, data: rest as Prisma.IpPrefixUncheckedUpdateInput, select: prefixSelect });
        await audit("IPAM_PREFIX_UPDATED", "IpPrefix", row.id, row.cidr, { changes: rest });
        return NextResponse.json(updated);
      }
      case "prefix-delete": {
        const row = await prisma.ipPrefix.findFirst({ where: { id: input.id, organizationId: org } });
        if (!row) return bad("Prefix not found.", 404);
        await prisma.ipPrefix.delete({ where: { id: row.id } });
        await audit("IPAM_PREFIX_DELETED", "IpPrefix", row.id, row.cidr);
        return NextResponse.json({ ok: true });
      }
      case "vlan-create": {
        const refError = await checkRefs(input); if (refError) return bad(refError, 404);
        if (await prisma.ipVlan.findFirst({ where: { organizationId: org, vid: input.vid, siteAssetId: input.siteAssetId ?? null } })) return bad(`VLAN ${input.vid} is already recorded${input.siteAssetId ? " at this PoP" : ""}.`, 409);
        const rest = fields(input);
        const row = await prisma.ipVlan.create({ data: { organizationId: org, ...rest } as Prisma.IpVlanUncheckedCreateInput });
        await audit("IPAM_VLAN_CREATED", "IpVlan", row.id, `VLAN ${row.vid} ${row.name}`);
        return NextResponse.json(row, { status: 201 });
      }
      case "vlan-update": {
        const row = await prisma.ipVlan.findFirst({ where: { id: input.id, organizationId: org } });
        if (!row) return bad("VLAN not found.", 404);
        const refError = await checkRefs(input); if (refError) return bad(refError, 404);
        const rest = fields(input, "id");
        const updated = await prisma.ipVlan.update({ where: { id: row.id }, data: rest as Prisma.IpVlanUncheckedUpdateInput });
        await audit("IPAM_VLAN_UPDATED", "IpVlan", row.id, `VLAN ${updated.vid} ${updated.name}`, { changes: rest });
        return NextResponse.json(updated);
      }
      case "vlan-delete": {
        const row = await prisma.ipVlan.findFirst({ where: { id: input.id, organizationId: org } });
        if (!row) return bad("VLAN not found.", 404);
        await prisma.ipVlan.delete({ where: { id: row.id } });
        await audit("IPAM_VLAN_DELETED", "IpVlan", row.id, `VLAN ${row.vid} ${row.name}`);
        return NextResponse.json({ ok: true });
      }
      case "assign": {
        const ip = parseIp(input.address);
        if (!ip) return bad("That is not an IP address.");
        const refError = await checkRefs(input); if (refError) return bad(refError, 404);
        const address = formatIp(ip);
        const taken = await prisma.ipAssignment.findFirst({ where: { organizationId: org, address }, select: { id: true } });
        if (taken) return bad(`${address} is already recorded. Remove that record first.`, 409);
        const row = await prisma.ipAssignment.create({ data: { organizationId: org, address, family: ip.family, kind: input.kind, customerId: input.customerId ?? null, deviceId: input.deviceId ?? null, description: input.description ?? null, createdById: session.id } });
        await audit("IPAM_ADDRESS_ASSIGNED", "IpAssignment", row.id, `${address} ${input.kind.toLowerCase()}${input.description ? ` · ${input.description}` : ""}`, { customerId: input.customerId ?? null, deviceId: input.deviceId ?? null });
        return NextResponse.json(row, { status: 201 });
      }
      case "unassign": {
        const row = await prisma.ipAssignment.findFirst({ where: { id: input.id, organizationId: org } });
        if (!row) return bad("Address record not found.", 404);
        await prisma.ipAssignment.delete({ where: { id: row.id } });
        await audit("IPAM_ADDRESS_RELEASED", "IpAssignment", row.id, `${row.address} released`, { customerId: row.customerId, deviceId: row.deviceId });
        return NextResponse.json({ ok: true });
      }
      case "read-now":
        return NextResponse.json({ devices: await readAddressesNow(org, input.deviceId) });
    }
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return bad("That prefix is already recorded.", 409);
    throw error;
  }
}
