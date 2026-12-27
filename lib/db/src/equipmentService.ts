/**
 * Equipment service math (EQ1). Pure and browser-safe: no database, clock or
 * time zone. Callers pass `today` (the Colorado calendar day) as YYYY-MM-DD.
 * Nothing calculated here is ever stored.
 */

export const METER_TYPES = ["miles", "hours", "none"] as const;
export type MeterType = typeof METER_TYPES[number];
export type ReadingMeterType = Exclude<MeterType, "none">;

export const SHOP_OPINIONS = ["keep", "one_more_season", "replace"] as const;
export type ShopOpinion = typeof SHOP_OPINIONS[number];

export const READING_SOURCES = ["check", "job", "correction"] as const;
export type ReadingSource = typeof READING_SOURCES[number];

export const SERVICE_EQUIPMENT_TYPES = ["truck", "mower", "trailer", "skid_steer", "atv_utv", "specialty", "other_vehicle"] as const;
export type ServiceEquipmentType = typeof SERVICE_EQUIPMENT_TYPES[number];

/** A single reading may rise this much before it needs confirming. */
export const READING_JUMP_LIMIT: Record<ReadingMeterType, number> = { miles: 4000, hours: 200 };

export function defaultMeterType(equipmentType: string): MeterType {
  if (equipmentType === "truck" || equipmentType === "other_vehicle") return "miles";
  if (equipmentType === "mower" || equipmentType === "skid_steer") return "hours";
  return "none";
}

export function meterTypeOf(unit: { equipmentType: string; meterType?: string | null }): MeterType {
  return (unit.meterType as MeterType | null | undefined) ?? defaultMeterType(unit.equipmentType);
}

export interface DefaultServiceTask {
  equipmentType: ServiceEquipmentType;
  defaultKey: string;
  name: string;
  everyMeter: number | null;
  everyMonths: number | null;
  position: number;
}

type Plan = [key: string, name: string, everyMeter: number | null, everyMonths: number | null][];
const vehiclePlan: Plan = [
  ["oil", "Oil and filter", 5000, 6],
  ["rotate", "Tire rotation", 10000, 12],
  ["brake", "Brake service", 30000, 24],
  ["trans", "Transmission service", 50000, 48],
];
const plans: Record<ServiceEquipmentType, Plan> = {
  truck: vehiclePlan,
  other_vehicle: vehiclePlan,
  trailer: [
    ["bearings", "Repack wheel bearings", null, 12],
    ["lights", "Lights, brakes and coupler", null, 6],
  ],
  mower: [
    ["oil", "Oil and filter", 100, 12],
    ["blades", "Sharpen or swap blades", 40, 3],
    ["belts", "Belts and spindles", 300, 12],
  ],
  skid_steer: [
    ["oil", "Oil and filter", 250, 12],
    ["hydraulic", "Hydraulic filter", 500, 24],
    ["grease", "Full grease", 50, 2],
  ],
  atv_utv: [
    ["oil", "Oil and filter", null, 12],
    ["snow_prep", "Snow prep: plow, battery, belts", null, 12],
  ],
  specialty: [["snow_prep", "Snow prep: hydraulics, edge, wiring", null, 12]],
};

export const DEFAULT_SERVICE_TASKS: DefaultServiceTask[] = SERVICE_EQUIPMENT_TYPES.flatMap(equipmentType =>
  plans[equipmentType].map(([defaultKey, name, everyMeter, everyMonths], position) =>
    ({ equipmentType, defaultKey, name, everyMeter, everyMonths, position })));

// ── Calendar helpers (UTC is only a day-number representation) ──────────────
const DAY = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
const fromDayNumber = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
export const shiftDays = (date: string, days: number) => fromDayNumber(dayNumber(date) + days);
const daysFrom = (from: string, to: string) => dayNumber(to) - dayNumber(from);

/** Add calendar months, clamped to the end of the resulting month. */
export function addMonthsClamped(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/** Mowers are used April 1 to October 31. */
export function isMowerSeason(date: string): boolean {
  const month = Number(date.slice(5, 7));
  return month >= 4 && month <= 10;
}

/** Days of use after `from`, up to and including `to`. */
function useDays(from: string, to: string, equipmentType: string): number {
  if (to <= from) return 0;
  if (equipmentType !== "mower") return daysFrom(from, to);
  let count = 0;
  for (let day = dayNumber(from) + 1; day <= dayNumber(to); day++) if (isMowerSeason(fromDayNumber(day))) count++;
  return count;
}

/** The date on which `days` of use have passed since `from`. */
function afterUseDays(from: string, days: number, equipmentType: string): string {
  if (equipmentType !== "mower") return shiftDays(from, days);
  let day = dayNumber(from);
  for (let left = days; left > 0;) if (isMowerSeason(fromDayNumber(++day))) left--;
  return fromDayNumber(day);
}

/** A mower due from November 1 to March 31 waits for the next April 1. */
function mowerDueDate(date: string): string {
  if (isMowerSeason(date)) return date;
  const year = Number(date.slice(0, 4));
  return `${Number(date.slice(5, 7)) >= 11 ? year + 1 : year}-04-01`;
}

// ── Estimate ────────────────────────────────────────────────────────────────
export interface MeterReading {
  meterType: string;
  value: number;
  readOn: string;
  source: string;
  /** Orders readings taken on the same day. */
  createdAt: string | Date;
}

export interface MeterEstimate {
  /** Today's value: whole miles, or hours to one decimal. */
  value: number;
  estimated: boolean;
  /** Units per day of use; null when there is not enough history. */
  rate: number | null;
  last: { value: number; readOn: string };
}

const instant = (value: string | Date) => new Date(value).getTime();
const readingOrder = (a: MeterReading, b: MeterReading) =>
  a.readOn.localeCompare(b.readOn) || instant(a.createdAt) - instant(b.createdAt);

/** The newest reading of one meter type. */
export function newestReading<T extends MeterReading>(readings: T[], meterType: MeterType): T | null {
  return readings.filter(r => r.meterType === meterType).sort(readingOrder).at(-1) ?? null;
}

export function estimateReading(
  unit: { equipmentType: string; meterType?: string | null }, readings: MeterReading[], today: string,
): MeterEstimate | null {
  const meterType = meterTypeOf(unit);
  let own = readings.filter(r => r.meterType === meterType).sort(readingOrder);
  const last = own.at(-1);
  if (!last) return null;
  // A correction starts the history over: earlier readings never set the rate.
  const corrected = own.map(r => r.source).lastIndexOf("correction");
  if (corrected >= 0) own = own.slice(corrected);
  const earliest = shiftDays(last.readOn, -365), latest = shiftDays(last.readOn, -14);
  const base = own.find(r => r.readOn >= earliest && r.readOn <= latest);
  const days = base ? useDays(base.readOn, last.readOn, unit.equipmentType) : 0;
  const rate = base && days > 0 ? (last.value - base.value) / days : null;
  const raw = last.value + (rate ?? 0) * useDays(last.readOn, today, unit.equipmentType);
  const places = meterType === "miles" ? 1 : 10;
  return {
    value: rate === null ? last.value : Math.round(raw * places) / places,
    estimated: rate !== null,
    rate,
    last: { value: last.value, readOn: last.readOn },
  };
}

// ── Due dates ───────────────────────────────────────────────────────────────
export interface ServiceTaskInput { id: string; name: string; everyMeter: number | null; everyMonths: number | null }
export interface ServiceRecordInput { taskId: string; doneOn: string; meterValue: number | null; createdAt: string | Date }

export interface TaskDue {
  taskId: string;
  name: string;
  /** No "last done" yet: no due date, and never overdue. */
  needsStart: boolean;
  dueDate: string | null;
  limit: "time" | "meter" | null;
  dueAt: number | null;
}

export function taskDue(
  unit: { equipmentType: string }, task: ServiceTaskInput, records: ServiceRecordInput[], estimate: MeterEstimate | null,
): TaskDue {
  const record = records.filter(r => r.taskId === task.id)
    .sort((a, b) => a.doneOn.localeCompare(b.doneOn) || instant(a.createdAt) - instant(b.createdAt)).at(-1);
  const result: TaskDue = { taskId: task.id, name: task.name, needsStart: !record, dueDate: null, limit: null, dueAt: null };
  if (!record) return result;
  if (task.everyMonths !== null) {
    result.dueDate = addMonthsClamped(record.doneOn, task.everyMonths);
    result.limit = "time";
  }
  if (task.everyMeter !== null && record.meterValue !== null && estimate) {
    const dueAt = Math.round((record.meterValue + task.everyMeter) * 10) / 10;
    let date: string | null = null;
    if (estimate.last.value >= dueAt) date = estimate.last.readOn;
    else if (estimate.rate !== null && estimate.rate > 0) {
      // The tolerance keeps float noise from adding a day.
      const days = Math.ceil((dueAt - estimate.last.value) / estimate.rate - 1e-9);
      // Beyond a century there is no meaningful meter date.
      if (days <= 36_500) date = afterUseDays(estimate.last.readOn, days, unit.equipmentType);
    }
    if (date) {
      result.dueAt = dueAt;
      if (!result.dueDate || date < result.dueDate) { result.dueDate = date; result.limit = "meter"; }
    }
  }
  if (result.dueDate && unit.equipmentType === "mower") result.dueDate = mowerDueDate(result.dueDate);
  return result;
}

export interface NextService {
  dueDate: string;
  state: "overdue" | "soon" | "ok";
  /** Done together: the first due task plus those due within 30 days of it (or of today). */
  tasks: TaskDue[];
}

export function nextService(dues: TaskDue[], today: string): NextService | null {
  const dated = dues.filter((d): d is TaskDue & { dueDate: string } => d.dueDate !== null)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const first = dated[0];
  if (!first) return null;
  const until = shiftDays(first.dueDate > today ? first.dueDate : today, 30);
  return {
    dueDate: first.dueDate,
    state: first.dueDate < today ? "overdue" : first.dueDate <= shiftDays(today, 14) ? "soon" : "ok",
    tasks: dated.filter(d => d.dueDate <= until),
  };
}

// ── Shop jobs (EQ2) ─────────────────────────────────────────────────────────
export const JOB_KINDS = ["service", "repair"] as const;
export type JobKind = typeof JOB_KINDS[number];
export const OPEN_JOB_STATUSES = ["next", "in_shop", "waiting_parts"] as const;
export const JOB_STATUSES = [...OPEN_JOB_STATUSES, "done", "canceled"] as const;
export type JobStatus = typeof JOB_STATUSES[number];
export const isOpenJobStatus = (status: string) => (OPEN_JOB_STATUSES as readonly string[]).includes(status);
export const JOB_SYSTEMS = ["engine", "cooling", "transmission", "brakes", "electrical", "drivetrain", "hydraulics",
  "steering_suspension", "tires", "deck", "body", "other"] as const;
export type JobSystem = typeof JOB_SYSTEMS[number];
export const JOB_ITEM_KINDS = ["service", "check"] as const;
export type JobItemKind = typeof JOB_ITEM_KINDS[number];
export const JOB_ITEM_RESULTS: Record<JobItemKind, readonly string[]> = { service: ["done", "skipped"], check: ["good", "needs_work"] };
export type JobItemResult = "done" | "skipped" | "good" | "needs_work";
export const PART_STATES = ["need", "ordered", "here"] as const;
export type PartState = typeof PART_STATES[number];
export const EQUIPMENT_DOCUMENT_KINDS = ["registration", "title", "insurance", "manual", "photo", "invoice", "other"] as const;
export type EquipmentDocumentKind = typeof EQUIPMENT_DOCUMENT_KINDS[number];

type LookOver = readonly (readonly [label: string, system: JobSystem])[];
const vehicleLookOver: LookOver = [["Tires", "tires"], ["Brakes", "brakes"], ["Lights and signals", "electrical"],
  ["Fluid leaks", "engine"], ["Belts and hoses", "engine"], ["Hitch", "body"]];
/** Copied onto each service job. The system is where a follow-up repair starts. */
export const LOOK_OVER_ITEMS: Record<ServiceEquipmentType, LookOver> = {
  truck: vehicleLookOver,
  other_vehicle: vehicleLookOver,
  trailer: [["Tires", "tires"], ["Lights and signals", "electrical"], ["Coupler and chains", "body"], ["Deck and ramps", "body"]],
  mower: [["Tires", "tires"], ["Deck and spindles", "deck"], ["Belts", "drivetrain"], ["Safety switches", "electrical"]],
  skid_steer: [["Tires", "tires"], ["Hydraulic hoses", "hydraulics"], ["Lights", "electrical"], ["Seat bar and belt", "body"]],
  atv_utv: [["Tires", "tires"], ["Brakes", "brakes"], ["Lights", "electrical"], ["Plow mount", "body"]],
  specialty: [["Cutting edge", "body"], ["Hydraulic hoses", "hydraulics"], ["Wiring and lights", "electrical"], ["Mounts", "body"]],
};

/** The one rule for a unit's status after a job is finished or canceled. */
export function unitStatusAfterJob<S extends string>(
  current: S, otherOpenJobs: { status: string; downFrom: string | null }[],
): S | "in_repair" | "active" {
  if (current === "retired") return current;
  if (otherOpenJobs.some(job => job.downFrom)) return current;
  if (otherOpenJobs.some(job => job.status === "in_shop" || job.status === "waiting_parts")) return "in_repair";
  return "active";
}

/** Only finished repairs that took the unit down count, and never less than a day. */
export function daysDown(job: { kind: string; status: string; downFrom: string | null; finishedOn: string | null }): number | null {
  if (job.kind !== "repair" || job.status !== "done" || !job.downFrom || !job.finishedOn) return null;
  return Math.max(1, daysFrom(job.downFrom, job.finishedOn));
}

/**
 * Parts + hours x rate + vendor + other. A finished job uses its rate snapshot,
 * an open job the current shop rate, and a canceled job costs nothing.
 */
export function jobTotalCents(
  job: { status: string; hours: number | null; laborRateCents: number | null; vendorCostCents: number | null; otherCostCents: number | null },
  parts: { quantity: number; unitCostCents: number | null }[], shopRateCents: number,
): number {
  if (job.status === "canceled") return 0;
  // A saved rate is set at finish, or on a job copied from an old ticket.
  const rate = job.laborRateCents ?? shopRateCents;
  return parts.reduce((sum, part) => sum + Math.round(part.quantity * (part.unitCostCents ?? 0)), 0)
    + Math.round((job.hours ?? 0) * rate) + (job.vendorCostCents ?? 0) + (job.otherCostCents ?? 0);
}

/** Vehicle facts shown under a unit's name. */
export function equipmentDescription(unit: { year?: number | null; make?: string | null; model?: string | null; licensePlate?: string | null }): string {
  const vehicle = [unit.year, unit.make?.trim(), unit.model?.trim()].filter(v => v != null && v !== "").join(" ");
  return [vehicle, unit.licensePlate?.trim()].filter(Boolean).join(" · ");
}
