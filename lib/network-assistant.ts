import { randomUUID } from "node:crypto";
import { ConnectionStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { recordCableEnds } from "@/lib/cable-ends";
import { cableEnds, endState, hopsFromPop, loadNetwork, planRoute, proposeRoute, reviewGroup, type EndRow } from "@/lib/splicing";
import { isConfident, suggestFor } from "@/lib/nms/ont-match";
import { customerIndex, onuNameDescriptions, timingFor } from "@/lib/nms/ont-match-data";

/**
 * Network assistant (rules, no AI service): reads the organization's records, finds what is
 * missing (unfed boxes, missing splitters, unlinked customers, duplicates, unlinked ODF cores,
 * pending approvals, code/type mismatches) and proposes the exact fix. Suggestions are
 * recomputed when applied, so a click never acts on stale data. Everything it writes is an app
 * record; nothing is sent to any device.
 */

export type SuggestionKind =
  | "PENDING_APPROVAL" | "NO_CABLE" | "FEED_FROM_SPLITTER" | "FEED_FROM_ODF" | "ADD_SPLITTER"
  | "LINK_CUSTOMER" | "MERGE_CUSTOMER" | "LINK_ODF_CORE" | "FIX_CODE" | "MATCH_ONT";

export type Suggestion = {
  key: string;
  kind: SuggestionKind;
  title: string;
  why: string;
  /** What applying it writes, in plain words. */
  preview: string[];
  boxCode?: string;
  /** Applying needs an administrator (commissioning, customer links, merges, port links). */
  adminOnly: boolean;
};

const pad = (n: number) => String(n).padStart(2, "0");
const pointOf = (g: unknown): [number, number] | null => {
  const geo = g as { type?: string; coordinates?: number[] };
  return geo?.type === "Point" && Array.isArray(geo.coordinates) ? [geo.coordinates[0], geo.coordinates[1]] : null;
};
function metres(a: [number, number], b: [number, number]) {
  const r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
const accountToken = (v: string) => v.toUpperCase().match(/\b([A-Z]{2,5})[- ]?(\d{2,6})\b/)?.slice(1, 3).join("") ?? null;
const SERVE_RADIUS_M = 300;

type Ctx = Awaited<ReturnType<typeof context>>;

/** The assistant's picture of the network, built once per request and shared by every part. */
export async function assistantContext(organizationId: string) {
  return context(organizationId);
}

async function context(organizationId: string) {
  const net = await loadNetwork(organizationId);
  const at = cableEnds(net.ends);
  const hops = hopsFromPop(net.boxes, at);
  const box = new Map(net.boxes.map((b) => [b.id, b]));
  const cable = new Map(net.cables.map((c) => [c.id, c]));
  const [connections, splitters, customers, ports, extra] = await Promise.all([
    prisma.fiberConnection.findMany({ where: { organizationId }, select: { id: true, status: true, endpointAId: true, endpointBId: true, assetId: true } }),
    prisma.opticalSplitter.findMany({ where: { organizationId, status: { not: "RETIRED" } }, select: { id: true, name: true, kind: true, ratio: true, connector: true, status: true, boxId: true, inputEndpointId: true,
      outputs: { select: { id: true, number: true, endpointId: true, customerId: true }, orderBy: { number: "asc" } } } }),
    prisma.customer.findMany({ where: { organizationId }, select: { id: true, name: true, accountRef: true, latitude: true, longitude: true, phone: true, email: true, address: true,
      _count: { select: { subscriptions: true, ports: true, splitterOutputs: true } },
      splitterOutputs: { select: { splitter: { select: { boxId: true } } }, take: 1 }, ports: { select: { fatId: true }, take: 1 } } }),
    prisma.nmsInterface.findMany({ where: { organizationId, OR: [{ fiberEndpointId: { not: null } }, { extraFibres: { some: {} } }] }, select: { id: true, name: true, fiberEndpointId: true, device: { select: { name: true, siteAssetId: true } }, extraFibres: { select: { endpointId: true } } } }),
    prisma.nmsPortFibre.findMany({ where: { organizationId }, select: { endpointId: true } }),
  ]);
  // What the PoP reaches through commissioned records: strands, splices, splitter input → outputs.
  const popBoxes = new Set(net.boxes.filter((b) => b.type === "POP" || typeof (b.properties as Record<string, unknown> | null)?.popId === "string").map((b) => b.id));
  const endsByStrand = new Map<string, EndRow[]>();
  for (const e of net.ends) { const k = `${e.strand.cableId}|${e.strand.number}`; endsByStrand.set(k, [...(endsByStrand.get(k) ?? []), e]); }
  const partner = new Map<string, string>();
  for (const c of connections) if (c.status === ConnectionStatus.COMMISSIONED) { partner.set(c.endpointAId, c.endpointBId); partner.set(c.endpointBId, c.endpointAId); }
  const splitOut = new Map<string, string[]>();
  for (const s of splitters) if (s.status === "COMMISSIONED") splitOut.set(s.inputEndpointId, s.outputs.flatMap((o) => (o.endpointId ? [o.endpointId] : [])));
  const byId = new Map(net.ends.map((e) => [e.id, e]));
  const lit = new Map<string, EndRow>(); // endpoint id → endpoint, reached from the PoP
  const queue = net.ends.filter((e) => e.assetId && popBoxes.has(e.assetId));
  for (const e of queue) lit.set(e.id, e);
  for (let i = 0; i < queue.length; i += 1) {
    const e = queue[i];
    const next: string[] = [];
    for (const o of endsByStrand.get(`${e.strand.cableId}|${e.strand.number}`) ?? []) if (o.id !== e.id) next.push(o.id);
    if (!popBoxes.has(e.assetId ?? "") || i >= 0) { const p = partner.get(e.id); if (p) next.push(p); }
    for (const o of splitOut.get(e.id) ?? []) next.push(o);
    for (const id of next) { const n = byId.get(id); if (n && !lit.has(id)) { lit.set(id, n); queue.push(n); } }
  }
  const fedBoxes = new Set([...lit.values()].map((e) => e.assetId).filter((x): x is string => !!x && !popBoxes.has(x)));
  const linkedEnds = new Set([...ports.map((p) => p.fiberEndpointId).filter((x): x is string => !!x), ...extra.map((x) => x.endpointId)]);
  // The organization's usual splitter, for new ones.
  const kinds = new Map<string, number>();
  for (const s of splitters) { const k = `${s.kind}|${s.ratio}|${s.connector ?? ""}`; kinds.set(k, (kinds.get(k) ?? 0) + 1); }
  const topKind = [...kinds.entries()].sort((a, b) => b[1] - a[1])[0];
  const [kind, ratio, connector] = (topKind?.[0] ?? "PLC|8|SC/APC").split("|");
  // Which splitter port feeds the next box: the highest free one, or the lowest?
  let highest = 0, lowest = 0;
  for (const sp of splitters) for (const o of sp.outputs) if (o.endpointId) { if (o.number === sp.ratio || o.number > sp.ratio / 2) highest += 1; else lowest += 1; }
  const feedPort: "HIGHEST" | "LOWEST" = lowest > highest ? "LOWEST" : "HIGHEST";
  // How far customers are from the box that serves them.
  const distances: number[] = [];
  for (const c of customers) {
    if (c.latitude === null || c.longitude === null) continue;
    const boxId = c.splitterOutputs[0]?.splitter.boxId ?? c.ports[0]?.fatId;
    const p = boxId ? pointOf(box.get(boxId)?.geometry) : null;
    if (p) distances.push(metres([c.longitude, c.latitude], p));
  }
  distances.sort((a, b) => a - b);
  const median = distances.length ? distances[Math.floor(distances.length / 2)] : null;
  const p90 = distances.length ? distances[Math.min(distances.length - 1, Math.floor(distances.length * 0.9))] : null;
  const serveRadius = p90 === null || distances.length < 5 ? SERVE_RADIUS_M : Math.round(Math.min(400, Math.max(80, p90 * 1.5)));
  return { organizationId, net, at, hops, box, cable, connections, splitters, customers, ports, lit, fedBoxes, popBoxes, linkedEnds,
    usual: { kind, ratio: Number(ratio), connector: connector || null },
    profile: {
      splitter: { kind, ratio: Number(ratio), connector: connector || null, used: topKind?.[1] ?? 0, of: splitters.length },
      feedPort, feedEvidence: highest + lowest,
      customerDistance: { median: median === null ? null : Math.round(median), p90: p90 === null ? null : Math.round(p90), samples: distances.length },
      serveRadius,
    } };
}

const isServingBox = (t: string) => t === "FAT" || t === "FDT";
const freeEnd = (ctx: Ctx, cableId: string, n: number, boxId: string) =>
  ctx.net.ends.find((e) => e.strand.cableId === cableId && e.strand.number === n && e.assetId === boxId && endState(e) === "free") ?? null;
const freeCore = (ctx: Ctx, cableId: string, a: string, b: string) => {
  const c = ctx.cable.get(cableId);
  for (let n = 1; n <= (c?.strandCount ?? 0); n += 1) if (freeEnd(ctx, cableId, n, a) && freeEnd(ctx, cableId, n, b)) return n;
  return 0;
};

/** Everything the assistant would suggest now, most useful first. */
export async function suggestions(organizationId: string, given?: Ctx): Promise<Suggestion[]> {
  const ctx = given ?? await context(organizationId);
  const out: Suggestion[] = [];

  // 1. Waiting approvals.
  const proposedSplices = ctx.connections.filter((c) => c.status === "PROPOSED");
  const byJoint = new Map<string, number>();
  for (const c of proposedSplices) byJoint.set(c.assetId ?? "", (byJoint.get(c.assetId ?? "") ?? 0) + 1);
  for (const [jointId, n] of byJoint) {
    const code = ctx.box.get(jointId)?.code ?? "an unrecorded joint";
    out.push({ key: `PENDING_APPROVAL:splices:${jointId}`, kind: "PENDING_APPROVAL", adminOnly: true, boxCode: code,
      title: `Commission ${n} proposed splice${n === 1 ? "" : "s"} at ${code}`, why: "Proposed splices are ignored by traces and alarm impact until they are commissioned.",
      preview: [`Mark the ${n} proposed splice${n === 1 ? "" : "s"} at ${code} as commissioned (confirm the field work first).`] });
  }
  for (const s of ctx.splitters.filter((x) => x.status === "PROPOSED")) {
    const code = ctx.box.get(s.boxId)?.code ?? "?";
    out.push({ key: `PENDING_APPROVAL:splitter:${s.id}`, kind: "PENDING_APPROVAL", adminOnly: true, boxCode: code,
      title: `Commission splitter ${s.name} at ${code}`, why: "A proposed splitter is not followed by traces, so its customers are not reached.",
      preview: [`Mark ${s.name} (${s.kind} 1:${s.ratio}) as commissioned.`] });
  }

  // 2. Boxes: no cable, not fed, fed without a splitter.
  const boxesWithEnds = new Set(ctx.net.ends.map((e) => e.assetId).filter(Boolean) as string[]);
  for (const b of ctx.net.boxes) {
    if (!isServingBox(b.type) && b.type !== "CLOSURE") continue;
    const here = pointOf(b.geometry);
    if (!boxesWithEnds.has(b.id)) {
      if (!here) continue;
      const joints = ctx.net.boxes.filter((x) => x.id !== b.id && (x.type === "CLOSURE" || isServingBox(x.type)) && boxesWithEnds.has(x.id) && pointOf(x.geometry))
        .map((x) => ({ x, m: metres(here, pointOf(x.geometry)!) })).sort((p, q) => p.m - q.m);
      const near = joints[0];
      if (!near) continue;
      out.push({ key: `NO_CABLE:${b.id}:${near.x.id}`, kind: "NO_CABLE", adminOnly: false, boxCode: b.code,
        title: `Connect ${b.code}: no cable reaches it`, why: `${b.code} has no cable ending at it, so nothing can feed it. The nearest connected box is ${near.x.code}, ${Math.round(near.m)} m away.`,
        preview: [`Add an 8-core feeder cable from ${near.x.code} to ${b.code} (straight line; re-route it on the map if it follows the road).`, "Its strand ends are recorded at both boxes."] });
      continue;
    }
    if (!isServingBox(b.type)) continue;
    const splitterHere = ctx.splitters.find((s) => s.boxId === b.id);
    if (!ctx.fedBoxes.has(b.id)) {
      const feed = feedPlan(ctx, b.id);
      if (feed?.kind === "SPLITTER") out.push({ key: `FEED_FROM_SPLITTER:${b.id}`, kind: "FEED_FROM_SPLITTER", adminOnly: true, boxCode: b.code,
        title: `Feed ${b.code} from ${feed.upCode}`, why: `${b.code} is not reached from the PoP. ${feed.upCode} is fed and its splitter ${feed.splitterName} has port ${feed.port} free.`,
        preview: [`${feed.splitterName} port ${feed.port} → ${feed.cableCode} F${pad(feed.core)} → ${b.code}.`] });
      else if (feed?.kind === "ODF") out.push({ key: `FEED_FROM_ODF:${b.id}`, kind: "FEED_FROM_ODF", adminOnly: true, boxCode: b.code,
        title: `Feed ${b.code}: route ODF core ${feed.core} to it`, why: `${b.code} is not reached from the PoP. Core ${feed.core} is the first free core that runs from ${feed.fromCode} to it.`,
        preview: [`${feed.splices} splice${feed.splices === 1 ? "" : "s"}: ${feed.label}.`, "Proposed and commissioned in one step."] });
      continue;
    }
    if (!splitterHere) {
      const arriving = [...ctx.lit.values()].find((e) => e.assetId === b.id && endState(e) === "free");
      if (!arriving) continue;
      const c = ctx.cable.get(arriving.strand.cableId);
      out.push({ key: `ADD_SPLITTER:${b.id}`, kind: "ADD_SPLITTER", adminOnly: true, boxCode: b.code,
        title: `Add a splitter at ${b.code}`, why: `${b.code} is fed (${c?.code} F${pad(arriving.strand.number)} arrives from the PoP) but has no splitter, so no customer can be served.`,
        preview: [`Add ${ctx.usual.kind} 1:${ctx.usual.ratio}${ctx.usual.connector ? ` ${ctx.usual.connector}` : ""} (your usual type) on ${c?.code} F${pad(arriving.strand.number)}, commissioned.`] });
    }
  }

  // 3. Customers: duplicates, then located but not linked.
  const unplaced = ctx.customers.filter((c) => c.latitude === null);
  for (const c of ctx.customers.filter((x) => x.latitude !== null && x._count.subscriptions === 0)) {
    const t = accountToken(c.accountRef) ?? accountToken(c.name);
    if (!t) continue;
    const twin = unplaced.find((u) => u.id !== c.id && (accountToken(u.name) === t || accountToken(u.accountRef) === t));
    if (!twin) continue;
    out.push({ key: `MERGE_CUSTOMER:${c.id}:${twin.id}`, kind: "MERGE_CUSTOMER", adminOnly: true,
      title: `Merge "${c.name}" into ${twin.name}`, why: `Both carry account ${t}. "${c.name}" has the map location; ${twin.name} has ${twin._count.subscriptions ? "the subscription" : "the billing record"}.`,
      preview: [`${twin.name} gets the location, phone and box links of "${c.name}"; "${c.name}" is removed.`] });
  }
  const serving = ctx.splitters.filter((s) => s.status === "COMMISSIONED" && ctx.fedBoxes.has(s.boxId) && s.outputs.some((o) => !o.customerId && !o.endpointId))
    .map((s) => ({ s, b: ctx.box.get(s.boxId)!, p: pointOf(ctx.box.get(s.boxId)?.geometry) })).filter((x) => x.p);
  for (const c of ctx.customers.filter((x) => x.latitude !== null && x._count.ports === 0 && x._count.splitterOutputs === 0)) {
    if (out.some((s) => s.kind === "MERGE_CUSTOMER" && s.key.includes(c.id))) continue;
    const here: [number, number] = [c.longitude!, c.latitude!];
    const best = serving.map((x) => ({ ...x, m: metres(here, x.p!) })).sort((p, q) => p.m - q.m)[0];
    if (!best || best.m > ctx.profile.serveRadius) continue;
    const port = best.s.outputs.find((o) => !o.customerId && !o.endpointId)!;
    out.push({ key: `LINK_CUSTOMER:${c.id}:${best.s.id}`, kind: "LINK_CUSTOMER", adminOnly: true, boxCode: best.b.code,
      title: `Link ${c.name} to ${best.b.code}`, why: `${c.name} is on the map but not linked to a box. ${best.b.code} is the nearest fed box with a free port, ${Math.round(best.m)} m away.`,
      preview: [`${c.name} → ${best.s.name} port ${port.number} at ${best.b.code}.`] });
  }

  // 4. ODF cores that reach customers but no OLT port.
  const ponBySite = new Map<string, Ctx["ports"][number]>();
  for (const p of ctx.ports) if (p.device.siteAssetId && !ponBySite.has(p.device.siteAssetId)) ponBySite.set(p.device.siteAssetId, p);
  const customerSplitterInputs = new Set(ctx.splitters.filter((s) => s.status === "COMMISSIONED" && s.outputs.some((o) => o.customerId)).map((s) => s.inputEndpointId));
  for (const e of ctx.net.ends.filter((x) => x.assetId && ctx.popBoxes.has(x.assetId) && !ctx.linkedEnds.has(x.id))) {
    if (!servesCustomers(ctx, e, customerSplitterInputs)) continue;
    const popId = ctx.box.get(e.assetId!)?.type === "POP" ? e.assetId! : String((ctx.box.get(e.assetId!)?.properties as Record<string, unknown>)?.popId ?? "");
    const port = ponBySite.get(popId);
    const code = ctx.cable.get(e.strand.cableId)?.code ?? "?";
    out.push({ key: `LINK_ODF_CORE:${e.id}`, kind: "LINK_ODF_CORE", adminOnly: true, boxCode: ctx.box.get(e.assetId!)?.code,
      title: port ? `Add ${code} F${pad(e.strand.number)} to ${port.device.name} · ${port.name}` : `Link ${code} F${pad(e.strand.number)} to its OLT port`,
      why: `This core carries customers, but no OLT port is linked to it, so its alarms cannot name them.${port ? ` ${port.device.name} · ${port.name} already lights other cores at this PoP.` : ""}`,
      preview: port ? [`${port.device.name} · ${port.name} also lights ${code} F${pad(e.strand.number)} (PoP splitter).`] : ["Open Network monitoring → the OLT port → Link to fibre."] });
  }

  // 5. Codes that say another type.
  for (const b of ctx.net.boxes) {
    const wrong = b.type === "FAT" && /FDT/i.test(b.code) ? ["FDT", "FAT"] : b.type === "FDT" && /FAT/i.test(b.code) ? ["FAT", "FDT"] : null;
    if (!wrong) continue;
    const next = b.code.replace(new RegExp(wrong[0], "i"), wrong[1]);
    if (ctx.net.boxes.some((x) => x.code === next)) continue;
    out.push({ key: `FIX_CODE:${b.id}`, kind: "FIX_CODE", adminOnly: true, boxCode: b.code,
      title: `Rename ${b.code} to ${next}`, why: `It is recorded as a ${b.type}, but its code says ${wrong[0]}.`, preview: [`Code ${b.code} → ${next}; links are unaffected.`] });
  }

  const order: SuggestionKind[] = ["PENDING_APPROVAL", "NO_CABLE", "FEED_FROM_SPLITTER", "FEED_FROM_ODF", "ADD_SPLITTER", "MERGE_CUSTOMER", "LINK_CUSTOMER", "LINK_ODF_CORE", "MATCH_ONT", "FIX_CODE"];
  return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (a.boxCode ?? "").localeCompare(b.boxCode ?? "", undefined, { numeric: true }));
}

const reachCache = new WeakMap<object, Set<string>>();
function servesCustomers(ctx: Ctx, start: EndRow, customerInputs: Set<string>) {
  let reach = reachCache.get(ctx);
  if (!reach) { reach = customerReach(ctx, customerInputs); reachCache.set(ctx, reach); }
  return reach.has(start.id);
}

/** Every strand end from which customers are reached through commissioned records (one backwards pass). */
function customerReach(ctx: Ctx, customerInputs: Set<string>) {
  const byStrand = new Map<string, string[]>();
  for (const e of ctx.net.ends) { const k = `${e.strand.cableId}|${e.strand.number}`; byStrand.set(k, [...(byStrand.get(k) ?? []), e.id]); }
  const strandOf = new Map(ctx.net.ends.map((e) => [e.id, `${e.strand.cableId}|${e.strand.number}`]));
  const partner = new Map<string, string>();
  for (const c of ctx.connections) if (c.status === "COMMISSIONED") { partner.set(c.endpointAId, c.endpointBId); partner.set(c.endpointBId, c.endpointAId); }
  // Going backwards, a splitter output leads to the splitter's input.
  const inputOfOutput = new Map<string, string>();
  for (const sp of ctx.splitters) if (sp.status === "COMMISSIONED") for (const o of sp.outputs) if (o.endpointId) inputOfOutput.set(o.endpointId, sp.inputEndpointId);
  const reach = new Set<string>();
  const queue = [...ctx.net.ends.filter((e) => e.customerId).map((e) => e.id), ...customerInputs];
  for (const id of queue) reach.add(id);
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i];
    const next = [...(byStrand.get(strandOf.get(id) ?? "") ?? []), ...(partner.get(id) ? [partner.get(id)!] : []), ...(inputOfOutput.get(id) ? [inputOfOutput.get(id)!] : [])];
    for (const n of next) if (!reach.has(n)) { reach.add(n); queue.push(n); }
  }
  return reach;
}

/** The previous forward search, kept for reference in tests. */
export function servesCustomersSlow(ctx: Ctx, start: EndRow, customerInputs: Set<string>) {
  const endsByStrand = (e: EndRow) => ctx.net.ends.filter((o) => o.strand.cableId === e.strand.cableId && o.strand.number === e.strand.number && o.id !== e.id);
  const partner = new Map<string, string>();
  for (const c of ctx.connections) if (c.status === "COMMISSIONED") { partner.set(c.endpointAId, c.endpointBId); partner.set(c.endpointBId, c.endpointAId); }
  const seen = new Set<string>([start.id]);
  const queue = [start];
  const byId = new Map(ctx.net.ends.map((e) => [e.id, e]));
  for (let i = 0; i < queue.length && i < 5000; i += 1) {
    const e = queue[i];
    if (customerInputs.has(e.id) || e.customerId) return true;
    const next = [...endsByStrand(e).map((x) => x.id), ...(partner.get(e.id) ? [partner.get(e.id)!] : []),
      ...ctx.splitters.filter((s) => s.status === "COMMISSIONED" && s.inputEndpointId === e.id).flatMap((s) => s.outputs.flatMap((o) => (o.endpointId ? [o.endpointId] : [])))];
    for (const id of next) if (!seen.has(id) && byId.has(id)) { seen.add(id); queue.push(byId.get(id)!); }
  }
  return false;
}

type Feed = { kind: "SPLITTER"; upCode: string; splitterId: string; splitterName: string; port: number; outputId: string; cableId: string; cableCode: string; core: number }
  | { kind: "ODF"; fromId: string; fromCode: string; cableId: string; core: number; splices: number; label: string };

/** How to feed an unfed box: from the upstream box's splitter, else a core routed from the ODF. */
function feedPlan(ctx: Ctx, boxId: string): Feed | null {
  const h = ctx.hops.get(boxId);
  for (const [cableId, ends] of ctx.at) {
    const a = ends.get("A"), b = ends.get("B");
    const up = a === boxId ? b : b === boxId ? a : undefined;
    if (!up || up === boxId) continue;
    const upHops = ctx.hops.get(up);
    if (h !== undefined && upHops !== undefined && upHops >= h) continue;
    const ub = ctx.box.get(up);
    if (!ub || !isServingBox(ub.type) || !ctx.fedBoxes.has(up)) continue;
    const s = ctx.splitters.find((x) => x.boxId === up && x.status === "COMMISSIONED" && x.outputs.some((o) => !o.customerId && !o.endpointId));
    const core = freeCore(ctx, cableId, up, boxId);
    if (!s || !core) continue;
    const freePorts = s.outputs.filter((o) => !o.customerId && !o.endpointId);
    const port = ctx.profile.feedPort === "LOWEST" ? freePorts[0] : freePorts[freePorts.length - 1]; // the convention learned from this network
    return { kind: "SPLITTER", upCode: ub.code, splitterId: s.id, splitterName: s.name, port: port.number, outputId: port.id, cableId, cableCode: ctx.cable.get(cableId)?.code ?? "?", core };
  }
  return null;
}

async function odfFeed(ctx: Ctx, boxId: string): Promise<Feed | null> {
  // The ODF (or PoP) cable that leads towards this box, and its first core free at both ends.
  for (const popBox of ctx.popBoxes) {
    for (const [cableId, ends] of ctx.at) {
      if (ends.get("A") !== popBox && ends.get("B") !== popBox) continue;
      const other = ends.get("A") === popBox ? ends.get("B")! : ends.get("A")!;
      const core = freeCore(ctx, cableId, popBox, other);
      if (!core) continue;
      try {
        const plan = await planRoute(ctx.organizationId, { fromBoxId: popBox, toBoxId: boxId, cableId, core });
        const o = plan.options.find((x) => x.ok);
        if (o && o.hops.length > 1) {
          return { kind: "ODF", fromId: popBox, fromCode: plan.from, cableId, core, splices: o.splices,
            label: o.hops.map((x) => `${x.code} F${pad(x.core)}`).join(" → ") };
        }
      } catch { /* no path from this cable */ }
    }
  }
  return null;
}

/** ONTs whose description (account number, phone, name) or up/down timing points clearly at one customer. */
async function ontMatches(organizationId: string) {
  const olts = await prisma.nmsDevice.findMany({ where: { organizationId, kind: "OLT" }, select: { id: true, name: true } });
  if (!olts.length) return [];
  const { index, list } = await customerIndex(organizationId);
  const byId = new Map(list.map((c) => [c.id, c]));
  const found: Array<{ ontId: string; customerId: string; olt: string; ont: number; serial: string | null; description: string | null; customer: string; reason: string }> = [];
  for (const olt of olts) {
    const onts = await prisma.nmsOnt.findMany({ where: { deviceId: olt.id, customerId: null, status: { not: "REMOVED" } }, select: { id: true, ontId: true, ponIfIndex: true, serial: true, description: true } });
    if (!onts.length) continue;
    const timing = await timingFor(organizationId, olt.id, list);
    const fromNames = await onuNameDescriptions(olt.id);
    for (const o of onts) {
      // The ONT's description, or what the OLT wrote in the ONU's interface name.
      o.description = o.description || fromNames.get(`${o.ponIfIndex}:${o.ontId}`) || null;
      const sug = suggestFor(o.description, index);
      const t = timing.get(o.id);
      if (t) {
        const c = byId.get(t.customerId)!;
        const reason = `went down / came back with PPPoE login ${t.username} (${t.hits} times)`;
        const hit = sug.find((x) => x.customerId === t.customerId);
        if (hit) { hit.score += 4 + t.hits; hit.reason += ` + ${reason}`; } else sug.push({ customerId: c.id, accountRef: c.accountRef, name: c.name, score: 4 + t.hits, reason });
        sug.sort((x, y) => y.score - x.score);
      }
      if (!isConfident(sug)) continue;
      found.push({ ontId: o.id, customerId: sug[0].customerId, olt: olt.name, ont: o.ontId, serial: o.serial, description: o.description, customer: sug[0].name, reason: sug[0].reason });
    }
  }
  return found;
}

/** Suggestions including the routed-feed ones (they need the route planner, so they are worked out here). */
export async function allSuggestions(organizationId: string, given?: Ctx): Promise<Suggestion[]> {
  const ctx = given ?? await context(organizationId);
  const list = await suggestions(organizationId, ctx);
  for (const m of await ontMatches(organizationId)) {
    list.push({ key: `MATCH_ONT:${m.ontId}:${m.customerId}`, kind: "MATCH_ONT", adminOnly: false,
      title: `Match ONT ${m.ont}${m.serial ? ` (${m.serial})` : ""} on ${m.olt} to ${m.customer}`,
      why: `${m.description ? `Its description "${m.description}"` : "It"} points at ${m.customer}: ${m.reason}. Matched ONTs make PON alarms name the customers who dropped.`,
      preview: [`ONT ${m.ont} on ${m.olt} → ${m.customer}.`] });
  }
  // (ctx built above)
  for (const b of ctx.net.boxes) {
    if (!isServingBox(b.type) || ctx.fedBoxes.has(b.id) || list.some((s) => s.boxCode === b.code && (s.kind === "FEED_FROM_SPLITTER" || s.kind === "NO_CABLE"))) continue;
    if (!ctx.net.ends.some((e) => e.assetId === b.id)) continue;
    const feed = await odfFeed(ctx, b.id);
    if (feed?.kind !== "ODF") continue;
    list.push({ key: `FEED_FROM_ODF:${b.id}`, kind: "FEED_FROM_ODF", adminOnly: true, boxCode: b.code,
      title: `Feed ${b.code}: route ODF core ${feed.core} to it`, why: `${b.code} is not reached from the PoP and no fed box next to it has a free splitter port. Core ${feed.core} is the first free core from ${feed.fromCode}.`,
      preview: [`${feed.splices} splice${feed.splices === 1 ? "" : "s"}: ${feed.label}.`, "Proposed and commissioned in one step."] });
  }
  const order: SuggestionKind[] = ["PENDING_APPROVAL", "NO_CABLE", "FEED_FROM_SPLITTER", "FEED_FROM_ODF", "ADD_SPLITTER", "MERGE_CUSTOMER", "LINK_CUSTOMER", "LINK_ODF_CORE", "MATCH_ONT", "FIX_CODE"];
  return list.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (a.boxCode ?? "").localeCompare(b.boxCode ?? "", undefined, { numeric: true }));
}

export class AssistantError extends Error { constructor(message: string, public status = 400) { super(message); } }

/** Apply one suggestion by its key, recomputed now. */
export async function applySuggestion(organizationId: string, actor: { id: string; admin: boolean }, key: string): Promise<string> {
  const current = (await allSuggestions(organizationId)).find((s) => s.key === key);
  if (!current) throw new AssistantError("That suggestion no longer applies (the records changed). Refresh the list.", 409);
  if (current.adminOnly && !actor.admin) throw new AssistantError("Only administrators can apply this suggestion.", 403);
  const ctx = await context(organizationId);
  const [, a, b] = key.split(":");
  const audit = (action: string, entityType: string, entityId: string, label: string) =>
    prisma.auditEvent.create({ data: { organizationId, actorId: actor.id, action, entityType, entityId, details: { label, searchText: `${label} network assistant`, via: "network assistant" } } });

  switch (current.kind) {
    case "PENDING_APPROVAL": {
      if (a === "splices") {
        const ids = ctx.connections.filter((c) => c.status === "PROPOSED" && (c.assetId ?? "") === (b ?? "")).map((c) => c.id);
        await reviewGroup(organizationId, actor.id, ids, "commission");
        return `${ids.length} splice${ids.length === 1 ? "" : "s"} commissioned.`;
      }
      const s = ctx.splitters.find((x) => x.id === b)!;
      await prisma.$transaction([prisma.opticalSplitter.update({ where: { id: s.id }, data: { status: "COMMISSIONED" } }),
        prisma.auditEvent.create({ data: { organizationId, actorId: actor.id, action: "SPLITTER_COMMISSIONED", entityType: "OpticalSplitter", entityId: s.id, details: { label: `${s.name} commissioned (network assistant)`, changes: { status: { from: "PROPOSED", to: "COMMISSIONED" } } } } })]);
      return `${s.name} commissioned.`;
    }
    case "NO_CABLE": {
      const target = ctx.box.get(a)!, from = ctx.box.get(b)!;
      const nums = ctx.net.cables.map((c) => Number(c.code.match(/DST-CAB-(\d+)/i)?.[1] ?? 0));
      const next = Math.max(0, ...nums) + 1;
      const sample = ctx.net.cables.find((c) => /DST-CAB-\d+/i.test(c.code))?.code;
      const code = sample ? sample.replace(/DST-CAB-\d+.*$/i, `DST-CAB-${String(next).padStart(3, "0")}-8C`) : `${target.code}-FEEDER`;
      const created = await prisma.$transaction(async (tx) => {
        const cab = await tx.asset.create({ data: { organizationId, code, name: code.replaceAll("-", "/"), type: "CABLE", status: "PLANNED", geometry: { type: "LineString", coordinates: [pointOf(from.geometry)!, pointOf(target.geometry)!] }, strandCount: 8 } });
        await tx.fiberStrand.createMany({ data: Array.from({ length: 8 }, (_, i) => ({ organizationId, cableId: cab.id, number: i + 1 })) });
        const strands = await tx.fiberStrand.findMany({ where: { cableId: cab.id }, select: { id: true } });
        await tx.fiberEndpoint.createMany({ data: strands.flatMap(({ id }) => [{ organizationId, strandId: id, end: "A" }, { organizationId, strandId: id, end: "B" }]) });
        await recordCableEnds(tx, organizationId, cab.id);
        await tx.auditEvent.create({ data: { organizationId, actorId: actor.id, action: "ASSET_CREATED", entityType: "Asset", entityId: cab.id, details: { label: `${cab.code} · ${cab.name} (network assistant)`, code: cab.code, type: "CABLE" } } });
        return cab;
      });
      return `${created.code} added from ${from.code} to ${target.code} (planned; set it to installed once laid).`;
    }
    case "FEED_FROM_SPLITTER": {
      const feed = feedPlan(ctx, a);
      if (feed?.kind !== "SPLITTER") throw new AssistantError("The feed is no longer possible. Refresh the list.", 409);
      const upBoxId = ctx.splitters.find((s) => s.id === feed.splitterId)!.boxId;
      const end = freeEnd(ctx, feed.cableId, feed.core, upBoxId);
      if (!end) throw new AssistantError("The core is no longer free. Refresh the list.", 409);
      await prisma.$transaction([
        prisma.splitterOutput.update({ where: { id: feed.outputId }, data: { endpointId: end.id } }),
        prisma.opticalSplitterEndpoint.create({ data: { organizationId, splitterId: feed.splitterId, endpointId: end.id, position: feed.port } }),
      ]);
      await audit("SPLITTER_UPDATED", "OpticalSplitter", feed.splitterId, `${feed.splitterName}: port ${feed.port} → ${feed.cableCode} F${pad(feed.core)} (to ${ctx.box.get(a)?.code})`);
      return `${ctx.box.get(a)?.code} is fed from ${feed.splitterName} port ${feed.port}.`;
    }
    case "FEED_FROM_ODF": {
      const feed = await odfFeed(ctx, a);
      if (feed?.kind !== "ODF") throw new AssistantError("The route is no longer possible. Refresh the list.", 409);
      const before = new Set(ctx.connections.filter((c) => c.status === "PROPOSED").map((c) => c.id));
      const r = await proposeRoute(organizationId, actor.id, { fromBoxId: feed.fromId, toBoxId: a, cableId: feed.cableId, core: feed.core, cores: [], pathIndex: 0 });
      const mine = (await prisma.fiberConnection.findMany({ where: { organizationId, status: "PROPOSED" }, select: { id: true } })).map((c) => c.id).filter((x) => !before.has(x));
      if (mine.length) await reviewGroup(organizationId, actor.id, mine, "commission");
      return `${r.created} splice${r.created === 1 ? "" : "s"} proposed and commissioned: ${r.label}.`;
    }
    case "ADD_SPLITTER": {
      const bx = ctx.box.get(a)!;
      const arriving = [...ctx.lit.values()].find((e) => e.assetId === a && endState(e) === "free");
      if (!arriving) throw new AssistantError("No free arriving core any more. Refresh the list.", 409);
      const base = bx.code.match(/(FAT|FDT)[-/]?0*(\d+)/i);
      let name = base ? `${base[1].toUpperCase()}/${base[2].padStart(3, "0")}/SPLITTER` : `${bx.code}/SPLITTER`;
      if (ctx.splitters.some((s) => s.boxId === a && s.name === name)) name = `${name}-${randomUUID().slice(0, 4)}`;
      const s = await prisma.$transaction(async (tx) => {
        const created = await tx.opticalSplitter.create({ data: { organizationId, boxId: a, name, ratio: ctx.usual.ratio, kind: ctx.usual.kind, connector: ctx.usual.connector, status: "COMMISSIONED", inputEndpointId: arriving.id,
          outputs: { create: Array.from({ length: ctx.usual.ratio }, (_, i) => ({ organizationId, number: i + 1 })) } } });
        await tx.opticalSplitterEndpoint.create({ data: { organizationId, splitterId: created.id, endpointId: arriving.id, position: 0 } });
        return created;
      });
      await audit("SPLITTER_COMMISSIONED", "OpticalSplitter", s.id, `${bx.code} · ${name} (${ctx.usual.kind} 1:${ctx.usual.ratio}) added`);
      return `${name} added at ${bx.code}.`;
    }
    case "MERGE_CUSTOMER": {
      const dup = ctx.customers.find((c) => c.id === a), keep = ctx.customers.find((c) => c.id === b);
      if (!dup || !keep) throw new AssistantError("A customer no longer exists.", 409);
      await prisma.$transaction(async (tx) => {
        await tx.customer.update({ where: { id: keep.id }, data: { latitude: dup.latitude, longitude: dup.longitude, address: keep.address ?? dup.address, phone: keep.phone ?? dup.phone, email: keep.email ?? dup.email } });
        await tx.splitterOutput.updateMany({ where: { customerId: dup.id }, data: { customerId: keep.id } });
        await tx.fatPort.updateMany({ where: { customerId: dup.id }, data: { customerId: keep.id } });
        await tx.customer.delete({ where: { id: dup.id } });
        await tx.auditEvent.create({ data: { organizationId, actorId: actor.id, action: "CUSTOMER_UPDATED", entityType: "Customer", entityId: keep.id, details: { label: `${keep.name}: merged "${dup.name}" (network assistant)` } } });
      });
      return `"${dup.name}" merged into ${keep.name}.`;
    }
    case "LINK_CUSTOMER": {
      const s = ctx.splitters.find((x) => x.id === b)!;
      const port = s.outputs.find((o) => !o.customerId && !o.endpointId);
      const c = ctx.customers.find((x) => x.id === a)!;
      if (!port) throw new AssistantError("The splitter has no free port any more.", 409);
      await prisma.splitterOutput.update({ where: { id: port.id }, data: { customerId: c.id } });
      await audit("SPLITTER_OUTPUT_CUSTOMER_RECORDED", "OpticalSplitter", s.id, `${s.name} output ${port.number}: ${c.accountRef} · ${c.name}`);
      return `${c.name} linked to ${s.name} port ${port.number}.`;
    }
    case "LINK_ODF_CORE": {
      const e = ctx.net.ends.find((x) => x.id === a)!;
      const popId = ctx.box.get(e.assetId!)?.type === "POP" ? e.assetId! : String((ctx.box.get(e.assetId!)?.properties as Record<string, unknown>)?.popId ?? "");
      const port = ctx.ports.find((p) => p.device.siteAssetId === popId);
      if (!port) throw new AssistantError("No OLT port at this PoP is linked yet: link the first core in Network monitoring.", 409);
      await prisma.nmsPortFibre.create({ data: { organizationId, interfaceId: port.id, endpointId: e.id, note: "PoP splitter" } });
      await audit("NMS_PORT_FIBRE_LINKED", "NmsInterface", port.id, `${port.device.name} · ${port.name}: also lights ${ctx.cable.get(e.strand.cableId)?.code} · F${pad(e.strand.number)} (network assistant)`);
      return `${port.device.name} · ${port.name} now also lights that core.`;
    }
    case "MATCH_ONT": {
      const ont = await prisma.nmsOnt.findFirst({ where: { id: a, organizationId, customerId: null }, select: { id: true, ontId: true, device: { select: { name: true } } } });
      const customer = await prisma.customer.findFirst({ where: { id: b, organizationId }, select: { id: true, name: true } });
      if (!ont || !customer) throw new AssistantError("The ONT is already matched or the customer is gone. Refresh the list.", 409);
      await prisma.nmsOnt.update({ where: { id: ont.id }, data: { customerId: customer.id, matchedBy: "MANUAL" } });
      await audit("NMS_ONT_CUSTOMERS_LINKED", "NmsOnt", ont.id, `ONT ${ont.ontId} on ${ont.device.name} → ${customer.name}`);
      return `ONT ${ont.ontId} on ${ont.device.name} matched to ${customer.name}.`;
    }
    case "FIX_CODE": {
      const bx = ctx.box.get(a)!;
      const next = current.title.split(" to ").pop()!;
      await prisma.asset.update({ where: { id: bx.id }, data: { code: next, version: { increment: 1 } } });
      await audit("ASSET_UPDATED", "Asset", bx.id, `${bx.code} → ${next}: code corrected`);
      return `${bx.code} renamed to ${next}.`;
    }
  }
}

export type AssistantProfile = Ctx["profile"];
export type NetworkHealth = {
  boxes: { serving: number; fed: number }; customers: { total: number; located: number; linked: number; traced: number };
  odfCores: { carryingCustomers: number; linkedToOlt: number }; pending: { splices: number; splitters: number }; score: number;
};

/** What the assistant learned about this network, and how complete the records are. */
export async function learnAndMeasure(organizationId: string, given?: Ctx): Promise<{ profile: AssistantProfile; health: NetworkHealth; notes: string[] }> {
  const ctx = given ?? await context(organizationId);
  const serving = ctx.net.boxes.filter((b) => isServingBox(b.type) && ctx.net.ends.some((e) => e.assetId === b.id));
  const fed = serving.filter((b) => ctx.fedBoxes.has(b.id)).length;
  const located = ctx.customers.filter((c) => c.latitude !== null);
  const linked = ctx.customers.filter((c) => c._count.splitterOutputs > 0 || c._count.ports > 0);
  const traced = linked.filter((c) => { const b = c.splitterOutputs[0]?.splitter.boxId ?? c.ports[0]?.fatId; return !!b && ctx.fedBoxes.has(b); });
  const customerInputs = new Set(ctx.splitters.filter((s) => s.status === "COMMISSIONED" && s.outputs.some((o) => o.customerId)).map((s) => s.inputEndpointId));
  const popEnds = ctx.net.ends.filter((x) => x.assetId && ctx.popBoxes.has(x.assetId));
  const carrying = popEnds.filter((e) => servesCustomers(ctx, e, customerInputs));
  const pendingSplices = ctx.connections.filter((c) => c.status === "PROPOSED").length;
  const pendingSplitters = ctx.splitters.filter((s) => s.status === "PROPOSED").length;
  const parts = [serving.length ? fed / serving.length : 1, ctx.customers.length ? traced.length / ctx.customers.length : 1,
    carrying.length ? carrying.filter((e) => ctx.linkedEnds.has(e.id)).length / carrying.length : 1, pendingSplices + pendingSplitters ? 0.8 : 1];
  const health: NetworkHealth = {
    boxes: { serving: serving.length, fed },
    customers: { total: ctx.customers.length, located: located.length, linked: linked.length, traced: traced.length },
    odfCores: { carryingCustomers: carrying.length, linkedToOlt: carrying.filter((e) => ctx.linkedEnds.has(e.id)).length },
    pending: { splices: pendingSplices, splitters: pendingSplitters },
    score: Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100),
  };
  const p = ctx.profile;
  const notes = [
    p.splitter.of ? `You mostly fit ${p.splitter.kind} 1:${p.splitter.ratio}${p.splitter.connector ? ` ${p.splitter.connector}` : ""} splitters (${p.splitter.used} of ${p.splitter.of}); new splitters follow that.` : "No splitters yet: new ones will be PLC 1:8 SC/APC until you set your own.",
    p.feedEvidence ? `You feed the next box from the ${p.feedPort === "HIGHEST" ? "highest" : "lowest"} free splitter port (${p.feedEvidence} time${p.feedEvidence === 1 ? "" : "s"}); feed suggestions do the same.` : "No box is fed from a splitter port yet.",
    p.customerDistance.samples ? `Your customers are typically ${p.customerDistance.median} m from their box (90% within ${p.customerDistance.p90} m), so customers up to ${p.serveRadius} m from a box are matched to it.` : `Customers up to ${p.serveRadius} m from a box are matched to it (this adapts as you link customers).`,
  ];
  return { profile: p, health, notes };
}
