import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod/v4";
import {
  rateCardItems,
  tickets,
  ticketStatusHistory,
  ticketTypes,
  ticketTypeStatuses,
  ticketWorkLines,
  visits,
  TICKET_WORK_LINE_CATEGORIES,
  TICKET_WORK_LINE_PRICE_SOURCES,
  TICKET_WORK_LINE_TYPES,
  type TicketWorkLine,
} from "@workspace/db";
import { isCalendarDate } from "@workspace/db/invoice-contracts";
import { decimalHundredths } from "@workspace/db/estimate-math";
import type { UserWithContext } from "../auth";
import { db, inTransaction, type AppTransaction } from "../db";
import { companyDateString, companyNoon, companyToday } from "../lib/companyDay";
import { computeScheduleBy } from "../lib/scheduleBy";
import { assertSchedulingGate, schedulingSkipTarget } from "../lib/schedulingTransition";
import { applyTicketStatus } from "../lib/ticketStatusChange";
import { lockVisitCompany, lockVisitTickets } from "../lib/visitLocks";
import { findSeededStatus, isSeededStatus, isSeededTicketType } from "../shared/ticketCapabilities";
import { loadEstimateRateContext, previewFromRows, resolveFromRows } from "./estimateRates";
import { InvoiceError } from "./invoiceErrors";
import { isInvoiceCenterEnabled } from "./invoiceFeature";
import { createDraftFromJobInTx } from "./invoiceFeeders";
import { jobInvoiceLinks } from "./invoiceJobSources";
import { readInvoice } from "./invoiceReads";

export const DEFAULT_TICKET_LABOR_RATE_KEY = "rate_general_labor";

export class TicketWorkError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface TicketWorkResolvedRate {
  rateKey: string;
  label: string;
  unit: string | null;
  rateCents: number | null;
  priceText: string | null;
  source: "contract" | "rate_card" | "unset";
  termId?: string;
  line?: string;
}

export interface TicketWorkDto {
  ticketId: string;
  workDate: string | null;
  defaultWorkDate: string;
  laborHours: string | null;
  laborRateKey: string | null;
  resolvedLaborRate: TicketWorkResolvedRate;
  laborRates: TicketWorkResolvedRate[];
  lines: TicketWorkLine[];
  summary: string | null;
  internalNotes: string | null;
  photoKeys: string[];
  recommendations: string | null;
  materialsUsedLegacy: string | null;
  editable: boolean;
  editLockReason: string | null;
  invoiceId?: string | null;
}

/** Validates and normalizes labor hours: 0 to 999.75 in quarter-hour (0.25) steps. */
export function normalizeLaborHours(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed)) {
    throw new TicketWorkError(400, "INVALID_LABOR_HOURS", "Labor hours must be between 0 and 999.75 in quarter-hour increments.");
  }
  const hundredths = decimalHundredths(trimmed, 99975n);
  if (hundredths < 0n || hundredths > 99975n || hundredths % 25n !== 0n) {
    throw new TicketWorkError(400, "INVALID_LABOR_HOURS", "Labor hours must be between 0 and 999.75 in quarter-hour increments.");
  }
  return `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, "0")}`;
}

/** Validates and normalizes line quantity: strictly positive, up to 3 decimal places. */
export function normalizeWorkLineQuantity(raw: string): string {
  const trimmed = raw.trim();
  if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(trimmed)) {
    throw new TicketWorkError(400, "INVALID_QUANTITY", "Quantity must be a positive number with up to 3 decimal places.");
  }
  const [whole, frac = ""] = trimmed.split(".");
  const thousandths = BigInt(whole) * 1000n + BigInt(frac.padEnd(3, "0"));
  if (thousandths <= 0n || thousandths > 999_999_999_999n) {
    throw new TicketWorkError(400, "INVALID_QUANTITY", "Quantity must be greater than zero.");
  }
  return trimmed;
}

const workLineInputSchema = z.object({
  lineType: z.enum(TICKET_WORK_LINE_TYPES),
  catalogRef: z.string().trim().max(200).nullable().optional(),
  name: z.string().trim().min(1, "Item name is required").max(500),
  detail: z.string().max(2000).nullable().optional(),
  quantity: z.string().trim().min(1),
  unit: z.string().trim().min(1, "Unit is required").max(100),
  unitPriceCents: z.number().int().min(0).max(2147483647),
  category: z.enum(TICKET_WORK_LINE_CATEGORIES),
  priceSource: z.enum(TICKET_WORK_LINE_PRICE_SOURCES),
}).strict().superRefine((line, ctx) => {
  if (line.lineType === "custom" && line.priceSource !== "custom") {
    ctx.addIssue({ code: "custom", message: "Custom lines must use priceSource 'custom'." });
  }
  if (line.lineType !== "custom" && line.priceSource !== "catalog") {
    ctx.addIssue({ code: "custom", message: "Catalog lines must use priceSource 'catalog'." });
  }
});

export const putTicketWorkSchema = z.object({
  workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid work date").refine(isCalendarDate, "Invalid calendar date"),
  laborHours: z.string().nullable().optional(),
  laborRateKey: z.string().trim().max(200).nullable().optional(),
  lines: z.array(workLineInputSchema).max(100, "At most 100 work lines are allowed"),
  summary: z.string().max(10000).nullable().optional(),
  internalNotes: z.string().max(10000).nullable().optional(),
  photoKeys: z.array(z.string().trim().min(1).max(1000)).max(20).default([]),
  recommendations: z.string().max(10000).nullable().optional(),
  advance: z.enum(["accept_skip_and_record", "record"]).optional(),
  startInvoice: z.boolean().optional(),
}).strict();

export type PutTicketWorkInput = z.infer<typeof putTicketWorkSchema>;

async function resolveLaborContext(
  companyId: string,
  customerId: string | null,
  rateKey: string | null,
  connection: typeof db | AppTransaction = db,
) {
  const effectiveKey = rateKey?.trim() || DEFAULT_TICKET_LABOR_RATE_KEY;
  if (customerId) {
    const context = await loadEstimateRateContext(companyId, customerId, connection);
    const preview = previewFromRows(context.card, context.terms, context.rates);
    const cardMatch = context.card.find(r => r.rateKey === effectiveKey);
    const resolved = resolveFromRows(cardMatch, context.terms, context.rates, effectiveKey);
    return {
      resolvedLaborRate: {
        rateKey: resolved.rateKey,
        label: resolved.label,
        unit: resolved.unit,
        rateCents: resolved.rateCents,
        priceText: resolved.priceText,
        source: resolved.source,
        ...(resolved.termId ? { termId: resolved.termId } : {}),
        ...(cardMatch ? { line: cardMatch.line } : {}),
      } satisfies TicketWorkResolvedRate,
      laborRates: preview.items.map(item => ({
        rateKey: item.rateKey,
        label: item.label,
        unit: item.unit,
        rateCents: item.rateCents,
        priceText: item.priceText,
        source: item.source,
        ...(item.termId ? { termId: item.termId } : {}),
        line: item.line,
      })) satisfies TicketWorkResolvedRate[],
    };
  }

  const card = await connection
    .select()
    .from(rateCardItems)
    .where(and(eq(rateCardItems.companyId, companyId), eq(rateCardItems.active, true)))
    .orderBy(rateCardItems.sortOrder, rateCardItems.rateKey);
  const preview = previewFromRows(card, [], []);
  const cardMatch = card.find(r => r.rateKey === effectiveKey);
  const resolved = resolveFromRows(cardMatch, [], [], effectiveKey);
  return {
    resolvedLaborRate: {
      rateKey: resolved.rateKey,
      label: resolved.label,
      unit: resolved.unit,
      rateCents: resolved.rateCents,
      priceText: resolved.priceText,
      source: resolved.source,
      ...(cardMatch ? { line: cardMatch.line } : {}),
    } satisfies TicketWorkResolvedRate,
    laborRates: preview.items.map(item => ({
      rateKey: item.rateKey,
      label: item.label,
      unit: item.unit,
      rateCents: item.rateCents,
      priceText: item.priceText,
      source: item.source,
      line: item.line,
    })) satisfies TicketWorkResolvedRate[],
  };
}

export async function getTicketWork(
  companyId: string,
  ticketId: string,
  connection: typeof db | AppTransaction = db,
): Promise<TicketWorkDto> {
  const [ticket] = await connection
    .select()
    .from(tickets)
    .where(and(eq(tickets.companyId, companyId), eq(tickets.id, ticketId)));
  if (!ticket) {
    throw new TicketWorkError(404, "NOT_FOUND", "Ticket not found");
  }

  const [lines, linkedInvoices, lastDoneVisitRows, labor] = await Promise.all([
    connection
      .select()
      .from(ticketWorkLines)
      .where(and(eq(ticketWorkLines.companyId, companyId), eq(ticketWorkLines.ticketId, ticket.id)))
      .orderBy(asc(ticketWorkLines.sortOrder), asc(ticketWorkLines.id)),
    jobInvoiceLinks(connection, companyId, ticket.id),
    connection
      .select({ visitDate: visits.visitDate })
      .from(visits)
      .where(and(eq(visits.companyId, companyId), eq(visits.ticketId, ticket.id), eq(visits.status, "done")))
      .orderBy(desc(visits.visitDate), desc(visits.updatedAt))
      .limit(1),
    resolveLaborContext(companyId, ticket.customerId, ticket.workLaborRateKey, connection),
  ]);

  const issuedLocked = linkedInvoices.some(inv => inv.status === "issued");
  const workDate = ticket.workCompletedDate ? companyDateString(ticket.workCompletedDate) : null;
  const lastDoneVisitDate = lastDoneVisitRows[0]?.visitDate ?? null;
  const defaultWorkDate = workDate ?? lastDoneVisitDate ?? companyToday();

  return {
    ticketId: ticket.id,
    workDate,
    defaultWorkDate,
    laborHours: ticket.workLaborHours ?? null,
    laborRateKey: ticket.workLaborRateKey ?? null,
    resolvedLaborRate: labor.resolvedLaborRate,
    laborRates: labor.laborRates,
    lines,
    summary: ticket.workSummaryForCustomer ?? null,
    internalNotes: ticket.internalCompletionNotes ?? null,
    photoKeys: ticket.completionPhotoStorageKeys ?? [],
    recommendations: ticket.recommendations ?? null,
    materialsUsedLegacy: ticket.materialsUsed ?? null,
    editable: !issuedLocked,
    editLockReason: issuedLocked ? "WORK_LOCKED" : null,
  };
}

export async function putTicketWork(
  companyId: string,
  user: Pick<UserWithContext, "id">,
  ticketId: string,
  rawBody: unknown,
): Promise<TicketWorkDto> {
  const parsed = putTicketWorkSchema.parse(rawBody);
  const normalizedHours = normalizeLaborHours(parsed.laborHours);
  const normalizedLines = parsed.lines.map((line, index) => ({
    companyId,
    ticketId,
    lineType: line.lineType,
    catalogRef: line.catalogRef?.trim() || null,
    name: line.name,
    detail: line.detail?.trim() || null,
    quantity: normalizeWorkLineQuantity(line.quantity),
    unit: line.unit,
    unitPriceCents: line.unitPriceCents,
    category: line.category,
    priceSource: line.priceSource,
    sortOrder: index,
    createdById: user.id,
  }));

  if (parsed.startInvoice && !await isInvoiceCenterEnabled(companyId)) {
    throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  }

  let createdInvoiceId: string | null = null;
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    const [ticket] = await lockVisitTickets(tx, companyId, [ticketId]);
    if (!ticket) {
      throw new TicketWorkError(404, "NOT_FOUND", "Ticket not found");
    }

    const linkedInvoices = await jobInvoiceLinks(tx, companyId, ticket.id);
    if (linkedInvoices.some(inv => inv.status === "issued")) {
      throw new TicketWorkError(409, "WORK_LOCKED", "Work cannot be edited after an invoice has been issued.");
    }

    const existingPhotoKeys = new Set((ticket.completionPhotoStorageKeys as string[] | null) ?? []);
    const expectedPhotoPrefix = `ticket-photos/${companyId}/${ticket.id}/`;
    for (const key of parsed.photoKeys) {
      if (existingPhotoKeys.has(key)) continue;
      const suffix = key.startsWith(expectedPhotoPrefix) ? key.slice(expectedPhotoPrefix.length) : "";
      const isValidScopedKey =
        suffix.length > 0 &&
        !suffix.includes("/") &&
        !suffix.includes("\\") &&
        !suffix.includes("..") &&
        !/[\x00-\x1f\x7f]/.test(key);
      if (!isValidScopedKey) {
        throw new TicketWorkError(400, "INVALID_PHOTO_KEY", "Photo key does not belong to this ticket");
      }
    }

    const now = new Date();
    const workUpdates: Record<string, unknown> = {
      workCompletedDate: companyNoon(parsed.workDate),
      workLaborHours: normalizedHours,
      workLaborRateKey: parsed.laborRateKey?.trim() || null,
      workSummaryForCustomer: parsed.summary?.trim() || null,
      internalCompletionNotes: parsed.internalNotes?.trim() || null,
      completionPhotoStorageKeys: parsed.photoKeys,
      ...(parsed.recommendations !== undefined ? { recommendations: parsed.recommendations?.trim() || null } : {}),
      updatedAt: now,
    };

    // Replace all work lines atomically inside the same transaction.
    await tx
      .delete(ticketWorkLines)
      .where(and(eq(ticketWorkLines.companyId, companyId), eq(ticketWorkLines.ticketId, ticket.id)));
    if (normalizedLines.length > 0) {
      await tx.insert(ticketWorkLines).values(normalizedLines);
    }

    let currentStatusIdAfterWork = ticket.currentStatusId;
    if (parsed.advance === "accept_skip_and_record") {
      const [type] = await tx
        .select()
        .from(ticketTypes)
        .where(and(eq(ticketTypes.id, ticket.ticketTypeId), eq(ticketTypes.companyId, companyId)));
      const statuses = await tx
        .select()
        .from(ticketTypeStatuses)
        .where(eq(ticketTypeStatuses.ticketTypeId, ticket.ticketTypeId));
      const current = statuses.find(s => s.id === ticket.currentStatusId);
      const workCompleted = findSeededStatus(statuses, "work_completed") ?? schedulingSkipTarget(statuses);
      if (!workCompleted) {
        throw new TicketWorkError(409, "NOT_SKIPPABLE", "This workflow does not support skipping scheduling.");
      }

      if (isSeededStatus(current, "new")) {
        if (!isSeededTicketType(type, "task") && !isSeededTicketType(type, "project")) {
          throw new TicketWorkError(409, "NOT_ACCEPTABLE", "Only new Tasks and Projects can be accepted and recorded directly.");
        }
        const ready = findSeededStatus(statuses, "ready_to_schedule");
        if (!ready || ready.displayOrder <= current!.displayOrder) {
          throw new TicketWorkError(409, "NOT_ACCEPTABLE", "Needs scheduling status is missing from this workflow.");
        }
        // Validate scheduling skip gate against the post-accept status (ready_to_schedule).
        await assertSchedulingGate(
          tx,
          { ...ticket, currentStatusId: ready.id },
          type,
          statuses,
          workCompleted.id,
          true,
        );
        await tx
          .update(tickets)
          .set({
            ...workUpdates,
            currentStatusId: workCompleted.id,
            acceptedAt: now,
            acceptedById: user.id,
            scheduleBy: null,
            crewId: null,
            routeOrder: null,
            ...(isSeededTicketType(type, "project") && ticket.workType !== "estimate_request"
              ? { billingBehavior: "invoice_required" as const }
              : {}),
          })
          .where(and(eq(tickets.id, ticket.id), eq(tickets.companyId, companyId)));

        await tx.insert(ticketStatusHistory).values([
          {
            ticketId: ticket.id,
            fromStatusId: current!.id,
            toStatusId: ready.id,
            changedById: user.id,
            notes: "Accepted",
            createdAt: now,
          },
          {
            ticketId: ticket.id,
            fromStatusId: ready.id,
            toStatusId: workCompleted.id,
            changedById: user.id,
            notes: "Scheduling skipped: Already done",
            createdAt: new Date(now.getTime() + 1),
          },
          {
            ticketId: ticket.id,
            fromStatusId: workCompleted.id,
            toStatusId: workCompleted.id,
            changedById: user.id,
            notes: "Work recorded",
            createdAt: new Date(now.getTime() + 2),
          },
        ]);
        currentStatusIdAfterWork = workCompleted.id;
      } else if (isSeededStatus(current, "ready_to_schedule")) {
        await assertSchedulingGate(tx, ticket, type, statuses, workCompleted.id, true);
        await tx
          .update(tickets)
          .set({
            ...workUpdates,
            currentStatusId: workCompleted.id,
            scheduleBy: null,
            crewId: null,
            routeOrder: null,
          })
          .where(and(eq(tickets.id, ticket.id), eq(tickets.companyId, companyId)));

        await tx.insert(ticketStatusHistory).values([
          {
            ticketId: ticket.id,
            fromStatusId: current!.id,
            toStatusId: workCompleted.id,
            changedById: user.id,
            notes: "Scheduling skipped: Already done",
            createdAt: now,
          },
          {
            ticketId: ticket.id,
            fromStatusId: workCompleted.id,
            toStatusId: workCompleted.id,
            changedById: user.id,
            notes: "Work recorded",
            createdAt: new Date(now.getTime() + 1),
          },
        ]);
        currentStatusIdAfterWork = workCompleted.id;
      } else {
        throw new TicketWorkError(409, "INVALID_TRANSITION", "Ticket must be at New or Needs scheduling to skip scheduling and record work.");
      }
    } else if (parsed.advance === "record") {
      await inTransaction(tx, async () => {
        const result = await applyTicketStatus(db as unknown as AppTransaction, {
          ticket,
          userId: user.id,
          toStatusKey: "work_completed",
          note: "Work recorded",
          updates: workUpdates,
        });
        currentStatusIdAfterWork = result.currentStatusId;
      });
    } else {
      await tx
        .update(tickets)
        .set(workUpdates)
        .where(and(eq(tickets.id, ticket.id), eq(tickets.companyId, companyId)));
    }

    if (parsed.startInvoice) {
      const statuses = await tx
        .select()
        .from(ticketTypeStatuses)
        .where(eq(ticketTypeStatuses.ticketTypeId, ticket.ticketTypeId));
      const readyToInvoice = findSeededStatus(statuses, "ready_for_billing")
        ?? statuses.find(s => ["Ready for Billing", "Ready to invoice"].includes(s.name));
      if (!readyToInvoice) {
        throw new TicketWorkError(409, "INVALID_TRANSITION", "Ready to invoice status is missing from this workflow.");
      }
      if (currentStatusIdAfterWork !== readyToInvoice.id) {
        await tx
          .update(tickets)
          .set({ currentStatusId: readyToInvoice.id, updatedAt: new Date(now.getTime() + 3) })
          .where(and(eq(tickets.id, ticket.id), eq(tickets.companyId, companyId)));
        await tx.insert(ticketStatusHistory).values({
          ticketId: ticket.id,
          fromStatusId: currentStatusIdAfterWork,
          toStatusId: readyToInvoice.id,
          changedById: user.id,
          notes: "Started invoice",
          createdAt: new Date(now.getTime() + 3),
        });
      }
      createdInvoiceId = await createDraftFromJobInTx(tx, companyId, ticket.id, user.id, { locksHeld: true });
    }
  });

  const work = await getTicketWork(companyId, ticketId);
  return createdInvoiceId ? { ...work, invoiceId: createdInvoiceId } : work;
}

/** Moves a job at Work Completed (or already Ready to invoice) to Ready to invoice and creates or returns its live PR draft in one transaction. */
export async function startTicketInvoice(
  companyId: string,
  user: Pick<UserWithContext, "id">,
  ticketId: string,
) {
  if (!await isInvoiceCenterEnabled(companyId)) {
    throw new InvoiceError(404, "INVOICE_CENTER_DISABLED");
  }
  const invoiceId = await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    const [ticket] = await lockVisitTickets(tx, companyId, [ticketId]);
    if (!ticket) {
      throw new TicketWorkError(404, "NOT_FOUND", "Ticket not found");
    }
    const [type] = await tx
      .select()
      .from(ticketTypes)
      .where(and(eq(ticketTypes.id, ticket.ticketTypeId), eq(ticketTypes.companyId, companyId)));
    const statuses = await tx
      .select()
      .from(ticketTypeStatuses)
      .where(eq(ticketTypeStatuses.ticketTypeId, ticket.ticketTypeId));
    const current = statuses.find(s => s.id === ticket.currentStatusId);
    const readyToInvoice = findSeededStatus(statuses, "ready_for_billing")
      ?? statuses.find(s => ["Ready for Billing", "Ready to invoice"].includes(s.name));
    if (!readyToInvoice) {
      throw new TicketWorkError(409, "INVALID_TRANSITION", "Ready to invoice status is missing from this workflow.");
    }
    const alreadyReady = current?.id === readyToInvoice.id
      || current?.statusKey === "invoicing"
      || (current?.statusKey == null && current?.name === "Invoicing");
    if (!alreadyReady) {
      const isWorkCompleted = isSeededStatus(current, "work_completed")
        || (current?.statusKey == null && current?.name === "Work Completed");
      if (!isWorkCompleted) {
        throw new TicketWorkError(409, "INVALID_TRANSITION", "Ticket must be at Work Completed or Ready to invoice to start an invoice.");
      }
      await assertSchedulingGate(tx, ticket, type, statuses, readyToInvoice.id);
      const now = new Date();
      await tx
        .update(tickets)
        .set({ currentStatusId: readyToInvoice.id, updatedAt: now })
        .where(and(eq(tickets.id, ticket.id), eq(tickets.companyId, companyId)));
      await tx.insert(ticketStatusHistory).values({
        ticketId: ticket.id,
        fromStatusId: ticket.currentStatusId,
        toStatusId: readyToInvoice.id,
        changedById: user.id,
        notes: "Started invoice",
        createdAt: now,
      });
    }
    return createDraftFromJobInTx(tx, companyId, ticket.id, user.id, { locksHeld: true });
  });
  return readInvoice(companyId, invoiceId);
}
