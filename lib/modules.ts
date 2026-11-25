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
export const MODULES = ["core", "network", "inventory", "incidents", "monitoring", "subscribers", "chat", "kpi", "insights", "integrations"] as const;
export type ModuleKey = (typeof MODULES)[number];

export const MODULE_LABELS: Record<ModuleKey, string> = {
  core: "Core",
  network: "Network records & planning",
  inventory: "Inventory & equipment",
  incidents: "Incidents & SLA",
  monitoring: "Network monitoring (NOC)",
  subscribers: "Subscribers & billing",
  chat: "Team chat",
  kpi: "Staff KPIs",
  insights: "Forecasting & analysis",
  integrations: "Webhooks & API",
};

export const isModuleKey = (value: string): value is ModuleKey => (MODULES as readonly string[]).includes(value);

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

/** The organization's own module list (not combined with the server switches); null if it does not exist. */
async function storedModules(organizationId: string): Promise<Set<string> | null> {
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.modules;
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { modules: true } }).catch(() => null);
  const modules = org ? new Set(org.modules) : null;
  cache.set(organizationId, { at: Date.now(), modules });
  return modules;
}

/** Is this module on for the server and for this organization? `core` is always on. */
export async function hasModule(organizationId: string, key: ModuleKey): Promise<boolean> {
  if (!serverHasModule(key)) return false;
  if (key === "core") return true;
  const modules = await storedModules(organizationId);
  return !!modules?.has(key);
}

/** All modules on for this organization (server switches applied). */
export async function orgModules(organizationId: string): Promise<ModuleKey[]> {
  const modules = await storedModules(organizationId);
  return MODULES.filter((key) => serverHasModule(key) && (key === "core" || !!modules?.has(key)));
}

/** Organizations that have the module on: for background workers. Empty when the server has it off. */
export async function orgsWithModule(key: ModuleKey): Promise<string[]> {
  if (!serverHasModule(key)) return [];
  const where = key === "core" ? {} : { modules: { has: key } };
  return (await prisma.organization.findMany({ where, select: { id: true } })).map((o) => o.id);
}

/**
 * Which module an API path belongs to (first segment after /api/). Paths not
 * listed are core. Used by requireSession() with the path middleware.ts stamps.
 */
const API_MODULES: Record<string, ModuleKey> = {
  assets: "network", projects: "network", connections: "network", boxes: "network", closures: "network",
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
