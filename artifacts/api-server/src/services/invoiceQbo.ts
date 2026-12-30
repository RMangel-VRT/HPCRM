import { and, eq, inArray, sql } from "drizzle-orm";
import { invoices, invoiceEvents, invoiceQboPushes, invoiceSends, qboConnections, type Invoice } from "@workspace/db";
import { pushInvoiceSchema, voidInvoiceSchema } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { invoicePayload, propertyAddress, readInvoice } from "./invoiceReads";
import { invoiceQboContext } from "./invoiceReadiness";
import { buildInvoiceQboBody, dollarsCents, invoiceQboKeys, mergeQboItems, qboOwnerTag, usedQboItemMap } from "./invoiceQboBody";
import { coloradoDate } from "./estimatePdf";
import { qboRequest, isQboWriteEnabled } from "./qboClient";
import { capQboText, logQboDiagnostic, qboFaultSummary, qboNoReplySummary, qboUnexpectedReply, readQboReply,
  type QboDiagnostic } from "./qboDiagnostics";
import { invoiceBillTo } from "./invoiceBillTo";
import { setInvoiceStatus } from "./invoices";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { ensureIssuedInvoicePdf } from "./invoiceIssuedPdf";
import { createHash, randomUUID } from "node:crypto";
import { paymentMirrors } from "./invoicePaymentState";
import { acknowledgeInvoiceDriftSchema } from "@workspace/db/invoice-contracts";
import { lockVisitCompany } from "../lib/visitLocks";
import { assertNoOpenRevision } from "./invoicePushGuard";
import { invoiceWorkLocation } from "./invoiceWorkLocation";

const where = (companyId: string, id: string) => and(eq(invoices.companyId, companyId), eq(invoices.id, id));
const attemptWhere = (key: string) => eq(invoiceQboPushes.idempotencyKey, key);
type Raw = Record<string, any>;
type ItemMap = NonNullable<Invoice["qboItemMap"]>;
/** itemMap (RC2) is absent on claims made before it existed; those invoices stay unfrozen until the admin freeze. */
type Snapshot = { body: ReturnType<typeof buildInvoiceQboBody>; billTo: unknown; workLocation: unknown; itemMap?: ItemMap; ownerTag?: string };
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
const OUTCOME_UNKNOWN_MESSAGE = "QuickBooks may have received this invoice. Retry to look up the existing invoice; do not create another.";
const GENERIC_FAILURE_MESSAGE = "QuickBooks could not complete this operation. Check the invoice readiness and retry.";
class RemoteFailure extends InvoiceError {
  constructor(public code: string, public definitiveWriteRejection: boolean) { super(502, code); }
}
type Step = "lookup" | "create" | "update" | "void" | "read";
/** Diagnostics travel beside the unchanged error object, so classification,
 * status mapping and recovery never depend on QuickBooks wording. */
const diagnostics = new WeakMap<object, QboDiagnostic>();
const replies = new WeakMap<object, { status: number; tid: string | null; step: Step }>();
function noted<E>(error: E, diagnostic: QboDiagnostic, companyId: string, expected: Attempt): E {
  logQboDiagnostic({ companyId, invoiceId: expected.invoiceId, operation: expected.operation }, diagnostic);
  if (error && typeof error === "object" && !diagnostics.has(error)) diagnostics.set(error, diagnostic);
  return error;
}
/** QBO_INVALID_RESPONSE for a parsed, non-fault reply missing the expected data. */
function invalidReply(companyId: string, expected: Attempt, result: unknown, fallback: Step) {
  const error = new InvoiceError(502, "QBO_INVALID_RESPONSE");
  const reply = result && typeof result === "object" ? replies.get(result) : undefined;
  return reply ? noted(error, qboUnexpectedReply(reply, reply.step), companyId, expected)
    : noted(error, qboUnexpectedReply({ status: 200, tid: null }, fallback), companyId, expected);
}
async function remote(companyId: string, method: string, path: string, body: unknown, expected: Attempt, step: Step): Promise<Raw> {
  let response: Response;
  try {
    response = await qboRequest(companyId, method, path, body,
      { realmId: expected.qboRealmId!, environment: expected.qboEnvironment! });
  } catch (error) { throw noted(error, qboNoReplySummary(error, step), companyId, expected); }
  const reply = await readQboReply(response, step);
  if (reply.parseError) throw noted(new RemoteFailure("QBO_INVALID_RESPONSE", false), reply.diagnostic!, companyId, expected);
  const result = reply.body as Raw;
  if (!response.ok || result.Fault) {
    const codes = result.Fault?.Error?.map((e: Raw) => String(e.code)) ?? [];
    // Classification uses codes and status only; the bounded summary is diagnostic.
    throw noted(new RemoteFailure(codes.includes("5010") ? "QBO_STALE_OBJECT" : codes.includes("6140") ? "DOC_NUMBER_IN_USE" : "QBO_REQUEST_FAILED",
      method === "POST" && response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429),
    reply.diagnostic ?? qboFaultSummary(response, result, step), companyId, expected);
  }
  if (result && typeof result === "object") replies.set(result, { status: reply.status, tid: reply.tid, step });
  return result;
}
async function byNumber(companyId: string, number: string, expected: Attempt): Promise<Raw[]> {
  const result = await remote(companyId, "GET", `/query?query=${encodeURIComponent(`SELECT * FROM Invoice WHERE DocNumber = '${number}' MAXRESULTS 1000`)}`, undefined, expected, "lookup");
  if (!result.QueryResponse || (result.QueryResponse.Invoice !== undefined && !Array.isArray(result.QueryResponse.Invoice)))
    throw invalidReply(companyId, expected, result, "lookup");
  return result.QueryResponse.Invoice ?? [];
}
function owned(remote: Raw, snapshot: Snapshot) {
  const note: unknown = remote.PrivateNote;
  // QuickBooks may reformat readable text, so only the tag must survive. Claims saved without one match exactly.
  const noteOwned = typeof note === "string"
    && (snapshot.ownerTag ? note.trim().endsWith(snapshot.ownerTag) : note === snapshot.body.PrivateNote);
  return remote.DocNumber === snapshot.body.DocNumber && noteOwned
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
  const diagnostic = error && typeof error === "object" ? diagnostics.get(error) : undefined;
  const base = code === "QBO_OUTCOME_UNKNOWN" ? OUTCOME_UNKNOWN_MESSAGE : GENERIC_FAILURE_MESSAGE;
  // Unknown outcomes keep the safety warning first; diagnostics never replace it.
  const errorMessage = !diagnostic ? base
    : capQboText(code === "QBO_OUTCOME_UNKNOWN" ? `${OUTCOME_UNKNOWN_MESSAGE} ${diagnostic.summary}` : diagnostic.summary);
  await db.update(invoiceQboPushes).set({ status: "failed", errorCode: code, errorMessage, updatedAt: new Date() })
    .where(and(attemptWhere(key), sql`${invoiceQboPushes.status} <> 'succeeded'`));
  return new InvoiceError(error instanceof InvoiceError ? error.status : 502,
    error instanceof InvoiceError && ["DOC_NUMBER_IN_USE", "PUSH_RECOVERY_REQUIRED"].includes(error.error) ? error.error : code);
}

export async function pushInvoice(companyId: string, actorId: string | null, id: string, input: unknown) {
  const { acknowledgeWarnings } = pushInvoiceSchema.parse(input);
  const target = await readInvoice(companyId, id);
  if (target.status === "issued") return target;
  if (target.supersedesInvoiceId) return updateQboInvoice(companyId, actorId, id, acknowledgeWarnings);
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
    const qboCustomerId = context.owner?.qboCustomerId;
    if (!qboCustomerId) throw new InvoiceError(409, "CUSTOMER_NOT_LINKED");
    const body = buildInvoiceQboBody(detail, qboCustomerId, context.items, coloradoDate(new Date()));
    // RC2: the claim records the exact items this create posts to; issuance freezes them.
    const snapshot: Snapshot = { body, ownerTag: qboOwnerTag(id), itemMap: usedQboItemMap(invoiceQboKeys(detail), context.items), billTo: await invoiceBillTo(tx, companyId, context.customer),
      workLocation: invoiceWorkLocation(detail, detail.billsThrough ? detail.customerName : null, propertyAddress(context.customer)) };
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
      let raw = matches[0], created: Raw | undefined;
      if (!raw) {
        // No lookup result does NOT prove a timed-out create was never received.
        if (!claim.mayCreate) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
        writeStarted = true;
        created = await remote(companyId, "POST", `/invoice?requestid=${encodeURIComponent(qboRequestId(current.idempotencyKey))}`, snapshot.body, current, "create");
        raw = created.Invoice;
      }
      if (!raw || !owned(raw, snapshot)) throw invalidReply(companyId, current, created, "create");
      writeStarted = true;
      const mirrors = invoiceQboMirrors(raw, snapshot.body.DocNumber);
      const qboState = mirrors.totalCents - mirrors.taxCents === invoice.preTaxTotalCents ? "reconciled" : "mismatch";
      await tx.update(invoices).set({ ...mirrors, qboState, txnDate: snapshot.body.TxnDate, issuedAt: new Date(), issuedById: actorId,
        qboLastSyncedAt: new Date(), billToSnapshot: snapshot.billTo, workLocationSnapshot: snapshot.workLocation,
        qboItemMap: snapshot.itemMap ?? null }).where(where(companyId, id));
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
    eq(invoiceQboPushes.revision, invoice.revision), eq(invoiceQboPushes.operation, invoice.supersedesInvoiceId ? "update" : "create"),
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
/** QBO counts the encoded requestid toward its 50-character limit.
 * Hex stays URL-safe; the full durable key remains in our attempt record. */
export function qboRequestId(key: string, retry?: number): string {
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 40);
  return retry === undefined ? hash : `${hash}-${retry}`;
}
/** Replaces composition on the SAME remote Id. A committed request and stable
 * requestid survive timeout/rollback; retries never call the create path. */
export async function updateQboInvoice(companyId: string, actorId: string | null, id: string, acknowledgeWarnings = false) {
  const { attempt: claim, recovery } = await serialized(companyId, id, async (tx, invoice) => {
    if (invoice.supersedesInvoiceId && invoice.status === "issued" && invoice.qboState !== "drift") {
      const [completed] = await tx.select().from(invoiceQboPushes).where(and(
        attemptWhere(`inv:${id}:r${invoice.revision}:update`), eq(invoiceQboPushes.status, "succeeded")));
      if (completed) return { attempt: null, recovery: false };
    }
    const revision = !!invoice.supersedesInvoiceId && invoice.status === "draft";
    if ((!revision && invoice.status !== "issued") || !invoice.qboInvoiceId) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    if (!revision) await assertNoOpenRevision(tx, companyId, id);
    if (await unresolvedOperation(tx, companyId, id, "void")) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
    await assertNoSend(tx, companyId, id);
    const predecessor = revision ? requireInvoice((await tx.select().from(invoices)
      .where(where(companyId, invoice.supersedesInvoiceId!)).for("update"))[0]) : invoice;
    if (revision && predecessor.status !== "issued") throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    const issued = await requireIssuance(tx, companyId, predecessor);
    const pending = await unresolvedOperation(tx, companyId, id, "update");
    if (pending) { await connection(tx, companyId, pending); return { attempt: pending, recovery: true }; }
    // Payment polling can observe an accepted remote revision before local
    // promotion commits. Its durable attempt must remain recoverable even if
    // that observation now makes the predecessor paid.
    if (revision && predecessor.paymentState === "paid") throw new InvoiceError(409, "INVOICE_PAID");
    if (!revision && invoice.qboState !== "drift") throw new InvoiceError(409, "INVOICE_NOT_DRIFTED");
    const detail = await invoicePayload(tx, companyId, invoice);
    if (revision && !detail.pushReadiness.ready) throw new InvoiceError(409, detail.pushReadiness.problems[0].code);
    if (revision && detail.pushReadiness.warnings.length && !acknowledgeWarnings) throw new InvoiceError(409, "WARNINGS_NOT_ACKNOWLEDGED");
    const context = await invoiceQboContext(tx, companyId, invoice.customerId);
    const original = issued.requestSnapshot as Snapshot;
    if (!original?.body?.CustomerRef?.value) throw new InvoiceError(409, "QBO_ISSUANCE_NOT_VERIFIED");
    // RC2 rule 8: keys the invoice already posted keep their frozen item; only
    // keys new to it use current bindings. A revision inherits its predecessor's map.
    const frozen = (revision ? predecessor.qboItemMap ?? invoice.qboItemMap : invoice.qboItemMap) ?? null;
    const items = mergeQboItems(frozen, context.items);
    const built = buildInvoiceQboBody(detail, original.body.CustomerRef.value, items, invoice.txnDate!);
    const itemMap = usedQboItemMap(invoiceQboKeys(detail), items, frozen);
    const result = await remote(companyId, "GET", `/invoice/${encodeURIComponent(invoice.qboInvoiceId)}`, undefined, issued, "read");
    if (result.Invoice?.Id !== invoice.qboInvoiceId || typeof result.Invoice.SyncToken !== "string")
      throw invalidReply(companyId, issued, result, "read");
    if (revision) {
      const state = paymentMirrors(result.Invoice).paymentState;
      if (state === "paid") throw new InvoiceError(409, "INVOICE_PAID");
      if (state === "voided_in_qbo") throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
    }
    const { TxnDate: _date, ...composition } = built;
    const body = { ...composition, sparse: true, Id: invoice.qboInvoiceId, SyncToken: result.Invoice.SyncToken };
    const values = { companyId, invoiceId: id, revision: invoice.revision,
      operation: "update", idempotencyKey: revision ? `inv:${id}:r${invoice.revision}:update` : randomUUID(), status: "pending",
      qboRealmId: issued.qboRealmId, qboEnvironment: issued.qboEnvironment,
      errorCode: null, errorMessage: null, updatedAt: new Date(),
      requestSnapshot: { body, retry: 0, itemMap, billTo: invoice.billToSnapshot,
        // Only branch revisions fall back to the property address.
        workLocation: revision ? invoiceWorkLocation(detail, detail.billsThrough ? detail.customerName : null,
          detail.billsThrough ? propertyAddress(context.customer) : "")
          : invoice.workLocationSnapshot } };
    const attempt = (await tx.insert(invoiceQboPushes).values(values).onConflictDoUpdate({
      target: invoiceQboPushes.idempotencyKey, set: values }).returning())[0];
    return { attempt, recovery: false };
  });
  if (!claim) return readInvoice(companyId, id);
  let writeStarted = false;
  try {
    await serialized(companyId, id, async (tx, invoice) => {
      const [attempt] = await tx.select().from(invoiceQboPushes).where(attemptWhere(claim.idempotencyKey));
      if (attempt.status === "succeeded") return;
      const revision = !!invoice.supersedesInvoiceId && invoice.status === "draft";
      if ((!revision && invoice.status !== "issued") || !invoice.qboInvoiceId) throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
      if (!revision) await assertNoOpenRevision(tx, companyId, id);
      if (await unresolvedOperation(tx, companyId, id, "void")) throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
      await assertNoSend(tx, companyId, id);
      const predecessor = revision ? requireInvoice((await tx.select().from(invoices)
        .where(where(companyId, invoice.supersedesInvoiceId!)).for("update"))[0]) : invoice;
      if (revision && predecessor.status !== "issued") throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
      await requireIssuance(tx, companyId, predecessor);
      await connection(tx, companyId, attempt);
      let snapshot = attempt.requestSnapshot as { body: Raw; retry: number; billTo?: unknown; workLocation?: unknown; itemMap?: ItemMap };
      if (!snapshot?.body?.sparse || snapshot.body.Id !== invoice.qboInvoiceId || "TxnDate" in snapshot.body)
        throw new InvoiceError(409, "PUSH_RECOVERY_REQUIRED");
      let raw: Raw | undefined, updated: Raw | undefined;
      for (;;) {
        try {
          writeStarted = true;
          updated = await remote(companyId, "POST", `/invoice?requestid=${encodeURIComponent(qboRequestId(attempt.idempotencyKey, snapshot.retry))}`, snapshot.body, attempt, "update");
          raw = updated.Invoice;
          break;
        } catch (error) {
          if (!(error instanceof RemoteFailure) || error.code !== "QBO_STALE_OBJECT" || snapshot.retry >= 1) throw error;
          const fresh = await remote(companyId, "GET", `/invoice/${encodeURIComponent(invoice.qboInvoiceId)}`, undefined, attempt, "read");
          if (fresh.Invoice?.Id !== invoice.qboInvoiceId || typeof fresh.Invoice.SyncToken !== "string")
            throw invalidReply(companyId, attempt, fresh, "read");
          if (revision) {
            const state = paymentMirrors(fresh.Invoice).paymentState;
            if (state === "paid") throw new InvoiceError(409, "INVOICE_PAID");
            if (state === "voided_in_qbo") throw new InvoiceError(409, "INVOICE_NOT_ISSUED");
          }
          snapshot = { ...snapshot, body: { ...snapshot.body, SyncToken: fresh.Invoice.SyncToken }, retry: 1 };
          // Independently committed recovery evidence BEFORE the second write;
          // attempt row is not locked by this transaction.
          await db.update(invoiceQboPushes).set({ requestSnapshot: snapshot, updatedAt: new Date() }).where(attemptWhere(attempt.idempotencyKey));
        }
      }
      if (!raw || raw.Id !== invoice.qboInvoiceId) throw invalidReply(companyId, attempt, updated, "update");
      const mirrors = invoiceQboMirrors(raw, `${invoice.invoicePrefix}-${invoice.invoiceSeq}`);
      const payment = paymentMirrors(raw), now = new Date();
      await tx.update(invoices).set({ ...mirrors, ...payment, qboObservedSyncToken: mirrors.qboSyncToken,
        paidAt: payment.paymentState === "paid" ? invoice.paidAt ?? now : null,
        // RC2: store the merged map this update posted with; older claims keep the existing map.
        ...(snapshot.itemMap ? { qboItemMap: snapshot.itemMap } : {}),
        qboState: mirrors.totalCents - mirrors.taxCents === invoice.preTaxTotalCents ? "reconciled" : "mismatch",
        ...(revision ? { issuedAt: now, issuedById: actorId, billToSnapshot: snapshot.billTo, workLocationSnapshot: snapshot.workLocation } : {}),
        qboLastSyncedAt: now, updatedAt: now }).where(where(companyId, id));
      if (revision) {
        await setInvoiceStatus(tx, companyId, predecessor.id, "superseded");
        await setInvoiceStatus(tx, companyId, id, "issued");
        await invoiceSourceSync(tx, invoice, "issue", actorId);
        await tx.insert(invoiceEvents).values({ companyId, invoiceId: predecessor.id, revision: predecessor.revision,
          actorId, kind: "superseded", detail: { revisionId: id } });
      }
      if (payment.paymentState !== invoice.paymentState) await tx.insert(invoiceEvents).values({
        companyId, invoiceId: id, revision: invoice.revision, kind: "payment_state_changed",
        detail: { from: invoice.paymentState, to: payment.paymentState, totalCents: payment.totalCents, balanceCents: payment.balanceCents } });
      await tx.update(invoiceQboPushes).set({ status: "succeeded", errorCode: null, errorMessage: null, updatedAt: now }).where(attemptWhere(attempt.idempotencyKey));
      await tx.insert(invoiceEvents).values({ companyId, invoiceId: id, revision: invoice.revision, actorId, kind: revision ? "revision_issued" : "repushed",
        detail: { qboInvoiceId: invoice.qboInvoiceId, syncToken: mirrors.qboSyncToken } });
    });
  } catch (error) { throw await failed(claim.idempotencyKey, error, writeStarted, recovery); }
  try { await ensureIssuedInvoicePdf(companyId, id); } catch { /* retryable after atomic promotion */ }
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
      eq(invoiceQboPushes.operation, invoice.supersedesInvoiceId ? "update" : "create"), eq(invoiceQboPushes.status, "succeeded")));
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
    await assertNoOpenRevision(tx, companyId, id);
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
        const result = await remote(companyId, "GET", `/invoice/${encodeURIComponent(invoice.qboInvoiceId!)}`, undefined, claim, "read");
        if (result.Invoice?.Id !== invoice.qboInvoiceId || typeof result.Invoice?.SyncToken !== "string") throw invalidReply(companyId, claim, result, "read");
        return result.Invoice;
      };
      let current = await fetchCurrent();
      for (let retry = 0; ; retry++) {
        try {
          const result = await remote(companyId, "POST", `/invoice?operation=void&requestid=${encodeURIComponent(qboRequestId(claim.idempotencyKey))}`,
            { Id: invoice.qboInvoiceId, SyncToken: current.SyncToken }, claim, "void");
          if (result.Invoice?.Id !== invoice.qboInvoiceId) throw invalidReply(companyId, claim, result, "void");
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
