import type { Prisma } from "@prisma/client";

export const POP_READINESS =["PLANNED", "INSTALLED", "COMMISSIONED", "DAMAGED", "RETIRED"] as const;
export type PopReadiness = (typeof POP_READINESS)[number];

export const POP_SITE_TYPES = ["PRIMARY_POP", "SECONDARY_POP", "EDGE_POP", "CABINET"] as const;

/**
 * Assets have no regionId column. A POP records its region in properties.pop.regionId;
 * any other asset inherits the region of its project. Match either.
 */
export function assetRegionFilter(regionId: string): Prisma.AssetWhereInput {
  return {
    OR: [
      { properties: { path: ["pop", "regionId"], equals: regionId } },
      { project: { regionId } },
    ],
  };
}
export const CHECKLIST_STATUSES = ["PENDING", "DONE", "NA"] as const;

export interface ChecklistItem {
  id: string;
  label: string;
  required: boolean;
  status: (typeof CHECKLIST_STATUSES)[number];
  completedBy?: string | null;
  completedAt?: string | null;
  evidenceUrl?: string | null;
  waivedBy?: string | null;
  waivedAt?: string | null;
  waiverReason?: string | null;
}

export const DEFAULT_POP_CHECKLIST: ChecklistItem[] = [
  { id: "civil", label: "Site civil works complete", required: true, status: "PENDING" },
  { id: "power", label: "Power & grounding installed", required: true, status: "PENDING" },
  { id: "rack-odf", label: "Rack & ODF installed", required: true, status: "PENDING" },
  { id: "splice", label: "Fiber termination & splicing complete", required: true, status: "PENDING" },
  { id: "cabled", label: "Equipment racked & cabled", required: true, status: "PENDING" },
  { id: "burnin", label: "Power-on & burn-in passed", required: true, status: "PENDING" },
  { id: "acceptance", label: "Acceptance test (OTDR/loss) passed", required: true, status: "PENDING" },
  { id: "docs", label: "Documentation uploaded (as-built, photos)", required: true, status: "PENDING" },
  { id: "handover", label: "Handover to NOC", required: true, status: "PENDING" },
];

export function checklistComplete(checklist: ChecklistItem[]): boolean {
  return checklist.filter((c) => c.required).every((c) => c.status === "DONE" || c.status === "NA");
}

export function isPopProfileComplete(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const pop = raw as Record<string, unknown>;
  const siteCode = pop.siteCode ?? pop.code;
  const siteName = pop.siteName ?? pop.name;
  return Boolean(siteCode && siteName && pop.regionId && pop.siteType && pop.ownership && pop.coordinates);
}

export function canTransitionReadiness(
  from: string,
  to: PopReadiness,
  checklist: ChecklistItem[],
  opts?: { profileComplete?: boolean; hasEquipment?: boolean; reasonProvided?: boolean },
): { ok: boolean; reason?: string } {
  if (from === to) return { ok: true };
  if (to === "RETIRED") return { ok: true }; // role enforced by caller
  if (to === "DAMAGED") {
    if (from === "COMMISSIONED" || from === "INSTALLED" || from === "PLANNED") return { ok: true };
    return { ok: false, reason: "Invalid transition to DAMAGED." };
  }
  if (from === "DAMAGED") {
    if (to === "COMMISSIONED" || to === "PLANNED" || to === "INSTALLED") return { ok: true }; // policy/role enforced by caller
    return { ok: false, reason: "Invalid transition from DAMAGED." };
  }
  const order: readonly string[] = ["PLANNED", "INSTALLED", "COMMISSIONED"];
  const fi = order.indexOf(from);
  const ti = order.indexOf(to);
  if (fi < 0 || ti < 0) return { ok: false, reason: "Invalid readiness transition." };
  if (ti !== fi + 1) return { ok: false, reason: "Readiness must advance one step at a time." };
  if (to === "INSTALLED") {
    if (opts?.profileComplete === false) return { ok: false, reason: "Site profile must be complete before marking INSTALLED." };
    if (opts?.hasEquipment === false) return { ok: false, reason: "At least one linked equipment/rack record is required (or approved waiver)." };
    return { ok: true };
  }
  if (to === "COMMISSIONED") {
    if (!checklistComplete(checklist)) return { ok: false, reason: "Required commissioning checklist items must be DONE or NA/waived." };
    return { ok: true };
  }
  return { ok: true };
}

export function capacityUtilization(used: number, total: number): number | null {
  if (!total || total <= 0) return null;
  return Math.round((used / total) * 1000) / 10;
}

export function defaultChecklistInstance(): ChecklistItem[] {
  return DEFAULT_POP_CHECKLIST.map((i) => ({ ...i }));
}
