import { z } from "zod/v4";
import { and, eq, desc } from "drizzle-orm";
import { termBillingMonths, termStatusHistory } from "@workspace/db";
import { ContractCenterError, nonRenewalSchema, recoverPayments } from "./contractCenterService";
import { companyToday } from "./companyDay";
import { agreementSeasons, lockTerm, replaceRows, termWhere, writeTerm, type Transaction } from "./contractCenterPersistence";

export const endSeasonEarlySchema = nonRenewalSchema.omit({ decidedOn: true }).extend({
  lastServiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
    const d = new Date(`${value}T12:00:00Z`);
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
  }, "Invalid last service date"),
}).strict();
const eventPrefix = "CI1 end early: ";
export async function endSeasonEarly(tx: Transaction, companyId: string, userId: string, termId: string,
  body: z.infer<typeof endSeasonEarlySchema>) {
  const { term } = await lockTerm(tx, companyId, termId);
  if (term.endedEarlyOn) {
    if (term.endedEarlyOn === body.lastServiceDate && term.endedEarlyReason === body.reason) return term;
    throw new ContractCenterError(409, "Undo End season early before ending this season again.");
  }
  if (!["signed", "active", "renewed"].includes(term.status) || term.startDate > companyToday())
    throw new ContractCenterError(409, "Only an already-started signed, active or renewed season can end early.");
  if (body.lastServiceDate < term.startDate || body.lastServiceDate >= term.endDate)
    throw new ContractCenterError(400, "Last service date must be on or after the start and before the current end date.");
  // Do not strand pending renewal/RFP work or let it block customer inactivation.
  // Resolving it uses the existing status operation and its RFP -> company lock order.
  // This action only reads under the company gate; it never acquires an RFP lock later.
  const seasons = await agreementSeasons(tx, companyId, term.agreementId);
  const pending = seasons.find(t => t.id !== term.id && ["draft", "sent"].includes(t.status) &&
    (t.renewedFromTermId === term.id || t.startDate > term.startDate));
  if (pending) throw new ContractCenterError(409,
    `Resolve or cancel pending renewal ${pending.seasonLabel} (${pending.startDate} – ${pending.endDate}) before ending this season early.`);
  const stored = await tx.select().from(termBillingMonths).where(termWhere(termBillingMonths, companyId, term.id));
  const snapshot = { originalEndDate: term.endDate, nonRenewalOn: term.nonRenewalOn, nonRenewalReason: term.nonRenewalReason,
    nonRenewalCompetitor: term.nonRenewalCompetitor, nonRenewalNote: term.nonRenewalNote,
    nonRenewalBy: term.nonRenewalBy, deactivateCustomerOnEnd: term.deactivateCustomerOnEnd };
  const row = await writeTerm(tx, companyId, userId, term, {
    endDate: body.lastServiceDate, endedEarlyOn: body.lastServiceDate, endedEarlyReason: body.reason,
    nonRenewalOn: companyToday(), nonRenewalReason: body.reason, nonRenewalCompetitor: body.competitor || null,
    nonRenewalNote: body.note || null, nonRenewalBy: userId, deactivateCustomerOnEnd: body.deactivateCustomer,
    ...(term.paymentSchedule !== "explicit" && term.paymentPattern == null ? { paymentPattern: recoverPayments(stored) } : {}),
  }, eventPrefix + JSON.stringify(snapshot), "outcome");
  // The existing source-claim guard makes refusal and date/history changes atomic.
  await replaceRows(tx, companyId, term.id, termBillingMonths,
    stored.filter(r => r.month.slice(0, 7) <= body.lastServiceDate.slice(0, 7)));
  return row;
}
export async function undoEndSeasonEarly(tx: Transaction, companyId: string, userId: string, termId: string) {
  const { term } = await lockTerm(tx, companyId, termId);
  if (!term.endedEarlyOn) return { customerStillInactive: false };
  const terms = await agreementSeasons(tx, companyId, term.agreementId);
  if (terms.some(t => t.id !== term.id && (t.renewedFromTermId === term.id || t.startDate > term.startDate)))
    throw new ContractCenterError(409, "A next season exists; End season early cannot be undone.");
  const history = await tx.select().from(termStatusHistory).where(and(
    eq(termStatusHistory.companyId, companyId), eq(termStatusHistory.termId, term.id)))
    .orderBy(desc(termStatusHistory.createdAt), desc(termStatusHistory.id));
  const event = history.find(h => h.note?.startsWith(eventPrefix));
  if (!event?.note) throw new ContractCenterError(409, "The original season end date is missing from history.");
  if (history.some(h => h.note === "Customer set inactive — contract ended, not renewing" && h.createdAt >= event.createdAt))
    throw new ContractCenterError(409, "The customer was inactivated by this action; End season early cannot be undone.");
  const snapshot = z.object({ originalEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    nonRenewalOn: z.string().nullable(), nonRenewalReason: z.string().nullable(), nonRenewalCompetitor: z.string().nullable(),
    nonRenewalNote: z.string().nullable(), nonRenewalBy: z.string().nullable(), deactivateCustomerOnEnd: z.boolean() })
    .parse(JSON.parse(event.note.slice(eventPrefix.length)));
  const { originalEndDate, ...outcome } = snapshot;
  await writeTerm(tx, companyId, userId, term, { ...outcome, endDate: originalEndDate,
    endedEarlyOn: null, endedEarlyReason: null }, "End season early undone; re-enter removed payments in the schedule editor.", "outcome");
  return { customerStillInactive: false };
}
