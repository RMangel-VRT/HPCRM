import { and, asc, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import {
  companyDocuments, equipment, equipmentMeterChecks, equipmentReadings, equipmentServiceRecords,
  equipmentServiceTasks, equipmentSettings,
} from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { addCalendarDays, companyToday } from "../lib/companyDay";
import {
  DEFAULT_SERVICE_TASKS, estimateReading, isMowerSeason, meterTypeOf, nextService, taskDue,
  type MeterReading, type ServiceRecordInput,
} from "../../../../lib/db/src/equipmentService";
import { lockShopCompany, recordReading, ShopError } from "./equipmentReadings";

type Connection = typeof db | AppTransaction;

// ── Settings ────────────────────────────────────────────────────────────────
export async function readShopSettings(connection: Connection, companyId: string) {
  const [row] = await connection.select().from(equipmentSettings).where(eq(equipmentSettings.companyId, companyId));
  const settings = {
    shopRateCents: row?.shopRateCents ?? 4500,
    meterCheckDays: row?.meterCheckDays ?? 14,
    tollAccountNumber: row?.tollAccountNumber ?? null,
    autoPolicyCarrier: row?.autoPolicyCarrier ?? null,
    autoPolicyNumber: row?.autoPolicyNumber ?? null,
    autoPolicyDocumentId: row?.autoPolicyDocumentId ?? null,
  };
  // Live read: the company document alone owns the policy expiration.
  const [policyDocument] = settings.autoPolicyDocumentId
    ? await connection.select({ id: companyDocuments.id, name: companyDocuments.name, expiresOn: companyDocuments.expiresOn })
      .from(companyDocuments).where(and(eq(companyDocuments.id, settings.autoPolicyDocumentId),
        eq(companyDocuments.companyId, companyId), isNull(companyDocuments.archivedAt)))
    : [];
  return { ...settings, policyDocument: policyDocument ?? null };
}

export type ShopSettingsPatch = Partial<Omit<typeof equipmentSettings.$inferInsert, "companyId" | "createdAt" | "updatedAt">>;

export async function saveShopSettings(companyId: string, updates: ShopSettingsPatch) {
  return db.transaction(async tx => {
    await lockShopCompany(tx, companyId);
    if (updates.autoPolicyDocumentId) {
      const [document] = await tx.select({ id: companyDocuments.id }).from(companyDocuments).where(and(
        eq(companyDocuments.id, updates.autoPolicyDocumentId), eq(companyDocuments.companyId, companyId),
        eq(companyDocuments.category, "insurance"), isNull(companyDocuments.archivedAt))).for("share");
      if (!document) throw new ShopError(422, "Choose a current insurance document from this company");
    }
    if (Object.keys(updates).length) {
      await tx.insert(equipmentSettings).values({ ...updates, companyId })
        .onConflictDoUpdate({ target: equipmentSettings.companyId, set: { ...updates, updatedAt: new Date() } });
    }
    return readShopSettings(tx, companyId);
  });
}

// ── Service plans ───────────────────────────────────────────────────────────
const hasAnyTask = async (connection: Connection, companyId: string) => (await connection
  .select({ id: equipmentServiceTasks.id }).from(equipmentServiceTasks)
  .where(eq(equipmentServiceTasks.companyId, companyId)).limit(1)).length > 0;

/** Creates the default plans once: only for a company with no task rows at all, archived included. */
export async function ensureServicePlans(companyId: string) {
  if (await hasAnyTask(db, companyId)) return;
  await db.transaction(async tx => {
    await lockShopCompany(tx, companyId);
    if (await hasAnyTask(tx, companyId)) return;
    await tx.insert(equipmentServiceTasks).values(DEFAULT_SERVICE_TASKS.map(task => ({ ...task, companyId })));
  });
}

export async function listServicePlans(companyId: string) {
  await ensureServicePlans(companyId);
  return db.select().from(equipmentServiceTasks)
    .where(and(eq(equipmentServiceTasks.companyId, companyId), isNull(equipmentServiceTasks.archivedAt)))
    .orderBy(asc(equipmentServiceTasks.equipmentType), asc(equipmentServiceTasks.position), asc(equipmentServiceTasks.name));
}

// ── Schedule and meter check reads (bulk; no query per unit) ────────────────
async function readUnits(companyId: string, connection: Connection = db, equipmentId?: string) {
  return connection.select({
    id: equipment.id, name: equipment.name, equipmentType: equipment.equipmentType, meterType: equipment.meterType,
    status: equipment.status, make: equipment.make, model: equipment.model, year: equipment.year,
    licensePlate: equipment.licensePlate, snowRole: equipment.snowRole,
  }).from(equipment).where(and(eq(equipment.companyId, companyId), ne(equipment.status, "retired"),
    equipmentId ? eq(equipment.id, equipmentId) : undefined))
    .orderBy(asc(equipment.name), asc(equipment.id));
}

function groupByUnit<T extends { equipmentId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.equipmentId);
    if (group) group.push(row); else groups.set(row.equipmentId, [row]);
  }
  return groups;
}

async function readReadings(companyId: string, connection: Connection = db, equipmentId?: string) {
  const rows: (MeterReading & { equipmentId: string })[] = await connection.select({
    equipmentId: equipmentReadings.equipmentId, meterType: equipmentReadings.meterType, value: equipmentReadings.value,
    readOn: equipmentReadings.readOn, source: equipmentReadings.source, createdAt: equipmentReadings.createdAt,
  }).from(equipmentReadings).where(and(eq(equipmentReadings.companyId, companyId),
    equipmentId ? eq(equipmentReadings.equipmentId, equipmentId) : undefined))
    .orderBy(asc(equipmentReadings.readOn), asc(equipmentReadings.createdAt));
  return groupByUnit(rows);
}

/**
 * Every unit, or one of them. Inside a transaction, pass its connection; the
 * company's default plans must already exist.
 */
export async function readSchedule(
  companyId: string, today = companyToday(), scope: { connection?: AppTransaction; equipmentId?: string } = {},
) {
  const { connection = db, equipmentId } = scope;
  if (!scope.connection) await ensureServicePlans(companyId);
  // Sequential: a transaction has a single connection.
  const tasks = await connection.select().from(equipmentServiceTasks)
    .where(and(eq(equipmentServiceTasks.companyId, companyId), isNull(equipmentServiceTasks.archivedAt)))
    .orderBy(asc(equipmentServiceTasks.equipmentType), asc(equipmentServiceTasks.position), asc(equipmentServiceTasks.name));
  const units = await readUnits(companyId, connection, equipmentId);
  const readings = await readReadings(companyId, connection, equipmentId);
  const records = await connection.select({
    equipmentId: equipmentServiceRecords.equipmentId, taskId: equipmentServiceRecords.taskId,
    doneOn: equipmentServiceRecords.doneOn, meterValue: equipmentServiceRecords.meterValue,
    createdAt: equipmentServiceRecords.createdAt,
  }).from(equipmentServiceRecords).where(and(eq(equipmentServiceRecords.companyId, companyId),
    equipmentId ? eq(equipmentServiceRecords.equipmentId, equipmentId) : undefined));
  const recordsByUnit = groupByUnit<ServiceRecordInput & { equipmentId: string }>(records);
  return units.map(unit => {
    const estimate = estimateReading(unit, readings.get(unit.id) ?? [], today);
    const dues = tasks.filter(task => task.equipmentType === unit.equipmentType)
      .map(task => taskDue(unit, task, recordsByUnit.get(unit.id) ?? [], estimate));
    return {
      ...unit, meterType: meterTypeOf(unit), estimate, nextService: nextService(dues, today),
      needsStart: dues.filter(due => due.needsStart).map(({ taskId, name }) => ({ taskId, name })),
    };
  });
}

export async function readMeterCheck(companyId: string, today = companyToday()) {
  const [settings, [lastCheck], units, readings] = await Promise.all([
    readShopSettings(db, companyId),
    db.select({ id: equipmentMeterChecks.id, doneOn: equipmentMeterChecks.doneOn, doneById: equipmentMeterChecks.doneById })
      .from(equipmentMeterChecks).where(eq(equipmentMeterChecks.companyId, companyId))
      .orderBy(desc(equipmentMeterChecks.doneOn), desc(equipmentMeterChecks.createdAt)).limit(1),
    readUnits(companyId),
    readReadings(companyId),
  ]);
  const metered = units.filter(unit => meterTypeOf(unit) !== "none").map(unit => {
    const estimate = estimateReading(unit, readings.get(unit.id) ?? [], today);
    return { ...unit, meterType: meterTypeOf(unit), lastReading: estimate?.last ?? null, estimate };
  });
  const stored = (unit: { equipmentType: string }) => unit.equipmentType === "mower" && !isMowerSeason(today);
  return {
    lastCheck: lastCheck ?? null,
    // A company that has never done a check is due today.
    nextDueOn: lastCheck ? addCalendarDays(lastCheck.doneOn, settings.meterCheckDays) : today,
    units: metered.filter(unit => !stored(unit)),
    stored: metered.filter(stored),
  };
}

// ── Writes ──────────────────────────────────────────────────────────────────
export async function saveBaselines(
  companyId: string, equipmentId: string, userId: string,
  baselines: { taskId: string; doneOn: string; meterValue?: number | null }[],
) {
  return db.transaction(async tx => {
    await lockShopCompany(tx, companyId);
    const [unit] = await tx.select({ name: equipment.name, equipmentType: equipment.equipmentType }).from(equipment)
      .where(and(eq(equipment.id, equipmentId), eq(equipment.companyId, companyId))).for("update");
    if (!unit) throw new ShopError(404, "Unit not found");
    const taskIds = baselines.map(b => b.taskId);
    const tasks = await tx.select({ id: equipmentServiceTasks.id }).from(equipmentServiceTasks).where(and(
      eq(equipmentServiceTasks.companyId, companyId), eq(equipmentServiceTasks.equipmentType, unit.equipmentType),
      isNull(equipmentServiceTasks.archivedAt), inArray(equipmentServiceTasks.id, taskIds)));
    if (tasks.length !== taskIds.length) throw new ShopError(422, `${unit.name}: choose tasks from this unit's service plan`);
    const today = companyToday();
    if (baselines.some(b => b.doneOn > today)) throw new ShopError(422, `${unit.name}: "last done" cannot be in the future`);
    // Setting "last done" again replaces the earlier baseline; job records stay.
    await tx.delete(equipmentServiceRecords).where(and(
      eq(equipmentServiceRecords.companyId, companyId), eq(equipmentServiceRecords.equipmentId, equipmentId),
      eq(equipmentServiceRecords.source, "baseline"), inArray(equipmentServiceRecords.taskId, taskIds)));
    return tx.insert(equipmentServiceRecords).values(baselines.map(b => ({
      companyId, equipmentId, taskId: b.taskId, doneOn: b.doneOn, meterValue: b.meterValue ?? null,
      source: "baseline" as const, createdById: userId,
    }))).returning();
  });
}

export async function saveMeterCheck(
  companyId: string, actor: { id: string; role: string },
  readings: { equipmentId: string; value: number }[], confirmJump: boolean,
) {
  return db.transaction(async tx => {
    await lockShopCompany(tx, companyId);
    const today = companyToday();
    const units = await tx.select({ id: equipment.id, name: equipment.name, status: equipment.status }).from(equipment)
      .where(and(eq(equipment.companyId, companyId), inArray(equipment.id, readings.map(r => r.equipmentId))));
    const [check] = await tx.insert(equipmentMeterChecks)
      .values({ companyId, doneOn: today, doneById: actor.id }).returning();
    for (const { equipmentId, value } of readings) {
      const unit = units.find(u => u.id === equipmentId);
      if (unit?.status === "retired") throw new ShopError(422, `${unit.name}: this unit is retired`, undefined, equipmentId);
      await recordReading(tx, {
        companyId, equipmentId, value, readOn: today, source: "check", confirmJump,
        meterCheckId: check.id, createdById: actor.id, actorRole: actor.role,
      });
    }
    return { check, readingCount: readings.length };
  });
}
