import { and, eq } from "drizzle-orm";
import { tickets, ticketTypes, ticketTypeStatuses, ticketStatusHistory, ticketNotifications, campaignItems, type Invoice } from "@workspace/db";
import { formatInvoiceNumber } from "@workspace/db/invoice-contracts";
import type { AppTransaction } from "../db";
import { acceptedJobEstimate, invoiceJobIds, jobInvoiceLinks } from "./invoiceJobSources";
import { projectLedger } from "./projectBilling";
import { lockVisitTickets } from "../lib/visitLocks";
import { assertSchedulingGate } from "../lib/schedulingTransition";
import { invoiceJobCompletionTarget } from "../lib/invoiceCompletion";
import { inArray } from "drizzle-orm";

/** Sole Invoice Center job lifecycle, ticket-number and campaign billing mirror
 * writer. Caller owns the scheduling company gate before locking the invoice. */
export async function invoiceSourceSync(tx: AppTransaction, invoice: Invoice, action: "issue" | "deliver" | "void" | "payment" | "supplement", actorId: string | null = null) {
  const companyId = invoice.companyId;
  const ids = await invoiceJobIds(tx, companyId, invoice.id);
  const jobs = await lockVisitTickets(tx, companyId, ids);
  for (const job of jobs) {
    const all = await jobInvoiceLinks(tx, companyId, job.id);
    // Read the new state in this transaction, not the pre-issue argument.
    const effective = new Set(all.filter(i => i.status === "issued").map(i => i.id));
    const live = all.filter(i => i.status === "issued" || i.status === "draft" && !effective.has(i.supersedesInvoiceId!));
    const issued = live.filter(i => i.status === "issued");
    const numberOwner = [...issued].sort((a, b) => b.invoiceSeq - a.invoiceSeq || a.id.localeCompare(b.id))[0];
    const [type] = await tx.select().from(ticketTypes).where(and(eq(ticketTypes.companyId, companyId), eq(ticketTypes.id, job.ticketTypeId)));
    const statuses = await tx.select().from(ticketTypeStatuses).where(eq(ticketTypeStatuses.ticketTypeId, job.ticketTypeId));
    const current = statuses.find(s => s.id === job.currentStatusId);
    const ready = statuses.find(s => s.statusKey === "ready_for_billing")
      ?? statuses.find(s => ["Ready for Billing", "Ready to invoice"].includes(s.name));
    const isProgressJob = invoice.billingStage != null || live.some(i => i.billingStage != null);
    let target: typeof statuses[number] | undefined;
    if (isProgressJob) {
      if (action === "void") {
        // Voiding a progress bill reopens the job only if it is currently complete.
        if (current?.isFinal === "true" || job.completedAt != null) target = ready;
      } else if (action === "supplement") {
        target = ready;
      } else if (action === "deliver" && live.length && live.every(i => i.status === "issued" && i.deliveryState === "sent")) {
        const accepted = await acceptedJobEstimate(tx, companyId, job.id);
        if (accepted) {
          const ledger = await projectLedger(tx, companyId, accepted.estimate.id);
          const fullyBilled = ledger.totals.leftToBillCents <= 0
            && ledger.lines.filter(l => !l.removed).every(l => l.leftCents <= 0);
          if (fullyBilled) target = invoiceJobCompletionTarget(statuses, job.currentStatusId);
        }
      }
    } else {
      target = action === "void" || action === "supplement" ? ready
        : action === "deliver" && live.length && live.every(i => i.status === "issued" && i.deliveryState === "sent")
          ? invoiceJobCompletionTarget(statuses, job.currentStatusId) : undefined;
    }
    const lifecycle = target && (action === "void" || action === "supplement" || isProgressJob || current?.statusKey === "ready_for_billing" || current?.statusKey === "invoicing"
      || current?.name === "Ready for Billing" || current?.name === "Ready to invoice");
    if (lifecycle) await assertSchedulingGate(tx, job, type, statuses, target.id);
    await tx.update(tickets).set({
      invoiceNumber: numberOwner ? formatInvoiceNumber(numberOwner.invoicePrefix, numberOwner.invoiceSeq) : null,
      ...(lifecycle ? { currentStatusId: target.id, completedAt: action === "void" || action === "supplement" ? null : new Date() } : {}),
    }).where(and(eq(tickets.companyId, companyId), eq(tickets.id, job.id)));
    if (lifecycle && target.id !== job.currentStatusId && (actorId || invoice.issuedById || job.createdById)) {
      await tx.insert(ticketStatusHistory).values({ ticketId: job.id, fromStatusId: job.currentStatusId, toStatusId: target.id,
        changedById: (actorId || invoice.issuedById || job.createdById)!, notes: action === "supplement" ? "Returned to Ready to invoice: supplemental draft created" : action === "void"
          ? "Returned to Ready to invoice: invoice voided" : "Auto-advanced: every live invoice issued and sent" });
      if (action === "deliver") await tx.update(ticketNotifications).set({ isRead: true }).where(and(
        eq(ticketNotifications.ticketId, job.id), eq(ticketNotifications.isRead, false),
        inArray(ticketNotifications.type, ["overdue", "due_today", "due_tomorrow"])));
    }
    const billingStatus = live.length && live.every(i => i.status === "issued" && i.paymentState === "paid") ? "paid"
      : live.length && live.every(i => i.status === "issued" && i.paymentState !== "voided_in_qbo") ? "invoiced" : "ticket_created";
    await tx.update(campaignItems).set({ billingStatus, updatedAt: new Date() })
      .where(and(eq(campaignItems.companyId, companyId), eq(campaignItems.ticketId, job.id)));
  }
}
