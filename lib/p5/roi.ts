import { z } from "zod";

/**
 * P5 ROI forecast for a project (docs/p5-sales-reports.md, with its formula
 * errors corrected). Pure: callers supply homes passed and costs.
 *
 *   subscribers(m)  = round(homesPassed × takeUp%) × min(1, m / rampMonths)   (rampMonths 0 = immediate)
 *   revenue          = Σ subscribers(m) × ARPU for m = 1 … horizonMonths
 *   cost             = BOQ cables + equipment + labour + permits, + contingency% of that subtotal
 *                      (no BOQ → documented cable km × cost per km, flagged as an estimate)
 *   net              = revenue − cost
 *   payback          = first month whose cumulative revenue ≥ cost (null if not within the horizon)
 *
 * Not modelled (stated in the report): operating costs, churn, price changes,
 * demand growth and discounting, so there is no NPV/IRR.
 */

export const roiAssumptionsSchema = z.object({
  /** Surveyed homes passed; null = use FAT port capacity. */
  homesPassedOverride: z.number().int().min(0).max(10_000_000).nullable().default(null),
  takeUpPct: z.number().min(0).max(100).default(35),
  /** Months for take-up to build linearly to its full level; 0 = immediate. */
  rampMonths: z.number().int().min(0).max(120).default(12),
  /** Average revenue per subscriber per month, in the report currency. */
  arpuPerMonth: z.number().min(0).max(100_000_000).default(8500),
  horizonMonths: z.number().int().min(1).max(240).default(60),
  contingencyPct: z.number().min(0).max(100).default(10),
  /** Only used when the project has no BOQ. */
  costPerKm: z.number().min(0).max(1_000_000_000).default(12_000_000),
});
export type RoiAssumptions = z.infer<typeof roiAssumptionsSchema>;
export const DEFAULT_ROI_ASSUMPTIONS: RoiAssumptions = roiAssumptionsSchema.parse({});

/** Stored JSON → complete assumptions; anything invalid falls back to its default. */
export function readRoiAssumptions(stored: unknown): RoiAssumptions {
  const source = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(roiAssumptionsSchema.shape) as Array<keyof RoiAssumptions>) {
    const field = roiAssumptionsSchema.shape[key].safeParse(source[key]);
    result[key] = field.success ? field.data : DEFAULT_ROI_ASSUMPTIONS[key];
  }
  return result as RoiAssumptions;
}

/**
 * Customer-facing access terminals. The app stores FATs as type FAT or
 * TERMINAL (port reservations accept both), but POP equipment such as racks
 * and routers is also stored as TERMINAL, marked by properties.equipmentType.
 */
export function isAccessTerminal(asset: { type: string; properties: unknown }): boolean {
  if (asset.type === "FAT") return true;
  if (asset.type !== "TERMINAL") return false;
  return !(asset.properties as { equipmentType?: unknown } | null)?.equipmentType;
}

export type HomesPassed = {
  value: number;
  source: "OVERRIDE" | "FAT_PORTS";
  /** FATs counted and how (capacity recorded vs ports recorded vs nothing). */
  fats: { total: number; withCapacity: number; fromPortRecords: number; withoutPorts: number };
};

/** Homes passed from the project's FATs: recorded port capacity, else the number of recorded ports. */
export function homesPassedFromFats(fats: Array<{ portCapacity: unknown; recordedPorts: number }>, override: number | null): HomesPassed {
  let total = 0;
  let withCapacity = 0;
  let fromPortRecords = 0;
  let withoutPorts = 0;
  for (const fat of fats) {
    const capacity = Number(fat.portCapacity);
    if (Number.isFinite(capacity) && capacity > 0) { total += Math.floor(capacity); withCapacity += 1; }
    else if (fat.recordedPorts > 0) { total += fat.recordedPorts; fromPortRecords += 1; }
    else withoutPorts += 1;
  }
  const fatSummary = { total: fats.length, withCapacity, fromPortRecords, withoutPorts };
  return override !== null ? { value: override, source: "OVERRIDE", fats: fatSummary } : { value: total, source: "FAT_PORTS", fats: fatSummary };
}

export type CostInput =
  | { source: "BOQ"; boqVersion: number; currency: string; cables: number; equipment: number; labor: number; permits: number }
  | { source: "ESTIMATE"; currency: string; cableKm: number };

export type WaterfallLayer = { key: "revenue" | "cables" | "equipment" | "labor" | "permits" | "construction" | "contingency" | "net"; label: string; amount: number; cumulative: number };

export type RoiReport = {
  assumptions: RoiAssumptions;
  currency: string;
  homesPassed: HomesPassed;
  subscribersAtFullTakeUp: number;
  monthlyRevenueAtFullTakeUp: number;
  totalRevenue: number;
  costSource: CostInput["source"];
  costSubtotal: number;
  contingency: number;
  totalCost: number;
  netRoi: number;
  /** null when revenue does not cover cost within the horizon. */
  paybackMonths: number | null;
  paybackYears: number | null;
  waterfall: WaterfallLayer[];
  /** Cumulative revenue at the end of each year (or the horizon), for tables. */
  cumulativeByYear: Array<{ month: number; revenue: number }>;
  /** Cumulative revenue at the end of every month 1 … horizon, for charts. */
  cumulativeByMonth: number[];
  notes: string[];
};

const round2 = (value: number) => Math.round(value * 100) / 100;

export function computeRoi(assumptions: RoiAssumptions, homesPassed: HomesPassed, cost: CostInput): RoiReport {
  const a = assumptions;
  const subscribers = Math.round((homesPassed.value * a.takeUpPct) / 100);
  const monthlyFull = subscribers * a.arpuPerMonth;

  let cumulative = 0;
  let paybackMonths: number | null = null;
  const cumulativeByYear: RoiReport["cumulativeByYear"] = [];
  const cumulativeByMonth: number[] = [];
  const costParts = cost.source === "BOQ"
    ? { cables: cost.cables, equipment: cost.equipment, labor: cost.labor, permits: cost.permits }
    : { construction: cost.cableKm * a.costPerKm };
  const costSubtotal = round2(Object.values(costParts).reduce((sum, v) => sum + v, 0));
  const contingency = round2((costSubtotal * a.contingencyPct) / 100);
  const totalCost = round2(costSubtotal + contingency);

  for (let month = 1; month <= a.horizonMonths; month += 1) {
    const share = a.rampMonths > 0 ? Math.min(1, month / a.rampMonths) : 1;
    cumulative += subscribers * share * a.arpuPerMonth;
    if (paybackMonths === null && totalCost > 0 && cumulative >= totalCost) paybackMonths = month;
    cumulativeByMonth.push(round2(cumulative));
    if (month % 12 === 0 || month === a.horizonMonths) cumulativeByYear.push({ month, revenue: round2(cumulative) });
  }
  const totalRevenue = round2(cumulative);
  const netRoi = round2(totalRevenue - totalCost);
  if (totalCost === 0) paybackMonths = 0;

  const waterfall: WaterfallLayer[] = [];
  let running = totalRevenue;
  waterfall.push({ key: "revenue", label: `Revenue (${a.horizonMonths} months)`, amount: totalRevenue, cumulative: running });
  const labels: Record<string, string> = {
    cables: "Cables & fiber", equipment: "Equipment & materials", labor: "Labour", permits: "Permits & rights-of-way", construction: "Construction (estimated)",
  };
  for (const [key, amount] of Object.entries(costParts)) {
    running = round2(running - amount);
    waterfall.push({ key: key as WaterfallLayer["key"], label: labels[key], amount: -round2(amount), cumulative: running });
  }
  running = round2(running - contingency);
  waterfall.push({ key: "contingency", label: `Contingency (${a.contingencyPct}%)`, amount: -contingency, cumulative: running });
  waterfall.push({ key: "net", label: "Net return", amount: netRoi, cumulative: netRoi });

  const notes: string[] = [];
  if (homesPassed.source === "FAT_PORTS" && homesPassed.fats.total === 0) {
    notes.push("The project has no FATs, so homes passed is 0. Enter a surveyed homes-passed figure to forecast revenue.");
  } else if (homesPassed.source === "FAT_PORTS") {
    notes.push(`Homes passed is the port capacity of ${homesPassed.fats.total} FAT${homesPassed.fats.total === 1 ? "" : "s"} in the project; enter a surveyed figure to override it.`);
    if (homesPassed.fats.withoutPorts) notes.push(`${homesPassed.fats.withoutPorts} FAT${homesPassed.fats.withoutPorts === 1 ? " has" : "s have"} no port capacity or ports recorded and add nothing.`);
  } else {
    notes.push("Homes passed is a planner-entered figure.");
  }
  if (cost.source === "ESTIMATE") notes.push(`No BOQ: construction is estimated as ${round2(cost.cableKm)} km of project cable × ${a.costPerKm.toLocaleString("en-US")} per km.`);
  else notes.push(`Costs are from BOQ version ${cost.boqVersion}.`);
  if (a.rampMonths > 0) notes.push(`Take-up builds linearly to ${a.takeUpPct}% over ${a.rampMonths} months.`);
  notes.push("Revenue only: operating costs, churn, price changes and discounting are not modelled.");

  return {
    assumptions: a,
    currency: cost.currency,
    homesPassed,
    subscribersAtFullTakeUp: subscribers,
    monthlyRevenueAtFullTakeUp: round2(monthlyFull),
    totalRevenue,
    costSource: cost.source,
    costSubtotal,
    contingency,
    totalCost,
    netRoi,
    paybackMonths,
    paybackYears: paybackMonths === null ? null : Math.round((paybackMonths / 12) * 10) / 10,
    waterfall,
    cumulativeByYear,
    cumulativeByMonth,
    notes,
  };
}

/** CSV rows: label, value, unit, source — safe against spreadsheet formula injection. */
export function roiToCsv(project: { code: string; name: string }, report: RoiReport): string {
  const rows: Array<[string, string | number, string, string]> = [
    ["Project", `${project.code} · ${project.name}`, "", ""],
    ["Homes passed", report.homesPassed.value, "homes", report.homesPassed.source === "OVERRIDE" ? "planner override" : "FAT port capacity"],
    ["Take-up", report.assumptions.takeUpPct, "%", "assumption"],
    ["Take-up ramp", report.assumptions.rampMonths, "months", "assumption"],
    ["Subscribers at full take-up", report.subscribersAtFullTakeUp, "subscribers", "calculated"],
    ["ARPU", report.assumptions.arpuPerMonth, `${report.currency}/month`, "assumption"],
    ["Monthly revenue at full take-up", report.monthlyRevenueAtFullTakeUp, report.currency, "calculated"],
    ["Horizon", report.assumptions.horizonMonths, "months", "assumption"],
    ...report.waterfall.map((layer): [string, number, string, string] => [layer.label, layer.amount, report.currency, layer.key === "revenue" || layer.key === "net" || layer.key === "contingency" ? "calculated" : report.costSource === "BOQ" ? "BOQ" : "estimate"]),
    ["Total cost", report.totalCost, report.currency, "calculated"],
    ["Payback", report.paybackYears ?? "not within horizon", report.paybackYears === null ? "" : "years", "calculated"],
  ];
  const cell = (value: string | number) => {
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text) && typeof value === "string") text = `'${text}`; // formula injection guard (text cells only)
    return `"${text.replaceAll('"', '""')}"`;
  };
  return ["label,value,unit,source", ...rows.map((row) => row.map(cell).join(","))].join("\r\n");
}
