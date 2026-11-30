import { eq } from "drizzle-orm";
import { settings } from "@workspace/db";
import type { StatementDetail } from "@workspace/db/statement-contracts";
import type { AppTransaction } from "../db";
import { readDocumentSettings } from "./documentSettings";
import { invoiceBillTo } from "./invoiceBillTo";
import { statementDocumentHtml } from "./documents/statement";
import { renderDocumentPdf } from "./documents/render";
import { statementCustomer, statementReady } from "./statements";
import { ObjectStorageService, ObjectNotFoundError } from "../objectStorage";
import { InvoiceError } from "./invoiceErrors";

export const statementPdfs = {
  async save(key: string, bytes: Buffer) {
    await new ObjectStorageService().saveBufferToPrivatePath(key, bytes, "application/pdf");
  },
  async read(key: string): Promise<Buffer | null> {
    try {
      return (await (await new ObjectStorageService().getObjectEntityFile(`/objects/${key}`, { allowStatementPdf: true })).download())[0];
    } catch (error) { if (error instanceof ObjectNotFoundError) return null; throw error; }
  },
};
export async function renderStatementPdf(tx: AppTransaction, detail: StatementDetail) {
  statementReady(detail);
  const customer = await statementCustomer(tx, detail.companyId, detail.customerId);
  const billTo = await invoiceBillTo(tx, detail.companyId, customer);
  const [company] = await tx.select({ name: settings.companyName }).from(settings).where(eq(settings.companyId, detail.companyId));
  if (!company?.name) throw new InvoiceError(409, "STATEMENT_COMPANY_UNAVAILABLE");
  const companyDocument = await readDocumentSettings(detail.companyId, tx);
  const html = statementDocumentHtml({ statement: detail, customerName: billTo.name,
    customerAddress: billTo.address, companyName: company.name, companyDocument });
  return { buffer: await renderDocumentPdf({ html, shortHeaderNumber: detail.number, draft: false,
    footerLabel: `Statement ${detail.number} · ${billTo.name} · ${companyDocument.invoiceFooterNote || "Thank you for your business"}` }),
    filename: `${detail.number}.pdf` };
}
