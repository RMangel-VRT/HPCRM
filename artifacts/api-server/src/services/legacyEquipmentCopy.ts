/**
 * EQ4: copies the old equipment tickets into shop jobs. DML only and safe to
 * re-run: a ticket with a job carrying its id is never read again, and the old
 * rows are never changed or deleted. No service records, readings or unit
 * status changes come out of a copy.
 */
import { and, asc, eq, inArray, max, notExists, sql, type SQL } from "drizzle-orm";
import {
  equipment, equipmentFiles, equipmentTickets, equipmentTicketStatusHistory, shopJobEvents, shopJobs,
} from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { companyDateString } from "../lib/companyDay";
import { logger } from "../lib/logger";
import { OPEN_JOB_STATUSES, type JobStatus } from "../../../../lib/db/src/equipmentService";
import { lockShopCompany } from "./equipmentReadings";

type Ticket = typeof equipmentTickets.$inferSelect;

const STATUS: Record<string, JobStatus> = {
  new: "next", diagnosing: "in_shop", in_repair: "in_shop", waiting_on_parts: "waiting_parts",
  completed: "done", closed: "done",
};
const jobStatus = (status: string): JobStatus => STATUS[status] ?? "next";
const SERVICE_CATEGORIES = ["preventative_maintenance", "inspection"];
/** numeric(6,2) */
const MAX_HOURS = 9999.99;

const REQUIRED_COLUMNS = [
  ["equipment_tickets", "total_cost"], ["shop_jobs", "legacy_equipment_ticket_id"], ["shop_jobs", "other_cost_cents"],
  ["shop_job_events", "job_id"], ["equipment_files", "job_id"], ["equipment_files", "document_kind"],
] as const;

async function columnsExist() {
  const found = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND (table_name, column_name) IN (${sql.join(REQUIRED_COLUMNS.map(([t, c]) => sql`(${t}, ${c})`), sql`, `)})
  `);
  return found.rows.length === REQUIRED_COLUMNS.length;
}

/** Tickets with no job yet, on a unit that belongs to the ticket's own company. */
const pending = (connection: typeof db | AppTransaction, extra?: SQL) => and(
  extra,
  notExists(connection.select({ one: sql`1` }).from(shopJobs)
    .where(eq(shopJobs.legacyEquipmentTicketId, equipmentTickets.id))),
);
const ownUnit = and(eq(equipment.id, equipmentTickets.equipmentId), eq(equipment.companyId, equipmentTickets.companyId));

function jobValues(ticket: Ticket, kind: "service" | "repair", jobNumber: number): typeof shopJobs.$inferInsert {
  const status = jobStatus(ticket.status);
  // Values the job columns cannot hold are kept as text rather than lost.
  const hoursFit = ticket.laborTime == null || (ticket.laborTime >= 0 && ticket.laborTime <= MAX_HOURS);
  const costFits = ticket.totalCost == null || ticket.totalCost >= 0;
  const note = [
    ["Description", ticket.description],
    ["Work performed", ticket.workPerformedNotes],
    ["Parts used", ticket.partsUsed],
    ["Old hours", hoursFit ? null : String(ticket.laborTime)],
    ["Old total in cents", costFits ? null : String(ticket.totalCost)],
  ].filter(([, text]) => text?.trim()).map(([label, text]) => `${label}:\n${text!.trim()}`).join("\n\n");
  const hours = hoursFit ? ticket.laborTime : null;
  const otherCostCents = costFits ? ticket.totalCost : null;
  return {
    companyId: ticket.companyId, jobNumber, equipmentId: ticket.equipmentId, kind, title: ticket.title, status,
    system: kind === "repair" ? "other" : null, note, vendorName: ticket.vendorUsed?.trim() || null,
    otherCostCents, hours,
    // The old total may already include labor, so its hours are never costed again.
    // An open ticket with neither is costed at the shop rate when it is finished.
    laborRateCents: status === "done" || hours != null || otherCostCents != null ? 0 : null,
    openedOn: companyDateString(ticket.createdAt),
    finishedOn: status === "done"
      ? companyDateString(ticket.completedAt ?? ticket.closedAt ?? ticket.updatedAt) : null,
    legacyEquipmentTicketId: ticket.id, createdById: ticket.reportedById,
    createdAt: ticket.createdAt, updatedAt: ticket.updatedAt,
  };
}

async function copyCompany(companyId: string): Promise<JobStatus[]> {
  return db.transaction(async tx => {
    await lockShopCompany(tx, companyId);
    // Read under the lock, so two servers starting together cannot both copy.
    const rows = await tx.select({ ticket: equipmentTickets }).from(equipmentTickets)
      .innerJoin(equipment, ownUnit)
      .where(pending(tx, eq(equipmentTickets.companyId, companyId)))
      .orderBy(asc(equipmentTickets.createdAt), asc(equipmentTickets.id));
    if (!rows.length) return [];
    const tickets = rows.map(row => row.ticket);
    const ids = tickets.map(ticket => ticket.id);

    // One open service job per unit: the newest open service ticket gets it, if it is free.
    const taken = new Set((await tx.select({ equipmentId: shopJobs.equipmentId }).from(shopJobs).where(and(
      eq(shopJobs.companyId, companyId), eq(shopJobs.kind, "service"),
      inArray(shopJobs.status, [...OPEN_JOB_STATUSES])))).map(job => job.equipmentId));
    const openService = new Map<string, string>();
    for (const ticket of tickets) {
      if (SERVICE_CATEGORIES.includes(ticket.category) && jobStatus(ticket.status) !== "done"
        && !taken.has(ticket.equipmentId)) openService.set(ticket.equipmentId, ticket.id);
    }

    const history = await tx.select().from(equipmentTicketStatusHistory)
      .where(inArray(equipmentTicketStatusHistory.ticketId, ids))
      .orderBy(asc(equipmentTicketStatusHistory.createdAt), asc(equipmentTicketStatusHistory.id));
    const [{ last }] = await tx.select({ last: max(shopJobs.jobNumber) }).from(shopJobs)
      .where(eq(shopJobs.companyId, companyId));
    let jobNumber = last ?? 1000;

    const statuses: JobStatus[] = [];
    for (const ticket of tickets) {
      const isService = SERVICE_CATEGORIES.includes(ticket.category)
        && (jobStatus(ticket.status) === "done" || openService.get(ticket.equipmentId) === ticket.id);
      const [job] = await tx.insert(shopJobs).values(jobValues(ticket, isService ? "service" : "repair", ++jobNumber))
        .returning({ id: shopJobs.id, status: shopJobs.status });
      statuses.push(job.status);
      const events = history.filter(event => event.ticketId === ticket.id);
      if (events.length) {
        await tx.insert(shopJobEvents).values(events.map(event => ({
          companyId, jobId: job.id, fromStatus: event.fromStatus ? jobStatus(event.fromStatus) : null,
          toStatus: jobStatus(event.toStatus), byId: event.changedById, note: event.notes, createdAt: event.createdAt,
        })));
      }
      const photos = (ticket.photos ?? []).filter(path => path?.trim());
      if (photos.length) {
        await tx.insert(equipmentFiles).values(photos.map(path => ({
          companyId, equipmentId: ticket.equipmentId, jobId: job.id, documentKind: "photo" as const,
          fileName: path.split("/").filter(Boolean).pop() ?? "photo", fileType: "image", storagePath: path,
          uploadedById: ticket.reportedById, createdAt: ticket.createdAt,
        })));
      }
    }
    return statuses;
  });
}

/**
 * Logs counts only. A company that fails is rolled back whole, logged and
 * retried on the next start; it never stops the server from starting.
 */
export async function copyLegacyEquipmentTickets(companyIds?: string[]) {
  const totals: { copied: number; byStatus: Partial<Record<JobStatus, number>>; failedCompanies: number } =
    { copied: 0, byStatus: {}, failedCompanies: 0 };
  if (!await columnsExist()) {
    logger.info("Old equipment ticket copy skipped: columns are absent");
    return totals;
  }
  const companies = await db.selectDistinct({ companyId: equipmentTickets.companyId }).from(equipmentTickets)
    .innerJoin(equipment, ownUnit)
    .where(pending(db, companyIds ? inArray(equipmentTickets.companyId, companyIds) : undefined));
  for (const { companyId } of companies) {
    try {
      for (const status of await copyCompany(companyId)) {
        totals.copied++;
        totals.byStatus[status] = (totals.byStatus[status] ?? 0) + 1;
      }
    } catch (error) {
      totals.failedCompanies++;
      // The driver message can quote row values, so only its codes are logged.
      const cause = ((error as { cause?: unknown }).cause ?? error) as { code?: string; constraint?: string };
      logger.error({ companyId, code: cause.code, constraint: cause.constraint }, "Old equipment ticket copy failed");
    }
  }
  logger.info(totals, "Old equipment ticket copy complete");
  return totals;
}
