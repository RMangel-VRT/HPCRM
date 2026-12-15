import { and, eq } from "drizzle-orm";
import { invoices, settings } from "@workspace/db";
import { db } from "../db";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { buildInvoiceDocumentModel, loadInvoiceDocumentPhotos, loadInvoiceProgressLedger, renderInvoiceDocument } from "./invoicePdf";
import { invoicePayload } from "./invoiceReads";
import { readDocumentSettings } from "./documentSettings";
import { coloradoDate } from "./estimatePdf";
import { ObjectStorageService, ObjectNotFoundError } from "../objectStorage";
import type { InvoicePhotoDeps } from "./invoicePhotos";

// Company namespaces are essential: each company has its own PR-1001 sequence.
const objectKey = (companyId: string, number: string, revision: number) =>
  `invoices/${encodeURIComponent(companyId)}/${number}/r${revision}.pdf`;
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
