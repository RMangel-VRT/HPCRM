import { z } from "zod/v4";
import { and, eq } from "drizzle-orm";
import { agreementTerms, invoiceLines, termBillingMonths, termDocuments, termStatusHistory, type TermStatus } from "@workspace/db";
import { ContractCenterError, renewalSet } from "./contractCenterService";
import { companyToday } from "./companyDay";
import { addHistory, agreementSeasons, getTerm, lockTerm, writeTerm, type Transaction } from "./contractCenterPersistence";

export const seasonReasonSchema = z.object({
  reason: z.string().trim().min(5, "Reason must be 5–500 characters").max(500, "Reason must be 5–500 characters"),
}).strict();

/** CI4: restore a lost or cancelled worked season back to signed without touching RFPs, customer status, or payments. */
export async function restoreWorkedSeason(tx: Transaction, companyId: string, userId: string, termId: string, reason: string) {
  const { term } = await lockTerm(tx, companyId, termId);
  if (!["lost", "cancelled"].includes(term.status))
    throw new ContractCenterError(409, "Only a lost or cancelled season can be restored as worked.");
  if (term.startDate > companyToday())
    throw new ContractCenterError(409, "Only a season that has already started can be restored as worked.");
  const terms = await agreementSeasons(tx, companyId, term.agreementId);
  const set = renewalSet(terms, terms.find(t => t.id === termId)!);
  if (set[0].id !== termId) throw new ContractCenterError(409,
    `This season is year ${set.findIndex(t => t.id === termId) + 1} of a renewal; change its status from ${set[0].seasonLabel}.`);
  for (const season of set) {
    if (!["lost", "cancelled"].includes(season.status))
      throw new ContractCenterError(409, "Only a lost or cancelled season can be restored as worked.");
    const source = season.renewedFromTermId ? await getTerm(tx, companyId, season.renewedFromTermId) : null;
    if (source && source.agreementId !== term.agreementId) throw new ContractCenterError(404, "Renewal source not found");
    // writeTerm validates season dates and runs assertCustomerSchedule on the season's billable payment rows.
    // Leaving signedAt omitted preserves any existing signedAt without stamping today.
    await writeTerm(tx, companyId, userId, season, { status: "signed" }, `Restored as worked season: ${reason}`, "outcome");
    if (source && source.status !== "renewed")
      await writeTerm(tx, companyId, userId, source, { status: "renewed" }, `Renewed by ${season.seasonLabel}`);
  }
  return getTerm(tx, companyId, termId);
}

/** CI4: permanently delete a never-worked draft, sent, lost, or cancelled season when safe to remove. */
export async function deleteSeason(tx: Transaction, companyId: string, userId: string, termId: string, reason: string) {
  const { term } = await lockTerm(tx, companyId, termId);
  if (!["draft", "sent", "lost", "cancelled"].includes(term.status))
    throw new ContractCenterError(409, "Only a draft, sent, lost or cancelled season can be deleted.");
  const seasons = await agreementSeasons(tx, companyId, term.agreementId);
  if (seasons.length <= 1)
    throw new ContractCenterError(409, "Cannot delete the agreement's only season.");
  const [renewedChild] = await tx.select({ id: agreementTerms.id }).from(agreementTerms)
    .where(and(eq(agreementTerms.companyId, companyId), eq(agreementTerms.renewedFromTermId, term.id))).limit(1);
  if (renewedChild)
    throw new ContractCenterError(409, "Cannot delete this season because another season renews from it.");
  if (term.bidTicketId)
    throw new ContractCenterError(409, "Cannot delete a season that is linked to an RFP.");
  const [storedDoc] = await tx.select({ id: termDocuments.id }).from(termDocuments)
    .where(and(eq(termDocuments.companyId, companyId), eq(termDocuments.termId, term.id))).limit(1);
  if (storedDoc)
    throw new ContractCenterError(409, "Cannot delete a season that has a document stored on it.");
  const [invoiced] = await tx.select({ id: invoiceLines.id }).from(termBillingMonths)
    .innerJoin(invoiceLines, and(
      eq(invoiceLines.companyId, companyId),
      eq(invoiceLines.sourceType, "term_billing_month"),
      eq(invoiceLines.sourceId, termBillingMonths.id),
    ))
    .where(and(eq(termBillingMonths.companyId, companyId), eq(termBillingMonths.termId, term.id)))
    .limit(1);
  if (invoiced)
    throw new ContractCenterError(409, "Cannot delete a season that has been invoiced.");

  await tx.delete(agreementTerms).where(and(eq(agreementTerms.id, term.id), eq(agreementTerms.companyId, companyId)));

  const remaining = seasons.filter(s => s.id !== term.id);
  const source = term.renewedFromTermId ? remaining.find(s => s.id === term.renewedFromTermId) ?? null : null;
  const auditTarget = source ?? [...remaining].sort((a, b) =>
    b.startDate.localeCompare(a.startDate) || b.endDate.localeCompare(a.endDate) || b.id.localeCompare(a.id))[0];
  const auditNote = `Deleted season ${term.seasonLabel} (${term.startDate} – ${term.endDate}, was ${term.status}): ${reason}`;

  if (source && source.status === "renewed" &&
    !remaining.some(s => s.renewedFromTermId === source.id && ["signed", "active", "renewed"].includes(s.status))) {
    await tx.update(agreementTerms).set({ status: "signed" as TermStatus, updatedAt: new Date() })
      .where(and(eq(agreementTerms.id, source.id), eq(agreementTerms.companyId, companyId)));
    await tx.insert(termStatusHistory).values({
      companyId, termId: source.id, oldStatus: source.status, newStatus: "signed", changedBy: userId, note: auditNote,
    });
  } else {
    await addHistory(tx, companyId, userId, auditTarget, auditNote);
  }

  return { deletedTermId: term.id, agreementId: term.agreementId, auditTermId: auditTarget.id };
}
