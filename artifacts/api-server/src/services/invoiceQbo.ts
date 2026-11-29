import { and, eq, inArray, sql } from "drizzle-orm";
import { invoices, invoiceEvents, invoiceQboPushes, invoiceSends, qboConnections, type Invoice } from "@workspace/db";
import { pushInvoiceSchema, voidInvoiceSchema } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { invoicePayload, propertyAddress, readInvoice } from "./invoiceReads";
import { invoiceQboContext } from "./invoiceReadiness";
import { buildInvoiceQboBody, dollarsCents } from "./invoiceQboBody";
import { coloradoDate } from "./estimatePdf";
import { qboRequest, isQboWriteEnabled } from "./qboClient";
import { invoiceBillTo } from "./invoiceBillTo";
import { setInvoiceStatus } from "./invoices";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { ensureIssuedInvoicePdf } from "./invoiceIssuedPdf";
import { randomUUID } from "node:crypto";
import { paymentMirrors } from "./invoicePaymentState";
import { acknowledgeInvoiceDriftSchema } from "@workspace/db/invoice-contracts";
import { lockVisitCompany } from "../lib/visitLocks";

const where = (companyId: string, id: string) => and(eq(invoices.companyId, companyId), eq(invoices.id, id));
const attemptWhere = (key: string) => eq(invoiceQboPushes.idempotencyKey, key);
type Raw = Record<string, any>;
type Snapshot = { body: ReturnType<typeof buildInvoiceQboBody>; billTo: unknown; workLocation: unknown };
type Attempt = typeof invoiceQboPushes.$inferSelect;
async function serialized<T>(companyId: string, id: string, work: (tx: AppTransaction, invoice: Invoice) => Promise<T>) {
  return db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    // Order is company then invoice everywhere in this service. Draft edits take
    // only the invoice lock; OAuth refresh is deliberately NOT transaction-bound.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`qbo-invoices:${companyId}`},0))`);
    const invoice = requireInvoice((await tx.select().from(invoices).where(where(companyId, id)).for("update"))[0]);
    return work(tx, invoice);
  });
}
async function connection(tx: AppTransaction, companyId: string, attempt?: Attempt) {
  const [conn] = await tx.select().from(qboConnections).where(eq(qboConnections.companyId, companyId));
  if (conn?.status !== "connected") throw new InvoiceError(409, "QBO_NOT_CONNECTED");
  if (process.env.NODE_ENV === "development" && conn.environment !== "sandbox")
    throw new InvoiceError(409, "QBO_SANDBOX_REQUIRED");
  if (!await isQboWriteEnabled(companyId, tx)) throw new InvoiceError(409, "QBO_WRITE_OFF");
  if (attempt && (attempt.qboRealmId !== conn.realmId || attempt.qboEnvironment !== conn.environment))
    throw new InvoiceError(409, "QBO_COMPANY_CHANGED");
  return conn;
}
class RemoteFailure extends InvoiceError {
  constructor(public code: string, public definitiveWriteRejection: boolean) { super(502, code); }
}
async function remote(companyId: string, method: string, path: string, body: unknown, expected: Attempt): Promise<Raw> {
  const response = await qboRequest(companyId, method, path, body,
    { realmId: expected.qboRealmId!, environment: expected.qboEnvironment! });
  let result: Raw;
  try { result = await response.json() as Raw; } catch { throw new RemoteFailure("QBO_INVALID_RESPONSE", false); }
  if (!response.ok || result.Fault) {
    const codes = result.Fault?.Error?.map((e: Raw) => String(e.code)) ?? [];
    // Never expose raw remote detail/messages/customer data.
    throw new RemoteFailure(codes.includes("5010") ? "QBO_STALE_OBJECT" : codes.includes("6140") ? "DOC_NUMBER_IN_USE" : "QBO_REQUEST_FAILED",
      method === "POST" && response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429);
  }
  return result;
}
async function byNumber(companyId: string, number: string, expected: Attempt): Promise<Raw[]> {
  const result = await remote(companyId, "GET", `/query?query=${encodeURIComponent(`SELECT * FROM Invoice WHERE DocNumber = '${number}' MAXRESULTS 1000`)}`, undefined, expected);
  if (!result.QueryResponse || (result.QueryResponse.Invoice !== undefined && !Array.isArray(result.QueryResponse.Invoice)))
    throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  return result.QueryResponse.Invoice ?? [];
}
function owned(remote: Raw, snapshot: Snapshot) {
  return remote.DocNumber === snapshot.body.DocNumber && remote.PrivateNote === snapshot.body.PrivateNote
    && remote.CustomerRef?.value === snapshot.body.CustomerRef.value;
}
export function invoiceQboMirrors(raw: Raw, expectedNumber: string) {
  if (typeof raw.Id !== "string" || !raw.Id || typeof raw.SyncToken !== "string" || raw.DocNumber !== expectedNumber)
    throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  const taxCents = dollarsCents(raw.TxnTaxDetail?.TotalTax ?? 0);
  const totalCents = dollarsCents(raw.TotalAmt), balanceCents = dollarsCents(raw.Balance);
  if (taxCents > totalCents || (raw.DueDate != null && !/^\d{4}-\d{2}-\d{2}$/.test(raw.DueDate)))
    throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  return { qboInvoiceId: raw.Id as string, qboSyncToken: raw.SyncToken as string, qboDocNumber: raw.DocNumber as string,
    taxCents, totalCents, balanceCents, dueDate: (raw.DueDate ?? null) as string | null,
    termsLabel: typeof raw.SalesTermRef?.name === "string" ? raw.SalesTermRef.name as string : null };
}
async function failed(key: string, error: unknown, writeStarted: boolean, lookupOnly = false) {
  const known = error instanceof RemoteFailure && error.definitiveWriteRejection;
  const safe = error instanceof InvoiceError ? error.error : "QBO_REQUEST_FAILED";
  // A failed recovery GET says nothing about the preceding POST. Once a claim
  // is lookup-only, no failure on that path can turn it into a fresh create.
  const code = lookupOnly || (writeStarted && !known) ? "QBO_OUTCOME_UNKNOWN" : safe;
  await db.update(invoiceQboPushes).set({ status: "failed", errorCode: code,
    errorMessage: code === "QBO_OUTCOME_UNKNOWN"
      ? "QuickBooks may have received this invoice. Retry to look up the existing invoice; do not create another."
      : "QuickBooks could not complete this operation. Check the invoice readiness and retry.", updatedAt: new Date() })
    .where(and(attemptWhere(key), sql`${invoiceQboPushes.status} <> 'succeeded'`));
  return new InvoiceError(error instanceof InvoiceError ? error.status : 502,
    error instanceof InvoiceError && ["DOC_NUMBER_IN_USE", "PUSH_RECOVERY_REQUIRED"].includes(error.error) ? error.error : code);
}

export async function pushInvoice(companyId: string, actorId: string | null, id: string, input: unknown) {
  const { acknowledgeWarnings } = pushInvoiceSchema.parse(input);
  // Claim commits BEFORE the transaction containing the remote write. A rollback,
  // lost response, process exit or invalid read-back can never erase this evidence.
  const claim = await serialized(companyId, id, async (tx, invoice) => {
    if (invoice.status === "issued") return null;
    if (invoice.status !== "draft") throw new InvoiceError(409, "INVOICE_NOT_DRAFT");
    const key = `inv:${id}:r${invoice.revision}:create`;
    const [prior] = await tx.select().from(invoiceQboPushes).where(attemptWhere(key));
    if (prior && (prior.status !== "failed" || prior.errorCode === "QBO_OUTCOME_UNKNOWN")) {
      await connection(tx, companyId, prior);
      return { attempt: prior, mayCreate: false };
    }
    const detail = await invoicePayload(tx, companyId, invoice);
    if (!detail.pushReadiness.ready) throw new InvoiceError(409, detail.pushReadiness.problems[0].code);
    if (detail.pushReadiness.warnings.length && !acknowledgeWarnings) throw new InvoiceError(409, "WARNINGS_NOT_ACKNOWLEDGED");
    const context = await invoiceQboContext(tx, companyId, invoice.customerId);
    const conn = await connection(tx, companyId);
    const body = buildInvoiceQboBody(detail, context.customer.qboCustomerId!, context.items, coloradoDate(new Date()));
    const snapshot: Snapshot = { body, billTo: await invoiceBillTo(tx, companyId, context.customer),
      workLocation: { name: detail.workLocationLabel?.trim() || "",
        address: detail.workLocationDescription?.trim() || (!detail.workLocationLabel?.trim() ? propertyAddress(context.customer) : "") } };
    const values = { companyId, invoiceId: id, revision: invoice.revision, operation: "create", idempotencyKey: key,
      status: "pending", errorCode: null, errorMessage: null, requestSnapshot: snapshot, qboRealmId: conn.realmId, qboEnvironment: conn.environment, updatedAt: new Date() };
    const [attempt] = await tx.insert(invoiceQboPushes).values(values).onConflictDoUpdate({
      target: invoiceQboPushes.idempotencyKey, set: values }).returning();
    return { attempt, mayCreate: true };
  });
  if (!claim) return readInvoice(companyId, id);
  let writeStarted = false;
  try {
    await serialized(companyId, id, async (tx, invoice) => {
      if (invoice.status === "issued") return;
      if (invoice.status !== "draft") throw new InvoiceError(409, "INVOICE_NOT_DRAFT");
      const [current] = await tx.select().from(invoiceQboPushes).where(attemptWhere(claim.attempt.idempotencyKey));
      await connection(tx, companyId, current);
      const snapshot = current.requestSnapshot as Snapshot;
      if (!snapshot?.body) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
      const matches = await byNumber(companyId, snapshot.body.DocNumber, current);
      if (matches.some(r => !owned(r, snapshot)) || matches.length > 1) throw new InvoiceError(409, "DOC_NUMBER_IN_USE");
      let raw = matches[0];
      if (!raw) {
        // No lookup result does NOT prove a timed-out create was never received.
        if (!claim.mayCreate) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
        writeStarted = true;
        const result = await remote(companyId, "POST", `/invoice?requestid=${encodeURIComponent(current.idempotencyKey)}`, snapshot.body, current);
        raw = result.Invoice;
      }
      if (!raw || !owned(raw, snapshot)) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
      writeStarted = true;
      const mirrors = invoiceQboMirrors(raw, snapshot.body.DocNumber);
      const qboState = mirrors.totalCents - mirrors.taxCents === invoice.preTaxTotalCents ? "reconciled" : "mismatch";
      await tx.update(invoices).set({ ...mirrors, qboState, txnDate: snapshot.body.TxnDate, issuedAt: new Date(), issuedById: actorId,
        qboLastSyncedAt: new Date(), billToSnapshot: snapshot.billTo, workLocationSnapshot: snapshot.workLocation }).where(where(companyId, id));
      await setInvoiceStatus(tx, companyId, id, "issued");
      await invoiceSourceSync(tx, invoice, "issue", actorId);
      await tx.update(invoiceQboPushes).set({ status: "succeeded", errorCode: null, errorMessage: null, updatedAt: new Date() }).where(attemptWhere(current.idempotencyKey));
      await tx.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: invoice.revision, actorId, kind: "pushed",
        detail: { crmPreTaxCents: invoice.preTaxTotalCents, qboPreTaxCents: mirrors.totalCents - mirrors.taxCents, taxCents: mirrors.taxCents, totalCents: mirrors.totalCents, qboState } });
    });
  } catch (error) {
    // A recovery attempt must retain uncertainty even when its read fails.
    if (!claim.mayCreate) writeStarted = true;
    throw await failed(claim.attempt.idempotencyKey, error, writeStarted, !claim.mayCreate);
  }
  // PDF is a separate, retryable operation after atomic issuance.
  try { await ensureIssuedInvoicePdf(companyId, id); } catch { /* invoice remains issued; UI offers Make PDF */ }
  return readInvoice(companyId, id);
}

async function requireIssuance(tx: AppTransaction, companyId: string, invoice: Invoice) {
  const [issued] = await tx.select().from(invoiceQboPushes).where(and(
    eq(invoiceQboPushes.companyId, companyId), eq(invoiceQboPushes.invoiceId, invoice.id),
    eq(invoiceQboPushes.revision, invoice.revision), eq(invoiceQboPushes.operation, "create"),
    eq(invoiceQboPushes.status, "succeeded")));
  if (!issued?.qboRealmId || !issued.qboEnvironment) throw new InvoiceError(409, "QBO_ISSUANCE_NOT_VERIFIED");
  await connection(tx, companyId, issued);
  return issued;
}
async function unresolvedOperation(tx: AppTransaction, companyId: string, id: string, operation: "update" | "void") {
  const attempts = await tx.select().from(invoiceQboPushes).where(and(
    eq(invoiceQboPushes.companyId, companyId), eq(invoiceQboPushes.invoiceId, id), eq(invoiceQboPushes.operation, operation)));
  return attempts.find(a => a.status === "pending" || (a.status === "failed" && a.errorCode === "QBO_OUTCOME_UNKNOWN"));
}
async function assertNoSend(tx: AppTransaction, companyId: string, id: string) {
  const [sending] = await tx.select({ id: invoiceSends.id }).from(invoiceSends).where(and(
    eq(invoiceSends.companyId, companyId), eq(invoiceSends.invoiceId, id), inArray(invoiceSends.status, ["pending", "uncertain"]))).limit(1);
  if (sending) throw new InvoiceError(409, "INVOICE_EMAIL_IN_PROGRESS");
}
/** Replaces composition on the SAME remote Id. A committed request and stable
 * requestid survive timeout/rollback; retries never call the create path. */
export async function updateQboInvoice(companyId: string, actorId: string | null, id: string) {
  const { attempt: claim, recovery } = await serialized(companyId, id, async (tx, invoice) => {
    if (invoice.status !== "issued" || !invoice.qboInvoiceId) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    if (await unresolvedOperation(tx, companyId, id, "void")) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
    await assertNoSend(tx, companyId, id);
    const issued = await requireIssuance(tx, companyId, invoice);
    const pending = await unresolvedOperation(tx, companyId, id, "update");
    if (pending) { await connection(tx, companyId, pending); return { attempt: pending, recovery: true }; }
    if (invoice.qboState !== "drift") throw new InvoiceError(409, "INVOICE_NOT_DRIFTED");
    const detail = await invoicePayload(tx, companyId, invoice);
    const context = await invoiceQboContext(tx, companyId, invoice.customerId);
    const original = issued.requestSnapshot as Snapshot;
    if (!original?.body?.CustomerRef?.value) throw new InvoiceError(409, "QBO_ISSUANCE_NOT_VERIFIED");
    const built = buildInvoiceQboBody(detail, original.body.CustomerRef.value, context.items, invoice.txnDate!);
    const result = await remote(companyId, "GET", `/invoice/${encodeURIComponent(invoice.qboInvoiceId)}`, undefined, issued);
    if (result.Invoice?.Id !== invoice.qboInvoiceId || typeof result.Invoice.SyncToken !== "string")
      throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
    const { TxnDate: _date, ...composition } = built;
    const body = { ...composition, sparse: true, Id: invoice.qboInvoiceId, SyncToken: result.Invoice.SyncToken };
    const attempt = (await tx.insert(invoiceQboPushes).values({ companyId, invoiceId: id, revision: invoice.revision,
      operation: "update", idempotencyKey: randomUUID(), status: "pending",
      qboRealmId: issued.qboRealmId, qboEnvironment: issued.qboEnvironment,
      requestSnapshot: { body, retry: 0 } }).returning())[0];
    return { attempt, recovery: false };
  });
  let writeStarted = false;
  try {
    await serialized(companyId, id, async (tx, invoice) => {
      const [attempt] = await tx.select().from(invoiceQboPushes).where(attemptWhere(claim.idempotencyKey));
      if (attempt.status === "succeeded") return;
      if (invoice.status !== "issued" || !invoice.qboInvoiceId) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
      if (await unresolvedOperation(tx, companyId, id, "void")) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
      await assertNoSend(tx, companyId, id);
      await requireIssuance(tx, companyId, invoice);
      await connection(tx, companyId, attempt);
      let snapshot = attempt.requestSnapshot as { body: Raw; retry: number };
      if (!snapshot?.body?.sparse || snapshot.body.Id !== invoice.qboInvoiceId || "TxnDate" in snapshot.body)
        throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
      let raw: Raw | undefined;
      for (;;) {
        try {
          writeStarted = true;
          const result = await remote(companyId, "POST", `/invoice?requestid=${attempt.idempotencyKey}-${snapshot.retry}`, snapshot.body, attempt);
          raw = result.Invoice;
          break;
        } catch (error) {
          if (!(error instanceof RemoteFailure) || error.code !== "QBO_STALE_OBJECT" || snapshot.retry >= 1) throw error;
          const fresh = await remote(companyId, "GET", `/invoice/${encodeURIComponent(invoice.qboInvoiceId)}`, undefined, attempt);
          if (fresh.Invoice?.Id !== invoice.qboInvoiceId || typeof fresh.Invoice.SyncToken !== "string")
            throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
          snapshot = { body: { ...snapshot.body, SyncToken: fresh.Invoice.SyncToken }, retry: 1 };
          // Independently committed recovery evidence BEFORE the second write;
          // attempt row is not locked by this transaction.
          await db.update(invoiceQboPushes).set({ requestSnapshot: snapshot, updatedAt: new Date() }).where(attemptWhere(attempt.idempotencyKey));
        }
      }
      if (!raw || raw.Id !== invoice.qboInvoiceId) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
      const mirrors = invoiceQboMirrors(raw, `${invoice.invoicePrefix}-${invoice.invoiceSeq}`);
      const payment = paymentMirrors(raw), now = new Date();
      await tx.update(invoices).set({ ...mirrors, ...payment, qboObservedSyncToken: mirrors.qboSyncToken,
        paidAt: payment.paymentState === "paid" ? invoice.paidAt ?? now : null,
        qboState: "reconciled", qboLastSyncedAt: now, updatedAt: now }).where(where(companyId, id));
      if (payment.paymentState !== invoice.paymentState) await tx.insert(invoiceEvents).values({
        companyId, invoiceId: id, revision: invoice.revision, kind: "payment_state_changed",
        detail: { from: invoice.paymentState, to: payment.paymentState, totalCents: payment.totalCents, balanceCents: payment.balanceCents } });
      await tx.update(invoiceQboPushes).set({ status: "succeeded", errorCode: null, errorMessage: null, updatedAt: now }).where(attemptWhere(attempt.idempotencyKey));
      await tx.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: invoice.revision, actorId, kind: "repushed",
        detail: { qboInvoiceId: invoice.qboInvoiceId, syncToken: mirrors.qboSyncToken } });
    });
  } catch (error) { throw await failed(claim.idempotencyKey, error, writeStarted, recovery); }
  return readInvoice(companyId, id);
}
export async function acknowledgeInvoiceDrift(companyId: string, actorId: string, id: string, input: unknown) {
  const { note } = acknowledgeInvoiceDriftSchema.parse(input);
  await serialized(companyId, id, async (tx, invoice) => {
    if (invoice.status !== "issued" || invoice.qboState !== "drift" || !invoice.qboObservedSyncToken)
      throw new InvoiceError(409, "INVOICE_NOT_DRIFTED");
    if (await unresolvedOperation(tx, companyId, id, "update")) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
    // Acknowledgement is local; reads stay available when the write flag is off.
    const [conn] = await tx.select().from(qboConnections).where(eq(qboConnections.companyId, companyId));
    const [issued] = await tx.select().from(invoiceQboPushes).where(and(eq(invoiceQboPushes.companyId, companyId),
      eq(invoiceQboPushes.invoiceId, id), eq(invoiceQboPushes.revision, invoice.revision),
      eq(invoiceQboPushes.operation, "create"), eq(invoiceQboPushes.status, "succeeded")));
    if (conn?.status !== "connected") throw new InvoiceError(409, "QBO_NOT_CONNECTED");
    if (!issued || issued.qboRealmId !== conn.realmId || issued.qboEnvironment !== conn.environment)
      throw new InvoiceError(409, "QBO_COMPANY_CHANGED");
    await tx.update(invoices).set({ qboSyncToken: invoice.qboObservedSyncToken, qboState: "reconciled", updatedAt: new Date() }).where(where(companyId, id));
    await tx.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: invoice.revision, actorId,
      kind: "drift_acknowledged", detail: { note, syncToken: invoice.qboObservedSyncToken } });
  });
  return readInvoice(companyId, id);
}
export async function voidInvoice(companyId: string, actorId: string | null, id: string, input: unknown) {
  const { reason } = voidInvoiceSchema.parse(input);
  const claim = await serialized(companyId, id, async (tx, invoice) => {
    if (invoice.status === "void") return null;
    if (invoice.status !== "issued" || !invoice.qboInvoiceId) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    if (await unresolvedOperation(tx, companyId, id, "update")) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
    const [sending] = await tx.select({ id: invoiceSends.id }).from(invoiceSends).where(and(
      eq(invoiceSends.companyId, companyId), eq(invoiceSends.invoiceId, id), inArray(invoiceSends.status, ["pending", "uncertain"]))).limit(1);
    if (sending) throw new InvoiceError(409, "INVOICE_EMAIL_IN_PROGRESS");
    // IDs are realm-local. A new void must inherit the successful issuance's
    // company identity, never the identity of a newly connected realm.
    const issued = await requireIssuance(tx, companyId, invoice);
    const key = `inv:${id}:r${invoice.revision}:void`;
    const [old] = await tx.select().from(invoiceQboPushes).where(attemptWhere(key));
    if (old) { await connection(tx, companyId, old); return old; }
    return (await tx.insert(invoiceQboPushes).values({ companyId, invoiceId: id, revision: invoice.revision, operation: "void",
      idempotencyKey: key, status: "pending", qboRealmId: issued.qboRealmId, qboEnvironment: issued.qboEnvironment, requestSnapshot: { reason } }).returning())[0];
  });
  if (!claim) return readInvoice(companyId, id);
  try {
    await serialized(companyId, id, async (tx, invoice) => {
      if (invoice.status === "void") return;
      if (invoice.status !== "issued" || !invoice.qboInvoiceId) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
      if (await unresolvedOperation(tx, companyId, id, "update")) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
      await requireIssuance(tx, companyId, invoice);
      await connection(tx, companyId, claim);
      const fetchCurrent = async () => {
        const result = await remote(companyId, "GET", `/invoice/${encodeURIComponent(invoice.qboInvoiceId!)}`, undefined, claim);
        if (result.Invoice?.Id !== invoice.qboInvoiceId || typeof result.Invoice?.SyncToken !== "string") throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
        return result.Invoice;
      };
      let current = await fetchCurrent();
      for (let retry = 0; ; retry++) {
        try {
          const result = await remote(companyId, "POST", `/invoice?operation=void&requestid=${encodeURIComponent(claim.idempotencyKey)}`,
            { Id: invoice.qboInvoiceId, SyncToken: current.SyncToken }, claim);
          if (result.Invoice?.Id !== invoice.qboInvoiceId) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
          break;
        } catch (error) {
          if (!(error instanceof RemoteFailure) || error.code !== "QBO_STALE_OBJECT" || retry > 0) throw error;
          current = await fetchCurrent();
        }
      }
      await setInvoiceStatus(tx, companyId, id, "void");
      await invoiceSourceSync(tx, invoice, "void", actorId);
      await tx.update(invoiceQboPushes).set({ status: "succeeded", errorCode: null, errorMessage: null, updatedAt: new Date() }).where(attemptWhere(claim.idempotencyKey));
      await tx.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: invoice.revision, actorId, kind: "voided",
        detail: { reason: (claim.requestSnapshot as { reason: string }).reason } });
    });
  } catch (error) { throw await failed(claim.idempotencyKey, error, true); }
  return readInvoice(companyId, id);
}
