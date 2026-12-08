// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  tickets,
  ticketFieldValues,
  ticketStatusHistory,
  ticketTypeFields,
  ticketTypeStatuses,
  ticketTypes,
  visits,
} from "@workspace/db";

type Row = Record<string, any>;
const dialect = new PgDialect();

const state = vi.hoisted(() => ({
  ticketTypes: [] as Row[],
  statuses: [] as Row[],
  fields: [] as Row[],
  fieldValues: [] as Row[],
  tickets: [] as Row[],
  visits: [] as Row[],
  history: [] as Row[],
  columnsPresent: true,
}));

function tableRows(table: unknown): Row[] {
  if (table === ticketTypes) return state.ticketTypes;
  if (table === ticketTypeStatuses) return state.statuses;
  if (table === ticketTypeFields) return state.fields;
  if (table === ticketFieldValues) return state.fieldValues;
  if (table === tickets) return state.tickets;
  if (table === visits) return state.visits;
  if (table === ticketStatusHistory) return state.history;
  throw new Error("Unexpected table");
}

function snakeToCamel(s: string): string {
  return s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function getProp(row: Row, col: string): any {
  return col in row ? row[col] : row[snakeToCamel(col)];
}

/**
 * Evaluates simple Drizzle WHERE clauses (`eq`, `inArray`, `and`) rendered by PgDialect.
 */
function filterByCondition(rows: Row[], cond: any): Row[] {
  if (!cond) return rows;
  const { sql: sqlText, params } = dialect.sqlToQuery(cond);
  const clauses = sqlText
    .replace(/^\((.*)\)$/, "$1")
    .split(/\s+and\s+/i)
    .map(part => part.trim().replace(/^\((.*)\)$/, "$1"));

  return rows.filter(row =>
    clauses.every(clause => {
      const eqMatch = /"([a-z_]+)"\s*=\s*\$(\d+)/i.exec(clause);
      if (eqMatch) {
        const col = eqMatch[1];
        const val = params[Number(eqMatch[2]) - 1];
        return getProp(row, col) === val;
      }
      const inMatch = /"([a-z_]+)"\s+in\s*\(([^)]+)\)/i.exec(clause);
      if (inMatch) {
        const col = inMatch[1];
        const vals = inMatch[2]
          .split(",")
          .map(tok => {
            const idx = Number(tok.trim().replace("$", "")) - 1;
            return params[idx];
          });
        return vals.includes(getProp(row, col));
      }
      return true;
    }),
  );
}

function makeQuery(rows: Row[], projection?: Record<string, any>) {
  let cond: any;
  const run = () => {
    const filtered = filterByCondition(rows, cond);
    if (!projection) return filtered;
    return filtered.map(r => {
      const out: Row = {};
      for (const [k, col] of Object.entries(projection)) {
        out[k] = getProp(r, (col as any)?.name ?? k);
      }
      return out;
    });
  };
  const q: any = {
    where: (c: any) => {
      cond = c;
      return q;
    },
    orderBy: () => q,
    for: () => q,
    then: (resolve: (v: any) => void, reject?: (e: any) => void) =>
      Promise.resolve(run()).then(resolve, reject),
  };
  return q;
}

function makeTx() {
  return {
    execute: vi.fn(async (query: any) => {
      const { sql: text, params } = dialect.sqlToQuery(query);
      if (text.includes("AS ready FROM pg_attribute")) {
        return { rows: [{ ready: state.columnsPresent }] };
      }
      if (text.includes("pg_advisory_xact_lock") || text.includes("FROM pg_constraint")) {
        return { rows: [] };
      }
      if (text.includes("UPDATE ticket_status_history")) {
        const updated: Row[] = [];
        if (text.includes("WITH dest(ticket_id, replacement_id)")) {
          // Params: pairs of (ticketId, destId), then inProgressId, inProgressId, prefix, inProgressId, inProgressId
          const destPairs = params.slice(0, params.length - 5);
          const inProgressId = params[params.length - 5];
          const prefix = params[params.length - 3];
          const destMap = new Map<string, string>();
          for (let i = 0; i < destPairs.length; i += 2) {
            destMap.set(destPairs[i], destPairs[i + 1]);
          }
          for (const h of state.history) {
            const destId = destMap.get(h.ticketId);
            if (!destId) continue;
            if (h.fromStatusId !== inProgressId && h.toStatusId !== inProgressId) continue;
            if (h.fromStatusId === inProgressId) h.fromStatusId = destId;
            if (h.toStatusId === inProgressId) h.toStatusId = destId;
            h.notes = `${prefix}${h.notes ?? ""}`;
            updated.push({ id: h.id });
          }
        } else {
          // Params: inProgressId, defaultFallbackId, inProgressId, defaultFallbackId, prefix, companyId, typeId, inProgressId, inProgressId
          const [inProgressId, defaultFallbackId, , , prefix, companyId, typeId] = params;
          const matchingTicketIds = new Set(
            state.tickets.filter(t => t.companyId === companyId && t.ticketTypeId === typeId).map(t => t.id),
          );
          for (const h of state.history) {
            if (!matchingTicketIds.has(h.ticketId)) continue;
            if (h.fromStatusId !== inProgressId && h.toStatusId !== inProgressId) continue;
            if (h.fromStatusId === inProgressId) h.fromStatusId = defaultFallbackId;
            if (h.toStatusId === inProgressId) h.toStatusId = defaultFallbackId;
            h.notes = `${prefix}${h.notes ?? ""}`;
            updated.push({ id: h.id });
          }
        }
        return { rows: updated, rowCount: updated.length };
      }
      if (text.includes("SELECT retiring.id FROM ticket_type_statuses")) {
        return { rows: [] };
      }
      return { rows: [] };
    }),
    select: (projection?: Record<string, any>) => ({
      from: (table: unknown) => makeQuery(tableRows(table), projection),
    }),
    update: (table: unknown) => ({
      set: (values: Row) => ({
        where: async (cond: any) => {
          const matches = filterByCondition(tableRows(table), cond);
          for (const r of matches) Object.assign(r, values);
        },
      }),
    }),
    delete: (table: unknown) => ({
      where: (cond: any) => {
        const rows = tableRows(table);
        const matches = new Set(filterByCondition(rows, cond));
        const deleted: Row[] = [];
        for (let i = rows.length - 1; i >= 0; i--) {
          if (matches.has(rows[i])) {
            deleted.push(rows[i]);
            rows.splice(i, 1);
          }
        }
        return {
          returning: async () => deleted,
          then: (resolve: (v: any) => void) => resolve({ rowCount: deleted.length, rows: deleted }),
        };
      },
    }),
  };
}

vi.mock("../db", () => ({
  db: {
    transaction: vi.fn(async (fn: (tx: any) => Promise<any>) => fn(makeTx())),
  },
}));

import { retireTaskInProgress } from "./taskWorkflowCleanup";

describe("retireTaskInProgress boot DML", () => {
  beforeEach(() => {
    state.columnsPresent = true;
    state.ticketTypes = [
      { id: "tt-task", companyId: "co-1", typeKey: "task" },
      { id: "tt-project", companyId: "co-1", typeKey: "project" },
      { id: "tt-est", companyId: "co-1", typeKey: "estimate_request" },
      { id: "tt-custom", companyId: "co-1", typeKey: "custom" },
    ];
    state.statuses = [
      { id: "st-new", ticketTypeId: "tt-task", statusKey: "new", name: "New", displayOrder: 0 },
      { id: "st-rts", ticketTypeId: "tt-task", statusKey: "ready_to_schedule", name: "Needs scheduling", displayOrder: 1 },
      { id: "st-sched", ticketTypeId: "tt-task", statusKey: "scheduled", name: "Scheduled", displayOrder: 2 },
      { id: "st-ip", ticketTypeId: "tt-task", statusKey: "in_progress", name: "In Progress", displayOrder: 3 },
      { id: "st-wc", ticketTypeId: "tt-task", statusKey: "work_completed", name: "Work Completed", displayOrder: 4 },
      { id: "st-rfb", ticketTypeId: "tt-task", statusKey: "ready_for_billing", name: "Ready to invoice", displayOrder: 5 },
      { id: "st-cw", ticketTypeId: "tt-task", statusKey: "closed_won", name: "Completed", displayOrder: 6 },
      { id: "st-custom-ip", ticketTypeId: "tt-custom", statusKey: "in_progress", name: "In Progress", displayOrder: 1 },
    ];
    state.fields = [
      { id: "f-ip", ticketTypeId: "tt-task", statusId: "st-ip", fieldKey: "ip_note" },
      { id: "f-pne-bill", ticketTypeId: "tt-project", statusId: "st-p-rfb", fieldKey: "pne_billing_confirmed" },
      { id: "f-est-bill", ticketTypeId: "tt-est", statusId: "st-e-rfb", fieldKey: "billing_confirmed" },
      { id: "f-est-keep", ticketTypeId: "tt-est", statusId: "st-e-rfb", fieldKey: "actual_hours" },
    ];
    state.fieldValues = [
      { id: "fv-1", ticketId: "t-1", fieldId: "f-ip", value: "old" },
      { id: "fv-2", ticketId: "t-p", fieldId: "f-pne-bill", value: "Yes" },
      { id: "fv-3", ticketId: "t-e", fieldId: "f-est-bill", value: "Yes" },
      { id: "fv-4", ticketId: "t-e", fieldId: "f-est-keep", value: "3" },
    ];
    state.tickets = [
      { id: "t-planned", companyId: "co-1", ticketTypeId: "tt-task", currentStatusId: "st-ip", completedAt: null },
      { id: "t-active-visit", companyId: "co-1", ticketTypeId: "tt-task", currentStatusId: "st-ip", completedAt: null },
      { id: "t-done", companyId: "co-1", ticketTypeId: "tt-task", currentStatusId: "st-ip", completedAt: new Date("2026-12-01") },
      { id: "t-orphan", companyId: "co-1", ticketTypeId: "tt-task", currentStatusId: "st-ip", completedAt: null },
      { id: "t-custom", companyId: "co-1", ticketTypeId: "tt-custom", currentStatusId: "st-custom-ip", completedAt: null },
    ];
    state.visits = [
      { id: "v-1", companyId: "co-1", ticketId: "t-planned", status: "planned" },
      { id: "v-2", companyId: "co-1", ticketId: "t-active-visit", status: "in_progress" },
      { id: "v-3", companyId: "co-1", ticketId: "t-done", status: "completed" },
    ];
    state.history = [
      { id: "h-1", ticketId: "t-planned", fromStatusId: "st-sched", toStatusId: "st-ip", notes: "Started" },
      { id: "h-2", ticketId: "t-done", fromStatusId: "st-ip", toStatusId: "st-wc", notes: null },
      { id: "h-3", ticketId: "t-orphan", fromStatusId: "st-new", toStatusId: "st-ip", notes: "Moved" },
    ];
  });

  it("moves Task In Progress tickets to scheduled/work_completed/ready_to_schedule, prefixes history, removes billing_confirmed fields, and is idempotent", async () => {
    const first = await retireTaskInProgress();
    expect(first).toEqual({
      taskInProgressMoved: {
        scheduled: 2,
        workCompleted: 1,
        readyToSchedule: 1,
      },
      historyRowsUpdated: 3,
      inProgressFieldsDeleted: 1,
      inProgressStatusesDeleted: 1,
      billingConfirmedFieldsDeleted: 2,
      billingConfirmedValuesDeleted: 2,
    });

    expect(state.tickets.find(t => t.id === "t-planned")!.currentStatusId).toBe("st-sched");
    expect(state.tickets.find(t => t.id === "t-active-visit")!.currentStatusId).toBe("st-sched");
    expect(state.tickets.find(t => t.id === "t-done")!.currentStatusId).toBe("st-wc");
    expect(state.tickets.find(t => t.id === "t-orphan")!.currentStatusId).toBe("st-rts");
    expect(state.tickets.find(t => t.id === "t-custom")!.currentStatusId).toBe("st-custom-ip");

    expect(state.history.find(h => h.id === "h-1")).toMatchObject({
      toStatusId: "st-sched",
      notes: "[was In Progress] Started",
    });
    expect(state.history.find(h => h.id === "h-2")).toMatchObject({
      fromStatusId: "st-wc",
      notes: "[was In Progress] ",
    });
    expect(state.history.find(h => h.id === "h-3")).toMatchObject({
      toStatusId: "st-rts",
      notes: "[was In Progress] Moved",
    });

    expect(state.statuses.some(s => s.id === "st-ip")).toBe(false);
    expect(state.statuses.some(s => s.id === "st-custom-ip")).toBe(true);
    expect(state.fields.map(f => f.id)).toEqual(["f-est-keep"]);
    expect(state.fieldValues.map(v => v.id)).toEqual(["fv-4"]);

    const second = await retireTaskInProgress();
    expect(second).toEqual({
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
    });
  });

  it("skips cleanly when required columns are absent", async () => {
    state.columnsPresent = false;
    const res = await retireTaskInProgress();
    expect(res).toBeNull();
    expect(state.statuses.some(s => s.id === "st-ip")).toBe(true);
  });
});
