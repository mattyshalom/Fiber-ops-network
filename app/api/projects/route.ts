import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const projectStatusEnum = ["PLANNED", "ACTIVE", "ON_HOLD", "COMPLETED", "CANCELLED"] as const;
const approvalDecisionEnum = ["APPROVED", "REJECTED"] as const;

const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(160),
  code: z.string().trim().min(1).max(80),
  regionId: z.string().uuid().nullable().optional(),
  status: z.enum(projectStatusEnum).optional(),
  startDate: z.string().date().nullable().optional(),
  targetDate: z.string().date().nullable().optional(),
  assetIds: z.array(z.string().uuid()).max(500).optional().default([]),
});

const createRevisionSchema = z.object({
  projectId: z.string().uuid(),
  description: z.string().trim().max(2000).optional(),
});

const approveRevisionSchema = z
  .object({
    projectId: z.string().uuid(),
    version: z.number().int().positive(),
    status: z.enum(approvalDecisionEnum),
    rejectionReason: z.string().trim().max(2000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.status === "REJECTED" && !value.rejectionReason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A rejection reason is required when rejecting a revision.",
        path: ["rejectionReason"],
      });
    }
  });

const boqLineItemSchema = z.object({
  description: z.string().trim().min(1).max(200),
  unit: z.string().trim().max(40).optional().default(""),
  quantity: z.number().nonnegative().finite().default(0),
  unitCost: z.number().nonnegative().finite().default(0),
  notes: z.string().trim().max(500).optional(),
});

const boqItemsSchema = z
  .object({
    cables: z.array(boqLineItemSchema).optional().default([]),
    splitters: z.array(boqLineItemSchema).optional().default([]),
    closures: z.array(boqLineItemSchema).optional().default([]),
    materials: z.array(boqLineItemSchema).optional().default([]),
    permits: z.array(boqLineItemSchema).optional().default([]),
    laborHours: z.number().nonnegative().finite().optional().default(0),
    laborRate: z.number().nonnegative().finite().optional().default(0),
    laborCost: z.number().nonnegative().finite().optional(),
    materialCost: z.number().nonnegative().finite().optional(),
    permitCost: z.number().nonnegative().finite().optional(),
    totalCost: z.number().nonnegative().finite().optional(),
    currency: z.string().trim().max(10).optional().default("NGN"),
    notes: z.string().trim().max(2000).optional().default(""),
  })
  .catchall(z.unknown());

const createBoqSchema = z.object({
  projectId: z.string().uuid(),
  version: z.number().int().positive().optional(),
  items: z.record(z.string(), z.unknown()).default({}),
});

type Session = NonNullable<Awaited<ReturnType<typeof requireSession>>["session"]>;

const projectListInclude = {
  _count: { select: { assets: true } },
  region: { select: { id: true, name: true } },
} satisfies Prisma.ProjectInclude;

const projectDetailInclude = {
  _count: { select: { assets: true } },
  region: { select: { id: true, name: true } },
  projectRevisions: { orderBy: { version: "asc" as const } },
  projectApprovals: { orderBy: { version: "asc" as const } },
  projectBoqs: { orderBy: { version: "asc" as const } },
} satisfies Prisma.ProjectInclude;

function forbiddenAction(message = "Your role cannot perform this project action.") {
  return NextResponse.json({ error: message }, { status: 403 });
}

function canManageProjects(role: string) {
  return canEditTopology(role);
}

function canApproveProjects(role: string) {
  return isAdminRole(role) || role === "NETWORK_PLANNER";
}

function mapProjectSummary(project: Prisma.ProjectGetPayload<{ include: typeof projectListInclude }>) {
  return {
    id: project.id,
    name: project.name,
    code: project.code,
    status: project.status,
    startDate: project.startDate,
    targetDate: project.targetDate,
    regionId: project.regionId,
    region: project.region,
    assetsCount: project._count.assets,
  };
}

type BoqLine = { description: string; unit: string; quantity: number; unitCost: number; notes?: string };
type NormalizedBoq = {
  cables: BoqLine[];
  splitters: BoqLine[];
  closures: BoqLine[];
  materials: BoqLine[];
  /** Permits and rights-of-way (fees, legal, survey, pole attachment). */
  permits: BoqLine[];
  laborHours: number;
  laborRate: number;
  laborCost: number;
  materialCost: number;
  permitCost: number;
  totalCost: number;
  currency: string;
  notes: string;
};

function asNumber(value: unknown, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeBoqLine(raw: unknown): BoqLine {
  const item = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const line: BoqLine = {
    description: typeof item.description === "string" ? item.description : "",
    unit: typeof item.unit === "string" ? item.unit : "",
    quantity: Math.max(0, asNumber(item.quantity, 0)),
    unitCost: Math.max(0, asNumber(item.unitCost, 0)),
  };
  if (typeof item.notes === "string" && item.notes) line.notes = item.notes;
  return line;
}

function normalizeBoqItems(input: unknown): NormalizedBoq {
  const source = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const toLines = (key: string) => (Array.isArray(source[key]) ? (source[key] as unknown[]).map(normalizeBoqLine) : []);
  const cables = toLines("cables");
  const splitters = toLines("splitters");
  const closures = toLines("closures");
  const materials = toLines("materials");
  const permits = toLines("permits");
  const lineTotal = (line: BoqLine) => line.quantity * line.unitCost;
  const materialCost = [...cables, ...splitters, ...closures, ...materials].reduce((sum, line) => sum + lineTotal(line), 0);
  const permitCost = permits.reduce((sum, line) => sum + lineTotal(line), 0);
  const laborHours = Math.max(0, asNumber(source.laborHours, 0));
  const laborRate = Math.max(0, asNumber(source.laborRate, 0));
  const laborCost = laborHours * laborRate;
  const currency = typeof source.currency === "string" && source.currency.trim() ? source.currency.trim() : "NGN";
  const notes = typeof source.notes === "string" ? source.notes : "";
  return { cables, splitters, closures, materials, permits, laborHours, laborRate, laborCost, materialCost, permitCost, totalCost: materialCost + laborCost + permitCost, currency, notes };
}

function mapProjectDetail(project: Prisma.ProjectGetPayload<{ include: typeof projectDetailInclude }>) {
  return {
    ...mapProjectSummary(project),
    region: project.region,
    projectRevisions: project.projectRevisions.map((revision) => ({
      id: revision.id,
      projectId: revision.projectId,
      version: revision.version,
      status: revision.status,
      description: revision.description,
      createdById: revision.createdById,
      createdAt: revision.createdAt,
    })),
    projectApprovals: project.projectApprovals.map((approval) => ({
      id: approval.id,
      projectId: approval.projectId,
      version: approval.version,
      status: approval.status,
      approvedById: approval.approvedById,
      approvedAt: approval.approvedAt,
      rejectionReason: approval.rejectionReason,
      approvedAtTimestamp: approval.approvedAtTimestamp,
    })),
    projectBoqs: project.projectBoqs.map((boq) => {
      const normalized = normalizeBoqItems(boq.items);
      return {
        id: boq.id,
        projectId: boq.projectId,
        version: boq.version,
        items: normalized,
        summary: {
          materialCost: normalized.materialCost,
          laborCost: normalized.laborCost,
          laborHours: normalized.laborHours,
          totalCost: normalized.totalCost,
          currency: normalized.currency,
        },
        createdById: boq.createdById,
        createdAt: boq.createdAt,
      };
    }),
  };
}

async function findScopedProject(organizationId: string, projectId: string) {
  return prisma.project.findFirst({
    where: { id: projectId, organizationId },
    select: { id: true },
  });
}

async function nextProjectVersion(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
) {
  const [revision, approval, boq] = await Promise.all([
    tx.projectRevision.findFirst({
      where: { organizationId, projectId },
      orderBy: { version: "desc" },
      select: { version: true },
    }),
    tx.projectApproval.findFirst({
      where: { organizationId, projectId },
      orderBy: { version: "desc" },
      select: { version: true },
    }),
    tx.projectBOQ.findFirst({
      where: { organizationId, projectId },
      orderBy: { version: "desc" },
      select: { version: true },
    }),
  ]);
  return Math.max(revision?.version ?? 0, approval?.version ?? 0, boq?.version ?? 0) + 1;
}

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;

  const url = new URL(request.url);
  const projectId = url.searchParams.get("projectId");
  const projectCode = url.searchParams.get("projectCode");

  if (projectId) {
    const project = await prisma.project.findFirst({
      where: { id: projectId, organizationId: session.organizationId },
      include: projectDetailInclude,
    });

    if (!project) {
      return NextResponse.json({ error: "Project not found in this organization." }, { status: 404 });
    }

    return NextResponse.json({ project: mapProjectDetail(project) });
  }

  if (projectCode) {
    const project = await prisma.project.findFirst({
      where: { organizationId: session.organizationId, code: projectCode },
      include: projectDetailInclude,
    });

    if (!project) {
      return NextResponse.json({ error: "Project not found in this organization." }, { status: 404 });
    }

    return NextResponse.json({ project: mapProjectDetail(project) });
  }

  const [projects, regions] = await Promise.all([
    prisma.project.findMany({
      where: { organizationId: session.organizationId },
      orderBy: { name: "asc" },
      include: projectListInclude,
    }),
    prisma.region.findMany({
      where: { organizationId: session.organizationId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  // Return object with projects and regions (consumers should handle array or {projects, regions}).
  return NextResponse.json({ projects: projects.map(mapProjectSummary), regions });
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("action" in body)) {
    return NextResponse.json({ error: "A valid action payload is required." }, { status: 400 });
  }

  const { action, ...rest } = body as { action?: unknown } & Record<string, unknown>;

  switch (action) {
    case "createProject":
      return await handleCreateProject(session, rest);
    case "createRevision":
      return await handleCreateRevision(session, rest);
    case "approveRevision":
      return await handleApproveRevision(session, rest);
    case "createBOQ":
      return await handleCreateBOQ(session, rest);
    default:
      return NextResponse.json({ error: "Unknown project action." }, { status: 400 });
  }
}

async function handleCreateProject(session: Session, payload: unknown) {
  if (!canManageProjects(session.role)) return forbiddenAction();

  const parsed = createProjectSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json({ error: "Project details are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const input = parsed.data;

  if (input.regionId) {
    const region = await prisma.region.findFirst({
      where: { id: input.regionId, organizationId: session.organizationId },
      select: { id: true },
    });
    if (!region) {
      return NextResponse.json({ error: "Region not found in this organization." }, { status: 404 });
    }
  }

  const uniqueAssetIds = [...new Set(input.assetIds ?? [])];
  if (uniqueAssetIds.length) {
    const existingAssets = await prisma.asset.count({
      where: { id: { in: uniqueAssetIds }, organizationId: session.organizationId },
    });
    if (existingAssets !== uniqueAssetIds.length) {
      return NextResponse.json({ error: "One or more selected assets were not found in this organization." }, { status: 404 });
    }
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const created = await tx.project.create({
        data: {
          organizationId: session.organizationId,
          name: input.name,
          code: input.code,
          regionId: input.regionId ?? null,
          status: input.status ?? "ACTIVE",
          startDate: input.startDate ? new Date(input.startDate) : null,
          targetDate: input.targetDate ? new Date(input.targetDate) : null,
        },
      });

      await tx.projectRevision.create({
        data: {
          organizationId: session.organizationId,
          projectId: created.id,
          version: 1,
          status: "DRAFT",
          description: "Initial project creation",
          createdById: session.id,
        },
      });

      await tx.projectApproval.create({
        data: {
          organizationId: session.organizationId,
          projectId: created.id,
          version: 1,
          status: "PENDING",
        },
      });

      await tx.projectBOQ.create({
        data: {
          organizationId: session.organizationId,
          projectId: created.id,
          version: 1,
          items: {},
          createdById: session.id,
        },
      });

      let assignedAssetsCount = 0;
      if (uniqueAssetIds.length) {
        const updated = await tx.asset.updateMany({
          where: { id: { in: uniqueAssetIds }, organizationId: session.organizationId },
          data: { projectId: created.id },
        });
        assignedAssetsCount = updated.count;
      }

      return { project: created, assignedAssetsCount };
    });

    return NextResponse.json({ success: true, projectId: result.project.id, assignedAssetsCount: result.assignedAssetsCount }, { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "A project with that code already exists in this organization." }, { status: 409 });
    }
    throw error;
  }
}

async function handleCreateRevision(session: Session, payload: unknown) {
  if (!canManageProjects(session.role)) return forbiddenAction();

  const parsed = createRevisionSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json({ error: "Revision details are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const input = parsed.data;

  const scopedProject = await findScopedProject(session.organizationId, input.projectId);
  if (!scopedProject) {
    return NextResponse.json({ error: "Project not found in this organization." }, { status: 404 });
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const version = await nextProjectVersion(tx, session.organizationId, input.projectId);
      const revision = await tx.projectRevision.create({
        data: {
          organizationId: session.organizationId,
          projectId: input.projectId,
          version,
          status: "SUBMITTED",
          description: input.description?.trim() || `Revision ${version}`,
          createdById: session.id,
        },
      });

      const approval = await tx.projectApproval.create({
        data: {
          organizationId: session.organizationId,
          projectId: input.projectId,
          version,
          status: "PENDING",
        },
      });

      return { revision, approval };
    });

    return NextResponse.json(
      {
        success: true,
        revision: {
          id: result.revision.id,
          projectId: result.revision.projectId,
          version: result.revision.version,
          status: result.revision.status,
          description: result.revision.description,
          createdById: result.revision.createdById,
          createdAt: result.revision.createdAt,
        },
        approval: {
          id: result.approval.id,
          projectId: result.approval.projectId,
          version: result.approval.version,
          status: result.approval.status,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "A revision for that project version already exists." }, { status: 409 });
    }
    throw error;
  }
}

async function handleApproveRevision(session: Session, payload: unknown) {
  if (!canApproveProjects(session.role)) {
    return forbiddenAction("Your role cannot approve or reject project revisions.");
  }

  const parsed = approveRevisionSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json({ error: "Approval details are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const input = parsed.data;

  const scopedProject = await findScopedProject(session.organizationId, input.projectId);
  if (!scopedProject) {
    return NextResponse.json({ error: "Project not found in this organization." }, { status: 404 });
  }

  const existingRevision = await prisma.projectRevision.findFirst({
    where: { organizationId: session.organizationId, projectId: input.projectId, version: input.version },
    select: { id: true, status: true },
  });
  if (!existingRevision) {
    return NextResponse.json({ error: "Revision version not found for this project." }, { status: 404 });
  }
  if (existingRevision.status === "APPROVED" || existingRevision.status === "REJECTED") {
    return NextResponse.json({ error: "This revision has already been decided.", revisionStatus: existingRevision.status }, { status: 409 });
  }

  const existingApprovalState = await prisma.projectApproval.findFirst({
    where: { organizationId: session.organizationId, projectId: input.projectId, version: input.version },
    select: { id: true, status: true },
  });
  if (existingApprovalState && existingApprovalState.status !== "PENDING") {
    return NextResponse.json({ error: "This approval has already been decided.", approvalStatus: existingApprovalState.status }, { status: 409 });
  }

  const now = new Date();
  try {
    const result = await prisma.$transaction(async (tx) => {
      const revision = await tx.projectRevision.update({
        where: { id: existingRevision.id },
        data: { status: input.status },
      });

      const existingApproval = await tx.projectApproval.findFirst({
        where: { organizationId: session.organizationId, projectId: input.projectId, version: input.version },
        select: { id: true },
      });

      const approvalData = {
        status: input.status,
        approvedById: session.id,
        approvedAt: input.status === "APPROVED" ? now : null,
        approvedAtTimestamp: now,
        rejectionReason: input.status === "REJECTED" ? input.rejectionReason?.trim() ?? null : null,
      };

      const approval = existingApproval
        ? await tx.projectApproval.update({ where: { id: existingApproval.id }, data: approvalData })
        : await tx.projectApproval.create({
            data: {
              organizationId: session.organizationId,
              projectId: input.projectId,
              version: input.version,
              ...approvalData,
            },
          });

      return { revision, approval };
    });

    return NextResponse.json({
      success: true,
      revision: {
        id: result.revision.id,
        projectId: result.revision.projectId,
        version: result.revision.version,
        status: result.revision.status,
      },
      approval: {
        id: result.approval.id,
        projectId: result.approval.projectId,
        version: result.approval.version,
        status: result.approval.status,
        approvedById: result.approval.approvedById,
        approvedAt: result.approval.approvedAt,
        rejectionReason: result.approval.rejectionReason,
        approvedAtTimestamp: result.approval.approvedAtTimestamp,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "An approval for that project version already exists." }, { status: 409 });
    }
    throw error;
  }
}

async function handleCreateBOQ(session: Session, payload: unknown) {
  if (!canManageProjects(session.role)) return forbiddenAction();

  const parsed = createBoqSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json({ error: "BOQ details are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const input = parsed.data;

  const scopedProject = await findScopedProject(session.organizationId, input.projectId);
  if (!scopedProject) {
    return NextResponse.json({ error: "Project not found in this organization." }, { status: 404 });
  }

  const normalizedItems = normalizeBoqItems(input.items);

  try {
    const result = await prisma.$transaction(async (tx) => {
      if (input.version != null) {
        const revision = await tx.projectRevision.findFirst({
          where: { organizationId: session.organizationId, projectId: input.projectId, version: input.version },
          select: { id: true },
        });
        if (!revision) {
          throw new Error("REVISION_NOT_FOUND");
        }
      }
      const version =
        input.version ??
        (await tx.projectRevision.findFirst({
          where: { organizationId: session.organizationId, projectId: input.projectId },
          orderBy: { version: "desc" },
          select: { version: true },
        }))?.version ??
        1;

      const boq = await tx.projectBOQ.upsert({
        where: {
          organizationId_projectId_version: {
            organizationId: session.organizationId,
            projectId: input.projectId,
            version,
          },
        },
        create: {
          organizationId: session.organizationId,
          projectId: input.projectId,
          version,
          items: normalizedItems as unknown as Prisma.InputJsonValue,
          createdById: session.id,
        },
        update: {
          items: normalizedItems as unknown as Prisma.InputJsonValue,
          createdById: session.id,
        },
      });

      return boq;
    });

    const savedItems = normalizeBoqItems(result.items);
    return NextResponse.json({
      success: true,
      boq: {
        id: result.id,
        projectId: result.projectId,
        version: result.version,
        items: savedItems,
        summary: {
          materialCost: savedItems.materialCost,
          laborCost: savedItems.laborCost,
          laborHours: savedItems.laborHours,
          totalCost: savedItems.totalCost,
          currency: savedItems.currency,
        },
        createdById: result.createdById,
        createdAt: result.createdAt,
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "REVISION_NOT_FOUND") {
      return NextResponse.json({ error: "Revision version not found for this project." }, { status: 404 });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "A BOQ for that project version already exists." }, { status: 409 });
    }
    throw error;
  }
}