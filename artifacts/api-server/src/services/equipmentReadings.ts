import { and, desc, eq, sql } from "drizzle-orm";
import { equipment, equipmentReadings } from "@workspace/db";
import type { AppTransaction } from "../db";
import { companyToday } from "../lib/companyDay";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { isCalendarDate } from "../../../../lib/db/src/schema/calendarDate";
import { meterTypeOf, READING_JUMP_LIMIT, type ReadingSource } from "../../../../lib/db/src/equipmentService";

export class ShopError extends Error {
  constructor(public status: number, message: string, public code?: string, public equipmentId?: string,
    public details?: Record<string, unknown>) {
    super(message);
  }
}

/** Every write that changes a job, a reading or a unit's status takes this lock. */
export async function lockShopCompany(tx: AppTransaction, companyId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`shop:${companyId}`}))`);
}

export interface ReadingInput {
  companyId: string;
  equipmentId: string;
  value: number;
  readOn: string;
  source: ReadingSource;
  createdById: string | null;
  /** Required for corrections, which only an admin may send. */
  actorRole: string;
  note?: string | null;
  confirmJump?: boolean;
  meterCheckId?: string | null;
  jobId?: string | null;
}

/** The only writer of readings and of their equipment mirror columns. */
export async function recordReading(tx: AppTransaction, input: ReadingInput) {
  const { companyId, equipmentId, source } = input;
  await lockShopCompany(tx, companyId);
  const scope = and(eq(equipment.id, equipmentId), eq(equipment.companyId, companyId));
  const [unit] = await tx.select({ name: equipment.name, equipmentType: equipment.equipmentType, meterType: equipment.meterType })
    .from(equipment).where(scope).for("update");
  if (!unit) throw new ShopError(404, `Unit not found (${equipmentId})`, undefined, equipmentId);
  const fail = (status: number, message: string, code?: string) =>
    new ShopError(status, `${unit.name}: ${message}`, code, equipmentId);

  const meterType = meterTypeOf(unit);
  if (meterType === "none") throw fail(422, "This unit has no meter");
  const value = Math.round(input.value * 10) / 10;
  if (!Number.isFinite(value) || value < 0 || value > 999_999_999) throw fail(400, "Enter a valid reading");
  if (!isCalendarDate(input.readOn)) throw fail(400, "Enter a valid reading date");
  if (input.readOn > companyToday()) throw fail(422, "The reading date cannot be in the future");
  const note = input.note?.trim() || null;
  if (source === "correction") {
    if (accessRole(input.actorRole) !== "admin") throw fail(403, "Only an admin can correct a reading");
    if (!note) throw fail(400, "A correction needs a note");
  }

  const [newest] = await tx.select({ value: equipmentReadings.value, readOn: equipmentReadings.readOn })
    .from(equipmentReadings)
    .where(and(eq(equipmentReadings.companyId, companyId), eq(equipmentReadings.equipmentId, equipmentId),
      eq(equipmentReadings.meterType, meterType)))
    .orderBy(desc(equipmentReadings.readOn), desc(equipmentReadings.createdAt)).limit(1);
  if (newest) {
    if (input.readOn < newest.readOn) throw fail(422, `The date is before the last reading on ${newest.readOn}`);
    if (value < newest.value && source !== "correction") {
      throw fail(422, `${value} is below the last reading of ${newest.value}`, "READING_BELOW_LAST");
    }
    if (value - newest.value > READING_JUMP_LIMIT[meterType] && input.confirmJump !== true) {
      throw fail(409, `${value} is much higher than the last reading of ${newest.value}. Confirm it is right.`, "READING_JUMP");
    }
  }

  const [reading] = await tx.insert(equipmentReadings).values({
    companyId, equipmentId, meterType, value, readOn: input.readOn, source, note,
    meterCheckId: input.meterCheckId ?? null, jobId: input.jobId ?? null, createdById: input.createdById,
    // Taken after the lock, so same-day readings keep their write order.
    createdAt: sql`clock_timestamp()`,
  }).returning();
  // Automatic mirror of the newest reading.
  await tx.update(equipment).set({
    ...(meterType === "miles" ? { currentMileage: Math.round(value) } : { currentHours: value }),
    updatedAt: new Date(),
  }).where(scope);
  return reading;
}
