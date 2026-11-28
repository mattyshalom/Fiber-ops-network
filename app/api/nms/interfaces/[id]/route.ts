import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { interfaceSelect, requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({
  monitored: z.boolean().optional(),
  /** Correct the detected medium; null returns to automatic detection. */
  mediaOverride: z.enum(["OPTICAL", "ELECTRICAL", "VIRTUAL"]).nullable().optional(),
  /** Uplink / transit port: added up in the network traffic total. */
  countsInTotal: z.boolean().optional(),
  /** The customer this port serves (null: none). Linking turns history on, so their graphs fill. */
  customerId: z.string().regex(UUID).nullable().optional(),
  /** The strand end this port lights at its PoP (fibre correlation, §25); null: not linked. */
  fiberEndpointId: z.string().regex(UUID).nullable().optional(),
  /** One more core this port lights (a splitter at the PoP feeding several ODF ports); the first becomes the main link. */
  addFiberEndpointId: z.string().regex(UUID).optional(),
  /** Stop linking this core to the port (main or extra). */
  removeFiberEndpointId: z.string().regex(UUID).optional(),
  /** For an added core: how it is reached, e.g. "PoP splitter 1:8 output 2". */
  fibreNote: z.string().trim().max(120).optional(),
}).strict().refine((v) => v.monitored !== undefined || v.mediaOverride !== undefined || v.countsInTotal !== undefined || v.customerId !== undefined || v.fiberEndpointId !== undefined
  || v.addFiberEndpointId !== undefined || v.removeFiberEndpointId !== undefined, "Nothing to change.");

/**
 * PATCH /api/nms/interfaces/:id { monitored?, mediaOverride?, countsInTotal?, customerId? } — NOC and administrators.
 * Monitored interfaces keep traffic and error history for graphs; every
 * interface reports its state and current rates either way. mediaOverride
 * corrects port-type detection (e.g. a copper module in an SFP slot).
 */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Interface not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid change." }, { status: 400 });
  const existing = await prisma.nmsInterface.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, name: true, customerId: true, fiberEndpointId: true, extraFibres: { select: { id: true, endpointId: true }, orderBy: { createdAt: "asc" } }, device: { select: { name: true } } } });
  if (!existing) return NextResponse.json({ error: "Interface not found." }, { status: 404 });
  const { addFiberEndpointId, removeFiberEndpointId, fibreNote, ...data } = parsed.data;
  if (addFiberEndpointId || removeFiberEndpointId) return extraFibre(session, existing, { add: addFiberEndpointId, remove: removeFiberEndpointId, note: fibreNote });
  let customer: { id: string; accountRef: string; name: string } | null = null;
  if (parsed.data.customerId) {
    customer = await prisma.customer.findFirst({ where: { id: parsed.data.customerId, organizationId: session.organizationId }, select: { id: true, accountRef: true, name: true } });
    if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
    data.monitored = true;
  }
  let fibreLabel: string | null = null;
  if (parsed.data.fiberEndpointId) {
    const end = await prisma.fiberEndpoint.findFirst({
      where: { id: parsed.data.fiberEndpointId, organizationId: session.organizationId },
      select: { asset: { select: { type: true, name: true, properties: true } }, strand: { select: { number: true, cable: { select: { code: true } } } }, nmsInterface: { select: { id: true, name: true, device: { select: { name: true } } } },
        extraPortFibre: { select: { interface: { select: { id: true, name: true, device: { select: { name: true } } } } } } },
    });
    if (!end) return NextResponse.json({ error: "Strand end not found." }, { status: 404 });
    if (end.extraPortFibre) return NextResponse.json({ error: `That strand is already linked to ${end.extraPortFibre.interface.device.name} · ${end.extraPortFibre.interface.name}. Unlink it there first.` }, { status: 409 });
    // At a PoP: on the PoP itself, or on equipment placed in it (e.g. its ODF).
    const props = (end.asset?.properties && typeof end.asset.properties === "object" ? end.asset.properties : {}) as Record<string, unknown>;
    const inPop = typeof props.popId === "string" || typeof (props.pop as Record<string, unknown> | undefined)?.parentPopId === "string";
    if (end.asset?.type !== "POP" && !inPop) return NextResponse.json({ error: "Link the port to a strand end at a PoP or its ODF (where the port's fibre starts)." }, { status: 400 });
    if (end.nmsInterface && end.nmsInterface.id !== id) return NextResponse.json({ error: `That strand is already linked to ${end.nmsInterface.device.name} · ${end.nmsInterface.name}. Unlink it there first.` }, { status: 409 });
    fibreLabel = `${end.strand.cable.code} · F${String(end.strand.number).padStart(2, "0")} at ${end.asset?.name ?? "the PoP"}`;
  }
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.nmsInterface.update({ where: { id }, data, select: interfaceSelect });
    if (parsed.data.customerId !== undefined && parsed.data.customerId !== existing.customerId) {
      await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_PORT_CUSTOMER_LINKED, entityType: "NmsInterface", entityId: id,
        details: { label: `${existing.device.name} · ${existing.name}: ${customer ? `serves ${customer.accountRef} · ${customer.name}` : "no customer"}`, from: existing.customerId, to: parsed.data.customerId } } });
    }
    if (parsed.data.fiberEndpointId !== undefined && parsed.data.fiberEndpointId !== existing.fiberEndpointId) {
      await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_PORT_FIBRE_LINKED, entityType: "NmsInterface", entityId: id,
        details: { label: `${existing.device.name} · ${existing.name}: ${fibreLabel ? `lights ${fibreLabel}` : "no fibre linked"}`, from: existing.fiberEndpointId, to: parsed.data.fiberEndpointId } } });
    }
    return row;
  });
  return NextResponse.json(updated);
}

type Session = { organizationId: string; id: string };
type Existing = { id: string; name: string; fiberEndpointId: string | null; extraFibres: Array<{ id: string; endpointId: string }>; device: { name: string } };

/** Add or remove one of the cores a port lights. The first core is the main link; removing it promotes the next. */
async function extraFibre(session: Session, port: Existing, change: { add?: string; remove?: string; note?: string }) {
  const org = session.organizationId;
  const label = async (endpointId: string) => {
    const e = await prisma.fiberEndpoint.findFirst({ where: { id: endpointId, organizationId: org }, select: { asset: { select: { name: true } }, strand: { select: { number: true, cable: { select: { code: true } } } } } });
    return e ? `${e.strand.cable.code} · F${String(e.strand.number).padStart(2, "0")}${e.asset ? ` at ${e.asset.name}` : ""}` : "a removed strand";
  };
  const audit = (text: string) => prisma.auditEvent.create({ data: { organizationId: org, actorId: session.id, action: AUDIT.NMS_PORT_FIBRE_LINKED, entityType: "NmsInterface", entityId: port.id,
    details: { label: `${port.device.name} · ${port.name}: ${text}` } } });

  if (change.add) {
    const end = await prisma.fiberEndpoint.findFirst({
      where: { id: change.add, organizationId: org },
      select: { asset: { select: { type: true, properties: true } }, nmsInterface: { select: { id: true, name: true, device: { select: { name: true } } } },
        extraPortFibre: { select: { interface: { select: { id: true, name: true, device: { select: { name: true } } } } } } },
    });
    if (!end) return NextResponse.json({ error: "Strand end not found." }, { status: 404 });
    const props = (end.asset?.properties && typeof end.asset.properties === "object" ? end.asset.properties : {}) as Record<string, unknown>;
    const inPop = typeof props.popId === "string" || typeof (props.pop as Record<string, unknown> | undefined)?.parentPopId === "string";
    if (end.asset?.type !== "POP" && !inPop) return NextResponse.json({ error: "Link the port to a strand end at a PoP or its ODF (where the port's fibre starts)." }, { status: 400 });
    const holder = end.nmsInterface ?? end.extraPortFibre?.interface;
    if (holder) return NextResponse.json({ error: holder.id === port.id ? "This port already lights that core." : `That strand is already linked to ${holder.device.name} · ${holder.name}. Unlink it there first.` }, { status: 409 });
    const text = `also lights ${await label(change.add)}${change.note ? ` (${change.note})` : ""}`;
    await prisma.$transaction(async (tx) => {
      if (!port.fiberEndpointId) await tx.nmsInterface.update({ where: { id: port.id }, data: { fiberEndpointId: change.add } });
      else await tx.nmsPortFibre.create({ data: { organizationId: org, interfaceId: port.id, endpointId: change.add!, note: change.note || null } });
      await tx.auditEvent.create({ data: { organizationId: org, actorId: session.id, action: AUDIT.NMS_PORT_FIBRE_LINKED, entityType: "NmsInterface", entityId: port.id, details: { label: `${port.device.name} · ${port.name}: ${text}` } } });
    });
  } else if (change.remove) {
    const extra = port.extraFibres.find((f) => f.endpointId === change.remove);
    if (port.fiberEndpointId !== change.remove && !extra) return NextResponse.json({ error: "That core is not linked to this port." }, { status: 404 });
    const text = `no longer lights ${await label(change.remove)}`;
    await prisma.$transaction(async (tx) => {
      if (extra) await tx.nmsPortFibre.delete({ where: { id: extra.id } });
      else {
        const next = port.extraFibres[0];
        if (next) await tx.nmsPortFibre.delete({ where: { id: next.id } });
        await tx.nmsInterface.update({ where: { id: port.id }, data: { fiberEndpointId: next?.endpointId ?? null } });
      }
    });
    await audit(text);
  }
  const row = await prisma.nmsInterface.findFirst({ where: { id: port.id }, select: interfaceSelect });
  return NextResponse.json(row);
}
