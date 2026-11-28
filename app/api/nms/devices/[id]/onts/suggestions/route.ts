import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { isConfident, suggestFor } from "@/lib/nms/ont-match";
import { customerIndex, onuNameDescriptions, timingFor } from "@/lib/nms/ont-match-data";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/**
 * GET /api/nms/devices/:id/onts/suggestions — the OLT's ONTs without a customer,
 * each with up to 3 likely customers from its description (docs/p7-nms.md §29).
 * NOC and administrators (it shows customer names).
 */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const device = await prisma.nmsDevice.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true } });
  if (!device) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const [onts, ports, { index, list }] = await Promise.all([
    prisma.nmsOnt.findMany({ where: { deviceId: id, customerId: null, status: { not: "REMOVED" } }, orderBy: [{ ponIfIndex: "asc" }, { ontId: "asc" }],
      select: { id: true, ponIfIndex: true, ontId: true, serial: true, description: true, status: true, rxDbm: true } }),
    prisma.nmsInterface.findMany({ where: { deviceId: id }, select: { ifIndex: true, name: true } }),
    customerIndex(session.organizationId),
  ]);
  const portName = new Map(ports.map((p) => [p.ifIndex, p.name]));
  const fromNames = await onuNameDescriptions(id);
  for (const o of onts) o.description = o.description || fromNames.get(`${o.ponIfIndex}:${o.ontId}`) || null;
  const timing = await timingFor(session.organizationId, id, list);
  const byId = new Map(list.map((c) => [c.id, c]));
  const rows = onts.map((o) => {
    const suggestions = suggestFor(o.description, index);
    // Timing: the ONT went down / came back together with this customer's PPPoE login (§29).
    const t = timing.get(o.id);
    if (t) {
      const c = byId.get(t.customerId)!;
      const reason = `went down / came back with PPPoE login ${t.username} (${t.hits} times)`;
      const existing = suggestions.find((s) => s.customerId === t.customerId);
      if (existing) { existing.score += 4 + t.hits; existing.reason += ` + ${reason}`; }
      else suggestions.push({ customerId: c.id, accountRef: c.accountRef, name: c.name, score: 4 + t.hits, reason });
      suggestions.sort((x, y) => y.score - x.score);
    }
    return { ...o, port: portName.get(o.ponIfIndex) ?? `PON ${o.ponIfIndex}`, suggestions, confident: isConfident(suggestions) };
  });
  const withSuggestion = rows.filter((r) => r.suggestions.length);
  return NextResponse.json({
    unmatched: rows.length,
    withSuggestion: withSuggestion.length,
    confident: rows.filter((r) => r.confident).length,
    withoutDescription: rows.filter((r) => !r.description).length,
    // Suggested first (confident on top), then the rest; at most 500 at once.
    rows: [...withSuggestion.sort((a, b) => Number(b.confident) - Number(a.confident) || b.suggestions[0].score - a.suggestions[0].score), ...rows.filter((r) => !r.suggestions.length)].slice(0, 500),
  });
}
