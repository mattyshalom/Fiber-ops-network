import { randomUUID } from "node:crypto";
import { ConnectionStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Splicing by joint: every box where cables end (closure, dome, FDT, FAT, PoP/ODF), the cables at
 * each with where their other end goes and which side faces the PoP, and splicing core ranges in
 * one step. Splices are records only (proposed, then commissioned by an administrator); nothing is
 * sent to any device.
 */

export class SpliceError extends Error {
  constructor(message: string, public status = 400, public details?: unknown) { super(message); }
}

const pad = (n: number) => String(n).padStart(2, "0");
export type EndRow = {
  id: string; end: string; assetId: string | null; customerId: string | null;
  strand: { number: number; cableId: string };
  connectionSlot: { connection: { id: string; status: ConnectionStatus; assetId: string | null } } | null;
  _count: { splitterInput: number; splitterOutput: number };
};

export async function loadNetwork(organizationId: string) {
  const [boxes, cables, ends] = await Promise.all([
    prisma.asset.findMany({ where: { organizationId, type: { not: "CABLE" } }, select: { id: true, code: true, name: true, type: true, geometry: true, properties: true } }),
    prisma.asset.findMany({ where: { organizationId, type: "CABLE" }, select: { id: true, code: true, name: true, strandCount: true }, orderBy: { code: "asc" } }),
    prisma.fiberEndpoint.findMany({
      where: { organizationId },
      select: {
        id: true, end: true, assetId: true, customerId: true,
        strand: { select: { number: true, cableId: true } },
        connectionSlot: { select: { connection: { select: { id: true, status: true, assetId: true } } } },
        _count: { select: { splitterInput: true, splitterOutput: true } },
      },
    }) as Promise<EndRow[]>,
  ]);
  return { boxes, cables, ends };
}

export const endState = (e: EndRow) => e.customerId ? "customer"
  : e.connectionSlot ? (e.connectionSlot.connection.status === "COMMISSIONED" ? "commissioned" : "proposed")
  : e._count.splitterInput || e._count.splitterOutput ? "splitter" : "free";

/** Which end (A/B) of each cable sits at each box, and the box at each cable's other end. */
export function cableEnds(ends: EndRow[]) {
  const at = new Map<string, Map<string, string>>(); // cableId -> end -> assetId (most common)
  const tally = new Map<string, number>();
  for (const e of ends) {
    if (!e.assetId) continue;
    const k = `${e.strand.cableId}|${e.end}|${e.assetId}`;
    tally.set(k, (tally.get(k) ?? 0) + 1);
  }
  const best = new Map<string, { assetId: string; n: number }>();
  for (const [k, n] of tally) {
    const [cableId, end, assetId] = k.split("|");
    const key = `${cableId}|${end}`;
    if ((best.get(key)?.n ?? 0) < n) best.set(key, { assetId, n });
  }
  for (const [key, v] of best) {
    const [cableId, end] = key.split("|");
    if (!at.has(cableId)) at.set(cableId, new Map());
    at.get(cableId)!.set(end, v.assetId);
  }
  return at;
}

/** Hops from the PoP over the cable graph (PoPs and equipment placed in them are 0). */
export function hopsFromPop(boxes: Array<{ id: string; type: string; properties: unknown }>, at: Map<string, Map<string, string>>) {
  const adj = new Map<string, Set<string>>();
  for (const ends of at.values()) {
    const a = ends.get("A"), b = ends.get("B");
    if (!a || !b || a === b) continue;
    adj.set(a, (adj.get(a) ?? new Set()).add(b));
    adj.set(b, (adj.get(b) ?? new Set()).add(a));
  }
  const hops = new Map<string, number>();
  const queue: string[] = [];
  for (const box of boxes) {
    const p = (box.properties && typeof box.properties === "object" ? box.properties : {}) as Record<string, unknown>;
    if (box.type === "POP" || typeof p.popId === "string") { hops.set(box.id, 0); queue.push(box.id); }
  }
  while (queue.length) {
    const id = queue.shift()!;
    for (const next of adj.get(id) ?? []) if (!hops.has(next)) { hops.set(next, hops.get(id)! + 1); queue.push(next); }
  }
  return hops;
}

const pointOf = (g: unknown) => {
  const geo = g as { type?: string; coordinates?: number[] };
  return geo?.type === "Point" && Array.isArray(geo.coordinates) ? { lat: geo.coordinates[1], lng: geo.coordinates[0] } : null;
};

/** Every joint with the cables ending there, ordered outward from the PoP. */
export async function listJoints(organizationId: string) {
  const { boxes, cables, ends } = await loadNetwork(organizationId);
  const at = cableEnds(ends);
  const hops = hopsFromPop(boxes, at);
  const box = new Map(boxes.map((b) => [b.id, b]));
  const cable = new Map(cables.map((c) => [c.id, c]));
  const counts = new Map<string, Record<string, number>>(); // joint|cable -> state counts
  for (const e of ends) {
    if (!e.assetId) continue;
    const k = `${e.assetId}|${e.strand.cableId}`;
    const c = counts.get(k) ?? { free: 0, proposed: 0, commissioned: 0, customer: 0, splitter: 0 };
    c[endState(e)] += 1;
    counts.set(k, c);
  }
  const joints = new Map<string, Array<Record<string, unknown>>>();
  for (const [cableId, endsOf] of at) {
    for (const [end, assetId] of endsOf) {
      const other = endsOf.get(end === "A" ? "B" : "A");
      const otherBox = other ? box.get(other) : undefined;
      const c = cable.get(cableId);
      if (!c) continue;
      const h = hops.get(assetId), ho = other ? hops.get(other) : undefined;
      joints.set(assetId, [...(joints.get(assetId) ?? []), {
        cableId, code: c.code, name: c.name, strandCount: c.strandCount ?? 0, end,
        otherEnd: otherBox ? { id: otherBox.id, code: otherBox.code, type: otherBox.type } : null,
        fromPopSide: h !== undefined && ho !== undefined && ho < h,
        ...(counts.get(`${assetId}|${cableId}`) ?? { free: 0, proposed: 0, commissioned: 0, customer: 0, splitter: 0 }),
      }]);
    }
  }
  return {
    joints: [...joints.entries()].map(([id, cs]) => {
      const b = box.get(id);
      return {
        id, code: b?.code ?? "?", name: b?.name ?? "", type: b?.type ?? "", point: pointOf(b?.geometry), hops: hops.get(id) ?? null,
        cables: cs.sort((x, y) => Number(y.fromPopSide) - Number(x.fromPopSide) || String(x.code).localeCompare(String(y.code), undefined, { numeric: true })),
      };
    }).sort((a, b) => (a.hops ?? 999) - (b.hops ?? 999) || a.code.localeCompare(b.code, undefined, { numeric: true })),
    cables: cables.map((c) => {
      const e = at.get(c.id);
      return { id: c.id, code: c.code, name: c.name, strandCount: c.strandCount ?? 0, a: e?.get("A") ? box.get(e.get("A")!)?.code ?? null : null, b: e?.get("B") ? box.get(e.get("B")!)?.code ?? null : null };
    }),
  };
}

/** One joint: each core of each cable here with its state and partner, and the splices grouped into ranges. */
export async function jointDetail(organizationId: string, jointId: string) {
  const joint = await prisma.asset.findFirst({ where: { id: jointId, organizationId, type: { not: "CABLE" } }, select: { id: true, code: true, name: true, type: true } });
  if (!joint) throw new SpliceError("Joint not found.", 404);
  const here = await prisma.fiberEndpoint.findMany({
    where: { organizationId, assetId: jointId },
    select: {
      id: true, end: true, customerId: true,
      strand: { select: { number: true, cable: { select: { id: true, code: true } } } },
      connectionSlot: { select: { connection: { select: { id: true, status: true, assetId: true,
        endpointA: { select: { id: true, strand: { select: { number: true, cable: { select: { id: true, code: true } } } } } },
        endpointB: { select: { id: true, strand: { select: { number: true, cable: { select: { id: true, code: true } } } } } } } } } },
      _count: { select: { splitterInput: true, splitterOutput: true } },
    },
  });
  const cores = here.map((e) => {
    const conn = e.connectionSlot?.connection;
    const partner = conn ? (conn.endpointA.id === e.id ? conn.endpointB : conn.endpointA) : null;
    return {
      endpointId: e.id, cableId: e.strand.cable.id, number: e.strand.number,
      state: e.customerId ? "customer" : conn ? (conn.status === "COMMISSIONED" ? "commissioned" : "proposed") : e._count.splitterInput || e._count.splitterOutput ? "splitter" : "free",
      partner: partner ? `${partner.strand.cable.code} F${pad(partner.strand.number)}` : null,
    };
  }).sort((a, b) => a.cableId.localeCompare(b.cableId) || a.number - b.number);

  // Splices at this joint, grouped into runs of consecutive cores per cable pair and status.
  const conns = await prisma.fiberConnection.findMany({
    where: { organizationId, status: { in: ["PROPOSED", "COMMISSIONED"] }, OR: [{ assetId: jointId }, { endpointA: { assetId: jointId } }] },
    select: { id: true, status: true,
      endpointA: { select: { strand: { select: { number: true, cable: { select: { id: true, code: true } } } } } },
      endpointB: { select: { strand: { select: { number: true, cable: { select: { id: true, code: true } } } } } } },
  });
  const rows = conns.map((c) => {
    const [x, y] = [c.endpointA.strand, c.endpointB.strand].sort((p, q) => p.cable.code.localeCompare(q.cable.code) || p.number - q.number);
    return { id: c.id, status: c.status, a: x, b: y };
  }).sort((p, q) => p.status.localeCompare(q.status) || p.a.cable.code.localeCompare(q.a.cable.code) || p.b.cable.code.localeCompare(q.b.cable.code) || p.a.number - q.a.number);
  const groups: Array<{ status: string; cableA: { id: string; code: string }; cableB: { id: string; code: string }; ranges: string[]; count: number; ids: string[] }> = [];
  for (const r of rows) {
    let g = groups.find((x) => x.status === r.status && x.cableA.id === r.a.cable.id && x.cableB.id === r.b.cable.id);
    if (!g) { g = { status: r.status, cableA: r.a.cable, cableB: r.b.cable, ranges: [], count: 0, ids: [] }; groups.push(g); }
    g.count += 1; g.ids.push(r.id);
    const last = g.ranges[g.ranges.length - 1];
    const m = last?.match(/^F(\d+)(?:–F(\d+))? → F(\d+)(?:–F(\d+))?$/);
    if (m && Number(m[2] ?? m[1]) + 1 === r.a.number && Number(m[4] ?? m[3]) + 1 === r.b.number) {
      g.ranges[g.ranges.length - 1] = `F${m[1]}–F${pad(r.a.number)} → F${m[3]}–F${pad(r.b.number)}`;
    } else g.ranges.push(`F${pad(r.a.number)} → F${pad(r.b.number)}`);
  }
  return { joint, cores, groups };
}

export type ProposeInput = { jointId: string; cableAId: string; startA: number; cableBId: string; startB: number; count: number };

/** Propose `count` splices at a joint: cable A cores startA.. to cable B cores startB.., all or nothing. */
export async function proposeRange(organizationId: string, actorId: string, input: ProposeInput) {
  if (input.cableAId === input.cableBId) throw new SpliceError("Choose two different cables.");
  return prisma.$transaction(async (tx) => {
    const joint = await tx.asset.findFirst({ where: { id: input.jointId, organizationId, type: { not: "CABLE" } }, select: { id: true, code: true } });
    if (!joint) throw new SpliceError("Joint not found.", 404);
    const side = async (cableId: string, start: number) => {
      const cable = await tx.asset.findFirst({ where: { id: cableId, organizationId, type: "CABLE" }, select: { code: true } });
      if (!cable) throw new SpliceError("Cable not found.", 404);
      const rows = await tx.fiberEndpoint.findMany({
        where: { organizationId, assetId: joint.id, strand: { cableId, number: { gte: start, lt: start + input.count } } },
        select: { id: true, customerId: true, strand: { select: { number: true } }, connectionSlot: { select: { id: true } }, _count: { select: { splitterInput: true, splitterOutput: true } } },
      });
      if (!rows.length) throw new SpliceError(`${cable.code} does not end at ${joint.code}. Only cables that end here can be spliced here.`);
      const byNum = new Map(rows.map((r) => [r.strand.number, r]));
      const missing: number[] = [];
      const busy: string[] = [];
      const ids: string[] = [];
      for (let n = start; n < start + input.count; n += 1) {
        const r = byNum.get(n);
        if (!r) { missing.push(n); continue; }
        if (r.customerId || r.connectionSlot || r._count.splitterInput || r._count.splitterOutput) busy.push(`F${pad(n)}`);
        ids.push(r.id);
      }
      if (missing.length) throw new SpliceError(`${cable.code} has no core${missing.length > 1 ? "s" : ""} ${missing.slice(0, 5).map((n) => `F${pad(n)}`).join(", ")}${missing.length > 5 ? "…" : ""} at ${joint.code}.`);
      if (busy.length) throw new SpliceError(`${cable.code} ${busy.slice(0, 8).join(", ")}${busy.length > 8 ? ` and ${busy.length - 8} more` : ""} ${busy.length > 1 ? "are" : "is"} already spliced, on a splitter or a customer drop.`, 409, { cable: cable.code, busy });
      return { code: cable.code, ids };
    };
    const a = await side(input.cableAId, input.startA);
    const b = await side(input.cableBId, input.startB);
    const conns = a.ids.map((endpointAId, i) => ({ id: randomUUID(), organizationId, endpointAId, endpointBId: b.ids[i], assetId: joint.id, status: ConnectionStatus.PROPOSED }));
    await tx.fiberConnection.createMany({ data: conns });
    await tx.fiberConnectionEndpoint.createMany({ data: conns.flatMap((c) => [
      { organizationId, connectionId: c.id, endpointId: c.endpointAId, side: "A" as const },
      { organizationId, connectionId: c.id, endpointId: c.endpointBId, side: "B" as const },
    ]) });
    const range = (s: number) => input.count > 1 ? `F${pad(s)}–F${pad(s + input.count - 1)}` : `F${pad(s)}`;
    const label = `${a.code} ${range(input.startA)} ↔ ${b.code} ${range(input.startB)} at ${joint.code}`;
    await tx.auditEvent.createMany({ data: conns.map((c, i) => ({
      organizationId, actorId, action: "SPLICE_PROPOSED", entityType: "FiberConnection", entityId: c.id,
      details: { label: `${a.code} F${pad(input.startA + i)} ↔ ${b.code} F${pad(input.startB + i)}`, searchText: `${label} splice proposed`, batch: label,
        changes: { status: { from: "—", to: "PROPOSED" }, spliceLocation: { from: "—", to: joint.code } }, endpointAId: c.endpointAId, endpointBId: c.endpointBId, assetId: joint.id },
    })) });
    return { created: conns.length, label };
  });
}

/** Commission (administrators) or discard (editors) a group of proposed splices at a joint. */
export async function reviewGroup(organizationId: string, actorId: string, ids: string[], action: "commission" | "discard") {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.fiberConnection.findMany({ where: { organizationId, id: { in: ids }, status: "PROPOSED" }, select: { id: true } });
    if (!rows.length) throw new SpliceError("Those proposals were already reviewed. Refresh.", 409);
    const found = rows.map((r) => r.id);
    if (action === "commission") {
      await tx.fiberConnection.updateMany({ where: { id: { in: found } }, data: { status: "COMMISSIONED" } });
    } else {
      await tx.fiberConnectionEndpoint.deleteMany({ where: { connectionId: { in: found } } });
      await tx.fiberConnection.deleteMany({ where: { id: { in: found } } });
    }
    await tx.auditEvent.createMany({ data: found.map((id) => ({
      organizationId, actorId, action: action === "commission" ? "SPLICE_COMMISSIONED" : "SPLICE_DELETED", entityType: "FiberConnection", entityId: id,
      details: { label: action === "commission" ? "Splice commissioned (group)" : "Proposed splice discarded (group)", searchText: `splice ${action}`, changes: { status: { from: "PROPOSED", to: action === "commission" ? "COMMISSIONED" : "DELETED" } } },
    })) });
    return { count: found.length };
  });
}

// ---------------------------------------------------------------------------------------------
// Route a core: from a box (cable + core) to any other box, through the joints in between.

type Span = { cableId: string; code: string; strandCount: number; fromBox: string; toBox: string; endIn: string; endOut: string };

function endIndex(ends: EndRow[]) {
  const idx = new Map<string, EndRow>();
  for (const e of ends) idx.set(`${e.strand.cableId}|${e.strand.number}|${e.end}`, e);
  return idx;
}

/** Up to `limit` simple paths (fewest joints first) between two boxes over the cable graph. */
function findPaths(at: Map<string, Map<string, string>>, cables: Map<string, { code: string; strandCount: number | null }>, from: string, to: string, firstCableId?: string, limit = 3) {
  const out = new Map<string, Span[]>();
  for (const [cableId, ends] of at) {
    const a = ends.get("A"), b = ends.get("B");
    const c = cables.get(cableId);
    if (!a || !b || a === b || !c) continue;
    const base = { cableId, code: c.code, strandCount: c.strandCount ?? 0 };
    out.set(a, [...(out.get(a) ?? []), { ...base, fromBox: a, toBox: b, endIn: "A", endOut: "B" }]);
    out.set(b, [...(out.get(b) ?? []), { ...base, fromBox: b, toBox: a, endIn: "B", endOut: "A" }]);
  }
  const found: Span[][] = [];
  const walk = (box: string, path: Span[], seen: Set<string>) => {
    if (path.length > 20 || found.length >= 50) return;
    if (box === to && path.length) { found.push(path); return; }
    for (const span of out.get(box) ?? []) {
      if (!path.length && firstCableId && span.cableId !== firstCableId) continue;
      if (seen.has(span.toBox)) continue;
      walk(span.toBox, [...path, span], new Set([...seen, span.toBox]));
    }
  };
  walk(from, [], new Set([from]));
  return found.sort((x, y) => x.length - y.length).slice(0, limit);
}

export type RouteHop = { cableId: string; code: string; strandCount: number; fromBox: { id: string; code: string }; toBox: { id: string; code: string }; core: number; problem: string | null };

/**
 * Plan a core from `fromBox` (leaving on `cableId` core `core`, or any cable) to `toBox`.
 * `cores` optionally fixes the core per span (index = span) on the chosen path; otherwise the same
 * number is kept through each joint where it is free at both ends of the span, else the lowest free.
 */
export async function planRoute(organizationId: string, input: { fromBoxId: string; toBoxId: string; cableId?: string; core: number; cores?: number[]; pathIndex?: number }) {
  if (input.fromBoxId === input.toBoxId) throw new SpliceError("Choose two different boxes.");
  const { boxes, cables, ends } = await loadNetwork(organizationId);
  const box = new Map(boxes.map((b) => [b.id, b]));
  if (!box.has(input.fromBoxId) || !box.has(input.toBoxId)) throw new SpliceError("Box not found.", 404);
  const at = cableEnds(ends);
  const paths = findPaths(at, new Map(cables.map((c) => [c.id, c])), input.fromBoxId, input.toBoxId, input.cableId);
  if (!paths.length) throw new SpliceError(`No recorded cable path from ${box.get(input.fromBoxId)!.code} to ${box.get(input.toBoxId)!.code}${input.cableId ? " starting on that cable" : ""}. Check that the cables between them end at the boxes on the map.`);
  const idx = endIndex(ends);
  const stateOf = (cableId: string, n: number, end: string) => { const e = idx.get(`${cableId}|${n}|${end}`); return e ? endState(e) : "missing"; };
  // At the destination a core may end on a splitter's input: feeding that splitter is what the route is for.
  const feedsSplitter = (cableId: string, n: number, end: string) => { const e = idx.get(`${cableId}|${n}|${end}`); return !!e && !e.connectionSlot && !e.customerId && e._count.splitterInput > 0; };
  const options = paths.map((path, pi) => {
    let prev = input.core;
    const hops: RouteHop[] = path.map((span, i) => {
      const fixed = pi === (input.pathIndex ?? 0) ? input.cores?.[i] : undefined;
      const last = i === path.length - 1;
      const outOk = (n: number) => stateOf(span.cableId, n, span.endOut) === "free" || (last && feedsSplitter(span.cableId, n, span.endOut));
      const usable = (n: number) => n >= 1 && n <= span.strandCount && stateOf(span.cableId, n, span.endIn) === "free" && outOk(n);
      let core = fixed ?? (i === 0 ? input.core : usable(prev) ? prev : 0);
      if (!core) { for (let n = 1; n <= span.strandCount; n += 1) if (usable(n)) { core = n; break; } }
      const sIn = stateOf(span.cableId, core, span.endIn), sOut = stateOf(span.cableId, core, span.endOut);
      const problem = !core ? `${span.code} has no free core` : core > span.strandCount ? `${span.code} has only ${span.strandCount} cores`
        : sIn !== "free" ? `${span.code} F${pad(core)} is ${sIn} at ${box.get(span.fromBox)?.code}`
        : !outOk(core) ? `${span.code} F${pad(core)} is ${sOut} at ${box.get(span.toBox)?.code}` : null;
      prev = core || prev;
      return { cableId: span.cableId, code: span.code, strandCount: span.strandCount, fromBox: { id: span.fromBox, code: box.get(span.fromBox)?.code ?? "?" }, toBox: { id: span.toBox, code: box.get(span.toBox)?.code ?? "?" }, core, problem };
    });
    return { hops, splices: Math.max(0, hops.length - 1), ok: hops.every((h) => !h.problem) };
  });
  return { from: box.get(input.fromBoxId)!.code, to: box.get(input.toBoxId)!.code, options };
}

/** Propose every splice along a planned route, all or nothing (re-checked inside the transaction). */
export async function proposeRoute(organizationId: string, actorId: string, input: { fromBoxId: string; toBoxId: string; cableId?: string; core: number; cores: number[]; pathIndex: number }) {
  const plan = await planRoute(organizationId, input);
  const option = plan.options[input.pathIndex];
  if (!option) throw new SpliceError("That route is no longer available. Plan again.", 409);
  if (!option.ok) throw new SpliceError(option.hops.find((h) => h.problem)!.problem!, 409);
  if (option.hops.length < 2) throw new SpliceError(`${plan.from} and ${plan.to} are joined by one cable, so there is nothing to splice between them: the core already runs from one to the other.`);
  const label = `Core route ${plan.from} → ${plan.to}: ${option.hops.map((h) => `${h.code} F${pad(h.core)}`).join(" → ")}`;
  return prisma.$transaction(async (tx) => {
    const created: string[] = [];
    for (let i = 0; i < option.hops.length - 1; i += 1) {
      const h = option.hops[i], n = option.hops[i + 1];
      const joint = h.toBox.id;
      const find = (cableId: string, number: number) => tx.fiberEndpoint.findFirst({
        where: { organizationId, assetId: joint, customerId: null, strand: { cableId, number }, connectionSlot: null, splitterInput: { none: {} }, splitterOutput: { none: {} } }, select: { id: true } });
      const [ea, eb] = await Promise.all([find(h.cableId, h.core), find(n.cableId, n.core)]);
      if (!ea || !eb) throw new SpliceError(`A core on the route was taken meanwhile at ${h.toBox.code}. Plan again.`, 409);
      const id = randomUUID();
      await tx.fiberConnection.create({ data: { id, organizationId, endpointAId: ea.id, endpointBId: eb.id, assetId: joint, status: ConnectionStatus.PROPOSED } });
      await tx.fiberConnectionEndpoint.createMany({ data: [
        { organizationId, connectionId: id, endpointId: ea.id, side: "A" }, { organizationId, connectionId: id, endpointId: eb.id, side: "B" }] });
      await tx.auditEvent.create({ data: { organizationId, actorId, action: "SPLICE_PROPOSED", entityType: "FiberConnection", entityId: id,
        details: { label: `${h.code} F${pad(h.core)} ↔ ${n.code} F${pad(n.core)} at ${h.toBox.code}`, searchText: `${label} splice proposed`, batch: label,
          changes: { status: { from: "—", to: "PROPOSED" }, spliceLocation: { from: "—", to: h.toBox.code } }, endpointAId: ea.id, endpointBId: eb.id, assetId: joint } } });
      created.push(id);
    }
    return { created: created.length, label };
  });
}

/** Every core of a cable with where it goes: followed through proposed and commissioned splices both ways. */
export async function coreMap(organizationId: string, cableId: string) {
  const { boxes, cables, ends } = await loadNetwork(organizationId);
  const cable = cables.find((c) => c.id === cableId);
  if (!cable) throw new SpliceError("Cable not found.", 404);
  const box = new Map(boxes.map((b) => [b.id, b.code]));
  const code = new Map(cables.map((c) => [c.id, c.code]));
  const conns = await prisma.fiberConnection.findMany({ where: { organizationId, status: { in: ["PROPOSED", "COMMISSIONED"] } }, select: { endpointAId: true, endpointBId: true, status: true } });
  const partner = new Map<string, { id: string; status: string }>();
  for (const c of conns) { partner.set(c.endpointAId, { id: c.endpointBId, status: c.status }); partner.set(c.endpointBId, { id: c.endpointAId, status: c.status }); }
  const byId = new Map(ends.map((e) => [e.id, e]));
  const other = new Map<string, EndRow>();
  const byStrand = new Map<string, EndRow[]>();
  for (const e of ends) { const k = `${e.strand.cableId}|${e.strand.number}`; byStrand.set(k, [...(byStrand.get(k) ?? []), e]); }
  for (const list of byStrand.values()) if (list.length === 2) { other.set(list[0].id, list[1]); other.set(list[1].id, list[0]); }
  const where = (e: EndRow) => e.customerId ? "customer drop" : e._count.splitterInput ? "splitter input" : e._count.splitterOutput ? "splitter output" : null;
  const walk = (start: EndRow) => {
    const steps: string[] = [];
    let e: EndRow | undefined = start;
    let proposed = false;
    for (let guard = 0; e && guard < 60; guard += 1) {
      const here = e.assetId ? box.get(e.assetId) ?? "?" : "unplaced";
      const p = partner.get(e.id);
      if (!p) { steps.push(`${here}${where(e) ? ` (${where(e)})` : ""}`); break; }
      if (p.status === "PROPOSED") proposed = true;
      const next = byId.get(p.id);
      if (!next) break;
      steps.push(`${here} → ${code.get(next.strand.cableId)} F${pad(next.strand.number)}`);
      e = other.get(next.id);
    }
    return { steps, proposed };
  };
  const rows = [];
  for (let n = 1; n <= (cable.strandCount ?? 0); n += 1) {
    const list = byStrand.get(`${cableId}|${n}`) ?? [];
    const a = list.find((x) => x.end === "A"), b = list.find((x) => x.end === "B");
    const toA = a ? walk(a) : null, toB = b ? walk(b) : null;
    const used = (x?: EndRow) => !!x && endState(x) !== "free";
    rows.push({ number: n, used: used(a) || used(b), towardsA: toA?.steps ?? [], towardsB: toB?.steps ?? [], proposed: !!(toA?.proposed || toB?.proposed),
      aBox: a?.assetId ? box.get(a.assetId) ?? null : null, bBox: b?.assetId ? box.get(b.assetId) ?? null : null });
  }
  return { cable: { id: cable.id, code: cable.code, name: cable.name, strandCount: cable.strandCount ?? 0 }, cores: rows };
}
