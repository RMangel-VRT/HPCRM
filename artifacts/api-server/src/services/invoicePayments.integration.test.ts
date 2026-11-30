import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
const fx = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./qboClient", async original => ({ ...await original<typeof import("./qboClient")>(), qboRequest: fx.request }));
import { companies, customers, settings, invoices, invoiceLines, invoiceEvents, invoiceQboPushes, invoicePaymentPulls,
  qboConnections, qboItemCache, qboUmbrellaItems, users, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { pullPayments, paymentPullStatus, startInvoicePaymentSync, PAYMENT_PULL_INTERVAL, PAYMENT_PULL_STALE } from "./invoicePayments";
import { paymentMirrors } from "./invoicePaymentState";
import { acknowledgeInvoiceDrift, updateQboInvoice, voidInvoice } from "./invoiceQbo";
import { listInvoices } from "./invoiceReads";
import { logger } from "../lib/logger";

const companyId = `ic6-${randomUUID()}`, actorId = randomUUID();
let customerId: string, seq = 1000;
const remote = new Map<string, any>();
const answer = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, name: "IC6 disposable", slug: companyId });
  await db.insert(users).values({ id: actorId, name: "IC6 actor", passwordHash: "not-a-login" });
  customerId = (await db.insert(customers).values({ companyId, name: "Disposable property", street: "1 Test Lane", city: "Test",
    state: "CO", zip: "00000", qboCustomerId: "customer", qboSyncState: "in_sync" }).returning())[0].id;
  await db.insert(settings).values({ companyId, companyName: "IC6", featureFlags: '{"invoiceCenter":true,"qbo_write":true}' });
  await db.insert(qboConnections).values({ companyId, realmId: "disposable", environment: "sandbox", status: "connected",
    accessTokenEnc: "not-a-token", refreshTokenEnc: "not-a-token", tokenExpiresAt: new Date() });
  await db.insert(qboItemCache).values({ companyId, qboId: "labor", name: "Labor", type: "Service", active: true, fetchedAt: new Date() });
  await db.insert(qboUmbrellaItems).values({ companyId, key: "landscape_labor", label: "Labor", qboItemId: "labor", qboSyncedAt: new Date() });
});
afterAll(async () => {
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actorId));
  await Promise.all([pool.end(), schemaPool.end()]);
});
beforeEach(async () => {
  vi.useRealTimers();
  remote.clear();
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(invoicePaymentPulls).where(eq(invoicePaymentPulls.companyId, companyId));
  await db.update(qboConnections).set({ status: "connected", realmId: "disposable" }).where(eq(qboConnections.companyId, companyId));
  await db.update(settings).set({ featureFlags: '{"invoiceCenter":true,"qbo_write":true}' }).where(eq(settings.companyId, companyId));
  fx.request.mockReset().mockImplementation(async (_company: string, method: string, path: string, body: any, expected: any) => {
    expect(_company).toBe(companyId);
    expect(expected).toMatchObject({ realmId: "disposable", environment: "sandbox" });
    const url = new URL(`https://test.invalid${path}`);
    if (method === "GET" && url.pathname === "/query") {
      const query = url.searchParams.get("query")!;
      expect(query).toMatch(/^SELECT \* FROM Invoice WHERE Id IN \('[A-Za-z0-9_',-]+'\) MAXRESULTS 200$/);
      const ids = [...query.matchAll(/'([^']+)'/g)].map(m => m[1]);
      expect(ids.length).toBeLessThanOrEqual(200);
      return answer({ QueryResponse: { Invoice: ids.flatMap(id => remote.has(id) ? [remote.get(id)] : []) } });
    }
    if (method === "GET" && url.pathname.startsWith("/invoice/")) return answer({ Invoice: remote.get(decodeURIComponent(url.pathname.slice(9))) });
    expect(method).toBe("POST"); expect(url.pathname).toBe("/invoice");
    expect(body.sparse).toBe(true); expect(body.Id).toBeTruthy(); expect(body).not.toHaveProperty("TxnDate");
    expect(url.searchParams.get("requestid")).toBeTruthy();
    const previous = remote.get(body.Id);
    const updated = { ...previous, ...body, SyncToken: `${Number(previous.SyncToken) + 1}`, TotalAmt: 100, Balance: previous.Balance };
    remote.set(body.Id, updated);
    return answer({ Invoice: updated });
  });
});
afterEach(() => {
  for (const call of fx.request.mock.calls.filter(c => c[1] === "POST")) {
    const id = new URL(`https://fixture.invalid${call[2]}`).searchParams.get("requestid")!;
    expect(id).toMatch(/^[a-f0-9]{40}(?:-\d+)?$/);
    expect(encodeURIComponent(id)).toBe(id);
    expect(encodeURIComponent(id).length).toBeLessThanOrEqual(50);
  }
});
async function issued(over: Partial<typeof invoices.$inferInsert> = {}) {
  const n = ++seq, qboId = `remote-${n}`;
  const row = (await db.insert(invoices).values({ companyId, customerId, invoicePrefix: "PR", invoiceSeq: n, kind: "standalone",
    title: "CRM composition", status: "issued", qboState: "reconciled", preTaxTotalCents: 10000, subtotalCents: 10000,
    qboInvoiceId: qboId, qboSyncToken: "0", qboDocNumber: `PR-${n}`, txnDate: "2026-01-10", totalCents: 10000,
    balanceCents: 10000, issuedAt: new Date(), ...over }).returning())[0];
  await db.insert(invoiceLines).values({ companyId, invoiceId: row.id, category: "landscape_labor", description: "Frozen CRM line",
    quantity: "1", unit: "hr", rateCents: 10000, amountCents: 10000 });
  await db.insert(invoiceQboPushes).values({ companyId, invoiceId: row.id, revision: 0, operation: "create", status: "succeeded",
    idempotencyKey: randomUUID(), qboRealmId: "disposable", qboEnvironment: "sandbox",
    requestSnapshot: { body: { CustomerRef: { value: "original-customer" }, DocNumber: `PR-${n}` } } });
  remote.set(qboId, { Id: qboId, SyncToken: "0", DocNumber: `PR-${n}`, TotalAmt: 100, Balance: 100,
    DueDate: "2026-02-10", TxnDate: "2026-01-10", TxnTaxDetail: { TotalTax: 0 } });
  return row;
}
async function get(id: string) { return (await db.select().from(invoices).where(eq(invoices.id, id)))[0]; }
async function events(id: string, kind: string) {
  return db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, id), eq(invoiceEvents.kind, kind)));
}
async function writeClaim(invoiceId: string, operation: "void" | "update", status = "pending", errorCode: string | null = null) {
  return db.insert(invoiceQboPushes).values({ companyId, invoiceId, revision: 0, operation, status, errorCode,
    idempotencyKey: randomUUID(), qboRealmId: "disposable", qboEnvironment: "sandbox",
    requestSnapshot: { reason: "Disposable regression" } });
}
// Simulate a persisted conflicting claim appearing between reservation and
// execution (e.g. legacy recovery evidence). No production-only test hooks.
async function betweenWritePhases(invoiceId: string, operation: "void" | "update", run: () => Promise<unknown>) {
  const transaction = db.transaction.bind(db);
  let first = true;
  const interpose: typeof db.transaction = async (work, config) => {
    const result = await transaction(work, config);
    if (first) { first = false; await writeClaim(invoiceId, operation); }
    return result;
  };
  const spy = vi.spyOn(db, "transaction").mockImplementation(interpose);
  try { await run(); } finally { spy.mockRestore(); }
}
describe("IC6 payment states, real DB and mocked QuickBooks", { timeout: 120000 }, () => {
  it("uses supported whole-entity QBO queries and projects only payment mirrors locally", async () => {
    const row = await issued();
    Object.assign(remote.get(row.qboInvoiceId!), { SyncToken: "1", Balance: 40, PrivateNote: "Remote note",
      CustomerMemo: { value: "Remote title" }, Line: [{ Description: "Remote replacement", Amount: 999 }],
      TxnDate: "2025-01-01", TxnTaxDetail: { TotalTax: 99 } });
    await pullPayments(companyId);
    const query = new URL(`https://test.invalid${fx.request.mock.calls[0][2]}`).searchParams.get("query");
    expect(query).toBe(`SELECT * FROM Invoice WHERE Id IN ('${row.qboInvoiceId}') MAXRESULTS 200`);
    expect(await get(row.id)).toMatchObject({ paymentState: "partial", balanceCents: 4000, taxCents: row.taxCents,
      title: row.title, txnDate: row.txnDate, preTaxTotalCents: row.preTaxTotalCents, qboSyncToken: "0", qboObservedSyncToken: "1" });
    const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, row.id));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ description: "Frozen CRM line", amountCents: 10000 });
  });
  it.each([
    [100, 100, "unpaid"], [100, 40, "partial"], [100, 0, "paid"], [0, 0, "voided_in_qbo"],
  ])("projects total %s balance %s as %s without touching composition", async (total, balance, state) => {
    const row = await issued();
    Object.assign(remote.get(row.qboInvoiceId!), { TotalAmt: total, Balance: balance });
    await pullPayments(companyId);
    expect(await get(row.id)).toMatchObject({ paymentState: state, totalCents: total * 100, balanceCents: balance * 100,
      title: row.title, subtotalCents: 10000, preTaxTotalCents: 10000, txnDate: "2026-01-10" });
    expect((await get(row.id)).paidAt !== null).toBe(state === "paid");
    expect(await events(row.id, "payment_state_changed")).toHaveLength(state === "unpaid" ? 0 : 1);
  });
  it.each([40, 100])("detects reversal to balance %s and removes current paid date", async balance => {
    const row = await issued();
    remote.get(row.qboInvoiceId!).Balance = 0;
    await pullPayments(companyId);
    const first = (await get(row.id)).paidAt;
    await pullPayments(companyId);
    expect((await get(row.id)).paidAt).toEqual(first);
    remote.get(row.qboInvoiceId!).Balance = balance;
    await pullPayments(companyId);
    expect(await get(row.id)).toMatchObject({ paymentState: balance === 100 ? "unpaid" : "partial", paidAt: null });
    expect(await events(row.id, "payment_state_changed")).toHaveLength(2);
  });
  it("does not let unchanged polls perpetually renew the paid reversal window", async () => {
    const old = new Date(Date.now() - 31 * 86400_000);
    const row = await issued({ paymentState: "paid", paidAt: old, updatedAt: old });
    await pullPayments(companyId);
    expect(fx.request).not.toHaveBeenCalled();
    await db.update(invoices).set({ updatedAt: new Date() }).where(eq(invoices.id, row.id));
    await pullPayments(companyId);
    expect(fx.request).toHaveBeenCalledTimes(1);
  });
  it("queries 401 invoices in 200/200/1 batches and excludes voided and draft records", async () => {
    // Use bounded multi-row fixture insertion, not 1,203 serial network writes.
    const rows = Array.from({ length: 401 }, () => {
      const n = ++seq, id = randomUUID(), qboId = `remote-${n}`;
      remote.set(qboId, { Id: qboId, SyncToken: "0", TotalAmt: 100, Balance: 100 });
      return { id, companyId, customerId, invoicePrefix: "PR" as const, invoiceSeq: n, kind: "standalone" as const,
        title: "Batch", status: "issued" as const, qboInvoiceId: qboId, qboSyncToken: "0" };
    });
    await db.insert(invoices).values(rows);
    await db.insert(invoiceQboPushes).values(rows.map(r => ({ companyId, invoiceId: r.id, revision: 0,
      operation: "create", status: "succeeded", idempotencyKey: randomUUID(), qboRealmId: "disposable", qboEnvironment: "sandbox" })));
    await issued({ paymentState: "voided_in_qbo" }); await issued({ status: "draft" });
    await pullPayments(companyId);
    expect(fx.request).toHaveBeenCalledTimes(3);
  });
  it("skips disconnected/flag-off companies and realm-local IDs after a reconnect", async () => {
    const row = await issued();
    await db.update(qboConnections).set({ status: "expired" }).where(eq(qboConnections.companyId, companyId));
    expect(await pullPayments(companyId)).toEqual({ skipped: true });
    expect((await paymentPullStatus(companyId)).lastCheckedAt).toBeNull();
    await db.update(qboConnections).set({ status: "connected", realmId: "another-realm" }).where(eq(qboConnections.companyId, companyId));
    await pullPayments(companyId);
    expect(fx.request).not.toHaveBeenCalled(); expect((await get(row.id)).qboState).toBe("reconciled");
    await db.update(settings).set({ featureFlags: "{}" }).where(eq(settings.companyId, companyId));
    expect(await pullPayments(companyId)).toEqual({ skipped: true });
  });
  it("records missing invoices and deduplicates repeated missing/drift events", async () => {
    const missing = await issued(), drift = await issued();
    remote.delete(missing.qboInvoiceId!);
    Object.assign(remote.get(drift.qboInvoiceId!), { SyncToken: "1", TotalAmt: 200, Balance: 200 });
    await pullPayments(companyId); await pullPayments(companyId);
    expect((await get(missing.id)).qboState).toBe("error");
    expect(await events(missing.id, "missing_in_qbo")).toHaveLength(1);
    expect(await events(drift.id, "drift_detected")).toHaveLength(1);
    expect(await get(drift.id)).toMatchObject({ qboSyncToken: "0", qboObservedSyncToken: "1", qboState: "drift",
      totalCents: 20000, preTaxTotalCents: 10000, title: "CRM composition" });
  });
  it("rolls back mirrors/events/timing on malformed or failed queries", async () => {
    const row = await issued();
    remote.get(row.qboInvoiceId!).Balance = -1;
    await expect(pullPayments(companyId)).rejects.toMatchObject({ error: "QBO_INVALID_RESPONSE" });
    expect((await get(row.id)).balanceCents).toBe(10000);
    expect((await paymentPullStatus(companyId)).lastCheckedAt).toBeNull();
    expect(await events(row.id, "payment_state_changed")).toHaveLength(0);
  });
  it("logs QuickBooks payment-check rejections, timeouts and invalid JSON while keeping codes and thrown types", async () => {
    const row = await issued();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    const logged = () => warn.mock.calls.filter(c => c[1] === "QuickBooks request failed").map(c => c[0] as any);
    try {
      fx.request.mockResolvedValueOnce(new Response(JSON.stringify({ Fault: { Error: [{ code: "3200", Message: "Stale token", Detail: "ApplicationAuthenticationFailed" }] } }),
        { status: 500, headers: { intuit_tid: "tid-pay" } }));
      await expect(pullPayments(companyId)).rejects.toMatchObject({ status: 502, error: "QBO_REQUEST_FAILED" });
      expect(logged()[0]).toMatchObject({ companyId, operation: "payment_check", invoiceIds: [row.id], step: "payment_check", status: 500, tid: "tid-pay",
        summary: "QuickBooks payment_check failed (500, tid tid-pay): 3200 Stale token — ApplicationAuthenticationFailed" });
      fx.request.mockRejectedValueOnce(new Error("QuickBooks request timed out after 30 seconds"));
      await expect(pullPayments(companyId)).rejects.toThrow("timed out");
      expect(logged()[1]).toMatchObject({ step: "payment_check", kind: "timeout", status: null });
      fx.request.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
      await expect(pullPayments(companyId)).rejects.toBeInstanceOf(SyntaxError);
      expect(logged()[2].summary).toBe("QuickBooks payment_check failed (200, tid not provided): reply was not valid JSON");
      expect(JSON.stringify(logged())).not.toMatch(/not-a-token|Bearer/);
    } finally { warn.mockRestore(); }
    expect((await get(row.id)).balanceCents).toBe(10000);
    expect((await paymentPullStatus(companyId)).lastCheckedAt).toBeNull();
  });
  it("rolls back when a connection changes during acquisition and records no completed check", async () => {
    const row = await issued();
    const standard = fx.request.getMockImplementation()!;
    fx.request.mockImplementation(async (...args: any[]) => {
      const result = await standard(...args);
      await db.update(qboConnections).set({ realmId: "replacement" }).where(eq(qboConnections.companyId, companyId));
      return result;
    });
    await expect(pullPayments(companyId)).rejects.toMatchObject({ error: "QBO_COMPANY_CHANGED" });
    expect((await get(row.id)).qboLastSyncedAt).toBeNull();
    expect((await paymentPullStatus(companyId)).lastCheckedAt).toBeNull();
  });
  it("shares in-flight work and honors the 15-minute threshold, but manual checks force it", async () => {
    await issued();
    const a = pullPayments(companyId), b = pullPayments(companyId);
    expect(a).toBe(b); await a;
    expect(fx.request).toHaveBeenCalledTimes(1);
    await pullPayments(companyId, true); expect(fx.request).toHaveBeenCalledTimes(1);
    await db.update(invoicePaymentPulls).set({ lastCheckedAt: new Date(Date.now() - PAYMENT_PULL_STALE - 1000) }).where(eq(invoicePaymentPulls.companyId, companyId));
    await pullPayments(companyId, true); expect(fx.request).toHaveBeenCalledTimes(2);
    await pullPayments(companyId); expect(fx.request).toHaveBeenCalledTimes(3);
  });
  it("starts one unref'd six-hour scheduler and removes its timer on shutdown", () => {
    vi.useFakeTimers();
    const interval = vi.spyOn(global, "setInterval");
    const stop = startInvoicePaymentSync();
    expect(startInvoicePaymentSync()).toBe(stop);
    expect(interval).toHaveBeenCalledTimes(1);
    expect(interval.mock.calls[0][1]).toBe(PAYMENT_PULL_INTERVAL);
    expect(interval.mock.results[0].value.hasRef()).toBe(false);
    stop(); expect(vi.getTimerCount()).toBe(0);
    interval.mockRestore(); vi.useRealTimers();
  });
  it("does not overlap scheduler sweeps while a previous run is unfinished", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    const sweep = vi.fn().mockReturnValueOnce(blocked).mockResolvedValue(undefined);
    const stop = startInvoicePaymentSync(sweep);
    try {
      await vi.advanceTimersByTimeAsync(PAYMENT_PULL_INTERVAL * 2);
      expect(sweep).toHaveBeenCalledTimes(1);
      finish(); await blocked;
      await vi.advanceTimersByTimeAsync(PAYMENT_PULL_INTERVAL);
      expect(sweep).toHaveBeenCalledTimes(2);
    } finally { finish(); stop(); vi.useRealTimers(); }
  });
  it("acknowledges observed token with a required attributed note without altering composition", async () => {
    const row = await issued();
    remote.get(row.qboInvoiceId!).SyncToken = "3";
    await pullPayments(companyId);
    await expect(acknowledgeInvoiceDrift(companyId, actorId, row.id, { note: " " })).rejects.toThrow();
    await acknowledgeInvoiceDrift(companyId, actorId, row.id, { note: "Reviewed with bookkeeper" });
    expect(await get(row.id)).toMatchObject({ qboSyncToken: "3", qboState: "reconciled", title: row.title });
    expect((await events(row.id, "drift_acknowledged"))[0]).toMatchObject({ actorId, detail: { note: "Reviewed with bookkeeper", syncToken: "3" } });
    await pullPayments(companyId); expect((await get(row.id)).qboState).toBe("reconciled");
  });
  it("re-pushes all CRM lines via sparse update on the same Id and preserves TxnDate", async () => {
    const row = await issued({ qboState: "drift", qboObservedSyncToken: "1" });
    Object.assign(remote.get(row.qboInvoiceId!), { SyncToken: "1", Line: [{ Description: "Out-of-band line" }] });
    const result = await updateQboInvoice(companyId, actorId, row.id);
    expect(result).toMatchObject({ qboState: "reconciled", qboInvoiceId: row.qboInvoiceId, txnDate: "2026-01-10" });
    const posts = fx.request.mock.calls.filter(c => c[1] === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0][3]).toMatchObject({ sparse: true, Id: row.qboInvoiceId, CustomerRef: { value: "original-customer" },
      Line: [{ Description: "Frozen CRM line" }] });
    expect(await events(row.id, "repushed")).toHaveLength(1);
    const attempts = await db.select().from(invoiceQboPushes).where(and(eq(invoiceQboPushes.invoiceId, row.id), eq(invoiceQboPushes.operation, "update")));
    expect(attempts).toHaveLength(1); expect(attempts[0].status).toBe("succeeded");
  });
  it("re-reads and retries 5010 exactly once with a durable second request", async () => {
    const row = await issued({ qboState: "drift", qboObservedSyncToken: "1" });
    const standard = fx.request.getMockImplementation()!;
    let writes = 0;
    fx.request.mockImplementation(async (...args: any[]) => {
      if (args[1] === "POST" && ++writes === 1) {
        remote.get(row.qboInvoiceId!).SyncToken = "2";
        return answer({ Fault: { Error: [{ code: "5010" }] } }, 400);
      }
      if (args[1] === "POST") {
        expect(args[3].SyncToken).toBe("2");
        const [claim] = await db.select().from(invoiceQboPushes).where(and(eq(invoiceQboPushes.invoiceId, row.id), eq(invoiceQboPushes.operation, "update")));
        expect(claim.requestSnapshot).toMatchObject({ retry: 1, body: { SyncToken: "2" } });
      }
      return standard(...args);
    });
    await updateQboInvoice(companyId, actorId, row.id);
    expect(writes).toBe(2);
  });
  it("stops after the second 5010 and keeps the drift unresolved", async () => {
    const row = await issued({ qboState: "drift", qboObservedSyncToken: "1" });
    const standard = fx.request.getMockImplementation()!;
    fx.request.mockImplementation(async (...args: any[]) => args[1] === "POST"
      ? answer({ Fault: { Error: [{ code: "5010" }] } }, 400) : standard(...args));
    await expect(updateQboInvoice(companyId, actorId, row.id)).rejects.toMatchObject({ error: "QBO_STALE_OBJECT" });
    expect(fx.request.mock.calls.filter(c => c[1] === "POST")).toHaveLength(2);
    expect((await get(row.id)).qboState).toBe("drift");
    expect(await events(row.id, "repushed")).toHaveLength(0);
  });
  it("does not write when writing is disabled, but local acknowledgement remains available", async () => {
    const row = await issued({ qboState: "drift", qboObservedSyncToken: "1" });
    await db.update(settings).set({ featureFlags: '{"invoiceCenter":true}' }).where(eq(settings.companyId, companyId));
    await expect(updateQboInvoice(companyId, actorId, row.id)).rejects.toMatchObject({ error: "QBO_WRITE_OFF" });
    expect(fx.request).not.toHaveBeenCalled();
    await acknowledgeInvoiceDrift(companyId, actorId, row.id, { note: "Approved" });
    expect((await get(row.id)).qboSyncToken).toBe("1");
  });
  it("retains ambiguous update claims, blocks acknowledgement/void, and retries same requestid only", async () => {
    const row = await issued({ qboState: "drift", qboObservedSyncToken: "1" });
    const standard = fx.request.getMockImplementation()!;
    let first = true, requestId = "";
    fx.request.mockImplementation(async (...args: any[]) => {
      if (args[1] === "POST") {
        if (first) { first = false; requestId = args[2]; throw new Error("Lost response"); }
        expect(args[2]).toBe(requestId);
      }
      return standard(...args);
    });
    await expect(updateQboInvoice(companyId, actorId, row.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    await expect(acknowledgeInvoiceDrift(companyId, actorId, row.id, { note: "Review" })).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    await expect(voidInvoice(companyId, actorId, row.id, { reason: "Disposable regression" })).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    await updateQboInvoice(companyId, actorId, row.id);
    expect(await events(row.id, "repushed")).toHaveLength(1);
  });
  it.each([["pending", null], ["failed", "QBO_OUTCOME_UNKNOWN"]])("blocks re-push reservation behind %s void evidence", async (status, code) => {
    const row = await issued({ qboState: "drift", qboObservedSyncToken: "1" });
    await writeClaim(row.id, "void", status!, code);
    await expect(updateQboInvoice(companyId, actorId, row.id)).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    expect(fx.request).not.toHaveBeenCalled();
    const updates = await db.select().from(invoiceQboPushes).where(and(eq(invoiceQboPushes.invoiceId, row.id), eq(invoiceQboPushes.operation, "update")));
    expect(updates).toHaveLength(0);
    expect((await get(row.id)).qboState).toBe("drift");
  });
  it("blocks re-push after a lost void response and a payment pull observes the remote void", async () => {
    const row = await issued();
    const standard = fx.request.getMockImplementation()!;
    fx.request.mockImplementation(async (...args: any[]) => {
      if (args[1] === "POST" && new URL(`https://test.invalid${args[2]}`).searchParams.get("operation") === "void") {
        Object.assign(remote.get(row.qboInvoiceId!), { SyncToken: "1", TotalAmt: 0, Balance: 0 });
        throw new Error("Lost void response");
      }
      return standard(...args);
    });
    await expect(voidInvoice(companyId, actorId, row.id, { reason: "Disposable regression" })).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    await pullPayments(companyId);
    expect(await get(row.id)).toMatchObject({ status: "issued", paymentState: "voided_in_qbo", qboState: "drift" });
    fx.request.mockClear();
    await expect(updateQboInvoice(companyId, actorId, row.id)).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    expect(fx.request).not.toHaveBeenCalled();
    expect(await events(row.id, "repushed")).toHaveLength(0);
  });
  it("rechecks void exclusion at re-push execution after its update claim commits", async () => {
    const row = await issued({ qboState: "drift", qboObservedSyncToken: "1" });
    await betweenWritePhases(row.id, "void", async () => {
      await expect(updateQboInvoice(companyId, actorId, row.id)).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    });
    expect(fx.request.mock.calls.filter(c => c[1] === "POST")).toHaveLength(0);
    expect(await events(row.id, "repushed")).toHaveLength(0);
    expect((await get(row.id)).qboState).toBe("drift");
  });
  it("rechecks update exclusion at void execution after its void claim commits", async () => {
    const row = await issued();
    await betweenWritePhases(row.id, "update", async () => {
      await expect(voidInvoice(companyId, actorId, row.id, { reason: "Disposable regression" })).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    });
    expect(fx.request).not.toHaveBeenCalled();
    expect((await get(row.id)).status).toBe("issued");
    expect(await events(row.id, "voided")).toHaveLength(0);
  });
  it("blocks re-push after realm switch and rejects cross-company IDs", async () => {
    const row = await issued({ qboState: "drift", qboObservedSyncToken: "1" });
    await db.update(qboConnections).set({ realmId: "another" }).where(eq(qboConnections.companyId, companyId));
    await expect(updateQboInvoice(companyId, actorId, row.id)).rejects.toMatchObject({ error: "QBO_COMPANY_CHANGED" });
    await expect(updateQboInvoice("other-company", actorId, row.id)).rejects.toMatchObject({ status: 404 });
    expect(fx.request).not.toHaveBeenCalled();
  });
  it("keeps paid timing in company-scoped list reads", async () => {
    const row = await issued(); remote.get(row.qboInvoiceId!).Balance = 0;
    await pullPayments(companyId);
    const list = await listInvoices(companyId, {});
    expect(list.find(i => i.id === row.id)?.paidAt).toBeTruthy();
    expect(await listInvoices("other-company", {})).toEqual([]);
  });
  it("reruns the guarded migration on a migration-built disposable schema", async () => {
    const migration = await readFile(new URL("../../../../.migration-backup/migrations/0100_invoice_payments.sql", import.meta.url), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`CREATE SCHEMA ic6_migration_test; SET LOCAL search_path TO ic6_migration_test`);
      await client.query("CREATE TABLE companies(id varchar PRIMARY KEY); CREATE TABLE invoices(id varchar PRIMARY KEY)");
      await client.query(migration); await client.query(migration); await client.query(migration);
      await client.query("INSERT INTO companies VALUES ('test'); INSERT INTO invoice_payment_pulls VALUES ('test', now()); INSERT INTO invoices(id,paid_at,qbo_observed_sync_token) VALUES ('test',now(),'1')");
      expect((await client.query("SELECT count(*)::int AS n FROM invoice_payment_pulls")).rows[0].n).toBe(1);
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
});
describe("strict payment decimal decisions", () => {
  it.each([{ TotalAmt: 0, Balance: 1 }, { TotalAmt: 100, Balance: 101 }, { TotalAmt: -1, Balance: 0 },
    { TotalAmt: "1.001", Balance: 0 }, { TotalAmt: null, Balance: 0 }, { TotalAmt: 10, Balance: 1, DueDate: "2026-02-30" }])("rejects malformed remote facts %j", values => {
    expect(() => paymentMirrors({ Id: "1", SyncToken: "0", ...values })).toThrow();
  });
});
