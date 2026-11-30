import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { communications, qboCustomerCache, statements } from "@workspace/db";
import { statementPreviewInput, statementSendInput, type StatementEmailPreview } from "@workspace/db/statement-contracts";
import { parseInvoiceRecipients } from "@workspace/db/invoice-contracts";
import type { UserWithContext } from "../auth";
import { db } from "../db";
import { logger } from "../lib/logger";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { editableStatement, lockStatement, statementContext, statementReady, statementScope } from "./statements";
import { renderStatementPdf, statementPdfs } from "./statementPdf";
import { issuedInvoicePdfs } from "./invoiceIssuedPdf";
import { fetchExternalPdf } from "./statementSources";
import { visibleEstimateSenders } from "./estimateEmailOptions";
import { createGmailMessageId, sendEmail } from "./gmailSender";
import { persistGmailReceipt } from "./gmailReceipt";
import { definitiveInvoiceEmailFailure } from "./invoiceEmail";
import { buildStatementEmail } from "./outgoingEmail/statementEmail";
import { loadEmailCompany } from "./outgoingEmail/company";

const dependencies = { send: sendEmail, senders: visibleEstimateSenders, render: renderStatementPdf,
  statementStorage: statementPdfs, invoiceStorage: issuedInvoicePdfs, externalPdf: fetchExternalPdf };
type Context = Awaited<ReturnType<typeof statementContext>>;
export function statementAttachments(context: Context) {
  const selected = context.detail.invoices.filter(i => i.included);
  return [
    { filename: `${context.detail.number}.pdf`, source: "statement" as const, row: null },
    ...selected.filter(i => i.source === "crm").map(row => ({ filename: `${row.number}${(context.crm.find(i => i.id === row.invoiceId)?.revision ?? 0) > 0 ? `-rev${context.crm.find(i => i.id === row.invoiceId)!.revision}` : ""}.pdf`, source: "crm" as const, row })),
    ...selected.filter(i => i.source === "quickbooks").map(row => ({ filename: `${row.number.replace(/[\\/\u0000-\u001f\u007f]/gu, "_")}.pdf`, source: "quickbooks" as const, row })),
  ];
}
async function sender(user: UserWithContext, deps: typeof dependencies, id?: string) {
  return (await deps.senders(user, id)).find(m => m.emailAddress.trim().toLowerCase() === "info@highplainsprop.com");
}
export async function previewStatementEmail(user: UserWithContext, id: string, body: unknown, deps = dependencies): Promise<StatementEmailPreview> {
  const input = statementPreviewInput.parse(body), companyId = user.activeCompanyId;
  return db.transaction(async tx => {
    const statement = requireInvoice((await tx.select().from(statements).where(statementScope(companyId, id)))[0]);
    const context = await statementContext(tx, companyId, statement);
    statementReady(context.detail);
    const attachments = statementAttachments(context).map(({ filename, source }) => ({ filename, source }));
    const rendered = await buildStatementEmail({ detail: context.detail, company: await loadEmailCompany(companyId, tx),
      attachments, connection: tx, ...input });
    const [cached] = await tx.select({ email: qboCustomerCache.email }).from(qboCustomerCache).where(and(
      eq(qboCustomerCache.companyId, companyId), eq(qboCustomerCache.qboId, context.customer.qboCustomerId!)));
    const mailbox = await sender(user, deps);
    return { ...rendered, defaultTo: parseInvoiceRecipients(cached?.email), sender: mailbox?.emailAddress ?? null,
      attachments, blocked: context.detail.locked ? "STATEMENT_LOCKED" : !mailbox ? "STATEMENT_MAILBOX_UNAVAILABLE" : null };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
export async function emailStatement(user: UserWithContext, id: string, body: unknown, deps = dependencies) {
  const input = statementSendInput.parse(body), companyId = user.activeCompanyId;
  const communicationId = randomUUID(), reserved = createGmailMessageId();
  // All attachment work must finish before any Gmail delivery. The committed
  // hidden communication is the cross-process claim; uncertainty never releases it.
  const job = await db.transaction(async tx => {
    const statement = await lockStatement(tx, companyId, id); editableStatement(statement);
    const context = await statementContext(tx, companyId, statement); statementReady(context.detail);
    const mailbox = await sender(user, deps);
    if (!mailbox) throw new InvoiceError(403, "STATEMENT_MAILBOX_UNAVAILABLE");
    const descriptors = statementAttachments(context);
    const attachments: { filename: string; mimeType: string; content: Buffer }[] = [];
    let attachmentBytes = 0;
    for (const descriptor of descriptors) {
      let buffer: Buffer | null;
      if (descriptor.source === "statement") buffer = (await deps.render(tx, context.detail)).buffer;
      else if (descriptor.source === "crm") {
        const invoice = context.crm.find(i => i.id === descriptor.row!.invoiceId)!;
        buffer = await deps.invoiceStorage.read(invoice.pdfObjectKey!);
        if (!buffer) throw new InvoiceError(409, "STATEMENT_INVOICE_UNAVAILABLE");
      } else {
        const invoice = context.remote.invoices.find(i => i.id === descriptor.row!.qboInvoiceId)!;
        buffer = await deps.externalPdf(companyId, { id: invoice.id, number: invoice.number }, context.remote.connection);
      }
      attachmentBytes += buffer.length;
      if (attachmentBytes > 20 * 1024 * 1024) throw new InvoiceError(413, "STATEMENT_EMAIL_TOO_LARGE");
      attachments.push({ filename: descriptor.filename, mimeType: "application/pdf", content: buffer });
    }
    const rendered = await buildStatementEmail({ detail: context.detail, company: await loadEmailCompany(companyId, tx),
      attachments, connection: tx, subject: input.subject, note: input.note });
    // Namespace is mandatory: ST numbers repeat across both companies and customers.
    const key = `statements/${encodeURIComponent(companyId)}/${encodeURIComponent(statement.customerId)}/${statement.number}.pdf`;
    await deps.statementStorage.save(key, attachments[0].content);
    await tx.insert(communications).values({
      id: communicationId, companyId, customerId: statement.customerId, sentById: user.id, fromName: mailbox.displayName,
      direction: "outbound", type: "email", status: "draft", deliveryStatus: "pending", deliveryProvider: "gmail",
      followUpStatus: "none", deletedAt: new Date(), routingMethod: "statement_email", mailboxAccountId: mailbox.id,
      providerMessageId: reserved, fromAddress: mailbox.emailAddress, toAddresses: input.to, ccAddresses: [],
      subject: rendered.subject, body: rendered.text, bodyText: rendered.text, bodyHtml: rendered.html,
      attachmentsJson: descriptors.map((a, n) => ({ kind: a.source === "statement" ? "statement_pdf" : "invoice_pdf",
        statementId: id, invoiceId: a.row?.invoiceId, qboInvoiceId: a.row?.qboInvoiceId,
        fileName: a.filename, fileSize: attachments[n].content.length })),
    });
    await tx.update(statements).set({ communicationId, pdfObjectKey: key, updatedAt: new Date() }).where(statementScope(companyId, id));
    return { mailbox, attachments, rendered, detail: context.detail, key };
  });
  const release = async () => {
    await db.transaction(async tx => {
      const statement = await lockStatement(tx, companyId, id);
      if (statement.status !== "draft" || statement.communicationId !== communicationId) throw new InvoiceError(409, "STATEMENT_LOCKED");
      await tx.update(statements).set({ communicationId: null, pdfObjectKey: null, updatedAt: new Date() }).where(statementScope(companyId, id));
      await tx.delete(communications).where(and(eq(communications.companyId, companyId), eq(communications.id, communicationId)));
    });
  };
  try {
    if (!await sender(user, deps, job.mailbox.id)) throw new InvoiceError(403, "STATEMENT_MAILBOX_UNAVAILABLE");
  } catch (error) { await release(); throw error; }
  let receipt: Awaited<ReturnType<typeof sendEmail>>;
  try {
    receipt = await deps.send(job.mailbox.id, { to: input.to, subject: job.rendered.subject,
      bodyText: job.rendered.text, bodyHtml: job.rendered.html, attachments: job.attachments }, reserved);
  } catch (error) {
    if (definitiveInvoiceEmailFailure(error)) {
      await release();
      throw new InvoiceError(502, "STATEMENT_EMAIL_FAILED");
    }
    // Network errors may have delivered. Keep both claim and attachment forever
    // until explicit reconciliation; never retry automatically.
    throw new InvoiceError(502, "STATEMENT_EMAIL_DELIVERY_UNCERTAIN");
  }
  const sentAt = new Date();
  try {
    await db.transaction(async tx => {
      const statement = await lockStatement(tx, companyId, id);
      if (statement.communicationId !== communicationId || statement.status !== "draft") throw new InvoiceError(409, "STATEMENT_LOCKED");
      await persistGmailReceipt(tx, companyId, communicationId, reserved, receipt, { deletedAt: null, sentAt });
      await tx.update(statements).set({ status: "sent", sentAt, sentById: user.id, updatedAt: sentAt })
        .where(statementScope(companyId, id));
    });
  } catch {
    logger.error("Gmail accepted a statement but its receipt could not be recorded; reservation retained");
    throw new InvoiceError(500, "STATEMENT_EMAIL_RECEIPT_FAILED");
  }
  // Do not turn a confirmed Gmail delivery into an apparent send failure by
  // querying QuickBooks again after the receipt commits. These live projections
  // were read for this send; ordinary detail/list reads refresh balances.
  return { ...job.detail, status: "sent" as const, displayStatus: job.detail.displayStatus === "paid" ? "paid" as const : "sent" as const,
    sentAt: sentAt.toISOString(), sentById: user.id, communicationId, pdfObjectKey: job.key, locked: true };
}
