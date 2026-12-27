import { and, asc, count, desc, eq, gte, ilike, inArray, lte, max, ne, or } from "drizzle-orm";
import {
  equipment, equipmentFiles, equipmentReadings, equipmentServiceRecords, equipmentServiceTasks,
  shopJobEvents, shopJobItems, shopJobParts, shopJobs, users,
} from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { addCalendarDays, companyToday } from "../lib/companyDay";
import {
  daysDown, equipmentDescription, isOpenJobStatus, JOB_ITEM_RESULTS, jobTotalCents, LOOK_OVER_ITEMS, meterTypeOf,
  OPEN_JOB_STATUSES, unitStatusAfterJob,
  type JobItemResult, type JobKind, type JobStatus, type JobSystem, type PartState, type ServiceEquipmentType,
} from "../../../../lib/db/src/equipmentService";
import { lockShopCompany, recordReading, ShopError } from "./equipmentReadings";
import { ensureServicePlans, readMeterCheck, readSchedule, readShopSettings } from "./equipmentShop";

type Connection = typeof db | AppTransaction;
type Job = typeof shopJobs.$inferSelect;
export interface Actor { id: string; role: string }

const openStatuses: JobStatus[] = [...OPEN_JOB_STATUSES];
const SERVICE_OPEN = "A service job is already open for this unit";

// ── Shared helpers ──────────────────────────────────────────────────────────
/** One transaction under the company's shop lock. */
function shopWrite<T>(companyId: string, fn: (tx: AppTransaction) => Promise<T>) {
  return db.transaction(async tx => {
    await lockShopCompany(tx, companyId);
    return fn(tx);
  });
}

const jobScope = (companyId: string, id: string) => and(eq(shopJobs.id, id), eq(shopJobs.companyId, companyId));

async function lockedUnit(tx: AppTransaction, companyId: string, equipmentId: string) {
  const [unit] = await tx.select().from(equipment)
    .where(and(eq(equipment.id, equipmentId), eq(equipment.companyId, companyId))).for("update");
  if (!unit) throw new ShopError(404, "Unit not found");
  return unit;
}

async function lockedJob(tx: AppTransaction, companyId: string, id: string) {
  const [job] = await tx.select().from(shopJobs).where(jobScope(companyId, id)).for("update");
  if (!job) throw new ShopError(404, "Job not found");
  return job;
}

function assertOpen(job: Job) {
  if (!isOpenJobStatus(job.status)) {
    throw new ShopError(409, `Job ${job.jobNumber} is already ${job.status === "done" ? "finished" : "canceled"}`, "JOB_NOT_OPEN");
  }
}

function assertNotCanceled(job: Job) {
  if (job.status === "canceled") throw new ShopError(409, `Job ${job.jobNumber} is canceled`, "JOB_NOT_OPEN");
}

async function setUnitStatus(
  tx: AppTransaction, unit: { id: string; status: string }, status: typeof equipment.$inferSelect["status"],
) {
  if (unit.status === status) return;
  await tx.update(equipment).set({ status, updatedAt: new Date() }).where(eq(equipment.id, unit.id));
}

/** Applies the one status rule after a job is finished or canceled. */
async function settleUnit(tx: AppTransaction, companyId: string, equipmentId: string, jobId: string) {
  const unit = await lockedUnit(tx, companyId, equipmentId);
  const others = await tx.select({ status: shopJobs.status, downFrom: shopJobs.downFrom }).from(shopJobs).where(and(
    eq(shopJobs.companyId, companyId), eq(shopJobs.equipmentId, equipmentId), ne(shopJobs.id, jobId),
    inArray(shopJobs.status, openStatuses)));
  await setUnitStatus(tx, unit, unitStatusAfterJob(unit.status, others));
}

async function nextJobNumber(tx: AppTransaction, companyId: string) {
  const [{ last }] = await tx.select({ last: max(shopJobs.jobNumber) }).from(shopJobs).where(eq(shopJobs.companyId, companyId));
  return (last ?? 1000) + 1;
}

async function addEvent(
  tx: AppTransaction, job: { id: string; companyId: string }, fromStatus: JobStatus | null, toStatus: JobStatus,
  byId: string, note: string | null = null,
) {
  await tx.insert(shopJobEvents).values({ companyId: job.companyId, jobId: job.id, fromStatus, toStatus, byId, note });
}

async function insertJob(
  tx: AppTransaction, values: Omit<typeof shopJobs.$inferInsert, "jobNumber">, byId: string,
) {
  const [job] = await tx.insert(shopJobs)
    .values({ ...values, jobNumber: await nextJobNumber(tx, values.companyId), createdById: byId }).returning();
  await addEvent(tx, job, null, job.status, byId);
  return job;
}

// ── Writes ──────────────────────────────────────────────────────────────────
export async function logProblem(companyId: string, actor: Actor, input: {
  equipmentId: string; title: string; canStillBeUsed: boolean; reportedByName?: string | null;
}) {
  return shopWrite(companyId, async tx => {
    const unit = await lockedUnit(tx, companyId, input.equipmentId);
    if (unit.status === "retired") throw new ShopError(422, `${unit.name}: this unit is retired`);
    const today = companyToday();
    const job = await insertJob(tx, {
      companyId, equipmentId: unit.id, kind: "repair", title: input.title, status: "next",
      reportedByName: input.reportedByName ?? null, openedOn: today, downFrom: input.canStillBeUsed ? null : today,
    }, actor.id);
    if (!input.canStillBeUsed) await setUnitStatus(tx, unit, "out_of_service");
    return job.id;
  });
}

export async function startService(companyId: string, actor: Actor, input: { equipmentId: string; taskIds?: string[] }) {
  await ensureServicePlans(companyId);
  return shopWrite(companyId, async tx => {
    const unit = await lockedUnit(tx, companyId, input.equipmentId);
    if (unit.status === "retired") throw new ShopError(422, `${unit.name}: this unit is retired`);
    const [open] = await tx.select({ id: shopJobs.id }).from(shopJobs).where(and(
      eq(shopJobs.companyId, companyId), eq(shopJobs.equipmentId, unit.id), eq(shopJobs.kind, "service"),
      inArray(shopJobs.status, openStatuses)));
    if (open) throw new ShopError(409, `${unit.name}: ${SERVICE_OPEN}`, "SERVICE_JOB_OPEN", unit.id, { jobId: open.id });

    const plan = await tx.select().from(equipmentServiceTasks).where(and(
      eq(equipmentServiceTasks.companyId, companyId), eq(equipmentServiceTasks.equipmentType, unit.equipmentType)))
      .orderBy(asc(equipmentServiceTasks.position), asc(equipmentServiceTasks.name));
    const live = plan.filter(task => !task.archivedAt);
    let tasks = live.filter(task => input.taskIds?.includes(task.id));
    if (input.taskIds) {
      if (tasks.length !== input.taskIds.length) throw new ShopError(422, `${unit.name}: choose tasks from this unit's service plan`);
    } else {
      const [schedule] = await readSchedule(companyId, companyToday(), { connection: tx, equipmentId: unit.id });
      tasks = (schedule?.nextService?.tasks ?? []).flatMap(due => live.filter(task => task.id === due.taskId));
    }
    if (!tasks.length) throw new ShopError(422, `${unit.name}: choose the work for this service`, "NO_SERVICE_TASKS", unit.id);

    const today = companyToday();
    const job = await insertJob(tx, {
      companyId, equipmentId: unit.id, kind: "service", title: `Service: ${tasks.map(t => t.name).join(", ")}`,
      status: "in_shop", openedOn: today, startedOn: today,
    }, actor.id);
    const lookOver = LOOK_OVER_ITEMS[unit.equipmentType as ServiceEquipmentType] ?? [];
    await tx.insert(shopJobItems).values([
      ...tasks.map(task => ({ kind: "service" as const, taskId: task.id, label: task.name })),
      ...lookOver.map(([label]) => ({ kind: "check" as const, taskId: null, label })),
    ].map((item, position) => ({ ...item, position, companyId, jobId: job.id })));
    if (unit.status === "active") await setUnitStatus(tx, unit, "in_repair");
    return job.id;
  });
}

export interface JobPatch {
  title?: string; note?: string; system?: JobSystem | null; reportedByName?: string | null;
  hours?: number | null; vendorName?: string | null; vendorCostCents?: number | null;
}
/** Outside invoices arrive late, so these stay editable on a finished job. */
const LATE_FIELDS = ["hours", "vendorName", "vendorCostCents"];

export async function patchJob(companyId: string, id: string, updates: JobPatch) {
  return shopWrite(companyId, async tx => {
    const job = await lockedJob(tx, companyId, id);
    assertNotCanceled(job);
    if (job.status === "done" && Object.keys(updates).some(key => !LATE_FIELDS.includes(key))) {
      throw new ShopError(409, "A finished job only takes hours, parts and the outside shop's name and cost", "JOB_NOT_OPEN");
    }
    if (Object.keys(updates).length) {
      await tx.update(shopJobs).set({ ...updates, updatedAt: new Date() }).where(jobScope(companyId, id));
    }
    return job.id;
  });
}

export async function moveJob(companyId: string, actor: Actor, id: string, status: typeof OPEN_JOB_STATUSES[number]) {
  return shopWrite(companyId, async tx => {
    const job = await lockedJob(tx, companyId, id);
    assertOpen(job);
    if (job.status === status) return job.id;
    const today = companyToday();
    const working = status !== "next";
    await tx.update(shopJobs).set({
      status, updatedAt: new Date(),
      ...(status === "in_shop" && !job.startedOn ? { startedOn: today } : {}),
      ...(working && job.kind === "repair" && !job.downFrom ? { downFrom: today } : {}),
    }).where(jobScope(companyId, id));
    if (working) {
      const unit = await lockedUnit(tx, companyId, job.equipmentId);
      if (unit.status === "active") await setUnitStatus(tx, unit, "in_repair");
    }
    await addEvent(tx, job, job.status, status, actor.id);
    return job.id;
  });
}

export async function setItemResult(companyId: string, id: string, itemId: string, result: JobItemResult | null) {
  return shopWrite(companyId, async tx => {
    const job = await lockedJob(tx, companyId, id);
    assertOpen(job);
    const scope = and(eq(shopJobItems.id, itemId), eq(shopJobItems.jobId, id), eq(shopJobItems.companyId, companyId));
    const [item] = await tx.select().from(shopJobItems).where(scope);
    if (!item) throw new ShopError(404, "Item not found");
    if (result && !JOB_ITEM_RESULTS[item.kind].includes(result)) {
      throw new ShopError(422, `${item.label}: choose ${JOB_ITEM_RESULTS[item.kind].join(" or ")}`);
    }
    await tx.update(shopJobItems).set({ result }).where(scope);
    return job.id;
  });
}

export async function finishJob(companyId: string, actor: Actor, id: string, input: {
  reading?: number | null; confirmJump?: boolean; system?: JobSystem | null;
}) {
  return shopWrite(companyId, async tx => {
    const job = await lockedJob(tx, companyId, id);
    assertOpen(job);
    const unit = await lockedUnit(tx, companyId, job.equipmentId);
    const items = await tx.select().from(shopJobItems)
      .where(and(eq(shopJobItems.jobId, id), eq(shopJobItems.companyId, companyId))).orderBy(asc(shopJobItems.position));
    const system = input.system === undefined ? job.system : input.system;
    const meterType = meterTypeOf(unit);

    const missing = {
      reading: meterType !== "none" && input.reading == null,
      items: items.filter(item => !item.result).map(({ id, label }) => ({ id, label })),
      system: job.kind === "repair" && !system,
    };
    if (missing.reading || missing.items.length || missing.system) {
      const names = [
        missing.reading ? `the ${meterType === "miles" ? "odometer" : "hour meter"} reading` : null,
        missing.items.length ? `a result for ${missing.items.map(i => i.label).join(", ")}` : null,
        missing.system ? "the system" : null,
      ].filter(Boolean);
      throw new ShopError(422, `${unit.name}: still needed: ${names.join("; ")}`, "FINISH_INCOMPLETE", unit.id, { missing });
    }

    const today = companyToday();
    // recordReading rejects a reading for a unit with no meter.
    const reading = input.reading == null ? null : await recordReading(tx, {
      companyId, equipmentId: unit.id, value: input.reading, readOn: today, source: "job", jobId: id,
      confirmJump: input.confirmJump, createdById: actor.id, actorRole: actor.role,
    });
    const done = items.filter(item => item.kind === "service" && item.result === "done" && item.taskId);
    if (done.length) {
      await tx.insert(equipmentServiceRecords).values(done.map(item => ({
        companyId, equipmentId: unit.id, taskId: item.taskId!, doneOn: today, meterValue: reading?.value ?? null,
        source: "job" as const, jobId: id, createdById: actor.id,
      })));
    }
    const { shopRateCents } = await readShopSettings(tx, companyId);
    await tx.update(shopJobs).set({
      status: "done", system, finishedOn: today, finishedById: actor.id, updatedAt: new Date(),
      // A copied ticket keeps its zero rate: its old total may already include labor.
      laborRateCents: job.legacyEquipmentTicketId && job.laborRateCents === 0 ? 0 : shopRateCents,
    }).where(jobScope(companyId, id));
    await addEvent(tx, job, job.status, "done", actor.id);

    const systems = new Map<string, JobSystem>(LOOK_OVER_ITEMS[unit.equipmentType as ServiceEquipmentType] ?? []);
    const followUpIds: string[] = [];
    for (const item of items.filter(item => item.result === "needs_work")) {
      const followUp = await insertJob(tx, {
        companyId, equipmentId: unit.id, kind: "repair", title: `${item.label} needs work`, status: "next",
        system: systems.get(item.label) ?? null, note: `Found during job ${job.jobNumber}.`, openedOn: today,
        foundInJobId: id,
      }, actor.id);
      followUpIds.push(followUp.id);
    }
    await settleUnit(tx, companyId, unit.id, id);
    return { equipmentId: unit.id, followUpIds };
  });
}

export async function cancelJob(companyId: string, actor: Actor, id: string, reason: string) {
  return shopWrite(companyId, async tx => {
    const job = await lockedJob(tx, companyId, id);
    assertOpen(job);
    await tx.update(shopJobs).set({ status: "canceled", updatedAt: new Date() }).where(jobScope(companyId, id));
    await addEvent(tx, job, job.status, "canceled", actor.id, reason);
    await settleUnit(tx, companyId, job.equipmentId, id);
    return job.id;
  });
}

export interface PartInput { name: string; quantity: number; unitCostCents?: number | null; state: PartState }

const partScope = (companyId: string, jobId: string, partId: string) =>
  and(eq(shopJobParts.id, partId), eq(shopJobParts.jobId, jobId), eq(shopJobParts.companyId, companyId));

/** Parts stay editable after a job is finished, never after it is canceled. */
function partWrite(companyId: string, jobId: string, fn: (tx: AppTransaction) => Promise<unknown>) {
  return shopWrite(companyId, async tx => {
    assertNotCanceled(await lockedJob(tx, companyId, jobId));
    await fn(tx);
    await tx.update(shopJobs).set({ updatedAt: new Date() }).where(jobScope(companyId, jobId));
    return jobId;
  });
}

export const addPart = (companyId: string, jobId: string, part: PartInput) => partWrite(companyId, jobId, async tx => {
  const [{ last }] = await tx.select({ last: max(shopJobParts.position) }).from(shopJobParts).where(eq(shopJobParts.jobId, jobId));
  await tx.insert(shopJobParts).values({ ...part, companyId, jobId, position: (last ?? -1) + 1 });
});

export const updatePart = (companyId: string, jobId: string, partId: string, updates: Partial<PartInput>) =>
  partWrite(companyId, jobId, async tx => {
    const scope = partScope(companyId, jobId, partId);
    const [part] = await tx.select({ id: shopJobParts.id }).from(shopJobParts).where(scope);
    if (!part) throw new ShopError(404, "Part not found");
    if (Object.keys(updates).length) await tx.update(shopJobParts).set(updates).where(scope);
  });

export const removePart = (companyId: string, jobId: string, partId: string) => partWrite(companyId, jobId, async tx => {
  const [part] = await tx.delete(shopJobParts).where(partScope(companyId, jobId, partId)).returning({ id: shopJobParts.id });
  if (!part) throw new ShopError(404, "Part not found");
});

// ── Job photos and invoices ─────────────────────────────────────────────────
export const JOB_FILE_KINDS = ["photo", "invoice", "other"] as const;

interface JobFileTarget {
  companyId: string; equipmentId: string; jobId: string; documentKind: typeof JOB_FILE_KINDS[number];
}

/** A job's files are equipment files. The job must belong to this unit and company. */
export async function assertJobFile(role: string, target: JobFileTarget, connection: Connection = db) {
  // Office only adds the outside shop's bill; the shop owns the work record.
  if (role === "office" && target.documentKind !== "invoice") throw new ShopError(403, "Office can only attach an invoice");
  const [job] = await connection.select().from(shopJobs).where(jobScope(target.companyId, target.jobId));
  if (!job || job.equipmentId !== target.equipmentId) throw new ShopError(404, "Job not found for this unit");
  assertNotCanceled(job);
}

export async function addJobFile(role: string, values: typeof equipmentFiles.$inferInsert & JobFileTarget) {
  return shopWrite(values.companyId, async tx => {
    await assertJobFile(role, values, tx);
    const [file] = await tx.insert(equipmentFiles).values(values).returning();
    return file;
  });
}

/** The job an old equipment ticket was copied to, for links saved before the cutover. */
export async function findLegacyJobId(companyId: string, ticketId: string) {
  const [job] = await db.select({ id: shopJobs.id }).from(shopJobs)
    .where(and(eq(shopJobs.companyId, companyId), eq(shopJobs.legacyEquipmentTicketId, ticketId)));
  if (!job) throw new ShopError(404, "Job not found");
  return job.id;
}

// ── Reads ───────────────────────────────────────────────────────────────────
const unitFields = {
  id: equipment.id, name: equipment.name, equipmentType: equipment.equipmentType, meterType: equipment.meterType,
  status: equipment.status, snowRole: equipment.snowRole, year: equipment.year, make: equipment.make,
  model: equipment.model, licensePlate: equipment.licensePlate,
};
const described = <T extends Parameters<typeof equipmentDescription>[0]>(unit: T) =>
  ({ ...unit, description: equipmentDescription(unit) });

/** Adds unit facts and calculated values to jobs with a fixed number of queries. */
async function presentJobs(connection: Connection, companyId: string, jobs: Job[]) {
  if (!jobs.length) return [];
  const units = await connection.select(unitFields).from(equipment).where(and(
    eq(equipment.companyId, companyId), inArray(equipment.id, jobs.map(job => job.equipmentId))));
  const parts = await connection.select().from(shopJobParts).where(and(
    eq(shopJobParts.companyId, companyId), inArray(shopJobParts.jobId, jobs.map(job => job.id))));
  const { shopRateCents } = await readShopSettings(connection, companyId);
  return jobs.map(job => {
    const own = parts.filter(part => part.jobId === job.id);
    return {
      ...job,
      unit: described(units.find(unit => unit.id === job.equipmentId)!),
      totalCents: jobTotalCents(job, own, shopRateCents),
      daysDown: daysDown(job),
      partCount: own.length,
      partsHere: own.length > 0 && own.every(part => part.state === "here"),
    };
  });
}

export async function readJob(companyId: string, id: string) {
  const [job] = await db.select().from(shopJobs).where(jobScope(companyId, id));
  if (!job) throw new ShopError(404, "Job not found");
  const [[presented], items, parts, events, files, [reading]] = await Promise.all([
    presentJobs(db, companyId, [job]),
    db.select().from(shopJobItems).where(and(eq(shopJobItems.jobId, id), eq(shopJobItems.companyId, companyId)))
      .orderBy(asc(shopJobItems.position)),
    db.select().from(shopJobParts).where(and(eq(shopJobParts.jobId, id), eq(shopJobParts.companyId, companyId)))
      .orderBy(asc(shopJobParts.position)),
    db.select({
      id: shopJobEvents.id, fromStatus: shopJobEvents.fromStatus, toStatus: shopJobEvents.toStatus,
      byId: shopJobEvents.byId, byName: users.name, note: shopJobEvents.note, createdAt: shopJobEvents.createdAt,
    }).from(shopJobEvents).leftJoin(users, eq(users.id, shopJobEvents.byId))
      .where(and(eq(shopJobEvents.jobId, id), eq(shopJobEvents.companyId, companyId)))
      .orderBy(asc(shopJobEvents.createdAt)),
    db.select().from(equipmentFiles).where(and(eq(equipmentFiles.jobId, id), eq(equipmentFiles.companyId, companyId)))
      .orderBy(asc(equipmentFiles.createdAt)),
    db.select({ value: equipmentReadings.value }).from(equipmentReadings)
      .where(and(eq(equipmentReadings.jobId, id), eq(equipmentReadings.companyId, companyId))).limit(1),
  ]);
  // Read from the reading history, which alone owns it.
  return { ...presented, items, parts, events, files, reading: reading?.value ?? null };
}

/** Units whose next service is overdue or within 14 days, with no open service job. */
async function readDue(companyId: string, today: string) {
  const [schedule, open] = await Promise.all([
    readSchedule(companyId, today),
    db.select({ equipmentId: shopJobs.equipmentId }).from(shopJobs).where(and(
      eq(shopJobs.companyId, companyId), eq(shopJobs.kind, "service"), inArray(shopJobs.status, openStatuses))),
  ]);
  const busy = new Set(open.map(job => job.equipmentId));
  return schedule.flatMap(unit => unit.nextService && unit.nextService.state !== "ok" && !busy.has(unit.id)
    ? [{ ...described(unit), nextService: unit.nextService }] : [])
    .sort((a, b) => a.nextService.dueDate.localeCompare(b.nextService.dueDate));
}

export async function readBoard(companyId: string, today = companyToday()) {
  const [due, open, finished] = await Promise.all([
    readDue(companyId, today),
    db.select().from(shopJobs).where(and(eq(shopJobs.companyId, companyId), inArray(shopJobs.status, openStatuses)))
      .orderBy(asc(shopJobs.openedOn), asc(shopJobs.jobNumber)),
    db.select().from(shopJobs).where(and(eq(shopJobs.companyId, companyId), eq(shopJobs.status, "done"),
      gte(shopJobs.finishedOn, addCalendarDays(today, -30))))
      .orderBy(desc(shopJobs.finishedOn), desc(shopJobs.jobNumber)),
  ]);
  const jobs = await presentJobs(db, companyId, [...open, ...finished]);
  const inStatus = (status: JobStatus) => jobs.filter(job => job.status === status);
  return {
    due, next: inStatus("next"), inShop: inStatus("in_shop"), waitingParts: inStatus("waiting_parts"),
    finished: inStatus("done"),
  };
}

const openParts = (companyId: string) =>
  and(eq(shopJobParts.companyId, companyId), inArray(shopJobs.status, openStatuses));

export async function readParts(companyId: string) {
  return db.select({
    id: shopJobParts.id, jobId: shopJobParts.jobId, name: shopJobParts.name, quantity: shopJobParts.quantity,
    unitCostCents: shopJobParts.unitCostCents, state: shopJobParts.state,
    jobNumber: shopJobs.jobNumber, jobTitle: shopJobs.title, jobStatus: shopJobs.status,
    equipmentId: equipment.id, unitName: equipment.name,
  }).from(shopJobParts)
    .innerJoin(shopJobs, eq(shopJobs.id, shopJobParts.jobId))
    .innerJoin(equipment, eq(equipment.id, shopJobs.equipmentId))
    .where(openParts(companyId))
    .orderBy(asc(shopJobs.jobNumber), asc(shopJobParts.position));
}

export async function readHistory(companyId: string, filter: {
  equipmentId?: string; kind?: JobKind; from?: string; to?: string; q?: string; page: number; pageSize: number;
}) {
  const pattern = filter.q ? `%${filter.q.replace(/[\\%_]/g, "\\$&")}%` : null;
  const jobNumber = filter.q && /^\d{1,9}$/.test(filter.q) ? Number(filter.q) : null;
  const where = and(
    eq(shopJobs.companyId, companyId), eq(shopJobs.status, "done"),
    filter.equipmentId ? eq(shopJobs.equipmentId, filter.equipmentId) : undefined,
    filter.kind ? eq(shopJobs.kind, filter.kind) : undefined,
    filter.from ? gte(shopJobs.finishedOn, filter.from) : undefined,
    filter.to ? lte(shopJobs.finishedOn, filter.to) : undefined,
    pattern ? or(
      ilike(shopJobs.title, pattern), ilike(shopJobs.vendorName, pattern),
      jobNumber === null ? undefined : eq(shopJobs.jobNumber, jobNumber),
      inArray(shopJobs.equipmentId, db.select({ id: equipment.id }).from(equipment)
        .where(and(eq(equipment.companyId, companyId), ilike(equipment.name, pattern)))),
    ) : undefined,
  );
  const [[{ total }], rows] = await Promise.all([
    db.select({ total: count() }).from(shopJobs).where(where),
    db.select().from(shopJobs).where(where).orderBy(desc(shopJobs.finishedOn), desc(shopJobs.jobNumber))
      .limit(filter.pageSize).offset((filter.page - 1) * filter.pageSize),
  ]);
  return { jobs: await presentJobs(db, companyId, rows), total, page: filter.page, pageSize: filter.pageSize };
}

export async function readCounts(companyId: string, today = companyToday()) {
  const [due, [{ open }], [{ parts }], meter] = await Promise.all([
    readDue(companyId, today),
    db.select({ open: count() }).from(shopJobs)
      .where(and(eq(shopJobs.companyId, companyId), inArray(shopJobs.status, openStatuses))),
    db.select({ parts: count() }).from(shopJobParts).innerJoin(shopJobs, eq(shopJobs.id, shopJobParts.jobId))
      .where(and(openParts(companyId), ne(shopJobParts.state, "here"))),
    readMeterCheck(companyId, today),
  ]);
  const meterCheckDue = meter.nextDueOn <= addCalendarDays(today, 2);
  return {
    jobs: open + due.length, partsNotHere: parts, meterCheckDue,
    meterUnits: meterCheckDue ? meter.units.length : 0,
  };
}

export async function readNextService(companyId: string, equipmentId: string) {
  const [unit] = await readSchedule(companyId, companyToday(), { equipmentId });
  return unit?.nextService ?? null;
}

export async function readJobs(companyId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await db.select().from(shopJobs).where(and(eq(shopJobs.companyId, companyId), inArray(shopJobs.id, ids)))
    .orderBy(asc(shopJobs.jobNumber));
  return presentJobs(db, companyId, rows);
}
