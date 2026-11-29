import type { Ticket } from "@workspace/db";
import type { IStorage } from "../storage";
import type { AppTransaction } from "../db";
import { assertSchedulingGate } from "./schedulingTransition";

type CompletionStorage = Pick<IStorage,
  "getTicketLinks" | "getTicketById" | "getTicketTypeById" | "getTicketTypeStatuses"
  | "getTicketFieldValues" | "getTicketTypeFields" | "createTicketComment"
  | "getTicketsByIds" | "getTicketTypeStatusesByTypeIds" | "updateTicket"
  | "createTicketStatusHistory" | "dismissDueDateNotificationsForTicket">;

export interface InvoiceCompletionOutcome {
  parentTicketId: string;
  parentTitle: string;
  parentTypeKey: string | null;
  parentAdvanced: boolean;
  siblingHeld: boolean;
}
/** Shared legacy/Invoice Center status destination, including custom ladders. */
export function invoiceJobCompletionTarget<T extends { id: string; displayOrder: number; isFinal: string }>(statuses: readonly T[], currentStatusId: string) {
  const sorted = [...statuses].sort((a, b) => a.displayOrder - b.displayOrder);
  const index = sorted.findIndex(s => s.id === currentStatusId);
  return sorted.find((s, i) => i > index && s.isFinal === "true");
}

/** Called only when an Invoice is moving into a final status. */
export async function propagateInvoiceCompletion(
  existingTicket: Ticket, companyId: string, actorId: string, storage: CompletionStorage, tx: AppTransaction,
): Promise<InvoiceCompletionOutcome | undefined> {
  const links = await storage.getTicketLinks(existingTicket.id);
  const parentLink = links.find(link => link.linkType === "invoice_for" && link.targetTicketId === existingTicket.id);
  if (!parentLink) return;
  const parentTicket = await storage.getTicketById(parentLink.sourceTicketId, companyId);
  if (!parentTicket) return;
  const parentTicketType = await storage.getTicketTypeById(parentTicket.ticketTypeId, companyId);
  const outcome: InvoiceCompletionOutcome = {
    parentTicketId: parentTicket.id, parentTitle: parentTicket.title,
    parentTypeKey: parentTicketType?.typeKey ?? null, parentAdvanced: false, siblingHeld: false,
  };
  const parentStatuses = await storage.getTicketTypeStatuses(parentTicket.ticketTypeId);
  const invoiceFieldValues = await storage.getTicketFieldValues(existingTicket.id);
  const invoiceFields = await storage.getTicketTypeFields(existingTicket.ticketTypeId);
  const invoiceDataParts: string[] = [];
  for (const fv of invoiceFieldValues) {
    const field = invoiceFields.find(field => field.id === fv.fieldId);
    if (field && fv.value) invoiceDataParts.push(`${field.fieldLabel}: ${fv.value}`);
  }
  const parentLinks = await storage.getTicketLinks(parentTicket.id);
  const siblingIds = [...new Set(parentLinks.filter(link =>
    link.linkType === "invoice_for" && link.sourceTicketId === parentTicket.id,
  ).map(link => link.targetTicketId))];
  // Bulk-load company-scoped counterparts; cross-company links are skipped.
  const siblings = await storage.getTicketsByIds(siblingIds, companyId);
  const siblingStatuses = await storage.getTicketTypeStatusesByTypeIds(
    [...new Set(siblings.map(ticket => ticket.ticketTypeId))],
  );
  const finalStatusIds = new Set(siblingStatuses.filter(status => status.isFinal === "true").map(status => status.id));
  // The PATCH persists the invoice after this block, so count this one as final.
  const siblingHeld = siblings.some(ticket => ticket.id !== existingTicket.id && !finalStatusIds.has(ticket.currentStatusId));
  const sortedParentStatuses = [...parentStatuses].sort((a, b) => a.displayOrder - b.displayOrder);
  const currentStatusIndex = sortedParentStatuses.findIndex(status => status.id === parentTicket.currentStatusId);
  const nextFinalStatus = siblingHeld ? undefined : invoiceJobCompletionTarget(parentStatuses, parentTicket.currentStatusId);
  if (nextFinalStatus) await assertSchedulingGate(tx, parentTicket, parentTicketType, parentStatuses, nextFinalStatus.id);
  // Keep the existing comment behavior even when the parent must wait.
  if (invoiceDataParts.length > 0) {
    await storage.createTicketComment({
      ticketId: parentTicket.id, authorId: actorId,
      body: `[Invoice Completed] ${invoiceDataParts.join(" | ")}`,
    });
  }
  if (siblingHeld) {
    console.log(`Waiting to advance parent ticket ${parentTicket.id}: another linked Invoice is still open`);
    return { ...outcome, siblingHeld: true };
  }
  if (nextFinalStatus) {
    const advanced = await storage.updateTicket(parentTicket.id, companyId, {
      currentStatusId: nextFinalStatus.id, completedAt: new Date(),
    });
    outcome.parentAdvanced = advanced?.currentStatusId === nextFinalStatus.id && !!advanced.completedAt;
    await storage.createTicketStatusHistory({
      ticketId: parentTicket.id, toStatusId: nextFinalStatus.id, changedById: actorId,
      notes: "Auto-advanced: linked Invoice ticket completed",
    });
    await storage.dismissDueDateNotificationsForTicket(parentTicket.id).catch(err => {
      console.error("Failed to dismiss due-date notifications for parent ticket:", err);
    });
    console.log(`Auto-advanced parent ticket ${parentTicket.id} (${parentTicketType?.name}) to "${nextFinalStatus.name}" after Invoice completion`);
  }
  return outcome;
}
