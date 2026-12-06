import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { passwordPolicyError } from "@/lib/password-policy";

const configurableRoles = [
  "NETWORK_PLANNER",
  "NOC_ENGINEER",
  "FIELD_SUPERVISOR",
  "CUSTOMER_SUPPORT",
  "ENGINEER",
  "ACCOUNTS",
] as const;
const adminRoles = ["PLATFORM_ADMIN", "ORG_ADMIN"] as const;
const managedRoles = [...configurableRoles, ...adminRoles] as const;
const e164Pattern = /^\+[1-9]\d{7,14}$/;

// PLATFORM_ADMIN is never assignable from an organization: it is given on the server only (scripts/platform-admin.ts).
const assignableRoles = [...configurableRoles, "ORG_ADMIN"] as const;
const updateSchema = z.object({
  userId: z.uuid(),
  role: z.enum(assignableRoles, { message: "That role cannot be given from staff management." }),
  regionIds: z.array(z.uuid()).max(500).optional(),
  popIds: z.array(z.uuid()).max(500).optional(),
  phoneNumber: z.union([z.literal(""), z.string().regex(e164Pattern, "Enter an E.164 phone number, for example +2348012345678.")]).optional(),
  whatsappOptIn: z.boolean().optional(),
  isActive: z.boolean().optional(),
  /** Field mapping privilege (Engineers only): add customers and boxes on the map, correct positions. */
  fieldMapper: z.boolean().optional(),
}).refine((value) => (!value.regionIds || new Set(value.regionIds).size === value.regionIds.length)
  && (!value.popIds || new Set(value.popIds).size === value.popIds.length), "Coverage selections must be unique.");

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();

  const [users, regions, pops] = await Promise.all([
    prisma.user.findMany({
      where: { organizationId: session.organizationId, role: { in: [...managedRoles] } },
      select: {
        id: true,
        displayName: true,
        email: true,
        role: true,
        phoneNumber: true,
        whatsappOptIn: true,
        isActive: true,
        fieldMapper: true,
        incidentRegionCoverage: { select: { regionId: true } },
        incidentPopCoverage: { select: { popAssetId: true } },
      },
      orderBy: { displayName: "asc" },
    }),
    prisma.region.findMany({
      where: { organizationId: session.organizationId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.asset.findMany({
      where: { organizationId: session.organizationId, type: "POP" },
      select: { id: true, code: true, name: true, project: { select: { regionId: true } } },
      orderBy: { code: "asc" },
    }),
  ]);

  return NextResponse.json({
    users: users.map((user) => ({
      id: user.id,
      displayName: user.displayName,
      email: user.email,
      role: user.role,
      phoneNumber: user.phoneNumber,
      whatsappOptIn: user.whatsappOptIn,
      isActive: user.isActive,
      fieldMapper: user.fieldMapper,
      regionIds: user.incidentRegionCoverage.map(({ regionId }) => regionId),
      popIds: user.incidentPopCoverage.map(({ popAssetId }) => popAssetId),
    })),
    regions,
    pops,
  });
}

const createSchema = z.object({
  displayName: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(12).max(128),
  role: z.enum(configurableRoles),
  regionIds: z.array(z.uuid()).max(500).default([]),
  popIds: z.array(z.uuid()).max(500).default([]),
}).refine((value) => new Set(value.regionIds).size === value.regionIds.length
  && new Set(value.popIds).size === value.popIds.length, "Coverage selections must be unique.")
  .refine((value) => value.role === "ENGINEER" || (!value.regionIds.length && !value.popIds.length), "Only Engineers have region or PoP coverage.");

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Staff account details are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const { displayName, email, password, role, regionIds, popIds } = parsed.data;

  const passwordIssue = passwordPolicyError(password, { email });
  if (passwordIssue) return NextResponse.json({ error: passwordIssue }, { status: 400 });
  // Sign-in looks accounts up by email alone, so emails must be unique across organizations.
  if (await prisma.user.findFirst({ where: { email }, select: { id: true } })) {
    return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
  }
  const [regions, pops] = await Promise.all([
    prisma.region.count({ where: { organizationId: session.organizationId, id: { in: regionIds } } }),
    prisma.asset.count({ where: { organizationId: session.organizationId, id: { in: popIds }, type: "POP" } }),
  ]);
  if (regions !== regionIds.length || pops !== popIds.length) {
    return NextResponse.json({ error: "Select regions and PoPs from this organization." }, { status: 404 });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  try {
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          organizationId: session.organizationId,
          email,
          displayName,
          passwordHash,
          role,
          passwordSetByAdmin: true,
          incidentRegionCoverage: { create: regionIds.map((regionId) => ({ regionId })) },
          incidentPopCoverage: { create: popIds.map((popAssetId) => ({ popAssetId })) },
        },
        select: { id: true, email: true, displayName: true, role: true },
      });
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "STAFF_ACCOUNT_CREATED",
          entityType: "User",
          entityId: created.id,
          details: {
            label: displayName,
            searchText: `${displayName} ${email} ${role}`,
            changes: { role: { from: null, to: role }, regions: { from: [], to: regionIds }, pops: { from: [], to: popIds } },
          },
        },
      });
      return created;
    });
    return NextResponse.json(user, { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
    }
    throw error;
  }
}

export async function PATCH(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Incident routing settings are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const { userId, role, phoneNumber, whatsappOptIn } = parsed.data;

  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findFirst({
      where: { id: userId, organizationId: session.organizationId },
      select: {
        id: true,
        displayName: true,
        role: true,
        isActive: true,
        phoneNumber: true,
        whatsappOptIn: true,
        fieldMapper: true,
        incidentRegionCoverage: { select: { regionId: true } },
        incidentPopCoverage: { select: { popAssetId: true } },
      },
    });
    if (!user || !managedRoles.includes(user.role as typeof managedRoles[number])) return { kind: "NOT_FOUND" as const };
    if (adminRoles.includes(user.role as typeof adminRoles[number]) && role !== user.role) return { kind: "ADMIN_ROLE_IMMUTABLE" as const };
    if (adminRoles.includes(user.role as typeof adminRoles[number]) && parsed.data.isActive === false) {
      return { kind: "ADMIN_DEACTIVATION" as const };
    }
    const activeChanged = parsed.data.isActive !== undefined && parsed.data.isActive !== user.isActive;
    const regionIds = parsed.data.regionIds ?? user.incidentRegionCoverage.map(({ regionId }) => regionId);
    const popIds = parsed.data.popIds ?? user.incidentPopCoverage.map(({ popAssetId }) => popAssetId);

    const hasOpenAssignments = await tx.incident.findFirst({
      where: {
        organizationId: session.organizationId,
        status: { not: "CLOSED" },
        OR: [{ assignedToId: userId }, { previousNocId: userId }, { previousEngineerId: userId }],
      },
      select: { id: true },
    });
    if (hasOpenAssignments && role !== user.role) return { kind: "ACTIVE_ASSIGNMENTS" as const };
    if (activeChanged && !parsed.data.isActive) {
      if (hasOpenAssignments) return { kind: "ACTIVE_ASSIGNMENTS" as const };
      const hasActiveSurvey = await tx.assetSurvey.findFirst({
        where: {
          organizationId: session.organizationId,
          assignedToId: userId,
          status: { not: "VERIFIED" },
        },
        select: { id: true },
      });
      if (hasActiveSurvey) return { kind: "ACTIVE_SURVEYS" as const };
    }

    const [regions, pops] = await Promise.all([
      tx.region.count({ where: { organizationId: session.organizationId, id: { in: regionIds } } }),
      tx.asset.count({ where: { organizationId: session.organizationId, id: { in: popIds }, type: "POP" } }),
    ]);
    if (regions !== regionIds.length || pops !== popIds.length) return { kind: "INVALID_COVERAGE" as const };
    if (role !== "ENGINEER" && (regionIds.length || popIds.length)) return { kind: "NON_ENGINEER_COVERAGE" as const };
    if (role !== "ENGINEER" && parsed.data.fieldMapper === true) return { kind: "NON_ENGINEER_FIELD_MAPPING" as const };
    // Only Engineers hold the privilege: a role change away from Engineer drops it.
    const nextFieldMapper = role === "ENGINEER" ? parsed.data.fieldMapper ?? user.fieldMapper : false;
    const fieldMapperChanged = nextFieldMapper !== user.fieldMapper;

    const nextPhoneNumber = phoneNumber === undefined ? user.phoneNumber : phoneNumber || null;
    const phoneChanged = nextPhoneNumber !== user.phoneNumber;
    if (phoneChanged && whatsappOptIn === true) return { kind: "PHONE_CHANGE_REQUIRES_NEW_OPT_IN" as const };
    const nextWhatsappOptIn = nextPhoneNumber && !phoneChanged
      ? whatsappOptIn ?? user.whatsappOptIn
      : false;
    if (nextWhatsappOptIn && !nextPhoneNumber) return { kind: "OPT_IN_REQUIRES_PHONE" as const };
    const oldRegionIds = user.incidentRegionCoverage.map(({ regionId }) => regionId).sort();
    const oldPopIds = user.incidentPopCoverage.map(({ popAssetId }) => popAssetId).sort();
    const nextRegionIds = [...regionIds].sort();
    const nextPopIds = [...popIds].sort();
    const roleChanged = role !== user.role;
    const nextActive = parsed.data.isActive ?? user.isActive;
    const whatsappOptInChanged = nextWhatsappOptIn !== user.whatsappOptIn;
    const regionsChanged = JSON.stringify(oldRegionIds) !== JSON.stringify(nextRegionIds);
    const popsChanged = JSON.stringify(oldPopIds) !== JSON.stringify(nextPopIds);
    if (roleChanged || phoneChanged || whatsappOptInChanged || activeChanged || fieldMapperChanged) {
      await tx.user.update({
        where: { id: userId },
        data: {
          ...(roleChanged ? { role } : {}),
          ...(phoneChanged ? { phoneNumber: nextPhoneNumber } : {}),
          ...(whatsappOptInChanged ? { whatsappOptIn: nextWhatsappOptIn } : {}),
          ...(activeChanged ? { isActive: nextActive } : {}),
          ...(fieldMapperChanged ? { fieldMapper: nextFieldMapper } : {}),
          ...(activeChanged ? { sessionVersion: { increment: 1 } } : {}),
        },
      });
    }

    if (regionsChanged) {
      await tx.userIncidentRegionCoverage.deleteMany({ where: { userId } });
      if (role === "ENGINEER" && regionIds.length) {
        await tx.userIncidentRegionCoverage.createMany({ data: regionIds.map((regionId) => ({ userId, regionId })) });
      }
    }
    if (popsChanged) {
      await tx.userIncidentPopCoverage.deleteMany({ where: { userId } });
      if (role === "ENGINEER" && popIds.length) {
        await tx.userIncidentPopCoverage.createMany({ data: popIds.map((popAssetId) => ({ userId, popAssetId })) });
      }
    }
    if (roleChanged || regionsChanged || popsChanged || phoneChanged || whatsappOptInChanged || activeChanged || fieldMapperChanged) {
      const changes: Record<string, Prisma.InputJsonValue> = {};
      if (roleChanged) changes.role = { from: user.role, to: role };
      if (activeChanged) changes.accountStatus = { from: user.isActive ? "ACTIVE" : "INACTIVE", to: nextActive ? "ACTIVE" : "INACTIVE" };
      if (regionsChanged) changes.regions = { from: oldRegionIds, to: role === "ENGINEER" ? nextRegionIds : [] };
      if (popsChanged) changes.pops = { from: oldPopIds, to: role === "ENGINEER" ? nextPopIds : [] };
      if (phoneChanged) changes.whatsappPhone = { from: user.phoneNumber ? "configured" : "not configured", to: nextPhoneNumber ? "configured" : "not configured" };
      if (whatsappOptInChanged) changes.whatsappOptIn = { from: user.whatsappOptIn, to: nextWhatsappOptIn };
      if (fieldMapperChanged) changes.fieldMapping = { from: user.fieldMapper, to: nextFieldMapper };
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: activeChanged ? (nextActive ? "STAFF_ACCOUNT_REACTIVATED" : "STAFF_ACCOUNT_DEACTIVATED") : "INCIDENT_ROUTING_UPDATED",
          entityType: "User",
          entityId: userId,
          details: {
            label: user.displayName,
            searchText: `${user.displayName} ${user.role} ${role} ${activeChanged ? (nextActive ? "account reactivated" : "account deactivated") : ""} ${phoneChanged || whatsappOptInChanged ? "WhatsApp notification contact updated" : ""} ${fieldMapperChanged ? (nextFieldMapper ? "field mapping granted" : "field mapping removed") : ""}`,
            changes,
          },
        },
      });
    }
    return { kind: "UPDATED" as const };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  if (result.kind === "NOT_FOUND") return NextResponse.json({ error: "User not found or not configurable." }, { status: 404 });
  if (result.kind === "ADMIN_ROLE_IMMUTABLE") return NextResponse.json({ error: "Administrator roles cannot be changed in this team-routing form." }, { status: 400 });
  if (result.kind === "ADMIN_DEACTIVATION") return NextResponse.json({ error: "Administrator accounts cannot be deactivated here." }, { status: 400 });
  if (result.kind === "PHONE_CHANGE_REQUIRES_NEW_OPT_IN") return NextResponse.json({ error: "Save the new phone number first, then confirm WhatsApp opt-in separately." }, { status: 400 });
  if (result.kind === "OPT_IN_REQUIRES_PHONE") return NextResponse.json({ error: "A phone number is required before enabling WhatsApp opt-in." }, { status: 400 });
  if (result.kind === "ACTIVE_ASSIGNMENTS") {
    const error = parsed.data.isActive === false
      ? "This user has active incident assignments or handoffs. Reassign or close those tickets before deactivation."
      : "This user is assigned to or is part of an active incident handoff. Close those tickets before changing their role.";
    return NextResponse.json({ error }, { status: 409 });
  }
  if (result.kind === "ACTIVE_SURVEYS") return NextResponse.json({ error: "This user has unfinished assigned surveys. Reassign or complete them before deactivation." }, { status: 409 });
  if (result.kind === "INVALID_COVERAGE") return NextResponse.json({ error: "Coverage must use regions and PoPs in your organization." }, { status: 400 });
  if (result.kind === "NON_ENGINEER_FIELD_MAPPING") return NextResponse.json({ error: "Only Engineers can be given field mapping." }, { status: 400 });
  if (result.kind === "NON_ENGINEER_COVERAGE") return NextResponse.json({ error: "Only Engineers can have region or PoP coverage." }, { status: 400 });
  return NextResponse.json({ updated: true });
}
