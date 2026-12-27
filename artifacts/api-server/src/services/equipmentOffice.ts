/** EQ5 office reads and unit lifecycle. Everything shown is calculated on read. */
import { and, asc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import {
  companyUsers, equipment, equipmentFiles, equipmentMeterChecks, equipmentReadings, equipmentServiceRecords,
  equipmentServiceTasks, equipmentTickets, seasons, shopJobParts, shopJobs, snowTeamEquipment, snowTeams, tickets, users,
} from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { addCalendarDays, calendarDaysBetween, companyDateString, companyToday } from "../lib/companyDay";
import {
  equipmentDescription, estimateReading, meterTypeOf, nextService, OPEN_JOB_STATUSES, taskDue,
  type MeterReading,
} from "../../../../lib/db/src/equipmentService";
import {
  costRange, isPlated, lastTwelveMonths, missingDetails, replacementSuggestion, unitFigures, type CostJob, type CostRange,
  type ReplacementSuggestion,
} from "../../../../lib/db/src/equipmentReports";
import { lockShopCompany, ShopError } from "./equipmentReadings";
import { ensureServicePlans, readSchedule, readShopSettings } from "./equipmentShop";

type Unit = typeof equipment.$inferSelect;
const day = (value: Date | null) => value ? value.toISOString().slice(0, 10) : null;
const unitScope = (companyId: string, id: string) => and(eq(equipment.id, id), eq(equipment.companyId, companyId));
const brief = (unit: Unit) => ({
  id: unit.id, name: unit.name, equipmentType: unit.equipmentType, status: unit.status, snowRole: unit.snowRole,
  licensePlate: unit.licensePlate, description: equipmentDescription(unit),
});

const allUnits = (companyId: string) => db.select().from(equipment).where(eq(equipment.companyId, companyId))
  .orderBy(asc(equipment.name), asc(equipment.id));

function group<K, T>(rows: T[], key: (row: T) => K) {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const found = groups.get(key(row));
    if (found) found.push(row); else groups.set(key(row), [row]);
  }
  return groups;
}

/**
 * The one source for per-unit figures (EQ6 section 2): every page that shows a
 * cost, downtime or suggestion reads it here.
 */
export async function readFigures(
  companyId: string, units: Unit[], range: { from: string; to: string }, today = companyToday(),
) {
  const ids = units.map(u => u.id);
  if (!ids.length) return new Map<string, ReturnType<typeof figuresFor>>();
  const [settings, jobs, readings] = await Promise.all([
    readShopSettings(db, companyId),
    db.select().from(shopJobs).where(and(eq(shopJobs.companyId, companyId), eq(shopJobs.status, "done"),
      inArray(shopJobs.equipmentId, ids))),
    db.select().from(equipmentReadings).where(and(eq(equipmentReadings.companyId, companyId),
      inArray(equipmentReadings.equipmentId, ids))),
  ]);
  const parts = jobs.length ? await db.select().from(shopJobParts).where(and(eq(shopJobParts.companyId, companyId),
    inArray(shopJobParts.jobId, jobs.map(j => j.id)))) : [];
  const partsByJob = group(parts, p => p.jobId);
  const jobsByUnit = group(jobs.map(job => ({ ...job, parts: partsByJob.get(job.id) ?? [] })), j => j.equipmentId);
  const readingsByUnit = group(readings, r => r.equipmentId);
  function figuresFor(unit: Unit) {
    const own: MeterReading[] = readingsByUnit.get(unit.id) ?? [];
    const figures = unitFigures(unit, (jobsByUnit.get(unit.id) ?? []) as CostJob[], own, range, settings.shopRateCents);
    const estimate = estimateReading(unit, own, today);
    return { figures, estimate, suggestion: replacementSuggestion(unit, figures, estimate?.value ?? null, today) };
  }
  return new Map(units.map(unit => [unit.id, figuresFor(unit)]));
}

// ── Reports (EQ6) ───────────────────────────────────────────────────────────
const byName = (a: { unit: { name: string } }, b: { unit: { name: string } }) => a.unit.name.localeCompare(b.unit.name);

/** Every unit, retired ones too, with cost or downtime in the range. */
export async function readCosts(companyId: string, key: CostRange, today = companyToday()) {
  const range = costRange(key, today);
  const [units, settings] = await Promise.all([allUnits(companyId), readShopSettings(db, companyId)]);
  const figures = await readFigures(companyId, units, range, today);
  return {
    range: { key, ...range },
    shopRateCents: settings.shopRateCents,
    units: units.flatMap(u => {
      const { totalCents, ourShopCents, outsideCents, repairCents, serviceCents, daysDown, costPerUseCents } =
        figures.get(u.id)!.figures;
      return totalCents || daysDown ? [{
        unit: brief(u), meterType: meterTypeOf(u),
        totalCents, ourShopCents, outsideCents, repairCents, serviceCents, daysDown, costPerUseCents,
      }] : [];
    }).sort((a, b) => b.totalCents - a.totalCents || byName(a, b)),
  };
}

const VERDICT_ORDER: Record<ReplacementSuggestion["verdict"], number> = { replace: 0, watch: 1, new: 2, keep: 3 };

/** The fleet's suggestions, always on the last 365 days. The decision never changes them. */
export async function readReplacementPlan(companyId: string, today = companyToday()) {
  const units = (await allUnits(companyId)).filter(u => u.status !== "retired");
  const figures = await readFigures(companyId, units, lastTwelveMonths(today), today);
  return {
    units: units.map(u => {
      const { figures: totals, suggestion } = figures.get(u.id)!;
      return {
        unit: brief(u), suggestion, repairCents: totals.repairCents, currentValueCents: u.currentValueCents,
        shopOpinion: u.shopOpinion, decision: u.replacementDecision,
        decidedOn: u.replacementDecisionAt ? companyDateString(u.replacementDecisionAt) : null,
      };
    }).sort((a, b) => VERDICT_ORDER[a.suggestion.verdict] - VERDICT_ORDER[b.suggestion.verdict]
      || b.suggestion.points - a.suggestion.points || byName(a, b)),
  };
}

/** Suggested Replace with no decision: the rail badge and the Overview items. */
const undecidedReplace = (row: { suggestion: ReplacementSuggestion; decision: string | null }) =>
  row.suggestion.verdict === "replace" && !row.decision;

export async function countReplacementsDue(companyId: string) {
  return (await readReplacementPlan(companyId)).units.filter(undecidedReplace).length;
}

// ── Policy, renewals and the toll account ───────────────────────────────────
type Settings = Awaited<ReturnType<typeof readShopSettings>>;

function policyOf(settings: Settings, units: Unit[], today: string) {
  const expiresOn = settings.policyDocument?.expiresOn ?? null;
  return {
    carrier: settings.autoPolicyCarrier,
    number: settings.autoPolicyNumber,
    document: settings.policyDocument,
    // Read from the company document on every load; no copy is kept.
    expiresOn,
    daysLeft: expiresOn ? calendarDaysBetween(today, expiresOn) : null,
    platedUnits: units.filter(u => u.status !== "retired" && isPlated(u)).length,
  };
}

function registrationsOf(units: Unit[], today: string) {
  return units.filter(u => u.status !== "retired" && isPlated(u)).map(u => {
    const expiresOn = day(u.registrationExpiration);
    return { unit: brief(u), expiresOn, daysLeft: expiresOn ? calendarDaysBetween(today, expiresOn) : null };
  }).sort((a, b) => (a.expiresOn ?? "9999").localeCompare(b.expiresOn ?? "9999"));
}

/** Plated units not on the account, and sold units still on it. */
const tollGaps = (units: Unit[]) => units
  .filter(u => u.status === "retired" ? u.tollOnAccount : isPlated(u) && !u.tollOnAccount)
  .map(u => ({ unit: brief(u), stillOn: u.status === "retired" }));

export async function readRenewals(companyId: string, today = companyToday()) {
  const [units, settings] = await Promise.all([allUnits(companyId), readShopSettings(db, companyId)]);
  return { registrations: registrationsOf(units, today), policy: policyOf(settings, units, today), tollGaps: tollGaps(units) };
}

/** How many renewals are due within 60 days, for the rail. */
export async function countRenewalsDue(companyId: string) {
  const { registrations, policy } = await readRenewals(companyId);
  return [...registrations, policy].filter(item => item.daysLeft !== null && item.daysLeft <= 60).length;
}

export async function readAccounts(companyId: string, today = companyToday()) {
  const [units, settings] = await Promise.all([allUnits(companyId), readShopSettings(db, companyId)]);
  const plated = units.filter(u => u.status !== "retired" && isPlated(u));
  return {
    policy: policyOf(settings, units, today),
    toll: {
      accountNumber: settings.tollAccountNumber,
      platesOn: units.filter(u => u.tollOnAccount && isPlated(u)).map(brief),
      platesNotOn: plated.filter(u => !u.tollOnAccount).map(brief),
    },
    units: plated.map(u => ({ ...brief(u), tollOnAccount: u.tollOnAccount, tollTransponder: u.tollTransponder, fuelCard: u.fuelCard })),
    shopRateCents: settings.shopRateCents,
    meterCheckDays: settings.meterCheckDays,
  };
}

// ── Overview ────────────────────────────────────────────────────────────────
export async function readOverview(companyId: string, today = companyToday()) {
  const [units, settings, schedule, open, finished, [lastCheck]] = await Promise.all([
    allUnits(companyId),
    readShopSettings(db, companyId),
    readSchedule(companyId, today),
    db.select().from(shopJobs).where(and(eq(shopJobs.companyId, companyId), inArray(shopJobs.status, [...OPEN_JOB_STATUSES])))
      .orderBy(asc(shopJobs.jobNumber)),
    db.select({ id: shopJobs.id }).from(shopJobs).where(and(eq(shopJobs.companyId, companyId), eq(shopJobs.status, "done"),
      gte(shopJobs.finishedOn, addCalendarDays(today, -30)))),
    db.select().from(equipmentMeterChecks).where(eq(equipmentMeterChecks.companyId, companyId))
      .orderBy(equipmentMeterChecks.doneOn, equipmentMeterChecks.createdAt).then(rows => rows.slice(-1)),
  ]);
  const figures = await readFigures(companyId, units, lastTwelveMonths(today), today);
  const fleet = units.filter(u => u.status !== "retired");
  const down = fleet.filter(u => u.status !== "active");
  const openParts = open.length ? await db.select().from(shopJobParts).where(and(eq(shopJobParts.companyId, companyId),
    inArray(shopJobParts.jobId, open.map(j => j.id)))) : [];
  // The job that explains why the unit is down: one that took it down, then one being worked.
  const rank = (job: typeof open[number]) => (job.downFrom ? 2 : 0) + (job.status === "next" ? 0 : 1);
  const policy = policyOf(settings, units, today);

  return {
    totals: {
      fleet: fleet.length,
      down: down.length,
      overdue: schedule.filter(u => u.nextService?.state === "overdue").length,
      // Includes retired units that had cost, as the Costs page will.
      spentCents: [...figures.values()].reduce((sum, f) => sum + f.figures.totalCents, 0),
    },
    needs: {
      registrations: registrationsOf(units, today).filter(r => r.daysLeft !== null && r.daysLeft <= 60),
      policy: !policy.document || policy.daysLeft === null || policy.daysLeft <= 60 ? policy : null,
      tollGaps: tollGaps(units),
      missing: fleet.flatMap(u => {
        const missing = missingDetails(u);
        return missing.length ? [{ unit: brief(u), missing }] : [];
      }),
      replacements: fleet.flatMap(u => {
        const suggestion = figures.get(u.id)!.suggestion;
        return undecidedReplace({ suggestion, decision: u.replacementDecision })
          ? [{ unit: brief(u), suggestion, shopOpinion: u.shopOpinion }] : [];
      }),
    },
    down: down.map(u => {
      const job = open.filter(j => j.equipmentId === u.id).sort((a, b) => rank(b) - rank(a))[0];
      const parts = job ? openParts.filter(p => p.jobId === job.id) : [];
      return {
        unit: brief(u),
        job: job ? {
          id: job.id, title: job.title, status: job.status, partsHere: parts.length > 0 && parts.every(p => p.state === "here"),
        } : null,
      };
    }),
    pulse: {
      openJobs: open.length,
      finished30: finished.length,
      lastMeterCheck: lastCheck?.doneOn ?? null,
      nextMeterCheck: lastCheck ? addCalendarDays(lastCheck.doneOn, settings.meterCheckDays) : today,
    },
  };
}

// ── Unit page ───────────────────────────────────────────────────────────────
/** Teams in a season that has not ended. */
export async function readSnowTeamsFor(companyId: string, equipmentId: string, today = companyToday()) {
  return db.selectDistinct({ team: snowTeams.name, season: seasons.name }).from(snowTeamEquipment)
    .innerJoin(snowTeams, and(eq(snowTeams.id, snowTeamEquipment.teamId), eq(snowTeams.companyId, companyId)))
    .innerJoin(seasons, and(eq(seasons.id, snowTeams.seasonId), eq(seasons.companyId, companyId)))
    .where(and(eq(snowTeamEquipment.companyId, companyId), eq(snowTeamEquipment.equipmentId, equipmentId),
      or(isNull(seasons.endDate), gte(seasons.endDate, today))));
}

export async function readUnitSummary(companyId: string, equipmentId: string, today = companyToday()) {
  const [unit] = await db.select().from(equipment).where(unitScope(companyId, equipmentId));
  if (!unit) throw new ShopError(404, "Unit not found");
  await ensureServicePlans(companyId);
  const [tasks, records, figures, snow, opinionBy] = await Promise.all([
    db.select().from(equipmentServiceTasks).where(and(eq(equipmentServiceTasks.companyId, companyId),
      eq(equipmentServiceTasks.equipmentType, unit.equipmentType), isNull(equipmentServiceTasks.archivedAt)))
      .orderBy(asc(equipmentServiceTasks.position), asc(equipmentServiceTasks.name)),
    db.select().from(equipmentServiceRecords).where(and(eq(equipmentServiceRecords.companyId, companyId),
      eq(equipmentServiceRecords.equipmentId, equipmentId))),
    readFigures(companyId, [unit], lastTwelveMonths(today), today),
    readSnowTeamsFor(companyId, equipmentId, today),
    unit.shopOpinionById ? db.select({ name: users.name }).from(users).where(eq(users.id, unit.shopOpinionById)) : [],
  ]);
  const { figures: totals, estimate, suggestion } = figures.get(unit.id)!;
  // A retired unit is off the schedule: its plan is not due.
  const live = unit.status !== "retired";
  const rows = (live ? tasks : []).map(task => {
    const last = records.filter(r => r.taskId === task.id)
      .sort((a, b) => a.doneOn.localeCompare(b.doneOn) || a.createdAt.getTime() - b.createdAt.getTime()).at(-1);
    return {
      id: task.id, name: task.name, everyMeter: task.everyMeter, everyMonths: task.everyMonths,
      lastDone: last ? { doneOn: last.doneOn, meterValue: last.meterValue } : null,
      due: taskDue(unit, task, records, estimate),
    };
  });
  return {
    meterType: meterTypeOf(unit), estimate, tasks: rows,
    nextService: nextService(rows.map(r => r.due), today),
    figures: totals, suggestion, snowTeams: snow, shopOpinionByName: opinionBy[0]?.name ?? null,
  };
}

// ── Sell or retire, bring back, delete ──────────────────────────────────────
function lifecycle<T>(companyId: string, equipmentId: string, fn: (tx: AppTransaction, unit: Unit) => Promise<T>) {
  return db.transaction(async tx => {
    await lockShopCompany(tx, companyId);
    const [unit] = await tx.select().from(equipment).where(unitScope(companyId, equipmentId)).for("update");
    if (!unit) throw new ShopError(404, "Unit not found");
    return fn(tx, unit);
  });
}

export async function retireUnit(
  companyId: string, equipmentId: string, input: { date: string; salePriceCents?: number | null; note?: string | null },
) {
  return lifecycle(companyId, equipmentId, async (tx, unit) => {
    if (unit.status === "retired") throw new ShopError(409, `${unit.name}: this unit is already retired`, "ALREADY_RETIRED");
    if (input.date > companyToday()) throw new ShopError(422, "The date cannot be in the future", "FUTURE_DATE");
    const [job] = await tx.select({ id: shopJobs.id, jobNumber: shopJobs.jobNumber, title: shopJobs.title }).from(shopJobs)
      .where(and(eq(shopJobs.companyId, companyId), eq(shopJobs.equipmentId, equipmentId),
        inArray(shopJobs.status, [...OPEN_JOB_STATUSES]))).orderBy(asc(shopJobs.jobNumber)).limit(1);
    if (job) {
      throw new ShopError(409, `${unit.name}: finish or cancel job ${job.jobNumber}, "${job.title}", first`, "OPEN_JOB",
        unit.id, { jobId: job.id, jobNumber: job.jobNumber, jobTitle: job.title });
    }
    const [row] = await tx.update(equipment).set({
      status: "retired", retiredOn: input.date, salePriceCents: input.salePriceCents ?? null,
      retiredNote: input.note ?? null, updatedAt: new Date(),
    }).where(unitScope(companyId, equipmentId)).returning();
    return row;
  });
}

export async function restoreUnit(companyId: string, equipmentId: string) {
  return lifecycle(companyId, equipmentId, async (tx, unit) => {
    if (unit.status !== "retired") throw new ShopError(409, `${unit.name}: this unit is not retired`, "NOT_RETIRED");
    const [row] = await tx.update(equipment).set({
      status: "active", retiredOn: null, salePriceCents: null, retiredNote: null, updatedAt: new Date(),
    }).where(unitScope(companyId, equipmentId)).returning();
    return row;
  });
}

/** Only for a record added by mistake: anything with history is retired instead. */
export async function deleteUnit(companyId: string, equipmentId: string) {
  return lifecycle(companyId, equipmentId, async tx => {
    const has = async (table: typeof shopJobs | typeof equipmentTickets | typeof equipmentFiles | typeof equipmentReadings
      | typeof tickets | typeof snowTeamEquipment) =>
      (await tx.select({ id: table.id }).from(table).where(eq(table.equipmentId, equipmentId)).limit(1)).length > 0;
    const blockers: string[] = [];
    // Sequential: a transaction has a single connection.
    for (const [name, table] of [["jobs", shopJobs], ["oldTickets", equipmentTickets], ["files", equipmentFiles],
      ["readings", equipmentReadings], ["tickets", tickets], ["snow", snowTeamEquipment]] as const) {
      if (await has(table)) blockers.push(name);
    }
    if (blockers.length) {
      throw new ShopError(409, "This unit has history and cannot be deleted. Use Sell or retire instead.",
        "EQUIPMENT_HAS_HISTORY", equipmentId, { blockers });
    }
    await tx.delete(equipment).where(unitScope(companyId, equipmentId));
  });
}

// ── Reports page export ─────────────────────────────────────────────────────
export async function equipmentExport(companyId: string) {
  const [units, people] = await Promise.all([
    allUnits(companyId),
    db.select({ id: users.id, name: users.name, email: users.email }).from(companyUsers)
      .innerJoin(users, eq(users.id, companyUsers.userId)).where(eq(companyUsers.companyId, companyId)),
  ]);
  const names = new Map(people.map(p => [p.id, p.name || p.email || ""]));
  const dollars = (cents: number | null) => cents === null ? "" : (cents / 100).toFixed(2);
  return {
    title: "Equipment List",
    columns: [
      { key: "name", label: "Name" },
      { key: "equipmentType", label: "Type" },
      { key: "status", label: "Status" },
      { key: "make", label: "Make" },
      { key: "model", label: "Model" },
      { key: "year", label: "Year" },
      { key: "serialNumber", label: "Serial / VIN" },
      { key: "licensePlate", label: "License Plate" },
      { key: "assignedTo", label: "Assigned To" },
      { key: "location", label: "Location" },
      { key: "registrationExpiration", label: "Registration Expires" },
      { key: "tollOnAccount", label: "E-470" },
      { key: "purchasePrice", label: "Purchase Price" },
      { key: "currentValue", label: "Value" },
      { key: "retiredOn", label: "Retired" },
    ],
    rows: units.map(e => ({
      name: e.name, equipmentType: e.equipmentType, status: e.status, make: e.make || "", model: e.model || "",
      year: e.year ? String(e.year) : "", serialNumber: e.serialNumber || "", licensePlate: e.licensePlate || "",
      assignedTo: e.assignedToId ? names.get(e.assignedToId) ?? "" : "", location: e.location || "",
      registrationExpiration: day(e.registrationExpiration) ?? "",
      tollOnAccount: e.tollOnAccount ? "Yes" : isPlated(e) ? "No" : "",
      purchasePrice: dollars(e.purchasePriceCents), currentValue: dollars(e.currentValueCents), retiredOn: e.retiredOn ?? "",
    })),
  };
}
