import type { Express } from "express";
import { and, eq, inArray, sql } from "drizzle-orm";
import { companyUsers, tickets, ticketStatusHistory, ticketFieldValues, ticketTypeFields, users, type EstimateBoardSummaryDto, type EstimateNextAction, type EstimateActionTicket } from "@workspace/db";
import { RFP_BOARD_ANSWER_KEYS, type RfpActionTicket, type RfpNextAction } from "@workspace/db/estimate-contracts";
import { db } from "../db";
import { storage } from "../storage";
import type { UserWithContext } from "../auth";
import { findSeededTicketType } from "../shared/ticketCapabilities";
import { companyDateString } from "../lib/companyDay";
import { loadTicketEstimateSummaries } from "../services/ticketEstimates";
import { estimateAccess } from "../lib/estimateAccess";
import { estimateNextAction } from "../services/estimateNextAction";
import { rfpNextAction } from "../services/rfpNextAction";

/** Estimate-only workflow. Display names never determine membership. */
export const ESTIMATE_STAGES = [
  { key: "new", statusKeys: ["new"] },
  { key: "estimating", statusKeys: ["estimating"] },
  { key: "proposal", statusKeys: ["proposal_draft"] },
  { key: "sent", statusKeys: ["proposal_sent"] },
  { key: "decision", statusKeys: ["decision_received"] },
  { key: "won", statusKeys: ["ready_to_schedule", "scheduled", "work_completed", "ready_for_billing"] },
] as const;

interface BoardTicket {
  contracts?: Awaited<ReturnType<typeof import("../lib/rfpContracts").loadLinkedContracts>>;
  id: string; title: string; typeKey: string; statusKey: string; statusName: string;
  customer: { id: string; name: string } | null;
  assignee: { id: string; name: string } | null;
  owner?: { sectionKey: "scheduling" | "invoicing"; label: string; href: string } | null;
  priority: string; estimateNumber?: string | null; daysInStage: number;
  createdAt?: string | null; updatedAt?: string | null;
  estimate?: EstimateBoardSummaryDto | null;
  answers?: Record<string, string | null>;
  followUpDate?: string | null; followUpNote?: string | null; nextAction?: EstimateNextAction | RfpNextAction;
}

/** Subtract Colorado calendar day numbers, not elapsed hours or host midnights. */
export function estimateDaysInStage(enteredAt: Date, now: Date): number {
  const dayNumber = (instant: Date) => {
    const [year, month, day] = companyDateString(instant).split("-").map(Number);
    return Date.UTC(year, month - 1, day) / 86_400_000;
  };
  return Math.max(0, dayNumber(now) - dayNumber(enteredAt));
}

export async function loadEstimatesBoard(companyId: string, now = new Date()) {
  return await loadOpportunityBoard(companyId, "estimate_request", ESTIMATE_STAGES, now) as {
    stages: { key: typeof ESTIMATE_STAGES[number]["key"]; tickets: EstimateActionTicket[] }[];
  };
}

/** One type per invocation, SQL-scoped and uncapped, with constant bulk queries. */
export async function loadOpportunityBoard<T extends Parameters<typeof findSeededTicketType>[1], S extends string>(
  companyId: string, typeKey: T,
  definitions: readonly { key: S; statusKeys: readonly string[] }[], now = new Date(),
  enrich?: (ids: string[]) => Promise<Awaited<ReturnType<typeof import("../lib/rfpContracts").loadLinkedContracts>>>,
) {
  const stages: { key: S; tickets: BoardTicket[] }[] =
    definitions.map(stage => ({ key: stage.key, tickets: [] }));
  const types = await storage.getTicketTypes(companyId);
  const statusMap = new Map<string, { typeId: string; typeKey: T; stageKey: S; statusKey: string; statusName: string }>();
  const type = findSeededTicketType(types, typeKey);
  if (!type) return { stages };
  for (const status of await storage.getTicketTypeStatuses(type.id)) {
    if (status.isFinal === "true") continue;
    const stage = definitions.find(stage => stage.statusKeys.includes(status.statusKey ?? ""));
    if (stage) statusMap.set(status.id, {
      typeId: type.id, typeKey, stageKey: stage.key, statusKey: status.statusKey!, statusName: status.name,
    });
  }
  if (!statusMap.size) return { stages };
  // Deliberately uncapped: this is the complete open-bid population, not a queue preview.
  const rows = await db.select({
    id: tickets.id, title: tickets.title, ticketTypeId: tickets.ticketTypeId,
    currentStatusId: tickets.currentStatusId, customerId: tickets.customerId,
    assignedToId: tickets.assignedToId, priority: tickets.priority,
    estimateNumber: tickets.estimateNumber, createdAt: tickets.createdAt,
    updatedAt: tickets.updatedAt,
    followUpDate: tickets.followUpDate, followUpNote: tickets.followUpNote,
  }).from(tickets).where(and(
    eq(tickets.companyId, companyId), inArray(tickets.ticketTypeId, [type.id]),
    inArray(tickets.currentStatusId, [...statusMap.keys()]),
  ));
  if (!rows.length) return { stages };
  const customerIds = [...new Set(rows.flatMap(row => row.customerId ? [row.customerId] : []))];
  const assigneeIds = [...new Set(rows.flatMap(row => row.assignedToId ? [row.assignedToId] : []))];
  const [customersById, assignees, history] = await Promise.all([
    storage.getCustomersByIds(customerIds, companyId),
    assigneeIds.length ? db.selectDistinct({ id: users.id, name: users.name }).from(users)
      .innerJoin(companyUsers, eq(companyUsers.userId, users.id))
      .where(and(eq(companyUsers.companyId, companyId), inArray(users.id, assigneeIds))) : [],
    // Join the *current* status before MAX: re-entry resets the age; unrelated history cannot.
    db.select({
      ticketId: ticketStatusHistory.ticketId,
      enteredAt: sql<Date>`max(${ticketStatusHistory.createdAt})`.mapWith(ticketStatusHistory.createdAt),
    }).from(ticketStatusHistory)
      .innerJoin(tickets, and(eq(tickets.id, ticketStatusHistory.ticketId), eq(tickets.currentStatusId, ticketStatusHistory.toStatusId)))
      .where(and(eq(tickets.companyId, companyId), inArray(ticketStatusHistory.ticketId, rows.map(row => row.id))))
      .groupBy(ticketStatusHistory.ticketId),
  ]);
  const assigneesById = new Map(assignees.map(row => [row.id, row]));
  const enteredById = new Map(history.map(row => [row.ticketId, row.enteredAt]));
  const linked = enrich ? await enrich(rows.map(row => row.id)) : undefined;
  const estimates = typeKey === "estimate_request" ? await loadTicketEstimateSummaries(companyId, rows.map(row => row.id)) : null;
  // Keyed answers belong to this RFP type and these company-scoped tickets only.
  const answerRows = typeKey === "rfp_request" ? await db.select({
    ticketId: ticketFieldValues.ticketId, fieldKey: ticketTypeFields.fieldKey, value: ticketFieldValues.value,
  }).from(ticketFieldValues)
    .innerJoin(ticketTypeFields, and(eq(ticketTypeFields.id, ticketFieldValues.fieldId), eq(ticketTypeFields.ticketTypeId, type.id)))
    .innerJoin(tickets, and(eq(tickets.id, ticketFieldValues.ticketId), eq(tickets.companyId, companyId), eq(tickets.ticketTypeId, type.id)))
    .where(and(inArray(ticketFieldValues.ticketId, rows.map(row => row.id)), inArray(ticketTypeFields.fieldKey, [...RFP_BOARD_ANSWER_KEYS]))) : [];
  const answersByTicket = new Map<string, Record<string, string | null>>();
  for (const answer of answerRows) {
    const values = answersByTicket.get(answer.ticketId) ?? {};
    values[answer.fieldKey] = answer.value;
    answersByTicket.set(answer.ticketId, values);
  }
  for (const row of rows) {
    const status = statusMap.get(row.currentStatusId);
    if (!status || status.typeId !== row.ticketTypeId) continue;
    const customer = row.customerId ? customersById.get(row.customerId) : null;
    const ticket: BoardTicket = {
      id: row.id, title: row.title, typeKey: status.typeKey, statusKey: status.statusKey,
      statusName: status.statusName, customer: customer ? { id: customer.id, name: customer.name } : null,
      assignee: row.assignedToId ? assigneesById.get(row.assignedToId) ?? null : null,
      priority: row.priority,
      ...(typeKey === "estimate_request" ? { estimateNumber: row.estimateNumber,
      createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
      updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
      owner: status.stageKey === "won"
        ? (status.statusKey === "ready_to_schedule" || status.statusKey === "scheduled"
          ? { sectionKey: "scheduling", label: "in Scheduling", href: "/dashboard/scheduling" }
          : { sectionKey: "invoicing", label: "in Invoicing", href: "/dashboard/invoicing" })
        : null } : {}),
      daysInStage: estimateDaysInStage(enteredById.get(row.id) ?? row.createdAt, now),
      ...(estimates ? { estimate: estimates.get(row.id) ?? null } : {}),
      followUpDate: row.followUpDate ?? null, followUpNote: row.followUpNote ?? null,
      ...(typeKey === "rfp_request" ? { answers: answersByTicket.get(row.id) ?? {}, contracts: (linked ?? []).filter(c => c.bidTicketId === row.id) } : {}),
    };
    if (typeKey === "estimate_request") ticket.nextAction = estimateNextAction({
      ...ticket, stage: status.stageKey, estimate: ticket.estimate ?? null,
      followUpDate: ticket.followUpDate ?? null, followUpNote: ticket.followUpNote ?? null, owner: ticket.owner ?? null,
    }, companyDateString(now));
    if (typeKey === "rfp_request") ticket.nextAction = rfpNextAction(ticket as RfpActionTicket, companyDateString(now));
    stages.find(stage => stage.key === status.stageKey)!.tickets.push(ticket);
  }
  for (const stage of stages) stage.tickets.sort((a, b) => b.daysInStage - a.daysInStage || a.id.localeCompare(b.id));
  return { stages };
}

export function registerEstimatesBoardRoutes(app: Express): void {
  app.get("/api/estimates/board", estimateAccess, async (req, res) => {
    if (!req.isAuthenticated?.()) {
      res.status(401).json({ message: "Not authenticated" });
      return;
    }
    const user = req.user as UserWithContext;
    if (!["admin", "office"].includes(user.accessRole) || !user.activeCompanyId) {
      res.status(403).json({ message: "Access denied" });
      return;
    }
    try {
      res.json(await loadEstimatesBoard(user.activeCompanyId));
    } catch (error) {
      req.log?.error({ err: error }, "Failed to load estimates board");
      res.status(500).json({ message: "Failed to load estimates board" });
    }
  });
}
