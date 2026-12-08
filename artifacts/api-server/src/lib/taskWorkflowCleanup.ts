import { and, eq, inArray, sql } from "drizzle-orm";
import {
  ticketFieldValues,
  tickets,
  ticketTypes,
  ticketTypeFields,
  ticketTypeStatuses,
  visits,
} from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { logger } from "./logger";
import { openVisitStatuses } from "./visitLocks";

export interface TaskWorkflowCleanupReport {
  taskInProgressMoved: {
    scheduled: number;
    workCompleted: number;
    readyToSchedule: number;
  };
  historyRowsUpdated: number;
  inProgressFieldsDeleted: number;
  inProgressStatusesDeleted: number;
  billingConfirmedFieldsDeleted: number;
  billingConfirmedValuesDeleted: number;
}

async function assertNoStatusReferences(tx: AppTransaction, ids: string[]) {
  const statusIds = sql.join(ids.map(id => sql`${id}`), sql`, `);
  const { rows: catalog } = await tx.execute<{
    schema_name: string;
    table_name: string;
    name: string;
    child_columns: string[];
    parent_columns: string[];
  }>(sql`
    SELECT ns.nspname AS schema_name, child.relname AS table_name, fk.conname AS name,
           array_agg(src.attname::text ORDER BY pair.ord) AS child_columns,
           array_agg(dst.attname::text ORDER BY pair.ord) AS parent_columns
    FROM pg_constraint fk
    JOIN pg_class child ON child.oid = fk.conrelid
    JOIN pg_namespace ns ON ns.oid = child.relnamespace
    CROSS JOIN LATERAL unnest(fk.conkey, fk.confkey) WITH ORDINALITY AS pair(src_num, dst_num, ord)
    JOIN pg_attribute src ON src.attrelid = fk.conrelid AND src.attnum = pair.src_num
    JOIN pg_attribute dst ON dst.attrelid = fk.confrelid AND dst.attnum = pair.dst_num
    WHERE fk.contype = 'f' AND fk.confrelid = 'ticket_type_statuses'::regclass
    GROUP BY fk.oid, ns.nspname, child.relname, fk.conname
  `);
  const refs = [
    ["tickets", "current_status_id"],
    ["ticket_status_history", "from_status_id"],
    ["ticket_status_history", "to_status_id"],
    ["ticket_type_fields", "status_id"],
  ].map(([table_name, column]) => ({
    schema_name: "public",
    table_name,
    name: column,
    child_columns: [column],
    parent_columns: ["id"],
  }));
  for (const ref of catalog) {
    if (
      !refs.some(
        known =>
          known.schema_name === ref.schema_name &&
          known.table_name === ref.table_name &&
          ref.child_columns.length === 1 &&
          known.child_columns[0] === ref.child_columns[0] &&
          ref.parent_columns[0] === "id",
      )
    ) {
      refs.push(ref);
    }
  }
  for (const ref of refs) {
    const table = sql`${sql.identifier(ref.schema_name)}.${sql.identifier(ref.table_name)}`;
    const match = sql.join(
      ref.child_columns.map(
        (col, i) =>
          sql`ref.${sql.identifier(col)} = retiring.${sql.identifier(ref.parent_columns[i])}`,
      ),
      sql` AND `,
    );
    const result = await tx.execute<{ id: string }>(sql`
      SELECT retiring.id FROM ticket_type_statuses retiring
      WHERE retiring.id IN (${statusIds}) AND EXISTS (SELECT 1 FROM ${table} ref WHERE ${match})
      LIMIT 1
    `);
    if (result.rows.length) {
      throw new Error(
        `Cannot retire Task status ${result.rows[0].id}: reference remains in ${ref.schema_name}.${ref.table_name} (${ref.name})`,
      );
    }
  }
}

/**
 * Boot-time DML migration (idempotent):
 * 1. Retires the manual `in_progress` status on Task tickets per company, moving
 *    existing tickets to `scheduled` (when an open visit exists), `work_completed`
 *    (when `completedAt` is set), or `ready_to_schedule`, while preserving and
 *    prefixing status history with "[was In Progress] ".
 * 2. Retires the redundant `billing_confirmed` (Estimate Request) and
 *    `pne_billing_confirmed` (Project) Yes/No fields and their stored values.
 */
export async function retireTaskInProgress(): Promise<TaskWorkflowCleanupReport | null> {
  const report = await db.transaction(async tx => {
    const { rows: [columns] } = await tx.execute<{ ready: boolean }>(sql`
      SELECT count(*) = 4 AS ready FROM pg_attribute
      WHERE NOT attisdropped AND (
        (attrelid = 'ticket_types'::regclass AND attname = 'type_key') OR
        (attrelid = 'ticket_type_statuses'::regclass AND attname = 'status_key') OR
        (attrelid = 'ticket_type_fields'::regclass AND attname = 'field_key') OR
        (attrelid = 'visits'::regclass AND attname = 'ticket_id')
      )
    `);
    if (!columns?.ready) return null;

    await tx.execute(sql`SELECT pg_advisory_xact_lock(956063, 1)`);

    const result: TaskWorkflowCleanupReport = {
      taskInProgressMoved: {
        scheduled: 0,
        workCompleted: 0,
        readyToSchedule: 0,
      },
      historyRowsUpdated: 0,
      inProgressFieldsDeleted: 0,
      inProgressStatusesDeleted: 0,
      billingConfirmedFieldsDeleted: 0,
      billingConfirmedValuesDeleted: 0,
    };

    // 1. Retire Task `in_progress` status per company
    const taskTypes = await tx
      .select({ id: ticketTypes.id, companyId: ticketTypes.companyId })
      .from(ticketTypes)
      .where(eq(ticketTypes.typeKey, "task"))
      .orderBy(ticketTypes.id);

    const statusDeletions: { typeId: string; id: string }[] = [];

    for (const { id: typeId, companyId } of taskTypes) {
      const statuses = await tx
        .select()
        .from(ticketTypeStatuses)
        .where(eq(ticketTypeStatuses.ticketTypeId, typeId));

      const inProgress = statuses.find(s => s.statusKey === "in_progress");
      if (!inProgress) continue;

      const scheduled = statuses.find(s => s.statusKey === "scheduled");
      const workCompleted = statuses.find(s => s.statusKey === "work_completed");
      const readyToSchedule = statuses.find(s => s.statusKey === "ready_to_schedule");
      if (!workCompleted || !readyToSchedule) {
        logger.warn(
          { companyId, typeId },
          "Task In Progress retirement skipped for type: missing work_completed or ready_to_schedule",
        );
        continue;
      }

      // Lock the retiring status row to block concurrent FK writes.
      await tx
        .select({ id: ticketTypeStatuses.id })
        .from(ticketTypeStatuses)
        .where(and(eq(ticketTypeStatuses.ticketTypeId, typeId), eq(ticketTypeStatuses.id, inProgress.id)))
        .for("update");

      // Find all tickets currently at In Progress for this Task type.
      const affectedTickets = await tx
        .select({ id: tickets.id, completedAt: tickets.completedAt })
        .from(tickets)
        .where(
          and(
            eq(tickets.companyId, companyId),
            eq(tickets.ticketTypeId, typeId),
            eq(tickets.currentStatusId, inProgress.id),
          ),
        )
        .orderBy(tickets.id)
        .for("update");

      const ticketDestById = new Map<string, string>();
      if (affectedTickets.length > 0) {
        const ticketIds = affectedTickets.map(t => t.id);
        const openVisitRows = await tx
          .select({ ticketId: visits.ticketId })
          .from(visits)
          .where(
            and(
              eq(visits.companyId, companyId),
              inArray(visits.ticketId, ticketIds),
              inArray(visits.status, [...openVisitStatuses]),
            ),
          );
        const ticketsWithOpenVisit = new Set(
          openVisitRows.map(r => r.ticketId).filter((id): id is string => typeof id === "string"),
        );

        for (const ticket of affectedTickets) {
          let destId: string;
          if (ticketsWithOpenVisit.has(ticket.id) && scheduled) {
            destId = scheduled.id;
            result.taskInProgressMoved.scheduled++;
          } else if (ticket.completedAt) {
            destId = workCompleted.id;
            result.taskInProgressMoved.workCompleted++;
          } else {
            destId = readyToSchedule.id;
            result.taskInProgressMoved.readyToSchedule++;
          }
          ticketDestById.set(ticket.id, destId);
          await tx
            .update(tickets)
            .set({ currentStatusId: destId })
            .where(and(eq(tickets.id, ticket.id), eq(tickets.companyId, companyId)));
        }
      }

      // Remap status history rows referencing inProgress.id and prefix notes with "[was In Progress] ".
      // Moved tickets remap to their chosen destination; other tickets (already past In Progress)
      // remap to Scheduled when present, else Work Completed.
      const defaultFallbackId = scheduled?.id ?? workCompleted.id;
      const prefix = `[was ${inProgress.name}] `;

      if (ticketDestById.size > 0) {
        const destMapping = sql.join(
          Array.from(ticketDestById.entries()).map(
            ([ticketId, destId]) => sql`(${ticketId}::varchar, ${destId}::varchar)`,
          ),
          sql`, `,
        );
        const histMoved = await tx.execute(sql`
          WITH dest(ticket_id, replacement_id) AS (VALUES ${destMapping})
          UPDATE ticket_status_history h
          SET from_status_id = CASE WHEN h.from_status_id = ${inProgress.id} THEN dest.replacement_id ELSE h.from_status_id END,
              to_status_id = CASE WHEN h.to_status_id = ${inProgress.id} THEN dest.replacement_id ELSE h.to_status_id END,
              notes = ${prefix} || coalesce(h.notes, '')
          FROM dest
          WHERE h.ticket_id = dest.ticket_id
            AND (h.from_status_id = ${inProgress.id} OR h.to_status_id = ${inProgress.id})
        `);
        result.historyRowsUpdated += histMoved.rowCount ?? 0;
      }

      const histOther = await tx.execute(sql`
        UPDATE ticket_status_history h
        SET from_status_id = CASE WHEN h.from_status_id = ${inProgress.id} THEN ${defaultFallbackId} ELSE h.from_status_id END,
            to_status_id = CASE WHEN h.to_status_id = ${inProgress.id} THEN ${defaultFallbackId} ELSE h.to_status_id END,
            notes = ${prefix} || coalesce(h.notes, '')
        FROM tickets t
        WHERE h.ticket_id = t.id
          AND t.company_id = ${companyId}
          AND t.ticket_type_id = ${typeId}
          AND (h.from_status_id = ${inProgress.id} OR h.to_status_id = ${inProgress.id})
      `);
      result.historyRowsUpdated += histOther.rowCount ?? 0;

      // Remove any fields attached to the Task In Progress status (and their values).
      const inProgressFields = await tx
        .select({ id: ticketTypeFields.id })
        .from(ticketTypeFields)
        .where(
          and(
            eq(ticketTypeFields.ticketTypeId, typeId),
            eq(ticketTypeFields.statusId, inProgress.id),
          ),
        );
      if (inProgressFields.length > 0) {
        const fieldIds = inProgressFields.map(f => f.id);
        await tx.delete(ticketFieldValues).where(inArray(ticketFieldValues.fieldId, fieldIds));
        const deletedFields = await tx
          .delete(ticketTypeFields)
          .where(inArray(ticketTypeFields.id, fieldIds));
        result.inProgressFieldsDeleted += deletedFields.rowCount ?? 0;
      }

      statusDeletions.push({ typeId, id: inProgress.id });
    }

    if (statusDeletions.length > 0) {
      await assertNoStatusReferences(tx, statusDeletions.map(s => s.id));
      for (const { typeId, id } of statusDeletions) {
        const deleted = await tx
          .delete(ticketTypeStatuses)
          .where(and(eq(ticketTypeStatuses.ticketTypeId, typeId), eq(ticketTypeStatuses.id, id)));
        result.inProgressStatusesDeleted += deleted.rowCount ?? 0;
      }
    }

    // 2. Retire redundant billing confirmation Yes/No fields on Project and Estimate Request.
    const billingTypes = await tx
      .select({ id: ticketTypes.id, typeKey: ticketTypes.typeKey })
      .from(ticketTypes)
      .where(inArray(ticketTypes.typeKey, ["project", "estimate_request"]));

    const billingFieldIdsToDelete: string[] = [];
    for (const bt of billingTypes) {
      const targetKeys =
        bt.typeKey === "project"
          ? ["pne_billing_confirmed", "billing_confirmed"]
          : ["billing_confirmed"];
      const matching = await tx
        .select({ id: ticketTypeFields.id })
        .from(ticketTypeFields)
        .where(
          and(
            eq(ticketTypeFields.ticketTypeId, bt.id),
            inArray(ticketTypeFields.fieldKey, targetKeys),
          ),
        );
      for (const row of matching) billingFieldIdsToDelete.push(row.id);
    }

    if (billingFieldIdsToDelete.length > 0) {
      const deletedValues = await tx
        .delete(ticketFieldValues)
        .where(inArray(ticketFieldValues.fieldId, billingFieldIdsToDelete));
      result.billingConfirmedValuesDeleted += deletedValues.rowCount ?? 0;

      const deletedFields = await tx
        .delete(ticketTypeFields)
        .where(inArray(ticketTypeFields.id, billingFieldIdsToDelete));
      result.billingConfirmedFieldsDeleted += deletedFields.rowCount ?? 0;
    }

    return result;
  });

  if (report) logger.info(report, "Task workflow cleanup (TJ1) committed");
  else logger.warn("Task workflow cleanup (TJ1) skipped: required columns are not installed");
  return report;
}
