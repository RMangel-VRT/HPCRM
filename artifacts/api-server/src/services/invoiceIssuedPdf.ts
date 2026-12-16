import { and, asc, eq, inArray, isNotNull, not, sql } from "drizzle-orm";
import { invoices, settings } from "@workspace/db";
import { formatInvoiceNumber } from "@workspace/db/invoice-contracts";
import { db } from "../db";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { buildInvoiceDocumentModel, loadInvoiceDocumentPhotos, loadInvoiceProgressLedger, renderInvoiceDocument } from "./invoicePdf";
import { invoicePayload } from "./invoiceReads";
import { readDocumentSettings } from "./documentSettings";
import { coloradoDate } from "./estimatePdf";
import { ObjectStorageService, ObjectNotFoundError } from "../objectStorage";
import type { InvoicePhotoDeps } from "./invoicePhotos";

export const ISSUED_PDF_TEMPLATE = "v2";
const ISSUED_PDF_SUFFIX = `.${ISSUED_PDF_TEMPLATE}.pdf`;
const ISSUED_PDF_STATUSES = ["issued", "void", "superseded"] as const;

// Company namespaces are essential: each company has its own PR-1001 sequence.
const objectKey = (companyId: string, number: string, revision: number) =>
  `invoices/${encodeURIComponent(companyId)}/${number}/r${revision}${ISSUED_PDF_SUFFIX}`;
export const issuedInvoicePdfs = {
  async read(key: string): Promise<Buffer | null> {
    try {
      const file = await new ObjectStorageService().getObjectEntityFile(`/objects/${key}`, { allowIssuedInvoicePdf: true });
      return (await file.download())[0];
    } catch (error) { if (error instanceof ObjectNotFoundError) return null; throw error; }
  },
  async save(key: string, bytes: Buffer) {
    await new ObjectStorageService().saveBufferToPrivatePath(key, bytes, "application/pdf");
  },
};
export async function ensureIssuedInvoicePdf(companyId: string, id: string, photoDeps?: InvoicePhotoDeps) {
  // Row lock serializes render/retry/void. An existing object is adopted before
  // rendering, including after a successful upload followed by a DB rollback.
  await db.transaction(async tx => {
    const condition = and(eq(invoices.companyId, companyId), eq(invoices.id, id));
    const invoice = requireInvoice((await tx.select().from(invoices).where(condition).for("update"))[0]);
    if (!["issued", "void", "superseded"].includes(invoice.status)) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    if (invoice.pdfObjectKey) return;
    const detail = await invoicePayload(tx, companyId, invoice);
    const key = objectKey(companyId, detail.number, invoice.revision);
    if (!await issuedInvoicePdfs.read(key)) {
      const [company] = await tx.select({ name: settings.companyName }).from(settings).where(eq(settings.companyId, companyId));
      const progressLedger = await loadInvoiceProgressLedger(tx, companyId, detail);
      const model = buildInvoiceDocumentModel(detail, { companyName: company?.name || "High Plains Property Maintenance",
        customerName: "", customerAddress: "", companyDocument: await readDocumentSettings(companyId, tx) }, coloradoDate(new Date()), progressLedger);
      const { memoPhoto, pagePhotos } = await loadInvoiceDocumentPhotos(companyId, id, photoDeps, tx);
      if (memoPhoto) model.memoPhoto = memoPhoto;
      if (pagePhotos.length) model.pagePhotos = pagePhotos;
      const buffer = await renderInvoiceDocument(model);
      await issuedInvoicePdfs.save(key, buffer);
    }
    await tx.update(invoices).set({ pdfObjectKey: key, updatedAt: new Date() }).where(condition);
  });
}
export async function readIssuedInvoicePdf(companyId: string, id: string) {
  const invoice = requireInvoice((await db.select().from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.id, id))))[0]);
  if (!["issued", "void", "superseded"].includes(invoice.status) || !invoice.pdfObjectKey) throw new InvoiceError(404, "ISSUED_PDF_NOT_FOUND");
  const buffer = await issuedInvoicePdfs.read(invoice.pdfObjectKey);
  if (!buffer) throw new InvoiceError(404, "ISSUED_PDF_NOT_FOUND");
  return { buffer, filename: `${invoice.invoicePrefix}-${invoice.invoiceSeq}${invoice.revision ? `-rev${invoice.revision}` : ""}.pdf` };
}

function outdatedIssuedPdfWhere(companyId: string) {
  return and(
    eq(invoices.companyId, companyId),
    inArray(invoices.status, [...ISSUED_PDF_STATUSES]),
    isNotNull(invoices.pdfObjectKey),
    not(sql`${invoices.pdfObjectKey} LIKE ${`%${ISSUED_PDF_SUFFIX}`}`),
  );
}

export async function countOutdatedIssuedInvoicePdfs(companyId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(invoices)
    .where(outdatedIssuedPdfWhere(companyId));
  return row?.count ?? 0;
}

export interface RebuildIssuedPdfsResult {
  rebuilt: number;
  failed: Array<{ number: string; error: string }>;
  remaining: number;
  taxNotZero: string[];
}

/**
 * IC19: Re-makes existing issued/void/superseded invoice PDFs whose pdf_object_key does not end in .v2.pdf.
 * Preserves the original issue date (Colorado date of issued_at), amount due as issued (totalCents, not current
 * balanceCents), updated_at, and old storage object. Never emails or touches QuickBooks.
 */
export async function rebuildIssuedInvoicePdfs(
  companyId: string,
  options: { limit?: number; photoDeps?: InvoicePhotoDeps } = {},
): Promise<RebuildIssuedPdfsResult> {
  const limit = Math.min(25, Math.max(1, Math.floor(options.limit ?? 20)));
  const candidates = await db
    .select({
      id: invoices.id,
      invoicePrefix: invoices.invoicePrefix,
      invoiceSeq: invoices.invoiceSeq,
    })
    .from(invoices)
    .where(outdatedIssuedPdfWhere(companyId))
    .orderBy(asc(invoices.issuedAt), asc(invoices.id))
    .limit(limit);

  let rebuilt = 0;
  const failed: Array<{ number: string; error: string }> = [];
  const taxNotZero: string[] = [];

  for (const candidate of candidates) {
    const fallbackNumber = formatInvoiceNumber(candidate.invoicePrefix, candidate.invoiceSeq);
    try {
      const outcome = await db.transaction(async tx => {
        const condition = and(eq(invoices.companyId, companyId), eq(invoices.id, candidate.id));
        const [invoice] = await tx.select().from(invoices).where(condition).for("update");
        if (!invoice) return { skipped: true as const };
        if (
          !ISSUED_PDF_STATUSES.includes(invoice.status as (typeof ISSUED_PDF_STATUSES)[number]) ||
          !invoice.pdfObjectKey ||
          invoice.pdfObjectKey.endsWith(ISSUED_PDF_SUFFIX)
        ) {
          return { skipped: true as const };
        }
        const detail = await invoicePayload(tx, companyId, invoice);
        const key = objectKey(companyId, detail.number, invoice.revision);
        const [company] = await tx
          .select({ name: settings.companyName })
          .from(settings)
          .where(eq(settings.companyId, companyId));
        const progressLedger = await loadInvoiceProgressLedger(tx, companyId, detail);
        // Preserve the original issue date and amount due at issue (totalCents, not post-payment balanceCents).
        const issuedDetail = {
          ...detail,
          balanceCents: detail.totalCents ?? detail.balanceCents,
        };
        const docDate = coloradoDate(invoice.issuedAt ?? invoice.createdAt);
        const model = buildInvoiceDocumentModel(
          issuedDetail,
          {
            companyName: company?.name || "High Plains Property Maintenance",
            customerName: "",
            customerAddress: "",
            companyDocument: await readDocumentSettings(companyId, tx),
          },
          docDate,
          progressLedger,
        );
        const { memoPhoto, pagePhotos } = await loadInvoiceDocumentPhotos(companyId, invoice.id, options.photoDeps, tx);
        if (memoPhoto) model.memoPhoto = memoPhoto;
        if (pagePhotos.length) model.pagePhotos = pagePhotos;
        const buffer = await renderInvoiceDocument(model);
        await issuedInvoicePdfs.save(key, buffer);
        // Only update pdfObjectKey; preserve updatedAt, status, QBO state, delivery state, and old storage object.
        await tx.update(invoices).set({ pdfObjectKey: key }).where(condition);
        return {
          skipped: false as const,
          number: detail.number,
          hasTax: (invoice.taxCents ?? 0) > 0,
        };
      });
      if (!outcome.skipped) {
        rebuilt += 1;
        if (outcome.hasTax) taxNotZero.push(outcome.number);
      }
    } catch (error) {
      failed.push({
        number: fallbackNumber,
        error: error instanceof Error ? error.message : "Failed to render PDF",
      });
    }
  }

  const remaining = await countOutdatedIssuedInvoicePdfs(companyId);
  return { rebuilt, failed, remaining, taxNotZero };
}
