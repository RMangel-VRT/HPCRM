import { and, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { invoices, invoiceEvents, invoiceQboPushes, invoicePaymentPulls, qboConnections } from "@workspace/db";
import type { InvoicePaymentPullDto } from "@workspace/db/invoice-contracts";
import { db } from "../db";
import { logger } from "../lib/logger";
import { qboRequest } from "./qboClient";
import { logQboDiagnostic, qboNoReplySummary, readQboReply } from "./qboDiagnostics";
import { InvoiceError } from "./invoiceErrors";
import { isInvoiceCenterEnabled } from "./invoiceFeature";
import { paymentMirrors } from "./invoicePaymentState";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { lockVisitCompany } from "../lib/visitLocks";

export const PAYMENT_PULL_INTERVAL = 6 * 60 * 60_000;
export const PAYMENT_PULL_STALE = 15 * 60_000;
const flights = new Map<string, Promise<{ skipped: boolean }>>();
export async function paymentPullStatus(companyId: string): Promise<InvoicePaymentPullDto> {
  const [row] = await db.select().from(invoicePaymentPulls).where(eq(invoicePaymentPulls.companyId, companyId));
  return { lastCheckedAt: row?.lastCheckedAt.toISOString() ?? null, running: flights.has(companyId) };
}
/** Shared with every invoice QBO writer. OAuth refresh deliberately uses its own
 * connection; only invoice mirrors/events/timing join this transaction. */
export function pullPayments(companyId: string, staleOnly = false): Promise<{ skipped: boolean }> {
  const existing = flights.get(companyId);
  if (existing) return existing;
  const run = (async () => {
    if (!await isInvoiceCenterEnabled(companyId)) return { skipped: true };
    return db.transaction(async tx => {
      await lockVisitCompany(tx, companyId);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`qbo-invoices:${companyId}`},0))`);
      const [conn] = await tx.select().from(qboConnections).where(eq(qboConnections.companyId, companyId));
      if (conn?.status !== "connected") return { skipped: true };
      const [last] = await tx.select().from(invoicePaymentPulls).where(eq(invoicePaymentPulls.companyId, companyId));
      if (staleOnly && last && Date.now() - last.lastCheckedAt.getTime() <= PAYMENT_PULL_STALE) return { skipped: true };
      const startedAt = new Date(), cutoff = new Date(startedAt.getTime() - 30 * 86400_000);
      const candidates = await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId),
        eq(invoices.status, "issued"), isNotNull(invoices.qboInvoiceId), ne(invoices.paymentState, "voided_in_qbo"),
        or(ne(invoices.paymentState, "paid"), sql`${invoices.updatedAt} >= ${cutoff}`,
          sql`${invoices.paidAt} >= ${cutoff}`)));
      // IDs are realm-local. A reconnect must never read another company's ID as ours.
      const issued = candidates.length ? await tx.select().from(invoiceQboPushes).where(and(
        eq(invoiceQboPushes.companyId, companyId), inArray(invoiceQboPushes.operation, ["create", "update"]),
        eq(invoiceQboPushes.status, "succeeded"), inArray(invoiceQboPushes.invoiceId, candidates.map(i => i.id)))) : [];
      const eligible = candidates.filter(i => issued.some(a => a.invoiceId === i.id && a.revision === i.revision &&
        a.operation === (i.supersedesInvoiceId ? "update" : "create") &&
        a.qboRealmId === conn.realmId && a.qboEnvironment === conn.environment));
      for (let offset = 0; offset < eligible.length; offset += 200) {
        const batch = eligible.slice(offset, offset + 200);
        const ids = [...new Set(batch.map(i => i.qboInvoiceId!))];
        if (ids.some(id => !/^[A-Za-z0-9_-]+$/.test(id))) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
        // QBO supports whole-entity selection only; keep the mirror projection local.
        const query = `SELECT * FROM Invoice WHERE Id IN (${ids.map(id => `'${id}'`).join(",")}) MAXRESULTS 200`;
        const context = { companyId, operation: "payment_check", invoiceIds: batch.map(i => i.id) };
        let response: Response;
        try { response = await qboRequest(companyId, "GET", `/query?query=${encodeURIComponent(query)}`, undefined, conn); }
        catch (error) { logQboDiagnostic(context, qboNoReplySummary(error, "payment_check")); throw error; }
        // Diagnostics are log-only; codes and thrown types stay exactly as before.
        const reply = await readQboReply(response, "payment_check");
        if (reply.diagnostic) logQboDiagnostic(context, reply.diagnostic);
        if (!response.ok) throw new InvoiceError(502, "QBO_REQUEST_FAILED");
        if (reply.parseError) throw reply.parseError;
        const body = reply.body as { Fault?: unknown; QueryResponse?: { Invoice?: Record<string, unknown>[] } };
        if (body.Fault || !body.QueryResponse || (body.QueryResponse.Invoice !== undefined && !Array.isArray(body.QueryResponse.Invoice)))
          throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
        const records = new Map<string, Record<string, unknown>>();
        for (const raw of body.QueryResponse.Invoice ?? []) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
          const projected = { Id: raw.Id, SyncToken: raw.SyncToken, TotalAmt: raw.TotalAmt, Balance: raw.Balance, DueDate: raw.DueDate };
          paymentMirrors(projected);
          if (!ids.includes(String(projected.Id)) || records.has(String(projected.Id))) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
          records.set(String(projected.Id), projected);
        }
        for (const old of batch) {
          // Lock after acquiring remote facts; company gate excludes all QBO writers.
          const [invoice] = await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.id, old.id))).for("update");
          const predicate = and(eq(invoices.companyId, companyId), eq(invoices.id, old.id));
          const event = async (kind: string, detail: unknown) => tx.insert(invoiceEvents).values({
            companyId, invoiceId: invoice.id, revision: invoice.revision, kind, detail });
          const raw = records.get(invoice.qboInvoiceId!);
          if (!raw) {
            const [missing] = invoice.qboState === "error" ? await tx.select({ id: invoiceEvents.id }).from(invoiceEvents)
              .where(and(eq(invoiceEvents.companyId, companyId), eq(invoiceEvents.invoiceId, invoice.id),
                eq(invoiceEvents.kind, "missing_in_qbo"))).limit(1) : [];
            if (!missing) await event("missing_in_qbo", { qboInvoiceId: invoice.qboInvoiceId });
            await tx.update(invoices).set({ qboState: "error", qboLastSyncedAt: startedAt,
              ...(invoice.qboState !== "error" ? { updatedAt: startedAt } : {}) }).where(predicate);
            continue;
          }
          const mirrors = paymentMirrors(raw), changed = invoice.paymentState !== mirrors.paymentState;
          const drift = raw.SyncToken !== invoice.qboSyncToken;
          const newDrift = drift && (invoice.qboState !== "drift" || invoice.qboObservedSyncToken !== raw.SyncToken);
          if (changed) await event("payment_state_changed", { from: invoice.paymentState, to: mirrors.paymentState,
            totalCents: mirrors.totalCents, balanceCents: mirrors.balanceCents });
          if (newDrift)
            await event("drift_detected", { knownSyncToken: invoice.qboSyncToken, observedSyncToken: raw.SyncToken });
          await tx.update(invoices).set({ ...mirrors, qboLastSyncedAt: startedAt,
            qboObservedSyncToken: raw.SyncToken as string,
            paidAt: mirrors.paymentState === "paid" ? invoice.paidAt ?? startedAt : null,
            ...(drift ? { qboState: "drift" as const } : invoice.qboState === "error" ? { qboState: "reconciled" as const } : {}),
            // Unchanged polls must not keep paid invoices in the reversal window forever.
            ...(changed || newDrift ? { updatedAt: startedAt } : {}),
          }).where(predicate);
          await invoiceSourceSync(tx, invoice, "payment");
        }
      }
      // Do not commit observations from a replaced/disconnected realm.
      const [current] = await tx.select().from(qboConnections).where(eq(qboConnections.companyId, companyId)).for("share");
      if (!current || current.status !== "connected" || current.realmId !== conn.realmId || current.environment !== conn.environment ||
        current.connectedAt.getTime() !== conn.connectedAt.getTime()) throw new InvoiceError(409, "QBO_COMPANY_CHANGED");
      await tx.insert(invoicePaymentPulls).values({ companyId, lastCheckedAt: startedAt }).onConflictDoUpdate({
        target: invoicePaymentPulls.companyId, set: { lastCheckedAt: startedAt } });
      return { skipped: false };
    });
  })().finally(() => { flights.delete(companyId); });
  flights.set(companyId, run);
  return run;
}
/** Starts work without making list/detail reads wait for QuickBooks. */
export function requestPaymentRefresh(companyId: string) {
  void pullPayments(companyId, true).catch(() => logger.warn({ code: "INVOICE_PAYMENT_PULL_FAILED" }, "Invoice payment refresh failed"));
}
export async function sweepInvoicePayments() {
  const connected = await db.select({ companyId: qboConnections.companyId }).from(qboConnections).where(eq(qboConnections.status, "connected"));
  for (const { companyId } of connected) {
    try { await pullPayments(companyId); }
    catch { logger.warn({ code: "INVOICE_PAYMENT_PULL_FAILED" }, "Invoice payment scheduler failed"); }
  }
}
let stopScheduler: (() => void) | null = null;
export function startInvoicePaymentSync(sweep = sweepInvoicePayments) {
  if (stopScheduler) return stopScheduler;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await sweep(); }
    catch { logger.warn({ code: "INVOICE_PAYMENT_SWEEP_FAILED" }, "Invoice payment scheduler failed"); }
    finally { running = false; }
  };
  const timer = setInterval(() => void run(), PAYMENT_PULL_INTERVAL);
  timer.unref();
  stopScheduler = () => { clearInterval(timer); stopScheduler = null; };
  return stopScheduler;
}
