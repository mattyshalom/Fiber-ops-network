import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { generatePassword } from "@/lib/billing/nt-hash";
import { clearModuleCache, MODULE_LABELS, MODULES, type ModuleKey } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { isPlatformAdmin } from "@/lib/roles";
import { loadSampleData, sampleDataOf } from "@/lib/sample-data";

/**
 * Platform console (docs/p11-modules.md §7): the platform operator adds organizations, switches
 * their modules and suspends them. Every change is recorded in the target organization's audit
 * history (actor: the operator).
 */
export async function requirePlatform() {
  const { session, response } = await requireSession();
  if (response || !session) return { response: response! };
  if (!(await isPlatformOperator(session))) return { response: NextResponse.json({ error: "Only the platform operator can do this." }, { status: 403 }) };
  return { session };
}

/**
 * The platform operator is a PLATFORM_ADMIN *in the platform owner's organization* (isPlatform).
 * The role alone is not enough: an ISP's organization never reaches the console, even if one of
 * its accounts somehow carried the role.
 */
export async function isPlatformOperator(session: { role: string; organizationId: string }) {
  if (!isPlatformAdmin(session.role)) return false;
  const org = await prisma.organization.findUnique({ where: { id: session.organizationId }, select: { isPlatform: true, suspendedAt: true } });
  return !!org?.isPlatform && !org.suspendedAt;
}

export class PlatformError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const moduleList = z.array(z.enum(MODULES)).max(MODULES.length)
  .transform((list) => MODULES.filter((m) => m === "core" || list.includes(m))); // fixed order, core always

export const createOrgSchema = z.object({
  name: z.string().trim().min(2).max(120),
  adminName: z.string().trim().min(2).max(120),
  adminEmail: z.email().trim().toLowerCase().max(200),
  modules: moduleList,
  /** Start with a small, labelled sample network and stock the organization can remove later. */
  sampleData: z.boolean().default(false),
}).strict();

export const updateOrgSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  modules: moduleList.optional(),
  suspended: z.boolean().optional(),
  reason: z.string().trim().max(300).optional(),
}).strict().refine((v) => v.name !== undefined || v.modules !== undefined || v.suspended !== undefined, "Nothing to change.");

const label = (keys: readonly string[]) => keys.filter((k) => k !== "core").map((k) => MODULE_LABELS[k as ModuleKey] ?? k).join(", ") || "core only";

/** Every organization with what any pricing would need to count. */
export async function listOrganizations() {
  const [orgs, users, devices, onts, subs, customers] = await Promise.all([
    prisma.organization.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true, modules: true, modulesChangedAt: true, suspendedAt: true, suspendedReason: true, createdAt: true, settings: true } }),
    prisma.user.groupBy({ by: ["organizationId"], where: { isActive: true }, _count: { _all: true } }),
    prisma.nmsDevice.groupBy({ by: ["organizationId"], _count: { _all: true } }),
    prisma.nmsOnt.groupBy({ by: ["organizationId"], _count: { _all: true } }),
    prisma.subscription.groupBy({ by: ["organizationId"], where: { status: { not: "TERMINATED" } }, _count: { _all: true } }),
    prisma.customer.groupBy({ by: ["organizationId"], _count: { _all: true } }),
  ]);
  const count = (rows: Array<{ organizationId: string; _count: { _all: number } }>) => new Map(rows.map((r) => [r.organizationId, r._count._all]));
  const [u, d, o, s, c] = [count(users), count(devices), count(onts), count(subs), count(customers)];
  const admins = await prisma.user.findMany({ where: { role: { in: ["ORG_ADMIN", "PLATFORM_ADMIN"] }, isActive: true }, select: { organizationId: true, email: true, displayName: true }, orderBy: { createdAt: "asc" } });
  return orgs.map(({ settings, ...org }) => ({
    ...org,
    sampleData: !!sampleDataOf(settings),
    modules: MODULES.filter((m) => m === "core" || org.modules.includes(m)),
    admins: admins.filter((a) => a.organizationId === org.id).map((a) => ({ email: a.email, name: a.displayName })),
    counts: { users: u.get(org.id) ?? 0, devices: d.get(org.id) ?? 0, onts: o.get(org.id) ?? 0, subscribers: s.get(org.id) ?? 0, customers: c.get(org.id) ?? 0 },
  }));
}

/** Recent platform changes across organizations (newest first). */
export async function platformHistory(limit = 30) {
  return prisma.auditEvent.findMany({
    where: { action: { startsWith: "PLATFORM_" } },
    orderBy: { createdAt: "desc" }, take: limit,
    select: { id: true, action: true, createdAt: true, details: true, organization: { select: { name: true } }, actor: { select: { displayName: true } } },
  });
}

/**
 * Add an organization and its first administrator. The administrator gets a one-time password,
 * shown once to the operator, and must choose their own at first sign-in.
 */
export async function createOrganization(actor: { id: string; organizationId: string }, input: z.infer<typeof createOrgSchema>) {
  if (await prisma.user.findFirst({ where: { email: input.adminEmail }, select: { id: true } })) throw new PlatformError("An account with this e-mail already exists.", 409);
  const password = generatePassword(16);
  const passwordHash = await bcrypt.hash(password, 12);
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    const org = await tx.organization.create({ data: { name: input.name, modules: input.modules, modulesChangedAt: now } });
    const admin = await tx.user.create({ data: { organizationId: org.id, email: input.adminEmail, displayName: input.adminName, role: "ORG_ADMIN", passwordHash, passwordSetByAdmin: true, passwordChangedAt: now } });
    if (input.sampleData) {
      const sampleData = await loadSampleData(tx, org.id, admin.id);
      await tx.organization.update({ where: { id: org.id }, data: { settings: { sampleData } } });
    }
    await tx.auditEvent.create({ data: { organizationId: org.id, actorId: actor.id, action: "PLATFORM_ORGANIZATION_CREATED", entityType: "Organization", entityId: org.id,
      details: { label: `Organization "${org.name}" added with ${label(input.modules)}; administrator ${input.adminEmail}${input.sampleData ? "; with sample data" : "; empty"}`, modules: input.modules, sampleData: input.sampleData } } });
    return { org, admin };
  });
  return { id: result.org.id, name: result.org.name, admin: { id: result.admin.id, email: result.admin.email }, password };
}

/** Rename, change modules, suspend or resume. The operator cannot suspend their own organization. */
export async function updateOrganization(actor: { id: string; organizationId: string }, id: string, input: z.infer<typeof updateOrgSchema>) {
  const org = await prisma.organization.findUnique({ where: { id }, select: { id: true, name: true, modules: true, suspendedAt: true } });
  if (!org) throw new PlatformError("Organization not found.", 404);
  if (input.suspended && id === actor.organizationId) throw new PlatformError("You cannot suspend your own organization.", 409);
  if (input.suspended && (await prisma.organization.findUnique({ where: { id }, select: { isPlatform: true } }))?.isPlatform) throw new PlatformError("The platform organization cannot be suspended.", 409);
  const now = new Date();
  const changes: Array<{ action: string; label: string; details: Record<string, unknown> }> = [];
  const data: Record<string, unknown> = {};
  if (input.name !== undefined && input.name !== org.name) {
    data.name = input.name;
    changes.push({ action: "PLATFORM_ORGANIZATION_RENAMED", label: `Renamed from "${org.name}" to "${input.name}"`, details: { from: org.name, to: input.name } });
  }
  if (input.modules !== undefined) {
    const before = MODULES.filter((m) => m === "core" || org.modules.includes(m));
    const added = input.modules.filter((m) => !before.includes(m));
    const removed = before.filter((m) => !input.modules!.includes(m));
    if (added.length || removed.length) {
      data.modules = input.modules; data.modulesChangedAt = now;
      changes.push({ action: "PLATFORM_MODULES_CHANGED", label: [added.length ? `Switched on: ${label(added)}` : "", removed.length ? `Switched off: ${label(removed)}` : ""].filter(Boolean).join("; "),
        details: { from: before, to: input.modules } });
    }
  }
  if (input.suspended !== undefined && input.suspended !== !!org.suspendedAt) {
    data.suspendedAt = input.suspended ? now : null;
    data.suspendedReason = input.suspended ? input.reason || null : null;
    changes.push(input.suspended
      ? { action: "PLATFORM_ORGANIZATION_SUSPENDED", label: `Suspended${input.reason ? `: ${input.reason}` : ""}`, details: { reason: input.reason ?? null } }
      : { action: "PLATFORM_ORGANIZATION_RESUMED", label: "Access resumed", details: {} });
  }
  if (!changes.length) return { changed: false };
  await prisma.$transaction([
    prisma.organization.update({ where: { id }, data }),
    ...changes.map((c) => prisma.auditEvent.create({ data: { organizationId: id, actorId: actor.id, action: c.action, entityType: "Organization", entityId: id,
      details: { label: `${input.name ?? org.name}: ${c.label}`, ...c.details } as object } })),
  ]);
  clearModuleCache(id);
  return { changed: true };
}
