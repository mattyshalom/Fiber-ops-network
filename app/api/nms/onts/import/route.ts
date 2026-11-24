import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms } from "@/lib/nms/api";
import { normalizeSerial } from "@/lib/nms/olt-huawei";
import { parseMatchCsv } from "@/lib/nms/ont-match";
import { customerIndex } from "@/lib/nms/ont-match-data";
import { prisma } from "@/lib/prisma";

const schema = z.object({ text: z.string().min(1).max(5_000_000), apply: z.boolean().default(false) }).strict();
type Outcome = "LINK" | "SAME" | "CHANGE" | "NO_ONT" | "NO_CUSTOMER" | "DUPLICATE" | "INVALID";

/**
 * POST /api/nms/onts/import { text, apply } — a list of ONT serial + account
 * number (or PPPoE user name) from any OLT of the organization (docs/p7-nms.md §29).
 * Without apply: what would happen per line. With apply: links them (as confirmed
 * links, also replacing an earlier different link) and audits the batch.
 */
export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Paste or upload the list." }, { status: 400 });
  const { rows, error } = parseMatchCsv(parsed.data.text);
  if (error) return NextResponse.json({ error }, { status: 400 });

  const [onts, { list }] = await Promise.all([
    prisma.nmsOnt.findMany({ where: { organizationId: session.organizationId, serial: { not: null }, status: { not: "REMOVED" } },
      select: { id: true, serial: true, ontId: true, customerId: true, device: { select: { name: true } } } }),
    customerIndex(session.organizationId),
  ]);
  const ontBySerial = new Map(onts.map((o) => [normalizeSerial(o.serial), o]));
  const byRef = new Map<string, string>();
  for (const c of list) { byRef.set(c.accountRef.toLowerCase(), c.id); for (const u of c.usernames) byRef.set(u.toLowerCase(), c.id); }
  const names = new Map(list.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const result = rows.map((r) => {
    let outcome: Outcome;
    const ont = r.serial ? ontBySerial.get(r.serial) : undefined;
    const customerId = r.ref ? byRef.get(r.ref.toLowerCase()) : undefined;
    if (!r.serial || !r.ref) outcome = "INVALID";
    else if (seen.has(r.serial)) outcome = "DUPLICATE";
    else if (!ont) outcome = "NO_ONT";
    else if (!customerId) outcome = "NO_CUSTOMER";
    else outcome = ont.customerId === customerId ? "SAME" : ont.customerId ? "CHANGE" : "LINK";
    if (r.serial) seen.add(r.serial);
    const c = customerId ? names.get(customerId) : undefined;
    return { line: r.line, serial: r.serial, ref: r.ref, outcome, ontId: ont?.id ?? null, olt: ont ? `${ont.device.name} · ONT ${ont.ontId}` : null, customerId: customerId ?? null, customer: c ? `${c.accountRef} · ${c.name}` : null };
  });
  const summary = Object.fromEntries((["LINK", "CHANGE", "SAME", "NO_ONT", "NO_CUSTOMER", "DUPLICATE", "INVALID"] as Outcome[]).map((k) => [k, result.filter((r) => r.outcome === k).length]));
  if (!parsed.data.apply) return NextResponse.json({ summary, rows: result.slice(0, 2000) });

  const toLink = result.filter((r) => r.outcome === "LINK" || r.outcome === "CHANGE");
  if (toLink.length) {
    await prisma.$transaction([
      ...toLink.map((r) => prisma.nmsOnt.update({ where: { id: r.ontId! }, data: { customerId: r.customerId!, matchedBy: "MANUAL" } })),
      prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "NMS_ONT_CUSTOMERS_IMPORTED", entityType: "NmsOnt", entityId: toLink[0].ontId!,
        details: { label: `${toLink.length} ONT${toLink.length === 1 ? "" : "s"} linked from an imported list`, summary } } }),
    ]);
  }
  return NextResponse.json({ summary, linked: toLink.length });
}
