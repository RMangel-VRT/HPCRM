import { z } from "zod/v4";
import { and, eq, inArray } from "drizzle-orm";
import { agreementTerms, customerDocuments, invoiceLines, termBillingMonths, termDocuments, termStatusHistory, type TermStatus } from "@workspace/db";
import { db } from "../db";
import { ObjectStorageService } from "../objectStorage";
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

/** CI5: remove a stored contract document under the season's contract lock without touching status, activation, or versions. */
export async function removeContractDocumentRow(tx: Transaction, companyId: string, userId: string, documentId: string, reason: string) {
  const where = and(eq(termDocuments.id, documentId), eq(termDocuments.companyId, companyId));
  const [initial] = await tx.select().from(termDocuments).where(where);
  if (!initial) throw new ContractCenterError(404, "Document not found");
  const { term } = await lockTerm(tx, companyId, initial.termId);
  const [document] = await tx.select().from(termDocuments).where(where).for("update");
  if (!document) throw new ContractCenterError(404, "Document not found");

  await tx.delete(termDocuments).where(where);
  await addHistory(tx, companyId, userId, term,
    `Removed document ${document.filename} (${document.kind}, v${document.version}): ${reason}`);

  return {
    removedDocumentId: document.id,
    termId: term.id,
    agreementId: term.agreementId,
    storageObjectPath: document.storageObjectPath,
  };
}

function resolveDocumentStoragePaths(storageObjectPath: string, privateDir: string | null): { paths: string[]; relative: string | null } {
  const dir = privateDir ? privateDir.replace(/\/$/, "") : null;
  let relative: string | null = null;
  let paths: string[];
  if (storageObjectPath.startsWith("/objects/")) {
    relative = storageObjectPath.slice("/objects/".length);
    paths = dir ? [storageObjectPath, `${dir}/${relative}`] : [storageObjectPath];
  } else if (dir && storageObjectPath.startsWith(`${dir}/`)) {
    relative = storageObjectPath.slice(dir.length + 1);
    paths = [`/objects/${relative}`, storageObjectPath];
  } else {
    paths = [storageObjectPath];
  }
  if (relative !== null && (!relative || relative.startsWith("/") || relative.split("/").some(p => !p || p === "." || p === ".."))) {
    relative = null;
  }
  return { paths, relative };
}

/**
 * CI5 post-commit cleanup: delete the underlying object only when no other
 * term_documents or customer_documents row references it. Missing files are
 * ignored and any storage error is logged without failing the request.
 */
export async function cleanupRemovedDocumentObject(
  storageObjectPath: string,
  log?: { warn?: (obj: Record<string, unknown>, msg: string) => void },
): Promise<void> {
  try {
    const service = new ObjectStorageService();
    let privateDir: string | null = null;
    try { privateDir = service.getPrivateObjectDir(); } catch { privateDir = null; }
    const { paths, relative } = resolveDocumentStoragePaths(storageObjectPath, privateDir);
    const [otherTerm] = await db.select({ id: termDocuments.id }).from(termDocuments)
      .where(inArray(termDocuments.storageObjectPath, paths)).limit(1);
    if (otherTerm) return;
    const [otherCustomer] = await db.select({ id: customerDocuments.id }).from(customerDocuments)
      .where(inArray(customerDocuments.filePath, paths)).limit(1);
    if (otherCustomer) return;
    if (!relative) return;
    await service.deletePrivatePath(relative);
  } catch (err) {
    log?.warn?.({ err, storageObjectPath }, "Contract Center: failed to delete removed document from object storage");
  }
}
