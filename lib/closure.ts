export const CLOSURE_TYPES = ["DOME", "INLINE", "BRANCH", "FAT_ENCLOSURE", "TRAY", "CUSTOM"] as const;
export const SEAL_STATES = ["SEALED", "OPEN", "DAMAGED_SEAL", "UNKNOWN"] as const;

export const CLOSURE_INSPECTION_CADENCE_DAYS = 180;
export const CLOSURE_UTILIZATION_WARN_PCT = 80;
export const CLOSURE_UTILIZATION_CRITICAL_PCT = 95;

export interface ClosureProfile {
  closureType: (typeof CLOSURE_TYPES)[number];
  manufacturer?: string | null;
  model?: string | null;
  trayCount?: number | null;
  spliceCapacity: number;
  sealState: (typeof SEAL_STATES)[number];
  condition?: string | null;
  installedAt?: string | null;
  lastInspectedAt?: string | null;
  nextInspectionDueAt?: string | null;
  inspectionCadenceDays: number;
  notes?: string | null;
}

export function utilizationPct(used: number, capacity: number): number | null {
  if (!capacity || capacity <= 0) return null;
  return Math.round((used / capacity) * 1000) / 10;
}

export function utilizationLevel(pct: number | null): "ok" | "warn" | "critical" {
  if (pct === null) return "ok";
  if (pct >= CLOSURE_UTILIZATION_CRITICAL_PCT) return "critical";
  if (pct >= CLOSURE_UTILIZATION_WARN_PCT) return "warn";
  return "ok";
}

export function nextDueAt(inspectedAt: Date | string, cadenceDays = CLOSURE_INSPECTION_CADENCE_DAYS): Date {
  const d = typeof inspectedAt === "string" ? new Date(inspectedAt) : inspectedAt;
  return new Date(d.getTime() + cadenceDays * 86400000);
}

export function isOverdue(nextDueOrLastInspected: Date | string | null | undefined, cadenceDaysOrNow: number | Date = CLOSURE_INSPECTION_CADENCE_DAYS, nowOrRetired: Date | boolean = new Date()): boolean {
  // New signature: (nextDueAt, now?, isRetired?)
  // Compat signature: (lastInspectedAt, cadenceDays, now?)
  if (typeof cadenceDaysOrNow === "number") {
    const lastInspectedAt = nextDueOrLastInspected as Date | null;
    const cadenceDays = cadenceDaysOrNow;
    const now = (nowOrRetired instanceof Date) ? nowOrRetired : new Date();
    if (!lastInspectedAt) return true;
    const due = new Date((typeof lastInspectedAt === "string" ? new Date(lastInspectedAt) : lastInspectedAt).getTime() + cadenceDays * 86400000);
    return now > due;
  }
  const nextDue = nextDueOrLastInspected as Date | string | null | undefined;
  const now = cadenceDaysOrNow instanceof Date ? cadenceDaysOrNow : new Date();
  const isRetired = typeof nowOrRetired === "boolean" ? nowOrRetired : false;
  if (isRetired) return false;
  if (!nextDue) return false;
  const d = typeof nextDue === "string" ? new Date(nextDue) : nextDue;
  return now.getTime() > d.getTime();
}

const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const oneOf = <T extends string>(options: readonly T[], v: unknown): T | undefined => options.find((o) => o === v);

export function normalizeClosureProfile(raw: unknown): ClosureProfile {
  const p = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof ClosureProfile, unknown>>;
  const closureType = oneOf(CLOSURE_TYPES, p.closureType) ?? "CUSTOM";
  const sealState = oneOf(SEAL_STATES, p.sealState) ?? "UNKNOWN";
  const spliceCapacity = Number.isFinite(Number(p.spliceCapacity)) ? Math.max(0, Math.trunc(Number(p.spliceCapacity))) : 0;
  const inspectionCadenceDays = Number.isFinite(Number(p.inspectionCadenceDays)) && Number(p.inspectionCadenceDays) > 0 ? Math.trunc(Number(p.inspectionCadenceDays)) : CLOSURE_INSPECTION_CADENCE_DAYS;
  return {
    closureType,
    manufacturer: text(p.manufacturer),
    model: text(p.model),
    trayCount: Number.isFinite(Number(p.trayCount)) ? Math.trunc(Number(p.trayCount)) : null,
    spliceCapacity,
    sealState,
    condition: text(p.condition),
    installedAt: text(p.installedAt),
    lastInspectedAt: text(p.lastInspectedAt),
    nextInspectionDueAt: text(p.nextInspectionDueAt),
    inspectionCadenceDays,
    notes: text(p.notes),
  };
}
