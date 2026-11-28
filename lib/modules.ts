import { flags } from "@/lib/feature-flags";
import { prisma } from "@/lib/prisma";

/**
 * Modules per organization (docs/p11-modules.md).
 *
 * A module is on for an organization only when it is on for the server (the
 * .env switches in lib/feature-flags.ts stay as the operator's master switch)
 * AND it is in Organization.modules. Switching a module off hides it; its data
 * is kept.
 */
export { isModuleKey, MODULE_LABELS, MODULES, type ModuleKey } from "@/lib/module-keys";
import { MODULES, type ModuleKey } from "@/lib/module-keys";

/** Is the module switched on for this server at all? (.env master switch) */
export function serverHasModule(key: ModuleKey): boolean {
  switch (key) {
    case "monitoring": return flags.nms;
    case "subscribers": return flags.billing;
    case "chat": return flags.chat;
    case "kpi": return flags.kpi;
    case "integrations": return flags.p5Webhooks;
    // insights: each analysis keeps its own P5_* switch, checked beside the module.
    default: return true;
  }
}

const TTL_MS = 30_000;
const cache = new Map<string, { at: number; modules: Set<string> | null }>();

/** Forget cached module lists (after the platform changes them; tests). */
export function clearModuleCache(organizationId?: string) {
  if (organizationId) cache.delete(organizationId);
  else cache.clear();
}

/**
 * The organization's own module list (not combined with the server switches); null if it does not
 * exist. A suspended organization has none (docs/p11-modules.md §7).
 */
async function storedModules(organizationId: string): Promise<Set<string> | null> {
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.modules;
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { modules: true, suspendedAt: true } }).catch(() => null);
  const modules = org ? new Set(org.suspendedAt ? [] : org.modules) : null;
  cache.set(organizationId, { at: Date.now(), modules });
  return modules;
}

/** Is this module on for the server and for this organization? `core` is always on. */
export async function hasModule(organizationId: string, key: ModuleKey): Promise<boolean> {
  if (!serverHasModule(key)) return false;
  const modules = await storedModules(organizationId);
  if (key === "core") return !!modules; // any existing organization (suspended ones are refused at sign-in)
  return !!modules?.has(key);
}

/** Prisma filter for organizations that have every one of these modules and are not suspended: for workers. */
export function moduleWhere(...keys: ModuleKey[]) {
  return { modules: { hasEvery: keys as string[] }, suspendedAt: null };
}

/** All modules on for this organization (server switches applied). */
export async function orgModules(organizationId: string): Promise<ModuleKey[]> {
  const modules = await storedModules(organizationId);
  return MODULES.filter((key) => serverHasModule(key) && (key === "core" || !!modules?.has(key)));
}

/** Organizations that have the module on: for background workers. Empty when the server has it off. */
export async function orgsWithModule(key: ModuleKey): Promise<string[]> {
  if (!serverHasModule(key)) return [];
  const where = key === "core" ? { suspendedAt: null } : moduleWhere(key);
  return (await prisma.organization.findMany({ where, select: { id: true } })).map((o) => o.id);
}

/**
 * Which module an API path belongs to (first segment after /api/). Paths not
 * listed are core. Used by requireSession() with the path middleware.ts stamps.
 */
const API_MODULES: Record<string, ModuleKey> = {
  assets: "network", projects: "network", connections: "network", splicing: "network", assistant: "network", boxes: "network", closures: "network",
  pops: "network", surveys: "network", splitters: "network", strands: "network", endpoints: "network",
  ports: "network", reservations: "network", imports: "network", exports: "network", direction: "network",
  inventory: "inventory",
  incidents: "incidents", "incident-sla": "incidents", reports: "incidents", portal: "incidents", heatmap: "incidents",
  nms: "monitoring",
  billing: "subscribers", requests: "subscribers", join: "subscribers", my: "subscribers",
  chat: "chat",
  kpi: "kpi",
  p5: "insights",
};

export function moduleForApiPath(pathname: string): ModuleKey {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "api" || !parts[1]) return "core";
  if (parts[1] === "p5" && parts[2] === "webhooks") return "integrations";
  return API_MODULES[parts[1]] ?? "core";
}

export const MODULE_OFF_MESSAGE = "This is not part of your organization's plan.";
