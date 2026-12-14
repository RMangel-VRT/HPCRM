import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { communications, customers, invoices, invoicePhotos, invoiceSends, invoiceEvents, invoiceQboPushes, tickets, invoiceLines, type Invoice } from "@workspace/db";
import { invoiceEmailInput, invoiceEmailPreviewInput, invoiceEmailTestInput, markInvoiceSentSchema, formatInvoiceNumber,
  type InvoiceSendDto, type InvoiceSendPreviewDto } from "@workspace/db/invoice-contracts";
import type { UserWithContext } from "../auth";
import { db, type AppTransaction } from "../db";
import { logger } from "../lib/logger";
import { lockVisitCompany } from "../lib/visitLocks";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { visibleEstimateSenders } from "./estimateEmailOptions";
import { createGmailMessageId, sendEmail } from "./gmailSender";
import { persistGmailReceipt } from "./gmailReceipt";
import { issuedInvoicePdfs } from "./invoiceIssuedPdf";
import { readInvoice } from "./invoiceReads";
import { loadEmailCompany } from "./outgoingEmail/company";
import { buildInvoiceEmail, invoiceEmailFilename } from "./outgoingEmail/invoiceEmail";
import { companyDateString } from "../lib/companyDay";
import { assertNoOpenRevision } from "./invoicePushGuard";
import { loadInvoiceRecipients } from "./invoiceRecipients";
import { invoiceContractNames } from "./invoiceContractNames";

const dependencies = { send: sendEmail, storage: issuedInvoicePdfs, senders: visibleEstimateSenders };
const scope = (companyId: string, id: string) => and(eq(invoices.companyId, companyId), eq(invoices.id, id));
const attempts = (companyId: string, id: string) => and(eq(invoiceSends.companyId, companyId), eq(invoiceSends.invoiceId, id));
const pending = (companyId: string, id: string) => and(attempts(companyId, id), inArray(invoiceSends.status, ["pending", "uncertain"]));
function eligible(i: Invoice) {
  if (i.status !== "issued") throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
  if (!i.pdfObjectKey) throw new InvoiceError(409, "PDF_NOT_READY");
  if (i.balanceCents == null || i.taxCents == null || !i.dueDate) throw new InvoiceError(409, "INVOICE_EMAIL_MIRROR_MISSING");
}
async function approvedSender(user: UserWithContext, deps: typeof dependencies, id?: string) {
  return (await deps.senders(user, id)).find(m => m.emailAddress.trim().toLowerCase() === "info@highplainsprop.com");
}
async function compose(tx: AppTransaction, invoice: Invoice, input: { subject?: string; note?: string }, deps: typeof dependencies) {
  eligible(invoice);
  const companyId = invoice.companyId;
  const customer = requireInvoice((await tx.select().from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.id, invoice.customerId))))[0]);
  const number = formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq);
  const attachment = { filename: invoiceEmailFilename({ ...invoice, number, customerName: customer.name }) };
  const pdf = await deps.storage.read(invoice.pdfObjectKey!);
  if (!pdf) throw new InvoiceError(409, "PDF_NOT_READY");
  if (pdf.length > 20 * 1024 * 1024) throw new InvoiceError(413, "INVOICE_EMAIL_TOO_LARGE");
  // Only real completed ticket facts supply completedDate; issue date is not completion.
  const completed = await tx.select({ at: tickets.completedAt }).from(invoiceLines)
    .innerJoin(tickets, and(eq(tickets.id, invoiceLines.sourceId), eq(tickets.companyId, companyId)))
    .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoice.id),
      eq(invoiceLines.sourceType, "ticket"))).orderBy(desc(tickets.completedAt));
  const completedAt = completed.length && completed.every(t => t.at) ? completed[0].at : null;
  // Read invoice-owned snapshots, never mutable Contract Center values.
  const monthlyLines = invoice.kind === "monthly" ? await tx.select({ sourceLabel: invoiceLines.sourceLabel })
    .from(invoiceLines).where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoice.id),
      eq(invoiceLines.sourceType, "term_billing_month"))).orderBy(invoiceLines.displayOrder) : [];
  const monthlyEvents = monthlyLines.length ? await tx.select({ detail: invoiceEvents.detail }).from(invoiceEvents)
    .where(and(eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, invoice.id),
      eq(invoiceEvents.kind, "monthly_sources_added"))).orderBy(invoiceEvents.createdAt, invoiceEvents.id) : [];
  const names = monthlyEvents.flatMap(e => {
    const detail = e.detail as { contractNames?: unknown; contracts?: { seasonLabel?: string }[] } | null;
    if (detail?.contracts?.length) return detail.contracts.flatMap(c => c.seasonLabel ? [c.seasonLabel] : []);
    return Array.isArray(detail?.contractNames) ? detail.contractNames.filter((n): n is string => typeof n === "string") : [];
  });
  const contractName = monthlyLines.length ? invoiceContractNames(names.length ? names :
    monthlyLines.flatMap(l => l.sourceLabel ? [l.sourceLabel] : [])) : undefined;
  const paymentOf = invoice.kind === "monthly" && invoice.periodMonth
    ? `your ${new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(`${invoice.periodMonth}T12:00:00Z`))} payment`
    : undefined;
  const [previous] = invoice.supersedesInvoiceId ? await tx.select({ sentAt: invoiceSends.sentAt }).from(invoiceSends)
    .where(and(eq(invoiceSends.companyId, companyId), eq(invoiceSends.invoiceId, invoice.supersedesInvoiceId),
      eq(invoiceSends.status, "sent"))).orderBy(desc(invoiceSends.sentAt)).limit(1) : [];
  const rendered = await buildInvoiceEmail({ invoice: { ...invoice, number, customerName: customer.name },
    company: await loadEmailCompany(companyId, tx), attachment, connection: tx, ...input,
    contractName, paymentOf, previousSentDate: previous?.sentAt ? companyDateString(previous.sentAt) : null,
    completedDate: completedAt ? companyDateString(completedAt) : null });
  return { attachment, pdf, rendered, customer };
}
export async function previewInvoiceEmail(user: UserWithContext, id: string, body: unknown, deps = dependencies): Promise<InvoiceSendPreviewDto> {
  const input = invoiceEmailPreviewInput.parse(body), companyId = user.activeCompanyId;
  return db.transaction(async tx => {
    const invoice = requireInvoice((await tx.select().from(invoices).where(scope(companyId, id)))[0]);
    const job = await compose(tx, invoice, input, deps);
    const recipients = (await loadInvoiceRecipients(tx, companyId, [invoice.customerId])).get(invoice.customerId)!;
    const history = await tx.select({ id: invoiceSends.id, toAddresses: invoiceSends.toAddresses, subject: invoiceSends.subject,
      status: invoiceSends.status, sentAt: invoiceSends.sentAt, createdAt: invoiceSends.createdAt, sentById: invoiceSends.sentById,
      communicationId: invoiceSends.communicationId }).from(invoiceSends).where(attempts(companyId, id))
      .orderBy(desc(invoiceSends.createdAt), desc(invoiceSends.id));
    const claim = history.find(h => h.status === "pending" || h.status === "uncertain");
    const photoRows = await tx.select({ id: invoicePhotos.id }).from(invoicePhotos)
      .where(and(eq(invoicePhotos.companyId, companyId), eq(invoicePhotos.invoiceId, id)));
    return { ...job.rendered, defaultTo: recipients.defaultTo,
      sender: (await approvedSender(user, deps))?.emailAddress ?? null,
      attachment: { ...job.attachment, size: job.pdf.length, photoCount: photoRows.length },
      history: JSON.parse(JSON.stringify(history)) as InvoiceSendDto[],
      blocked: claim ? claim.status === "uncertain" ? "INVOICE_EMAIL_DELIVERY_UNCERTAIN" : "INVOICE_EMAIL_IN_PROGRESS" : null };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
/** Deliberately independent of delivery claims and customer communication history.
 * The same composer, frozen PDF and approved mailbox are used, but only a test event is written. */
export async function testInvoiceEmail(user: UserWithContext, id: string, body: unknown, deps = dependencies) {
  const { to } = invoiceEmailTestInput.parse(body), companyId = user.activeCompanyId;
  const mailbox = await approvedSender(user, deps);
  if (!mailbox) throw new InvoiceError(403, "INVOICE_EMAIL_MAILBOX_UNAVAILABLE");
  const job = await db.transaction(async tx => {
    const invoice = requireInvoice((await tx.select().from(invoices).where(scope(companyId, id)))[0]);
    return { ...await compose(tx, invoice, {}, deps), revision: invoice.revision,
      number: formatInvoiceNumber(invoice.invoicePrefix, invoice.invoiceSeq) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  if (!await approvedSender(user, deps, mailbox.id)) throw new InvoiceError(403, "INVOICE_EMAIL_MAILBOX_UNAVAILABLE");
  try {
    await deps.send(mailbox.id, { to, subject: `[Test] ${job.rendered.subject}`,
      bodyHtml: job.rendered.html, bodyText: job.rendered.text,
      attachments: [{ filename: job.attachment.filename, mimeType: "application/pdf", content: job.pdf }] }, createGmailMessageId());
  } catch {
    throw new InvoiceError(502, "INVOICE_EMAIL_FAILED");
  }
  await db.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: job.revision,
    kind: "test_sent", actorId: user.id, detail: { to } });
  return { ok: true as const, number: job.number, to };
}
/** Same fixed definitive rejection list as estimate sending; arbitrary network failures are uncertain. */
export function definitiveInvoiceEmailFailure(error: unknown) {
  return error instanceof Error && [
    "Gmail quota exceeded. Please try again later.",
    "Gmail authentication failed. Please reconnect your Gmail account.",
    "No OAuth tokens stored for this mailbox",
    "OAuth token expired and no refresh token is available. Please reconnect Gmail.",
    "Failed to refresh OAuth token. Please reconnect Gmail.",
    "Mailbox account not found",
    "Google OAuth is not configured. Contact your administrator.",
    "Invalid recipient address: Invalid To header", "Invalid recipient address: Invalid Cc header",
    "Invalid recipient address: Recipient address required",
  ].includes(error.message);
}
export async function emailInvoice(user: UserWithContext, id: string, body: unknown, deps = dependencies) {
  const input = invoiceEmailInput.parse(body), companyId = user.activeCompanyId;
  const attemptId = randomUUID(), communicationId = randomUUID(), reserved = createGmailMessageId();
  // Invoice row lock serializes attempts across processes. Pending/uncertain is also uniquely indexed.
  const job = await db.transaction(async tx => {
    const invoice = requireInvoice((await tx.select().from(invoices).where(scope(companyId, id)).for("update"))[0]);
    eligible(invoice);
    await assertNoOpenRevision(tx, companyId, id);
    const [voiding] = await tx.select({ id: invoiceQboPushes.id }).from(invoiceQboPushes).where(and(
      eq(invoiceQboPushes.companyId, companyId), eq(invoiceQboPushes.invoiceId, id),
      inArray(invoiceQboPushes.operation, ["void", "update"]),
      or(eq(invoiceQboPushes.status, "pending"), eq(invoiceQboPushes.errorCode, "QBO_OUTCOME_UNKNOWN")))).limit(1);
    if (voiding) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    const [claim] = await tx.select().from(invoiceSends).where(pending(companyId, id)).limit(1);
    if (claim) throw new InvoiceError(409, claim.status === "uncertain" ? "INVOICE_EMAIL_DELIVERY_UNCERTAIN" : "INVOICE_EMAIL_IN_PROGRESS");
    const mailbox = await approvedSender(user, deps);
    if (!mailbox) throw new InvoiceError(403, "INVOICE_EMAIL_MAILBOX_UNAVAILABLE");
    const composed = await compose(tx, invoice, input, deps);
    await tx.insert(communications).values({
      id: communicationId, companyId, customerId: invoice.customerId, sentById: user.id, fromName: mailbox.displayName,
      direction: "outbound", type: "email", status: "draft", deliveryStatus: "pending", deliveryProvider: "gmail", followUpStatus: "none",
      deletedAt: new Date(), routingMethod: "invoice_email", mailboxAccountId: mailbox.id, providerMessageId: reserved,
      fromAddress: mailbox.emailAddress, toAddresses: input.to, ccAddresses: [], subject: composed.rendered.subject,
      body: composed.rendered.text, bodyText: composed.rendered.text, bodyHtml: composed.rendered.html,
      attachmentsJson: [{ kind: "invoice_pdf", invoiceId: id, revision: invoice.revision,
        fileName: composed.attachment.filename, fileSize: composed.pdf.length }],
    });
    await tx.insert(invoiceSends).values({ id: attemptId, companyId, invoiceId: id, revision: invoice.revision,
      toAddresses: input.to, subject: composed.rendered.subject, pdfObjectKey: invoice.pdfObjectKey,
      communicationId, status: "pending", sentById: user.id });
    return { ...composed, mailbox, revision: invoice.revision };
  });
  const fail = async (uncertain: boolean, errorCode: string) => {
    await db.transaction(async tx => {
      await tx.select({ id: invoices.id }).from(invoices).where(scope(companyId, id)).for("update");
      await tx.update(invoiceSends).set({ status: uncertain ? "uncertain" : "failed", ...(!uncertain ? { communicationId: null } : {}) })
        .where(and(attempts(companyId, id), eq(invoiceSends.id, attemptId)));
      if (!uncertain) await tx.delete(communications).where(and(eq(communications.companyId, companyId), eq(communications.id, communicationId)));
      await tx.update(invoices).set({ deliveryState: "failed", updatedAt: new Date() }).where(scope(companyId, id));
      await tx.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: job.revision, kind: "send_failed",
        actorId: user.id, detail: { recipients: input.to, errorCode, attemptId } });
    });
  };
  try {
    if (!await approvedSender(user, deps, job.mailbox.id)) throw new InvoiceError(403, "INVOICE_EMAIL_MAILBOX_UNAVAILABLE");
  } catch (error) {
    await fail(false, "INVOICE_EMAIL_MAILBOX_UNAVAILABLE");
    throw error;
  }
  let receipt: Awaited<ReturnType<typeof sendEmail>>;
  try {
    receipt = await deps.send(job.mailbox.id, { to: input.to, subject: job.rendered.subject,
      bodyText: job.rendered.text, bodyHtml: job.rendered.html,
      attachments: [{ filename: job.attachment.filename, mimeType: "application/pdf", content: job.pdf }] }, reserved);
  } catch (error) {
    const definitive = definitiveInvoiceEmailFailure(error);
    const code = definitive ? "INVOICE_EMAIL_FAILED" : "INVOICE_EMAIL_DELIVERY_UNCERTAIN";
    await fail(!definitive, code).catch(() => logger.error("Invoice email failure could not be saved; claim retained"));
    throw new InvoiceError(502, code);
  }
  try {
    await db.transaction(async tx => {
      await lockVisitCompany(tx, companyId);
      await tx.select({ id: invoices.id }).from(invoices).where(scope(companyId, id)).for("update");
      const sentAt = new Date();
      await persistGmailReceipt(tx, companyId, communicationId, reserved, receipt, { deletedAt: null, sentAt });
      await tx.update(invoiceSends).set({ status: "sent", sentAt }).where(and(attempts(companyId, id), eq(invoiceSends.id, attemptId)));
      const [updated] = await tx.update(invoices).set({ deliveryState: "sent", updatedAt: sentAt }).where(scope(companyId, id)).returning();
      await tx.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: job.revision, kind: "sent",
        actorId: user.id, detail: { recipients: input.to, attemptId, communicationId } });
      if (updated) await invoiceSourceSync(tx, updated, "deliver", user.id);
    });
  } catch {
    logger.error("Gmail accepted an invoice email but its receipt could not be recorded; claim retained");
    throw new InvoiceError(500, "INVOICE_EMAIL_RECEIPT_FAILED");
  }
  return readInvoice(companyId, id);
}

/** Mark an issued invoice as sent outside CRM email (portal, statement, handed/mailed, other).
 * Writes no invoice_sends row and triggers close-on-deliver job lifecycle sync. */
export async function markInvoiceSent(user: UserWithContext, id: string, body: unknown) {
  const input = markInvoiceSentSchema.parse(body);
  const companyId = user.activeCompanyId;
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    const invoice = requireInvoice((await tx.select().from(invoices).where(scope(companyId, id)).for("update"))[0]);
    if (invoice.status !== "issued") throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    await assertNoOpenRevision(tx, companyId, id);
    const [voiding] = await tx.select({ id: invoiceQboPushes.id }).from(invoiceQboPushes).where(and(
      eq(invoiceQboPushes.companyId, companyId), eq(invoiceQboPushes.invoiceId, id),
      inArray(invoiceQboPushes.operation, ["void", "update"]),
      or(eq(invoiceQboPushes.status, "pending"), eq(invoiceQboPushes.errorCode, "QBO_OUTCOME_UNKNOWN")))).limit(1);
    if (voiding) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    const now = new Date();
    const [updated] = await tx.update(invoices).set({ deliveryState: "sent", updatedAt: now })
      .where(scope(companyId, id)).returning();
    await tx.insert(invoiceEvents).values({
      companyId,
      invoiceId: id,
      revision: invoice.revision,
      kind: "marked_sent",
      actorId: user.id,
      detail: { method: input.method, note: input.note },
    });
    if (updated) await invoiceSourceSync(tx, updated, "deliver", user.id);
  });
  return readInvoice(companyId, id);
}
