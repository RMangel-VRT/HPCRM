import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
const fx = vi.hoisted(() => ({ request: vi.fn(), render: vi.fn(), failIssue: false }));
vi.mock("./qboClient", async original => ({ ...await original<typeof import("./qboClient")>(), qboRequest: fx.request }));
vi.mock("./documents/render", () => ({ renderDocumentPdf: fx.render }));
vi.mock("./invoices", async original => {
  const actual = await original<typeof import("./invoices")>();
  return { ...actual, setInvoiceStatus: async (...args: Parameters<typeof actual.setInvoiceStatus>) => {
    if (fx.failIssue && args[3] === "issued") { fx.failIssue = false; throw new Error("Synthetic local rollback"); }
    return actual.setInvoiceStatus(...args);
  } };
});
import { companies, customers, settings, invoices, invoiceLines, invoiceEvents, invoiceQboPushes, qboConnections,
  qboItemCache, qboUmbrellaItems, qboCustomerCache, users, tickets, ticketTypes, ticketTypeStatuses, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { createDraftInvoice, createInvoiceLine, patchDraftInvoice, patchInvoiceLine, cancelDraftInvoice } from "./invoices";
import { readInvoice } from "./invoiceReads";
import { pushInvoice, qboRequestId, voidInvoice } from "./invoiceQbo";
import { ensureIssuedInvoicePdf, issuedInvoicePdfs, readIssuedInvoicePdf } from "./invoiceIssuedPdf";
import { ObjectNotFoundError, ObjectStorageService } from "../objectStorage";
import { logger } from "../lib/logger";
const MAY_HAVE = "QuickBooks may have received this invoice. Retry to look up the existing invoice; do not create another.";
const warnings = () => vi.mocked(logger.warn).mock.calls.filter(c => c[1] === "QuickBooks request failed").map(c => c[0] as any);
const companyId = `ic3-${randomUUID()}`;
const actor = randomUUID();
let customerId: string;
const objects = new Map<string, Buffer>();
const remoteInvoices = new Map<string, any>();
let posts: number, voids: number, fault: string | null, timeout: boolean, stale: boolean;
beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, name: "IC3 disposable", slug: companyId });
  await db.insert(users).values({ id: actor, name: "IC3 test actor", passwordHash: "not-a-login" });
  customerId = (await db.insert(customers).values({ companyId, name: "Test property", street: "1 Test Lane", city: "Test", state: "CO", zip: "00000",
    qboCustomerId: "sandbox-customer", qboSyncState: "in_sync" }).returning())[0].id;
  await db.insert(settings).values({ companyId, companyName: "IC3 disposable", featureFlags: '{"invoiceCenter":true,"qbo_write":true}' });
  await db.insert(qboConnections).values({ companyId, realmId: "disposable-realm", environment: "sandbox", status: "connected",
    customerBaselineAt: new Date(), accessTokenEnc: "not-a-token", refreshTokenEnc: "not-a-token", tokenExpiresAt: new Date() });
  await db.insert(qboCustomerCache).values({ companyId, qboId: "sandbox-customer", displayName: "Test", email: "test@example.invalid" });
  for (const key of ["landscape_labor", "irrigation_labor", "plants"] as const) {
    await db.insert(qboItemCache).values({ companyId, qboId: key, name: key, type: "Service", active: true, fetchedAt: new Date() });
    await db.insert(qboUmbrellaItems).values({ companyId, key, label: key, qboItemId: key, qboItemType: "Service", qboItemName: key, qboSyncedAt: new Date() });
  }
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  vi.spyOn(issuedInvoicePdfs, "read").mockImplementation(async key => objects.get(key) ?? null);
  vi.spyOn(issuedInvoicePdfs, "save").mockImplementation(async (key, bytes) => { objects.set(key, bytes); });
});
afterAll(async () => {
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});
beforeEach(() => {
  posts = 0; voids = 0; fault = null; timeout = false; stale = false; fx.failIssue = false;
  vi.mocked(logger.warn).mockClear();
  fx.render.mockReset().mockResolvedValue(Buffer.from("%PDF issued fixture"));
  fx.request.mockReset().mockImplementation(async (_company: string, method: string, path: string, body: any) => {
    const url = new URL(`https://example.invalid${path}`);
    const respond = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method === "GET" && url.pathname === "/query") {
      const number = /DocNumber = '([^']+)'/.exec(url.searchParams.get("query")!)![1];
      return respond({ QueryResponse: { Invoice: remoteInvoices.has(number) ? [remoteInvoices.get(number)] : [] } });
    }
    if (method === "GET" && url.pathname.startsWith("/invoice/")) {
      const invoice = [...remoteInvoices.values()].find(i => i.Id === url.pathname.split("/").pop());
      return respond({ Invoice: { ...invoice, SyncToken: "fresh" } });
    }
    if (method === "POST" && url.searchParams.get("operation") === "void") {
      voids++;
      if (stale) { stale = false; return respond({ Fault: { Error: [{ code: "5010", Detail: "PRIVATE must never escape" }] } }, 400); }
      expect(body.SyncToken).toBe("fresh");
      return respond({ Invoice: { Id: body.Id, SyncToken: "voided" } });
    }
    posts++;
    if (fault) return respond({ Fault: { Error: [{ code: fault, Detail: "Provider validation detail" }] } }, 400);
    const sum = body.Line.reduce((n: number, l: any) => n + Math.round(l.Amount * 100) * (l.DetailType === "DiscountLineDetail" ? -1 : 1), 0);
    const invoice = { ...body, Id: `remote-${randomUUID()}`, SyncToken: "0", TotalAmt: (sum + 75) / 100,
      Balance: (sum + 75) / 100, TxnTaxDetail: { TotalTax: 0.75 }, DueDate: "2026-12-25", SalesTermRef: { name: "Net 30" } };
    remoteInvoices.set(body.DocNumber, invoice);
    if (timeout) { timeout = false; throw new Error("Synthetic lost response"); }
    return respond({ Invoice: invoice });
  });
});
async function fresh(discount = false) {
  const draft = await createDraftInvoice(companyId, null, { customerId, prefix: "PR", kind: "standalone", title: "Local IC3 proof", txnDate: "2026-11-25" });
  await createInvoiceLine(companyId, null, draft.id, { category: "landscape_labor", description: "Landscape work", unit: "hour", quantity: "1", rateCents: 10001 });
  await createInvoiceLine(companyId, null, draft.id, { category: "irrigation_labor", description: "Irrigation work", unit: "hour", quantity: "1", rateCents: 10000 });
  if (discount) await patchDraftInvoice(companyId, null, draft.id, { laborDiscount: { kind: "amount", value: "0.01" }, totalDiscount: { kind: "amount", value: "5" }, memo: "Memo", poNumber: "T-1" });
  return readInvoice(companyId, draft.id);
}
const push = (id: string) => pushInvoice(companyId, null, id, { acknowledgeWarnings: true });
afterEach(() => {
  for (const call of fx.request.mock.calls.filter(c => c[1] === "POST")) {
    const id = new URL(`https://fixture.invalid${call[2]}`).searchParams.get("requestid")!;
    expect(id).toMatch(/^[a-f0-9]{40}$/);
    expect(encodeURIComponent(id)).toBe(id);
    expect(encodeURIComponent(id).length).toBeLessThanOrEqual(50);
  }
});
describe("durable invoice QuickBooks lifecycle (mock external I/O, real PostgreSQL)", { timeout: 20000 }, () => {
  it("blocks missing fuel linkage before any remote call, then reconciles the full discounted surcharge total", async () => {
    const created = await createDraftInvoice(companyId, null, { customerId, prefix: "PR", kind: "standalone", title: "Fuel proof" });
    await createInvoiceLine(companyId, null, created.id, { category: "landscape_labor", description: "Work", unit: "ea", quantity: "1", rateCents: 200000 });
    const draft = await patchDraftInvoice(companyId, null, created.id, { totalDiscount: { kind: "percent", value: "10" },
      fuelSurcharge: { kind: "percent", value: "2.99", label: "Fuel surcharge" } });
    expect(draft.pushReadiness.problems).toContainEqual({ code: "CATEGORY_NOT_LINKED", categories: ["fees_surcharges"] });
    await expect(push(draft.id)).rejects.toMatchObject({ error: "CATEGORY_NOT_LINKED" });
    expect(fx.request).not.toHaveBeenCalled();
    try {
      await db.insert(qboItemCache).values({ companyId, qboId: "fuel-item", name: "Fees", type: "Service", active: true, fetchedAt: new Date() });
      await db.insert(qboUmbrellaItems).values({ companyId, key: "fees_surcharges", label: "Fees", qboItemId: "fuel-item", qboSyncedAt: new Date() });
      const issued = await push(draft.id);
      expect(issued).toMatchObject({ status: "issued", qboState: "reconciled", fuelSurchargeCents: 5382,
        preTaxTotalCents: 185382, taxCents: 75, totalCents: 185457 });
      const body = fx.request.mock.calls.find(c => c[1] === "POST")![3];
      expect(body.Line.slice(-2)).toMatchObject([{ DetailType: "DiscountLineDetail", Amount: 200 },
        { Description: "Fuel surcharge (2.99%)", Amount: 53.82, SalesItemLineDetail: { ItemRef: { value: "fuel-item" }, Qty: 1, UnitPrice: 53.82 } }]);
      await ensureIssuedInvoicePdf(companyId, issued.id);
      expect(posts).toBe(1); expect(fx.render).toHaveBeenCalledTimes(1);
    } finally {
      await db.delete(qboUmbrellaItems).where(and(eq(qboUmbrellaItems.companyId, companyId), eq(qboUmbrellaItems.key, "fees_surcharges")));
      await db.delete(qboItemCache).where(and(eq(qboItemCache.companyId, companyId), eq(qboItemCache.qboId, "fuel-item")));
    }
  }, 60000);
  it.each([false, true])("issues discounted=%s atomically and stores the PDF once", async discount => {
    const draft = await fresh(discount);
    const issued = await push(draft.id);
    expect(issued).toMatchObject({ status: "issued", qboState: "reconciled", taxCents: 75, totalCents: draft.preTaxTotalCents + 75,
      dueDate: "2026-12-25", termsLabel: "Net 30", issuedById: null });
    expect(issued.issuedAt).not.toBeNull(); expect(issued.billToSnapshot).not.toBeNull(); expect(issued.workLocationSnapshot).not.toBeNull();
    expect(issued.pdfObjectKey).toContain(`/PR-${draft.invoiceSeq}/r0.v2.pdf`);
    expect(posts).toBe(1); expect(fx.render).toHaveBeenCalledTimes(1);
    await push(draft.id); await ensureIssuedInvoicePdf(companyId, draft.id);
    expect(fx.render).toHaveBeenCalledTimes(1); expect(posts).toBe(1);
    expect((await readIssuedInvoicePdf(companyId, draft.id)).buffer.toString()).toContain("%PDF");
    const events = await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, draft.id), eq(invoiceEvents.kind, "pushed")));
    expect(events).toHaveLength(1);
    const key = `inv:${draft.id}:r0:create`;
    expect(await db.select().from(invoiceQboPushes).where(eq(invoiceQboPushes.invoiceId, draft.id)))
      .toMatchObject([{ status: "succeeded", idempotencyKey: key }]);
    const write = fx.request.mock.calls.find(c => c[1] === "POST")!;
    expect(new URL(`https://fixture.invalid${write[2]}`).searchParams.get("requestid")).toBe(qboRequestId(key));
  });
  it("adopts after a timeout without posting again; freezes uncertain drafts", async () => {
    const draft = await fresh(true); timeout = true;
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    const uncertain = await readInvoice(companyId, draft.id);
    expect(uncertain.status).toBe("draft");
    // A thrown request without a reply is distinguishable from a timeout and from a QuickBooks rejection.
    expect(uncertain.lastPushError).toEqual({ code: "QBO_OUTCOME_UNKNOWN",
      message: `${MAY_HAVE} QuickBooks create failed (no reply, tid not provided): Synthetic lost response` });
    await expect(patchDraftInvoice(companyId, null, draft.id, { title: "Unsafe edit" })).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    await expect(cancelDraftInvoice(companyId, null, draft.id, "Unsafe cancel")).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    expect((await push(draft.id)).status).toBe("issued"); expect(posts).toBe(1);
  });
  it("retains durable evidence when the issue transaction rolls back after a successful remote write", async () => {
    const draft = await fresh(); fx.failIssue = true;
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    const attempt = (await db.select().from(invoiceQboPushes).where(eq(invoiceQboPushes.invoiceId, draft.id)))[0];
    expect(attempt).toMatchObject({ status: "failed", errorCode: "QBO_OUTCOME_UNKNOWN", qboRealmId: "disposable-realm" });
    expect(attempt.requestSnapshot).not.toBeNull();
    expect((await readInvoice(companyId, draft.id)).status).toBe("draft");
    expect((await push(draft.id)).status).toBe("issued"); expect(posts).toBe(1);
  });
  it("keeps a timed-out create lookup-only after a recovery GET 403, blocking edits and cancellation", async () => {
    const draft = await fresh(true); timeout = true;
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    const [before] = await db.select().from(invoiceQboPushes).where(eq(invoiceQboPushes.invoiceId, draft.id));
    const original = fx.request.getMockImplementation()!;
    fx.request.mockImplementationOnce(async () => new Response(JSON.stringify({
      Fault: { Error: [{ code: "403", Detail: "Do not expose this" }] },
    }), { status: 403 }));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    const [after] = await db.select().from(invoiceQboPushes).where(eq(invoiceQboPushes.invoiceId, draft.id));
    expect(after.errorCode).toBe("QBO_OUTCOME_UNKNOWN");
    expect(after.requestSnapshot).toEqual(before.requestSnapshot);
    await expect(patchDraftInvoice(companyId, null, draft.id, { title: "Unsafe edit" })).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    await expect(patchInvoiceLine(companyId, null, draft.id, draft.lines[0].id, { rateCents: 1 })).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    await expect(cancelDraftInvoice(companyId, null, draft.id, "Unsafe cancel")).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    fx.request.mockImplementation(original);
    expect((await push(draft.id)).status).toBe("issued"); expect(posts).toBe(1);
  });
  it("serializes concurrent pushes and refuses to post pending claims with no lookup result", async () => {
    const draft = await fresh();
    const result = await Promise.allSettled([push(draft.id), push(draft.id), push(draft.id)]);
    expect(result.some(r => r.status === "fulfilled")).toBe(true); expect(posts).toBe(1);
    const next = await fresh();
    await db.insert(invoiceQboPushes).values({ companyId, invoiceId: next.id, revision: 0, operation: "create",
      idempotencyKey: `inv:${next.id}:r0:create`, status: "pending", qboRealmId: "disposable-realm", qboEnvironment: "sandbox",
      requestSnapshot: { body: { DocNumber: next.number } } });
    await expect(push(next.id)).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" }); expect(posts).toBe(1);
  });
  it("refuses foreign DocNumbers even when a matching pending claim exists", async () => {
    const draft = await fresh();
    remoteInvoices.set(draft.number, { Id: "foreign", DocNumber: draft.number, CustomerRef: { value: "sandbox-customer" } });
    await expect(push(draft.id)).rejects.toMatchObject({ status: 409, error: "DOC_NUMBER_IN_USE" }); expect(posts).toBe(0);
    await db.update(invoiceQboPushes).set({ status: "pending" }).where(eq(invoiceQboPushes.invoiceId, draft.id));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "DOC_NUMBER_IN_USE" }); expect(posts).toBe(0);
  });
  /** A create that QuickBooks received but never answered; returns the remote copy. */
  async function timedOut() {
    const draft = await fresh(true); timeout = true;
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    const [attempt] = await db.select().from(invoiceQboPushes).where(eq(invoiceQboPushes.invoiceId, draft.id));
    return { draft, attempt, snapshot: attempt.requestSnapshot as any, remote: remoteInvoices.get(draft.number) };
  }
  it("recovers a timed-out create by its tag when QuickBooks changes the memo spacing", async () => {
    const { draft, snapshot, remote } = await timedOut();
    const tag = `CRM ${draft.id.slice(0, 8)}`;
    expect(snapshot.ownerTag).toBe(tag);
    expect(snapshot.body.PrivateNote).toBe(`Local IC3 proof · PO T-1 · ${tag}`);
    remote.PrivateNote = `  Local  IC3 proof - PO T-1 - ${tag}\n`;
    expect((await push(draft.id)).status).toBe("issued"); expect(posts).toBe(1);
  });
  it.each([
    ["a different tag", { PrivateNote: "Local IC3 proof · PO T-1 · CRM 00000000" }],
    ["no memo", { PrivateNote: undefined }],
    ["a non-string memo", { PrivateNote: 42 }],
    ["a different customer", { CustomerRef: { value: "another-customer" } }],
  ])("refuses the same DocNumber with %s", async (_name, change) => {
    const { draft, remote } = await timedOut();
    Object.assign(remote, change);
    await expect(push(draft.id)).rejects.toMatchObject({ status: 409, error: "DOC_NUMBER_IN_USE" }); expect(posts).toBe(1);
  });
  it("matches a claim saved without ownerTag only on its old exact memo, without rewriting it", async () => {
    const { draft, attempt, snapshot, remote } = await timedOut();
    const old = `CRM invoice ${draft.id} revision 0`;
    const { ownerTag: _tag, ...legacy } = snapshot;
    legacy.body = { ...legacy.body, PrivateNote: old };
    await db.update(invoiceQboPushes).set({ requestSnapshot: legacy }).where(eq(invoiceQboPushes.id, attempt.id));
    for (const other of [snapshot.body.PrivateNote, ` ${old} `]) {
      remote.PrivateNote = other;
      await expect(push(draft.id)).rejects.toMatchObject({ error: "DOC_NUMBER_IN_USE" });
    }
    remote.PrivateNote = old;
    expect((await push(draft.id)).status).toBe("issued"); expect(posts).toBe(1);
    const [after] = await db.select().from(invoiceQboPushes).where(eq(invoiceQboPushes.id, attempt.id));
    expect(after.requestSnapshot).toEqual(legacy);
  });
  it("preserves a draft and safe failure on definitive rejection, then allows a corrected retry", async () => {
    const draft = await fresh(); fault = "6000";
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_REQUEST_FAILED" });
    const detail = await readInvoice(companyId, draft.id);
    expect(detail.status).toBe("draft");
    expect(detail.lastPushError).toEqual({ code: "QBO_REQUEST_FAILED", message: "QuickBooks create failed (400, tid not provided): 6000 — Provider validation detail" });
    await patchInvoiceLine(companyId, null, draft.id, draft.lines[0].id, { description: "Corrected" });
    fault = null; expect((await push(draft.id)).status).toBe("issued");
  });
  it("records QuickBooks' full rejection reason for a create, logs it without request data, and keeps the code", async () => {
    const draft = await fresh();
    const original = fx.request.getMockImplementation()!;
    fx.request.mockImplementation(async (...args: any[]) => {
      if (args[1] !== "POST") return original(...args);
      posts++;
      return new Response(JSON.stringify({ Fault: { type: "ValidationFault", Error: [
        { code: "6000", Message: "A business validation error has occurred", Detail: "Business Validation Error: <b>Item</b> is inactive", element: "Line.SalesItemLineDetail.ItemRef" },
        { code: "2050", Message: "Invalid string", Detail: "Line 2\nbad\u0007" },
      ] } }), { status: 400, headers: { intuit_tid: "1-abc-tid" } });
    });
    try {
      await expect(push(draft.id)).rejects.toMatchObject({ status: 502, error: "QBO_REQUEST_FAILED" });
    } finally { fx.request.mockImplementation(original); }
    const detail = await readInvoice(companyId, draft.id);
    expect(detail.status).toBe("draft");
    expect(detail.lastPushError).toEqual({ code: "QBO_REQUEST_FAILED", message: "QuickBooks create failed (400, tid 1-abc-tid): "
      + "6000 A business validation error has occurred — Business Validation Error: <b>Item</b> is inactive (field Line.SalesItemLineDetail.ItemRef); "
      + "2050 Invalid string — Line 2 bad" });
    const [log] = warnings();
    expect(log).toMatchObject({ companyId, invoiceId: draft.id, operation: "create", step: "create", status: 400, tid: "1-abc-tid" });
    expect(log.faults).toEqual([
      { code: "6000", message: "A business validation error has occurred", detail: "Business Validation Error: <b>Item</b> is inactive", element: "Line.SalesItemLineDetail.ItemRef" },
      { code: "2050", message: "Invalid string", detail: "Line 2 bad", element: null }]);
    // Never request bodies or credentials.
    expect(JSON.stringify(log)).not.toMatch(/Landscape work|not-a-token|Bearer|sandbox-customer/);
    expect(posts).toBe(1);
    await patchInvoiceLine(companyId, null, draft.id, draft.lines[0].id, { description: "Corrected" });
    expect((await push(draft.id)).status).toBe("issued"); expect(posts).toBe(2);
  });
  it("records a rejected lookup and an unparseable reply before any create, without posting", async () => {
    const draft = await fresh();
    const original = fx.request.getMockImplementation()!;
    fx.request.mockImplementationOnce(async () => new Response(JSON.stringify({
      fault: { type: "AUTHENTICATION", error: [{ code: "100", message: "General Authentication Error", detail: "AuthenticationErrorGeneral" }] },
    }), { status: 403, headers: { intuit_tid: "tid-lookup" } }));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_REQUEST_FAILED" });
    expect((await readInvoice(companyId, draft.id)).lastPushError).toEqual({ code: "QBO_REQUEST_FAILED",
      message: "QuickBooks lookup failed (403, tid tid-lookup): 100 General Authentication Error — AuthenticationErrorGeneral" });
    expect(warnings()[0]).toMatchObject({ invoiceId: draft.id, step: "lookup", status: 403, tid: "tid-lookup" });
    fx.request.mockImplementationOnce(async () => new Response("<html>Bad gateway</html>", { status: 502 }));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_INVALID_RESPONSE" });
    expect((await readInvoice(companyId, draft.id)).lastPushError).toEqual({ code: "QBO_INVALID_RESPONSE",
      message: "QuickBooks lookup failed (502, tid not provided): reply was not valid JSON" });
    fx.request.mockImplementationOnce(async () => new Response(JSON.stringify({}), { status: 200, headers: { intuit_tid: "tid-empty" } }));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_INVALID_RESPONSE" });
    expect((await readInvoice(companyId, draft.id)).lastPushError?.message)
      .toBe("QuickBooks lookup failed (200, tid tid-empty): reply did not contain the expected invoice data");
    expect(posts).toBe(0);
    fx.request.mockImplementation(original);
    expect((await push(draft.id)).status).toBe("issued"); expect(posts).toBe(1);
  });
  it("keeps the may-have-received warning first after a timeout and a failed recovery lookup, never posting twice", async () => {
    const draft = await fresh();
    const original = fx.request.getMockImplementation()!;
    fx.request.mockImplementation(async (...args: any[]) => {
      if (args[1] !== "POST") return original(...args);
      await original(...args); // QuickBooks received the create
      throw new Error("QuickBooks request timed out after 30 seconds");
    });
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    expect((await readInvoice(companyId, draft.id)).lastPushError).toEqual({ code: "QBO_OUTCOME_UNKNOWN",
      message: `${MAY_HAVE} QuickBooks create failed (timeout, tid not provided): no reply received before the deadline` });
    expect(warnings()[0]).toMatchObject({ step: "create", kind: "timeout", status: null, tid: null });
    const long = Array.from({ length: 8 }, (_, i) => ({ code: String(500 + i), Message: "Service unavailable", Detail: "x".repeat(400) }));
    fx.request.mockImplementation(async () => new Response(JSON.stringify({ Fault: { Error: long } }), { status: 503, headers: { intuit_tid: "tid-retry" } }));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    const retried = (await readInvoice(companyId, draft.id)).lastPushError!;
    expect(retried.code).toBe("QBO_OUTCOME_UNKNOWN");
    expect(retried.message.startsWith(`${MAY_HAVE} QuickBooks lookup failed (503, tid tid-retry): 500 Service unavailable — x`)).toBe(true);
    expect(retried.message.length).toBeLessThanOrEqual(1000);
    expect(posts).toBe(1);
    await expect(patchDraftInvoice(companyId, null, draft.id, { title: "Unsafe edit" })).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    fx.request.mockImplementation(original);
    expect((await push(draft.id)).status).toBe("issued"); expect(posts).toBe(1);
  });
  it("issues mismatches with both figures without rewriting CRM commercial totals", async () => {
    const draft = await fresh(); timeout = true;
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    const remote = remoteInvoices.get(draft.number); remote.TotalAmt = 999; remote.Balance = 999;
    const issued = await push(draft.id);
    expect(issued).toMatchObject({ status: "issued", qboState: "mismatch", totalCents: 99900, preTaxTotalCents: draft.preTaxTotalCents });
  });
  it("does not undo issuance after rendering failure and retries only the missing PDF", async () => {
    const draft = await fresh(); fx.render.mockRejectedValueOnce(new Error("Synthetic renderer failure"));
    const issued = await push(draft.id); expect(issued.status).toBe("issued"); expect(issued.pdfObjectKey).toBeNull();
    await ensureIssuedInvoicePdf(companyId, draft.id);
    expect((await readInvoice(companyId, draft.id)).pdfObjectKey).not.toBeNull(); expect(posts).toBe(1);
    expect(fx.render).toHaveBeenCalledTimes(2);
  });
  it("adopts an uploaded PDF after pointer loss without rendering it again", async () => {
    const draft = await fresh(); await push(draft.id);
    await db.update(invoices).set({ pdfObjectKey: null }).where(eq(invoices.id, draft.id));
    await ensureIssuedInvoicePdf(companyId, draft.id); expect(fx.render).toHaveBeenCalledTimes(1);
  });
  it("preserves issuance after storage failure and permits a storage retry", async () => {
    const draft = await fresh();
    vi.mocked(issuedInvoicePdfs.save).mockRejectedValueOnce(new Error("Synthetic storage failure"));
    const issued = await push(draft.id);
    expect(issued.status).toBe("issued"); expect(issued.pdfObjectKey).toBeNull();
    await ensureIssuedInvoicePdf(companyId, draft.id);
    expect((await readInvoice(companyId, draft.id)).pdfObjectKey).not.toBeNull(); expect(posts).toBe(1);
  });
  it("leaves an issued invoice and its live sources intact after two stale void responses", async () => {
    const draft = await fresh(); await push(draft.id);
    const original = fx.request.getMockImplementation()!;
    let attempts = 0;
    fx.request.mockImplementation(async (...args) => {
      if (String(args[2]).includes("operation=void")) {
        attempts++;
        return new Response(JSON.stringify({ Fault: { Error: [{ code: "5010" }] } }), { status: 400 });
      }
      return original(...args);
    });
    await expect(voidInvoice(companyId, null, draft.id, { reason: "Correction" })).rejects.toMatchObject({ error: "QBO_STALE_OBJECT" });
    const unchanged = await readInvoice(companyId, draft.id);
    expect(unchanged.status).toBe("issued"); expect(unchanged.lines.every(l => l.live)).toBe(true);
    expect(attempts).toBe(2);
    expect(await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, draft.id), eq(invoiceEvents.kind, "voided")))).toEqual([]);
  });
  it("voids using a fresh token with exactly one 5010 retry and releases sources", async () => {
    const draft = await fresh();
    const [type] = await db.insert(ticketTypes).values({ companyId, name: "IC3 proof" }).returning();
    const [status] = await db.insert(ticketTypeStatuses).values({ ticketTypeId: type.id, name: "Open", displayOrder: 0 }).returning();
    const [ticket] = await db.insert(tickets).values({ companyId, customerId, ticketTypeId: type.id, currentStatusId: status.id,
      title: "IC3 source proof", createdById: actor }).returning();
    await db.update(invoiceLines).set({ sourceType: "ticket", sourceId: ticket.id }).where(eq(invoiceLines.id, draft.lines[0].id));
    const another = await fresh();
    await expect(db.update(invoiceLines).set({ sourceType: "ticket", sourceId: ticket.id }).where(eq(invoiceLines.id, another.lines[0].id))).rejects.toThrow();
    await pushInvoice(companyId, actor, draft.id, { acknowledgeWarnings: true });
    expect((await readInvoice(companyId, draft.id)).issuedById).toBe(actor);
    expect((await db.select().from(tickets).where(eq(tickets.id, ticket.id)))[0].invoiceNumber).toBe(draft.number);
    stale = true;
    const voided = await voidInvoice(companyId, null, draft.id, { reason: "Test correction" });
    expect(voided.status).toBe("void"); expect(voided.lines.every(l => !l.live)).toBe(true); expect(voids).toBe(2);
    const key = `inv:${draft.id}:r0:void`;
    const writes = fx.request.mock.calls.filter(c => String(c[2]).includes("operation=void"));
    expect(writes.map(c => new URL(`https://fixture.invalid${c[2]}`).searchParams.get("requestid")))
      .toEqual([qboRequestId(key), qboRequestId(key)]);
    expect(await db.select().from(invoiceQboPushes).where(and(eq(invoiceQboPushes.invoiceId, draft.id), eq(invoiceQboPushes.operation, "void"))))
      .toMatchObject([{ idempotencyKey: key }]);
    expect((await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, draft.id), eq(invoiceEvents.kind, "voided"))))[0].detail)
      .toEqual({ reason: "Test correction" });
    expect((await db.select().from(tickets).where(eq(tickets.id, ticket.id)))[0].invoiceNumber).toBeNull();
    await db.update(invoiceLines).set({ sourceType: "ticket", sourceId: ticket.id }).where(eq(invoiceLines.id, another.lines[0].id));
    await expect(voidInvoice(companyId, null, another.id, { reason: "Not issued" })).rejects.toMatchObject({ error: "INVOICE_NOT_ISSUED" });
    await expect(voidInvoice(companyId, null, draft.id, { reason: " " })).rejects.toThrow();
  });
  it("enforces readiness, active bindings, baseline, write flag and warning acknowledgement", async () => {
    const draft = await fresh();
    await db.update(qboItemCache).set({ active: false }).where(and(eq(qboItemCache.companyId, companyId), eq(qboItemCache.qboId, "landscape_labor")));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "CATEGORY_NOT_LINKED" });
    await db.update(qboItemCache).set({ active: true }).where(eq(qboItemCache.companyId, companyId));
    await db.update(qboConnections).set({ customerBaselineAt: null }).where(eq(qboConnections.companyId, companyId));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "CUSTOMER_NOT_SYNCED" });
    await db.update(qboConnections).set({ customerBaselineAt: new Date() }).where(eq(qboConnections.companyId, companyId));
    await db.update(settings).set({ featureFlags: '{"invoiceCenter":true}' }).where(eq(settings.companyId, companyId));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_WRITE_OFF" });
    await db.update(settings).set({ featureFlags: '{"invoiceCenter":true,"qbo_write":true}' }).where(eq(settings.companyId, companyId));
    await db.update(qboCustomerCache).set({ email: null }).where(eq(qboCustomerCache.companyId, companyId));
    await expect(pushInvoice(companyId, null, draft.id, { acknowledgeWarnings: false })).rejects.toMatchObject({ error: "WARNINGS_NOT_ACKNOWLEDGED" });
    await db.update(qboCustomerCache).set({ email: "test@example.invalid" }).where(eq(qboCustomerCache.companyId, companyId));
    expect(posts).toBe(0);
  });
  it("protects private issued storage from generic readers and upload grants", async () => {
    const storage = new ObjectStorageService();
    await expect(storage.getObjectEntityFile(`/objects/invoices/${companyId}/PR-1001/r0.pdf`)).rejects.toBeInstanceOf(ObjectNotFoundError);
    await expect(storage.getScopedUploadURL("invoices/test/PR-1001/r0.pdf")).rejects.toThrow("Invalid scoped upload");
  });
  it("rejects cross-company reads, disconnected and changed connections, and development production writes", async () => {
    const draft = await fresh();
    await expect(pushInvoice("not-this-company", null, draft.id, {})).rejects.toMatchObject({ status: 404 });
    await expect(readIssuedInvoicePdf("not-this-company", draft.id)).rejects.toMatchObject({ status: 404 });
    await db.update(qboConnections).set({ status: "expired" }).where(eq(qboConnections.companyId, companyId));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_NOT_CONNECTED" });
    await db.update(qboConnections).set({ status: "connected" }).where(eq(qboConnections.companyId, companyId));
    timeout = true; await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    await db.update(qboConnections).set({ realmId: "different-realm" }).where(eq(qboConnections.companyId, companyId));
    await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_COMPANY_CHANGED" });
    await db.update(qboConnections).set({ realmId: "disposable-realm", environment: "production" }).where(eq(qboConnections.companyId, companyId));
    const oldEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "development";
      await expect(push(draft.id)).rejects.toMatchObject({ error: "QBO_SANDBOX_REQUIRED" });
    } finally {
      process.env.NODE_ENV = oldEnv;
      await db.update(qboConnections).set({ environment: "sandbox" }).where(eq(qboConnections.companyId, companyId));
    }
    expect(posts).toBe(1);
  });
  it("rejects the first void after a realm change even if the other realm has an overlapping invoice ID", async () => {
    const draft = await fresh(); const issued = await push(draft.id);
    // The mock would return the same Id in either realm. Provenance must stop
    // the operation before even reading that realm-local ID.
    expect(issued.qboInvoiceId).not.toBeNull();
    await db.update(qboConnections).set({ realmId: "different-realm" }).where(eq(qboConnections.companyId, companyId));
    fx.request.mockClear();
    try {
      await expect(voidInvoice(companyId, null, draft.id, { reason: "Correction" })).rejects.toMatchObject({ error: "QBO_COMPANY_CHANGED" });
      expect(fx.request).not.toHaveBeenCalled(); expect(voids).toBe(0);
      expect((await readInvoice(companyId, draft.id)).status).toBe("issued");
      expect(await db.select().from(invoiceQboPushes).where(and(eq(invoiceQboPushes.invoiceId, draft.id), eq(invoiceQboPushes.operation, "void")))).toEqual([]);
    } finally { await db.update(qboConnections).set({ realmId: "disposable-realm" }).where(eq(qboConnections.companyId, companyId)); }
    await db.update(invoiceQboPushes).set({ qboRealmId: null }).where(and(eq(invoiceQboPushes.invoiceId, draft.id), eq(invoiceQboPushes.operation, "create")));
    await expect(voidInvoice(companyId, null, draft.id, { reason: "Missing provenance" })).rejects.toMatchObject({ error: "QBO_ISSUANCE_NOT_VERIFIED" });
    expect(fx.request).not.toHaveBeenCalled();
  });
});
