/**
 * Equipment costs and replacement suggestions (EQ6 sections 2 and 4). Pure and
 * browser-safe. EQ5's Overview and unit page use it, as do EQ6's report pages.
 * Nothing calculated here is ever stored.
 */
import {
  daysDown, jobTotalCents, meterTypeOf, shiftDays, type MeterReading, type ServiceEquipmentType,
} from "./equipmentService";

/** The default range: the last 365 days, ending today. */
export const lastTwelveMonths = (today: string) => ({ from: shiftDays(today, -364), to: today });

export const COST_RANGES = ["12m", "year", "last_year", "all"] as const;
export type CostRange = typeof COST_RANGES[number];

/** The days a range choice covers, from the Colorado `today`. */
export function costRange(key: CostRange, today: string): { from: string; to: string } {
  const year = Number(today.slice(0, 4));
  if (key === "year") return { from: `${year}-01-01`, to: today };
  if (key === "last_year") return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
  if (key === "all") return { from: "0001-01-01", to: today };
  return lastTwelveMonths(today);
}

export interface CostJob {
  kind: string; status: string; system: string | null; downFrom: string | null; finishedOn: string | null;
  hours: number | null; laborRateCents: number | null; vendorCostCents: number | null; otherCostCents: number | null;
  parts: { quantity: number; unitCostCents: number | null }[];
}

export interface UnitFigures {
  totalCents: number;
  ourShopCents: number;
  outsideCents: number;
  repairCents: number;
  serviceCents: number;
  daysDown: number;
  /** Systems repaired in the range, "other" left out. */
  systems: Record<string, number>;
  /** Null means "Not enough data". */
  costPerUseCents: number | null;
  /** Finished jobs of any kind, ever. */
  finishedEver: number;
}

/** Readings must be this far apart, in days and in use, to price a mile or hour. */
const RUNNING_COST = { days: 90, miles: 1000, hours: 50 } as const;

function useInRange(
  unit: { equipmentType: string; meterType?: string | null }, readings: MeterReading[], range: { from: string; to: string },
) {
  const meterType = meterTypeOf(unit);
  if (meterType === "none") return null;
  let own = readings.filter(r => r.meterType === meterType && r.readOn >= range.from && r.readOn <= range.to)
    .sort((a, b) => a.readOn.localeCompare(b.readOn) || new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  // A correction starts the history over.
  const corrected = own.map(r => r.source).lastIndexOf("correction");
  if (corrected >= 0) own = own.slice(corrected);
  const first = own[0], last = own.at(-1);
  if (!first || !last) return null;
  const apart = (Date.parse(`${last.readOn}T00:00:00Z`) - Date.parse(`${first.readOn}T00:00:00Z`)) / 86_400_000;
  const change = last.value - first.value;
  return apart >= RUNNING_COST.days && change >= RUNNING_COST[meterType] ? change : null;
}

/** One unit's figures for a date range. Only finished jobs count, by the day they finished. */
export function unitFigures(
  unit: { equipmentType: string; meterType?: string | null }, jobs: CostJob[], readings: MeterReading[],
  range: { from: string; to: string }, shopRateCents: number,
): UnitFigures {
  const done = jobs.filter(job => job.status === "done");
  const figures: UnitFigures = {
    totalCents: 0, ourShopCents: 0, outsideCents: 0, repairCents: 0, serviceCents: 0, daysDown: 0, systems: {},
    costPerUseCents: null, finishedEver: done.length,
  };
  for (const job of done) {
    if (!job.finishedOn || job.finishedOn < range.from || job.finishedOn > range.to) continue;
    const total = jobTotalCents(job, job.parts, shopRateCents);
    const outside = job.vendorCostCents ?? 0;
    figures.totalCents += total;
    figures.outsideCents += outside;
    figures.ourShopCents += total - outside;
    if (job.kind === "repair") {
      figures.repairCents += total;
      if (job.system && job.system !== "other") figures.systems[job.system] = (figures.systems[job.system] ?? 0) + 1;
    } else figures.serviceCents += total;
    figures.daysDown += daysDown(job) ?? 0;
  }
  const use = useInRange(unit, readings, range);
  if (use !== null) figures.costPerUseCents = figures.totalCents / use;
  return figures;
}

export const EXPECTED_LIFE: Record<ServiceEquipmentType, { years: number; use: number | null; meter: "miles" | "hours" | null }> = {
  truck: { years: 12, use: 200_000, meter: "miles" },
  other_vehicle: { years: 12, use: 200_000, meter: "miles" },
  trailer: { years: 15, use: null, meter: null },
  mower: { years: 7, use: 3000, meter: "hours" },
  skid_steer: { years: 12, use: 5000, meter: "hours" },
  atv_utv: { years: 12, use: null, meter: null },
  specialty: { years: 10, use: null, meter: null },
};

export type ReplacementReason =
  | { code: "age"; age: number; expected: number }
  | { code: "use"; value: number; expected: number; meterType: "miles" | "hours" }
  | { code: "repairCost"; percent: number | null }
  | { code: "down"; days: number }
  | { code: "system"; system: string; count: number };

export interface ReplacementSuggestion {
  verdict: "replace" | "watch" | "keep" | "new";
  points: number;
  reasons: ReplacementReason[];
  /** Facts that would be needed to score age or repair cost. */
  missing: ("value" | "year")[];
}

export function replacementSuggestion(
  unit: { equipmentType: string; meterType?: string | null; year: number | null; currentValueCents: number | null },
  figures: UnitFigures, estimatedUse: number | null, today: string,
): ReplacementSuggestion {
  const life = EXPECTED_LIFE[unit.equipmentType as ServiceEquipmentType] ?? EXPECTED_LIFE.specialty;
  const reasons: ReplacementReason[] = [];
  const missing: ReplacementSuggestion["missing"] = [];
  let points = 0;
  const add = (worth: number, reason: ReplacementReason) => { points += worth; reasons.push(reason); };

  if (unit.year == null) missing.push("year");
  else {
    const age = Number(today.slice(0, 4)) - unit.year;
    if (age >= life.years) add(1, { code: "age", age, expected: life.years });
  }
  if (life.use !== null && life.meter && meterTypeOf(unit) === life.meter && estimatedUse !== null && estimatedUse >= life.use) {
    add(1, { code: "use", value: estimatedUse, expected: life.use, meterType: life.meter });
  }
  const value = unit.currentValueCents;
  if (value == null) missing.push("value");
  else if (figures.repairCents > 0) {
    // Whole-number comparisons, so exactly 15% and 30% count.
    const atLeast = (percent: number) => figures.repairCents * 100 >= value * percent;
    const percent = value > 0 ? Math.floor(figures.repairCents * 100 / value) : null;
    if (atLeast(30)) add(2, { code: "repairCost", percent });
    else if (atLeast(15)) add(1, { code: "repairCost", percent });
  }
  if (figures.daysDown >= 10) add(1, { code: "down", days: figures.daysDown });
  const repeated = Object.entries(figures.systems).filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1])[0];
  if (repeated) add(1, { code: "system", system: repeated[0], count: repeated[1] });

  const verdict = figures.finishedEver < 2 ? "new" : points >= 4 ? "replace" : points >= 2 ? "watch" : "keep";
  return { verdict, points, reasons, missing };
}

export const isPlated = (unit: { licensePlate?: string | null }) => !!unit.licensePlate?.trim();

export type MissingDetail = "serial" | "fuelCard" | "gvwr";
export function missingDetails(unit: {
  equipmentType: string; serialNumber?: string | null; fuelCard?: string | null; gvwrLbs?: number | null;
}): MissingDetail[] {
  const truck = unit.equipmentType === "truck";
  return [
    !unit.serialNumber?.trim() && "serial" as const,
    truck && !unit.fuelCard?.trim() && "fuelCard" as const,
    truck && !unit.gvwrLbs && "gvwr" as const,
  ].filter((v): v is MissingDetail => !!v);
}
