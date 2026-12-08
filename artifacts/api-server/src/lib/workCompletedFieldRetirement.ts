import { and, eq, inArray, sql } from "drizzle-orm";
import {
  ticketFieldValues,
  tickets,
  ticketTypes,
  ticketTypeFields,
} from "@workspace/db";
import { db } from "../db";
import { companyNoon } from "./companyDay";
import { logger } from "./logger";

export interface WorkCompletedFieldRetirementReport {
  ticketsCarriedOver: number;
  datesCarriedOver: number;
  hoursCarriedOver: number;
  notesCarriedOver: number;
  unparseableDates: number;
  unparseableHours: number;
  unparseableValues: Array<{ ticketId: string; fieldKey: string; value: string }>;
  fieldValuesDeleted: number;
  fieldsDeleted: number;
}

const RETIRED_DATE_KEYS = new Set(["completion_date", "pne_completion_date"]);
const RETIRED_HOURS_KEYS = new Set(["actual_hours", "pne_actual_hours"]);
const RETIRED_NOTES_KEYS = new Set(["completion_notes", "pne_completion_notes"]);
const ALL_RETIRED_KEYS = [
  ...RETIRED_DATE_KEYS,
  ...RETIRED_HOURS_KEYS,
  ...RETIRED_NOTES_KEYS,
];

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const US_SLASH_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

function isValidCalendarYmd(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export function parseLegacyCompletionDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ymd = YMD_RE.exec(trimmed);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    return isValidCalendarYmd(year, month, day)
      ? `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
      : null;
  }
  const slash = US_SLASH_RE.exec(trimmed);
  if (slash) {
    const month = Number(slash[1]);
    const day = Number(slash[2]);
    const year = Number(slash[3]);
    return isValidCalendarYmd(year, month, day)
      ? `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
      : null;
  }
  return null;
}

export function parseLegacyActualHours(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 999.99) return null;
  return num.toFixed(2);
}

function appendNote(existing: string | null, addition: string): string {
  const cleanAdd = addition.trim();
  if (!cleanAdd) return existing ?? "";
  const cleanExisting = existing?.trim() ?? "";
  if (!cleanExisting) return cleanAdd;
  if (cleanExisting.includes(cleanAdd)) return cleanExisting;
  return `${cleanExisting}\n\n${cleanAdd}`;
}

/**
 * Boot-time DML migration (idempotent, TJ2):
 * For Task, Project, and Estimate Request:
 * 1. Carries over legacy Work Completed custom field values (`completion_date`,
 *    `actual_hours`, `completion_notes` and `pne_*` equivalents) into
 *    `tickets.work_completed_date`, `tickets.work_labor_hours`, and
 *    `tickets.internal_completion_notes` without overwriting populated fields.
 *    Unparseable dates/hours are reported and preserved in `internal_completion_notes`.
 * 2. Deletes the retired field definitions and their stored values.
 */
export async function retireWorkCompletedFields(): Promise<WorkCompletedFieldRetirementReport | null> {
  const report = await db.transaction(async tx => {
    const { rows: [columns] } = await tx.execute<{ ready: boolean }>(sql`
      SELECT count(*) = 5 AS ready FROM pg_attribute
      WHERE NOT attisdropped AND (
        (attrelid = 'tickets'::regclass AND attname = 'work_labor_hours') OR
        (attrelid = 'tickets'::regclass AND attname = 'work_completed_date') OR
        (attrelid = 'tickets'::regclass AND attname = 'internal_completion_notes') OR
        (attrelid = 'ticket_types'::regclass AND attname = 'type_key') OR
        (attrelid = 'ticket_type_fields'::regclass AND attname = 'field_key')
      )
    `);
    if (!columns?.ready) return null;

    await tx.execute(sql`SELECT pg_advisory_xact_lock(956063, 2)`);

    const result: WorkCompletedFieldRetirementReport = {
      ticketsCarriedOver: 0,
      datesCarriedOver: 0,
      hoursCarriedOver: 0,
      notesCarriedOver: 0,
      unparseableDates: 0,
      unparseableHours: 0,
      unparseableValues: [],
      fieldValuesDeleted: 0,
      fieldsDeleted: 0,
    };

    const targetTypes = await tx
      .select({ id: ticketTypes.id })
      .from(ticketTypes)
      .where(inArray(ticketTypes.typeKey, ["task", "project", "estimate_request"]));
    if (!targetTypes.length) return result;

    const retiringFields = await tx
      .select({ id: ticketTypeFields.id, fieldKey: ticketTypeFields.fieldKey })
      .from(ticketTypeFields)
      .where(
        and(
          inArray(ticketTypeFields.ticketTypeId, targetTypes.map(t => t.id)),
          inArray(ticketTypeFields.fieldKey, ALL_RETIRED_KEYS),
        ),
      );
    if (!retiringFields.length) return result;

    const fieldKeyById = new Map(retiringFields.map(f => [f.id, f.fieldKey]));
    const retiringFieldIds = retiringFields.map(f => f.id);

    const values = await tx
      .select({
        id: ticketFieldValues.id,
        ticketId: ticketFieldValues.ticketId,
        fieldId: ticketFieldValues.fieldId,
        value: ticketFieldValues.value,
      })
      .from(ticketFieldValues)
      .where(inArray(ticketFieldValues.fieldId, retiringFieldIds));

    const valuesByTicket = new Map<string, Array<{ fieldKey: string; value: string }>>();
    for (const row of values) {
      const trimmed = row.value?.trim();
      if (!trimmed) continue;
      const fieldKey = fieldKeyById.get(row.fieldId);
      if (!fieldKey) continue;
      const list = valuesByTicket.get(row.ticketId) ?? [];
      list.push({ fieldKey, value: trimmed });
      valuesByTicket.set(row.ticketId, list);
    }

    const ticketIds = [...valuesByTicket.keys()].sort();
    if (ticketIds.length > 0) {
      const ticketRows = await tx
        .select({
          id: tickets.id,
          companyId: tickets.companyId,
          workCompletedDate: tickets.workCompletedDate,
          workLaborHours: tickets.workLaborHours,
          internalCompletionNotes: tickets.internalCompletionNotes,
        })
        .from(tickets)
        .where(inArray(tickets.id, ticketIds))
        .orderBy(tickets.id)
        .for("update");

      for (const ticket of ticketRows) {
        const entries = valuesByTicket.get(ticket.id) ?? [];
        const updates: Record<string, unknown> = {};
        let nextNotes = ticket.internalCompletionNotes;
        let notesChanged = false;
        let ticketChanged = false;

        for (const { fieldKey, value } of entries) {
          if (RETIRED_DATE_KEYS.has(fieldKey)) {
            if (ticket.workCompletedDate == null && updates.workCompletedDate === undefined) {
              const parsed = parseLegacyCompletionDate(value);
              if (parsed) {
                updates.workCompletedDate = companyNoon(parsed);
                result.datesCarriedOver++;
                ticketChanged = true;
              } else {
                result.unparseableDates++;
                result.unparseableValues.push({ ticketId: ticket.id, fieldKey, value });
                nextNotes = appendNote(nextNotes, `[Legacy completion date: ${value}]`);
                notesChanged = true;
                ticketChanged = true;
              }
            }
          } else if (RETIRED_HOURS_KEYS.has(fieldKey)) {
            if (ticket.workLaborHours == null && updates.workLaborHours === undefined) {
              const parsed = parseLegacyActualHours(value);
              if (parsed) {
                updates.workLaborHours = parsed;
                result.hoursCarriedOver++;
                ticketChanged = true;
              } else {
                result.unparseableHours++;
                result.unparseableValues.push({ ticketId: ticket.id, fieldKey, value });
                nextNotes = appendNote(nextNotes, `[Legacy actual hours: ${value}]`);
                notesChanged = true;
                ticketChanged = true;
              }
            }
          } else if (RETIRED_NOTES_KEYS.has(fieldKey)) {
            const appended = appendNote(nextNotes, value);
            if (appended !== (nextNotes ?? "")) {
              nextNotes = appended;
              notesChanged = true;
              result.notesCarriedOver++;
              ticketChanged = true;
            }
          }
        }

        if (notesChanged) {
          updates.internalCompletionNotes = nextNotes;
        }
        if (ticketChanged) {
          await tx
            .update(tickets)
            .set(updates)
            .where(and(eq(tickets.id, ticket.id), eq(tickets.companyId, ticket.companyId)));
          result.ticketsCarriedOver++;
        }
      }
    }

    const deletedValues = await tx
      .delete(ticketFieldValues)
      .where(inArray(ticketFieldValues.fieldId, retiringFieldIds));
    result.fieldValuesDeleted = deletedValues.rowCount ?? 0;

    const deletedFields = await tx
      .delete(ticketTypeFields)
      .where(inArray(ticketTypeFields.id, retiringFieldIds));
    result.fieldsDeleted = deletedFields.rowCount ?? 0;

    return result;
  });

  if (report) {
    logger.info(report, "Work Completed field retirement (TJ2) committed");
  } else {
    logger.warn("Work Completed field retirement (TJ2) skipped: required columns are not installed");
  }
  return report;
}
