import { SplitterStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const updateSchema = z.object({
  status: z.enum([SplitterStatus.COMMISSIONED, SplitterStatus.RETIRED]).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  ratio: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16), z.literal(32), z.literal(64)]).optional(),
  outputCustomers: z.array(z.object({
    outputId: z.uuid(),
    customerId: z.uuid().nullable(),
  })).min(1).max(64).optional(),
}).refine((value) => Object.values(value).some((field) => field !== undefined), "Provide splitter details to update.")
  .refine((value) => !(value.status && (value.name !== undefined || value.ratio !== undefined || value.outputCustomers !== undefined)), "Update splitter details or status, not both.")
  .refine((value) => !(value.outputCustomers && (value.name !== undefined || value.ratio !== undefined)), "Update output customers or splitter details, not both.");

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const { id } = await context.params;
  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!z.uuid().safeParse(id).success || !parsed.success) {
    return NextResponse.json({ error: "Provide valid splitter details or status." }, { status: 400 });
  }

  if (parsed.data.outputCustomers) {
    const outputCustomers = parsed.data.outputCustomers;
    const result = await prisma.$transaction(async (tx) => {
      const splitter = await tx.opticalSplitter.findFirst({
        where: { id, organizationId: session.organizationId, status: { not: SplitterStatus.RETIRED } },
        include: {
          box: { select: { code: true, name: true } },
          outputs: { select: { id: true, number: true, customerId: true } },
        },
      });
      if (!splitter) return "NOT_FOUND" as const;
      const outputsById = new Map(splitter.outputs.map((output) => [output.id, output]));
      if (outputCustomers.some((change) => !outputsById.has(change.outputId))) return "OUTPUT_NOT_FOUND" as const;
      const customerIds = [...new Set(outputCustomers.map((change) => change.customerId).filter((value): value is string => Boolean(value)))];
      const customers = customerIds.length
        ? await tx.customer.findMany({ where: { id: { in: customerIds }, organizationId: session.organizationId }, select: { id: true, accountRef: true, name: true } })
        : [];
      if (customers.length !== customerIds.length) return "CUSTOMER_NOT_FOUND" as const;
      const customersById = new Map(customers.map((customer) => [customer.id, customer]));

      for (const change of outputCustomers) {
        const output = outputsById.get(change.outputId)!;
        if ((output.customerId ?? null) === change.customerId) continue;
        await tx.splitterOutput.updateMany({
          where: { id: change.outputId, splitterId: id, organizationId: session.organizationId },
          data: { customerId: change.customerId },
        });
        const customer = change.customerId ? customersById.get(change.customerId)! : null;
        await tx.auditEvent.create({
          data: {
            organizationId: session.organizationId,
            actorId: session.id,
            action: "SPLITTER_OUTPUT_CUSTOMER_RECORDED",
            entityType: "OpticalSplitter",
            entityId: id,
            details: {
              label: `${splitter.box.code} · ${splitter.name} · output ${output.number}`,
              searchText: `${splitter.box.code} ${splitter.box.name} ${splitter.name} output ${output.number} ${customer?.accountRef ?? ""} ${customer?.name ?? ""}`,
              changes: { customer: { from: output.customerId ?? "—", to: customer ? `${customer.accountRef} · ${customer.name}` : "—" } },
              outputId: change.outputId,
              customerId: change.customerId,
            },
          },
        });
      }
      return "OK" as const;
    });
    if (result === "NOT_FOUND") return NextResponse.json({ error: "Splitter not found or already retired." }, { status: 404 });
    if (result === "OUTPUT_NOT_FOUND") return NextResponse.json({ error: "An output does not belong to this splitter." }, { status: 400 });
    if (result === "CUSTOMER_NOT_FOUND") return NextResponse.json({ error: "Customer not found in this organization." }, { status: 404 });
    return NextResponse.json({ id, updated: true });
  }

  const updated = await prisma.$transaction(async (tx) => {
    const proposedEdit = parsed.data.name !== undefined || parsed.data.ratio !== undefined;
    const allowedStatuses = proposedEdit
      ? [SplitterStatus.PROPOSED]
      : parsed.data.status === SplitterStatus.COMMISSIONED
        ? [SplitterStatus.PROPOSED]
        : [SplitterStatus.PROPOSED, SplitterStatus.COMMISSIONED];
    const existing = await tx.opticalSplitter.findFirst({
      where: { id, organizationId: session.organizationId, status: { in: allowedStatuses } },
      include: { box: { select: { code: true, name: true } } },
    });
    if (!existing) return null;
    const result = await tx.opticalSplitter.updateMany({
      where: { id, organizationId: session.organizationId, status: { in: allowedStatuses } },
      data: parsed.data.status ? { status: parsed.data.status } : { name: parsed.data.name, ratio: parsed.data.ratio },
    });
    if (!result.count) return null;
    // A new ratio keeps one output per leg: add port outputs, or drop unused ones from the top.
    if (parsed.data.ratio !== undefined && parsed.data.ratio !== existing.ratio) {
      const outputs = await tx.splitterOutput.findMany({ where: { splitterId: id }, select: { id: true, number: true, endpointId: true, customerId: true } });
      const top = Math.max(0, ...outputs.map((o) => o.number));
      if (parsed.data.ratio > top) {
        await tx.splitterOutput.createMany({ data: Array.from({ length: parsed.data.ratio - top }, (_, i) => ({ organizationId: session.organizationId, splitterId: id, number: top + i + 1, endpointId: null })) });
      } else {
        const beyond = outputs.filter((o) => o.number > parsed.data.ratio!);
        if (beyond.some((o) => o.endpointId || o.customerId)) throw new Error("OUTPUTS_IN_USE");
        await tx.splitterOutput.deleteMany({ where: { id: { in: beyond.map((o) => o.id) } } });
      }
    }
    if (parsed.data.status === SplitterStatus.RETIRED) {
      await tx.opticalSplitterEndpoint.deleteMany({ where: { splitterId: id, organizationId: session.organizationId } });
    }
    const label = `${existing.box.code} · ${parsed.data.name ?? existing.name}`;
    const action = proposedEdit ? "SPLITTER_UPDATED"
      : parsed.data.status === SplitterStatus.COMMISSIONED ? "SPLITTER_COMMISSIONED" : "SPLITTER_RETIRED";
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action,
        entityType: "OpticalSplitter",
        entityId: id,
        details: {
          label,
          searchText: `${label} ${existing.box.name} ${existing.ratio} ${parsed.data.ratio ?? ""} ${existing.status} ${parsed.data.status ?? ""}`,
          changes: proposedEdit
            ? {
              ...(parsed.data.name !== undefined && parsed.data.name !== existing.name ? { name: { from: existing.name, to: parsed.data.name } } : {}),
              ...(parsed.data.ratio !== undefined && parsed.data.ratio !== existing.ratio ? { ratio: { from: `1:${existing.ratio}`, to: `1:${parsed.data.ratio}` } } : {}),
            }
            : { status: { from: existing.status, to: parsed.data.status } },
        },
      },
    });
    return tx.opticalSplitter.findFirst({ where: { id, organizationId: session.organizationId } });
  }).catch((error: unknown) => {
    if (error instanceof Error && error.message === "OUTPUTS_IN_USE") return "OUTPUTS_IN_USE" as const;
    throw error;
  });
  if (updated === "OUTPUTS_IN_USE") return NextResponse.json({ error: "A smaller ratio would remove outputs that feed a core or a customer. Move those first." }, { status: 409 });
  if (!updated) return NextResponse.json({ error: "Splitter not found or its status has changed." }, { status: 404 });
  return NextResponse.json(updated);
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Splitter not found." }, { status: 404 });

  const deleted = await prisma.$transaction(async (tx) => {
    const splitter = await tx.opticalSplitter.findFirst({
      where: { id, organizationId: session.organizationId, status: SplitterStatus.PROPOSED },
      include: { box: { select: { id: true, code: true, name: true } } },
    });
    if (!splitter) return false;
    const deleted = await tx.opticalSplitter.deleteMany({
      where: { id, organizationId: session.organizationId, status: SplitterStatus.PROPOSED },
    });
    if (!deleted.count) return false;
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: "SPLITTER_DELETED",
        entityType: "OpticalSplitter",
        entityId: id,
        details: {
          label: `${splitter.box.code} · ${splitter.name}`,
          searchText: `${splitter.box.code} ${splitter.box.name} ${splitter.name}`,
          changes: { status: { from: "PROPOSED", to: "DELETED" } },
          name: splitter.name,
          boxId: splitter.box.id,
        },
      },
    });
    return true;
  });
  if (!deleted) return NextResponse.json({ error: "Splitter not found." }, { status: 404 });
  return NextResponse.json({ id, deleted: true });
}
