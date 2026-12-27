/**
 * Registration reminders (EQ5). Same stages and rules as
 * companyDocumentExpiryFlags: 60 days, 14 days and expired, and a flag someone
 * closed is never raised again for the same date and stage.
 */
import { and, eq, isNotNull, like, sql } from "drizzle-orm";
import { equipment, flags } from "@workspace/db";
import { db } from "../db";
import { calendarDaysBetween, companyToday } from "./companyDay";
import { logger } from "./logger";

type Unit = { id: string; name: string; status: string; licensePlate: string | null; registrationExpiration: Date | null };
type Reminder = { id: string; sourceKey: string | null; status: string; resolution: string | null };

/** These timestamps hold a calendar day at midnight UTC; never project them into Denver. */
const dayOf = (value: Date) => value.toISOString().slice(0, 10);
const KEY = /^equipment-reg:(.+):(\d{4}-\d{2}-\d{2}):(60|14|expired)$/;
const NEXT_STAGE = "Moved to the next reminder";
/** Resolved by the app because the fact changed, so it may be raised again if the fact comes back. */
const REVERSIBLE = new Set(["Unit removed", "Unit retired", "Plate removed", "Registration date removed",
  "Registration renewed", "Registration date changed"]);

export function registrationCandidate(unit: Unit, today: string) {
  if (unit.status === "retired" || !unit.licensePlate?.trim() || !unit.registrationExpiration) return null;
  const expiresOn = dayOf(unit.registrationExpiration);
  const days = calendarDaysBetween(today, expiresOn);
  if (days > 60) return null;
  const stage = days < 0 ? "expired" : days <= 14 ? "14" : "60";
  const date = new Date(`${expiresOn}T12:00:00Z`).toLocaleDateString("en-US",
    { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const who = `${unit.name} (${unit.licensePlate.trim()}) registration`;
  const when = stage === "expired" ? `expired ${date}` : days === 0 ? `expires today (${date})`
    : `expires in ${days} ${days === 1 ? "day" : "days"} (${date})`;
  return { sourceKey: `equipment-reg:${unit.id}:${expiresOn}:${stage}`, note: `${who} ${when}. Renew it on Equipment → Renewals.` };
}

export function registrationFlagPlan(units: Unit[], history: Reminder[], today: string) {
  const known = new Set(history.filter(f => !(f.status === "resolved" && REVERSIBLE.has(f.resolution ?? ""))).map(f => f.sourceKey));
  const desired = new Map(units.map(u => [u.id, registrationCandidate(u, today)]));
  const create = [...desired.values()].filter((v): v is NonNullable<typeof v> => !!v && !known.has(v.sourceKey));
  const resolve: { id: string; resolution: string }[] = [];
  for (const flag of history) {
    if (["resolved", "dismissed"].includes(flag.status)) continue;
    const match = KEY.exec(flag.sourceKey ?? "");
    if (!match) continue;
    const [, unitId, oldDate] = match;
    if (desired.get(unitId)?.sourceKey === flag.sourceKey) continue;
    const unit = units.find(u => u.id === unitId);
    const newDate = unit?.registrationExpiration ? dayOf(unit.registrationExpiration) : null;
    const resolution = !unit ? "Unit removed"
      : unit.status === "retired" ? "Unit retired"
        : !unit.licensePlate?.trim() ? "Plate removed"
          : !newDate ? "Registration date removed"
            : newDate !== oldDate ? (newDate > oldDate ? "Registration renewed" : "Registration date changed")
              : NEXT_STAGE;
    resolve.push({ id: flag.id, resolution });
  }
  return { create, resolve };
}

export async function reconcileEquipmentRegistrationFlags(companyId: string, today = companyToday()) {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`equipment-reg:${companyId}`}, 0))`);
    const units = await tx.select({
      id: equipment.id, name: equipment.name, status: equipment.status, licensePlate: equipment.licensePlate,
      registrationExpiration: equipment.registrationExpiration,
    }).from(equipment).where(eq(equipment.companyId, companyId));
    // Closed flags are needed too: the open-only unique index cannot hold them back.
    const history = await tx.select().from(flags)
      .where(and(eq(flags.companyId, companyId), like(flags.sourceKey, "equipment-reg:%"))).for("update");
    const plan = registrationFlagPlan(units, history, today);
    for (const old of plan.resolve) {
      await tx.update(flags).set({ status: "resolved", resolution: old.resolution, resolvedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(flags.id, old.id), eq(flags.companyId, companyId), sql`${flags.status} NOT IN ('resolved', 'dismissed')`));
    }
    for (const candidate of plan.create) {
      await tx.insert(flags).values({ companyId, ...candidate, tag: "equipment_renewal", status: "new" }).onConflictDoNothing();
    }
    return { created: plan.create.length, resolved: plan.resolve.length };
  });
}

const pending = new Map<string, Promise<void>>();
/** The prompt re-check after a unit changes. */
export function scheduleEquipmentRegistrationFlags(companyId: string) {
  const job = (pending.get(companyId) ?? Promise.resolve())
    .then(async () => { await reconcileEquipmentRegistrationFlags(companyId); })
    .catch(err => logger.error({ err, companyId }, "Registration reminders failed; hourly sweep will retry"));
  pending.set(companyId, job);
  void job.then(() => { if (pending.get(companyId) === job) pending.delete(companyId); });
  return job;
}

export async function runEquipmentRegistrationSweep(today = companyToday()) {
  // Only companies with something to raise or resolve.
  const dated = await db.selectDistinct({ id: equipment.companyId }).from(equipment)
    .where(isNotNull(equipment.registrationExpiration));
  const flagged = await db.selectDistinct({ id: flags.companyId }).from(flags)
    .where(and(like(flags.sourceKey, "equipment-reg:%"), sql`${flags.status} NOT IN ('resolved', 'dismissed')`));
  for (const id of new Set([...dated, ...flagged].map(row => row.id))) {
    await reconcileEquipmentRegistrationFlags(id, today);
  }
}

export function startEquipmentRegistrationSweep() {
  const run = () => void runEquipmentRegistrationSweep()
    .catch(err => logger.error({ err }, "Equipment registration sweep failed"));
  run();
  const timer = setInterval(run, 3_600_000); timer.unref();
  return () => clearInterval(timer);
}
