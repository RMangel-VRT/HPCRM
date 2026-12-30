import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
const fx = vi.hoisted(() => ({ request: vi.fn(), render: vi.fn(), rollback: false }));
vi.mock("./qboClient", async original => ({ ...await original<typeof import("./qboClient")>(), qboRequest: fx.request }));
vi.mock("./documents/render", () => ({ renderDocumentPdf: fx.render }));
vi.mock("./invoices", async original => {
  const actual = await original<typeof import("./invoices")>();
  return { ...actual, setInvoiceStatus: async (...args: Parameters<typeof actual.setInvoiceStatus>) => {
    if (fx.rollback && args[3] === "issued") { fx.rollback = false; throw new Error("Local promotion failure"); }
    return actual.setInvoiceStatus(...args);
  } };
});
import { companies, customers, settings, invoices, invoiceLines, invoiceEvents, invoiceQboPushes, invoiceSends,
  invoiceNumberSequences, qboConnections, qboCustomerCache, qboItemCache, qboUmbrellaItems, users,
  tickets, ticketTypes, ticketTypeStatuses, campaigns, campaignItems, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { createDraftInvoice, createInvoiceLine, patchInvoiceLine, deleteInvoiceLine, patchDraftInvoice, reviseInvoice, cancelDraftInvoice } from "./invoices";
import { pushInvoice, qboRequestId, updateQboInvoice, voidInvoice } from "./invoiceQbo";
import { readInvoice, listInvoices, readInvoiceEvents } from "./invoiceReads";
import { pullPayments } from "./invoicePayments";
import { previewMonthlyRun } from "./invoiceMonthly";
import { issuedInvoicePdfs, readIssuedInvoicePdf } from "./invoiceIssuedPdf";
import { previewInvoiceEmail } from "./invoiceEmail";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { sourceInvoicePanel } from "./invoiceJobSources";
import { lockVisitCompany } from "../lib/visitLocks";
import { registerInvoiceRoutes } from "../routes/invoices";
import express from "express";
import request from "supertest";

const companyId = `ic9-${randomUUID()}`, actorId = randomUUID();
let customerId: string, seq = 3000, stale = 0, fail = false, timeout = false;
const objects = new Map<string, Buffer>(), remote = new Map<string, any>();
const replayedUpdates = new Map<string, any>();
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, name: "IC9 disposable", slug: companyId });
  await db.insert(users).values({ id: actorId, name: "Invoice fixture actor", passwordHash: "not-a-login" });
  customerId = (await db.insert(customers).values({ companyId, name: "Disposable invoice property", street: "Test", city: "Test",
    state: "CO", zip: "00000", qboCustomerId: "customer", qboSyncState: "in_sync" }).returning())[0].id;
  await db.insert(settings).values({ companyId, companyName: "IC9", featureFlags: '{"invoiceCenter":true,"qbo_write":true}' });
  await db.insert(qboConnections).values({ companyId, realmId: "fixture", environment: "sandbox", status: "connected",
    customerBaselineAt: new Date(),
    accessTokenEnc: "not-a-token", refreshTokenEnc: "not-a-token", tokenExpiresAt: new Date() });
  await db.insert(qboCustomerCache).values({ companyId, qboId: "customer", displayName: "Disposable", active: true,
    email: "fixture@example.invalid", syncedAt: new Date() });
  await db.insert(qboItemCache).values({ companyId, qboId: "labor", name: "Labor", type: "Service", active: true, fetchedAt: new Date() });
  await db.insert(qboUmbrellaItems).values({ companyId, key: "landscape_labor", label: "Labor", qboItemId: "labor", qboSyncedAt: new Date() });
  await db.insert(qboUmbrellaItems).values({ companyId, key: "grounds_contract", label: "Grounds contract", qboItemId: "labor", qboSyncedAt: new Date() });
  vi.spyOn(issuedInvoicePdfs, "read").mockImplementation(async key => objects.get(key) ?? null);
  vi.spyOn(issuedInvoicePdfs, "save").mockImplementation(async (key, bytes) => { objects.set(key, bytes); });
});
afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actorId));
  vi.restoreAllMocks();
  await Promise.all([pool.end(), schemaPool.end()]);
});
beforeEach(() => {
  stale = 0; fail = false; timeout = false; fx.rollback = false;
  replayedUpdates.clear();
  fx.render.mockReset().mockResolvedValue(Buffer.from("%PDF-fixture"));
  fx.request.mockReset().mockImplementation(async (_company: string, method: string, path: string, body: any) => {
    expect(_company).toBe(companyId);
    if (method === "GET" && path.startsWith("/invoice/")) return response({ Invoice: remote.get(decodeURIComponent(path.slice(9))) });
    if (method === "GET" && path.startsWith("/query")) {
      const query = new URL(`https://fixture.invalid${path}`).searchParams.get("query")!;
      const ids = [...query.matchAll(/'([^']+)'/g)].map(m => m[1]);
      return response({ QueryResponse: { Invoice: [...remote.values()].filter(r => ids.includes(r.Id)) } });
    }
    expect(method).toBe("POST");
    const requestId = new URL(`https://fixture.invalid${path}`).searchParams.get("requestid")!;
    expect(encodeURIComponent(requestId).length).toBeLessThanOrEqual(50);
    // Any accidental create fails the entire test, not just a post-count assertion.
    expect(body.sparse).toBe(true); expect(body.Id).toBeTruthy(); expect(body).not.toHaveProperty("TxnDate");
    if (replayedUpdates.has(requestId)) return response({ Invoice: replayedUpdates.get(requestId) });
    if (fail) return response({ Fault: { Error: [{ code: "6000" }] } }, 400);
    if (stale-- > 0) return response({ Fault: { Error: [{ code: "5010" }] } }, 400);
    const old = remote.get(body.Id);
    const sales = body.Line.filter((l: any) => l.DetailType === "SalesItemLineDetail").reduce((n: number, l: any) => n + l.Amount, 0);
    const discount = body.Line.filter((l: any) => l.DetailType === "DiscountLineDetail").reduce((n: number, l: any) => n + l.Amount, 0);
    const total = sales - discount, paid = old.TotalAmt - old.Balance;
    const updated = { ...old, ...body, TotalAmt: total, Balance: total - paid, SyncToken: String(Number(old.SyncToken) + 1) };
    remote.set(body.Id, updated);
    replayedUpdates.set(requestId, updated);
    if (timeout) { timeout = false; throw new Error("Lost response"); }
    return response({ Invoice: updated });
  });
});
afterEach(() => {
  for (const call of fx.request.mock.calls.filter(c => c[1] === "POST")) {
    const id = new URL(`https://fixture.invalid${call[2]}`).searchParams.get("requestid")!;
    expect(id).toMatch(/^[a-f0-9]{40}-\d+$/);
    expect(encodeURIComponent(id)).toBe(id);
    expect(encodeURIComponent(id).length).toBeLessThanOrEqual(50);
  }
});
async function issued(over: Partial<typeof invoices.$inferInsert> = {}) {
  const n = ++seq, qboId = `invoice-${n}`, number = `${over.invoicePrefix ?? "PR"}-${n}`;
  const [row] = await db.insert(invoices).values({ companyId, customerId, invoicePrefix: "PR", invoiceSeq: n, kind: "standalone",
    title: "Issued work", status: "issued", qboState: "reconciled", preTaxTotalCents: 10000, subtotalCents: 10000,
    qboInvoiceId: qboId, qboSyncToken: "0", qboDocNumber: number, txnDate: "2026-01-10",
    totalCents: 10000, balanceCents: 10000, taxCents: 0, dueDate: "2026-02-10",
    billToSnapshot: { name: "Frozen bill", address: "Frozen address" }, workLocationSnapshot: { name: "Frozen site", address: "Frozen location" },
    issuedAt: new Date(), pdfObjectKey: `invoices/${companyId}/${number}/r0.pdf`, ...over }).returning();
  await db.insert(invoiceLines).values({ companyId, invoiceId: row.id, category: "landscape_labor", description: "Frozen work",
    quantity: "1.00", unit: "hr", rateCents: 10000, amountCents: 10000, sectionLabel: "Accepted section",
    rateSource: "contract", rateKey: "labor", resolvedRateCents: 10000 });
  await db.insert(invoiceQboPushes).values({ companyId, invoiceId: row.id, revision: 0, operation: "create", status: "succeeded",
    idempotencyKey: randomUUID(), qboRealmId: "fixture", qboEnvironment: "sandbox",
    requestSnapshot: { body: { CustomerRef: { value: "customer" }, DocNumber: number, TxnDate: row.txnDate } } });
  remote.set(qboId, { Id: qboId, SyncToken: "0", DocNumber: number, TotalAmt: 100, Balance: row.paymentState === "partial" ? 50 : 100,
    DueDate: "2026-02-10", TxnDate: row.txnDate, TxnTaxDetail: { TotalTax: 0 } });
  objects.set(row.pdfObjectKey!, Buffer.from("%PDF-original"));
  return row;
}
const get = (id: string) => readInvoice(companyId, id);
async function revised() { const old = await issued(); return { old, draft: await reviseInvoice(companyId, actorId, old.id) }; }
describe("IC9 real PostgreSQL lifecycle and mocked transport", { timeout: 120000 }, () => {
  it("selects one monthly revision for rows, totals and actions, restoring issued fallback after cancellation", async () => {
    const month = "2026-01-01";
    const old = await issued({ kind: "monthly", periodMonth: month, invoicePrefix: "MA" });
    await db.update(invoiceLines).set({ category: "grounds_contract" }).where(eq(invoiceLines.invoiceId, old.id));
    const check = async (id: string, amountCents: number, status: string) => {
      const run = await previewMonthlyRun(companyId, month);
      expect(run.invoices).toHaveLength(1);
      expect(run.invoices[0]).toMatchObject({ id, status, preTaxTotalCents: amountCents });
      expect(run.totals).toMatchObject({ invoiceCount: 1, maCount: 1, amountCents });
    };
    await check(old.id, 10000, "issued");
    const draft = await reviseInvoice(companyId, actorId, old.id);
    await check(draft.id, 10000, "draft");
    await patchInvoiceLine(companyId, actorId, draft.id, draft.lines[0].id, { quantity: "2" });
    await check(draft.id, 20000, "draft");
    await cancelDraftInvoice(companyId, actorId, draft.id, "Keep effective monthly invoice");
    await check(old.id, 10000, "issued");
    const next = await reviseInvoice(companyId, actorId, old.id);
    await patchInvoiceLine(companyId, actorId, next.id, next.lines[0].id, { quantity: "1.50" });
    await check(next.id, 15000, "draft");
    await pushInvoice(companyId, actorId, next.id, { acknowledgeWarnings: true });
    await check(next.id, 15000, "issued");
    expect((await get(old.id)).status).toBe("superseded");
  });
  it("builds/replays the index migration; permits issued+draft and rejects duplicate drafts, issued and void", async () => {
    const client = await pool.connect(), name = `ic9_proof_${randomUUID().replaceAll("-", "")}`;
    try {
      await client.query(`CREATE SCHEMA "${name}"; SET search_path TO "${name}"`);
      await client.query("CREATE TABLE companies(id varchar primary key); CREATE TABLE customers(id varchar primary key); CREATE TABLE users(id varchar primary key); CREATE TABLE email_logs(id varchar primary key)");
      await client.query(await readFile(new URL("../../../../.migration-backup/migrations/0060_invoices.sql", import.meta.url), "utf8"));
      const migration = await readFile(new URL("../../../../.migration-backup/migrations/0105_invoice_revisions.sql", import.meta.url), "utf8");
      await client.query(migration); await client.query(migration);
      await client.query("INSERT INTO companies VALUES ('c'); INSERT INTO customers VALUES ('p')");
      const insert = (r: number, status: string) => client.query("INSERT INTO invoices(company_id,customer_id,invoice_prefix,invoice_seq,revision,kind,title,status) VALUES ('c','p','MA',1001,$1,'standalone','Proof',$2)", [r, status]);
      await insert(0, "issued"); await insert(1, "draft");
      await expect(insert(2, "draft")).rejects.toMatchObject({ code: "23505", constraint: "invoices_draft_number_idx" });
      await expect(insert(2, "issued")).rejects.toMatchObject({ code: "23505", constraint: "invoices_issued_number_idx" });
      await expect(insert(2, "void")).rejects.toMatchObject({ code: "23505", constraint: "invoices_issued_number_idx" });
      expect((await client.query("SELECT count(*)::int AS n FROM invoices")).rows[0].n).toBe(2);
    } finally { await client.query(`SET search_path TO public; DROP SCHEMA IF EXISTS "${name}" CASCADE`); client.release(); }
  });
  it("blocks paid, permits partial with warning facts and never allocates another sequence", async () => {
    const paid = await issued({ paymentState: "paid" });
    await expect(reviseInvoice(companyId, actorId, paid.id)).rejects.toMatchObject({ status: 409, error: "INVOICE_PAID" });
    const partial = await issued({ paymentState: "partial" });
    const before = await db.select().from(invoiceNumberSequences).where(eq(invoiceNumberSequences.companyId, companyId));
    const draft = await reviseInvoice(companyId, actorId, partial.id);
    expect(draft).toMatchObject({ revision: 1, invoiceSeq: partial.invoiceSeq, paymentState: "partial", status: "draft", supersedesInvoiceId: partial.id,
      qboInvoiceId: partial.qboInvoiceId, txnDate: partial.txnDate, pdfObjectKey: null, deliveryState: "not_sent" });
    expect(await db.select().from(invoiceNumberSequences).where(eq(invoiceNumberSequences.companyId, companyId))).toEqual(before);
    expect((await readInvoiceEvents(companyId, draft.id)).find(e => e.kind === "revision_started")?.detail).toMatchObject({ partialPayment: true });
  });
  it("copies every source/provenance/header and swaps all live claims without rewriting old content", async () => {
    const old = await issued({ poNumber: "PO original", memo: "Original note", laborDiscountKind: "percent", laborDiscountValue: 1000,
      laborDiscountLabel: "Courtesy", workLocationLabel: "Site" });
    for (const sourceType of ["ticket", "estimate_line", "term_billing_month", "campaign_item", "snow_impact"] as const)
      await db.insert(invoiceLines).values({ companyId, invoiceId: old.id, category: "landscape_labor", description: sourceType,
        quantity: "1", unit: "hr", rateCents: 200, amountCents: 200, sourceType, sourceId: randomUUID(), sourceLabel: "Source" });
    const before = await get(old.id), draft = await reviseInvoice(companyId, actorId, old.id), after = await get(old.id);
    expect(draft).toMatchObject({ poNumber: "PO original", memo: "Original note", laborDiscountKind: "percent", laborDiscountValue: 1000,
      laborDiscountLabel: "Courtesy", workLocationLabel: "Frozen site" });
    expect(draft.lines).toHaveLength(6); expect(after.status).toBe("issued"); expect(after.lines.every(l => !l.live)).toBe(true);
    for (const line of before.lines) expect(draft.lines.find(l => l.description === line.description)).toMatchObject({
      sourceType: line.sourceType, sourceId: line.sourceId, sourceLabel: line.sourceLabel, quantity: line.quantity, rateCents: line.rateCents,
      amountCents: line.amountCents, sectionLabel: line.sectionLabel, resolvedRateCents: line.resolvedRateCents, live: true });
    expect((await readInvoiceEvents(companyId, old.id)).some(e => e.kind === "revision_started")).toBe(true);
  });
  it("allows exactly one concurrent revision; cancellation restores claims and retains history; next attempt gets a fresh revision", async () => {
    const old = await issued();
    await db.insert(invoiceLines).values({ companyId, invoiceId: old.id, category: "landscape_labor", description: "Source",
      quantity: "1", unit: "hr", rateCents: 100, amountCents: 100, sourceType: "term_billing_month", sourceId: randomUUID() });
    const results = await Promise.allSettled([reviseInvoice(companyId, actorId, old.id), reviseInvoice(companyId, actorId, old.id)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { error: "REVISION_IN_PROGRESS" } });
    const draft = (results.find(r => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof reviseInvoice>>>).value;
    await expect(deleteInvoiceLine(companyId, actorId, draft.id, draft.lines.find(l => l.sourceId)!.id)).rejects.toMatchObject({ error: "SOURCE_LINE_REQUIRED" });
    const cancelled = await cancelDraftInvoice(companyId, actorId, draft.id, "Keep original");
    expect(cancelled.status).toBe("cancelled"); expect(cancelled.lines.every(l => !l.live)).toBe(true);
    expect((await get(old.id)).lines.every(l => l.live)).toBe(true);
    expect((await readInvoiceEvents(companyId, old.id)).some(e => e.kind === "revision_cancelled")).toBe(true);
    const next = await reviseInvoice(companyId, actorId, old.id);
    expect(next.revision).toBe(2); expect((await get(draft.id)).status).toBe("cancelled");
  });
  it("blocks issued actions and identity changes while a revision is open", async () => {
    const { old, draft } = await revised();
    await expect(voidInvoice(companyId, actorId, old.id, { reason: "Conflict" })).rejects.toMatchObject({ error: "REVISION_IN_PROGRESS" });
    await expect(updateQboInvoice(companyId, actorId, old.id)).rejects.toMatchObject({ error: "REVISION_IN_PROGRESS" });
    await expect(patchDraftInvoice(companyId, actorId, draft.id, { txnDate: "2026-12-01" })).rejects.toMatchObject({ error: "REVISION_IDENTITY_LOCKED" });
    await expect(patchDraftInvoice(companyId, actorId, draft.id, { customerId: "other" })).rejects.toMatchObject({ error: "REVISION_IDENTITY_LOCKED" });
    expect(fx.request).not.toHaveBeenCalled();
  });
  it("reports line additions/removals/changes and totals; number search returns only the current row", async () => {
    const { old, draft } = await revised();
    await patchInvoiceLine(companyId, actorId, draft.id, draft.lines[0].id, { quantity: "2" });
    await createInvoiceLine(companyId, actorId, draft.id, { category: "landscape_labor", description: "Extra", unit: "hr", quantity: "1", rateCents: 1000 });
    expect((await get(draft.id)).revisionChanges).toEqual({ added: 1, changed: 1, removed: 0, beforeCents: 10000, afterCents: 21000 });
    const current = await get(draft.id);
    await deleteInvoiceLine(companyId, actorId, draft.id, current.lines[0].id);
    expect((await get(draft.id)).revisionChanges).toMatchObject({ added: 1, changed: 0, removed: 1 });
    expect((await listInvoices(companyId, { search: draft.number })).map(i => i.id)).toEqual([draft.id]);
    await cancelDraftInvoice(companyId, actorId, draft.id, "Stop");
    expect((await listInvoices(companyId, { search: draft.number })).map(i => i.id)).toEqual([old.id]);
  });
  it("updates the same remote Id/number/date with a discount, promotes atomically and freezes distinct PDFs", async () => {
    const { old, draft } = await revised();
    await patchInvoiceLine(companyId, actorId, draft.id, draft.lines[0].id, { quantity: "2" });
    await patchDraftInvoice(companyId, actorId, draft.id, { totalDiscount: { kind: "percent", value: "10", label: "Courtesy" } });
    const result = await pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true });
    expect(result).toMatchObject({ status: "issued", qboInvoiceId: old.qboInvoiceId, qboDocNumber: draft.number, txnDate: old.txnDate,
      preTaxTotalCents: 18000, totalCents: 18000, qboState: "reconciled", billToSnapshot: old.billToSnapshot, workLocationSnapshot: old.workLocationSnapshot });
    expect((await get(old.id)).status).toBe("superseded");
    expect(result.pdfObjectKey).toBe(`invoices/${companyId}/${draft.number}/r1.pdf`);
    expect((await readIssuedInvoicePdf(companyId, old.id)).buffer.toString()).toBe("%PDF-original");
    expect(fx.render.mock.calls[0][0].html).toContain("Rev 1");
    expect(fx.render.mock.calls[0][0].shortHeaderNumber).toContain("Rev 1");
    const posts = fx.request.mock.calls.filter(c => c[1] === "POST");
    expect(posts).toHaveLength(1);
    expect((await db.select().from(invoiceQboPushes).where(eq(invoiceQboPushes.invoiceId, draft.id)))[0].idempotencyKey).toBe(`inv:${draft.id}:r1:update`);
    expect(posts[0][3]).toMatchObject({ Id: old.qboInvoiceId, DocNumber: draft.number, sparse: true });
    expect((await pushInvoice(companyId, actorId, draft.id, {})).status).toBe("issued");
    expect(fx.request.mock.calls.filter(c => c[1] === "POST")).toHaveLength(1);
  });
  it("refreshes 5010 once, keeps stable per-revision idempotency and never creates", async () => {
    const { draft } = await revised(); stale = 1;
    await pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true });
    const calls = fx.request.mock.calls.filter(c => c[1] === "POST");
    expect(calls).toHaveLength(2);
    const requestIds = calls.map(c => new URL(`https://fixture.invalid${c[2]}`).searchParams.get("requestid")!);
    expect(requestIds[0]).toBe(qboRequestId(`inv:${draft.id}:r1:update`, 0));
    expect(requestIds[1]).toBe(requestIds[0].slice(0, -1) + "1");
    for (const call of calls) expect((call[3] as { PrivateNote: string }).PrivateNote.endsWith(` · Rev 1 · CRM ${draft.id.slice(0, 8)}`)).toBe(true);
    expect((await get(draft.id)).status).toBe("issued");
  });
  it("serializes concurrent pushes and makes one remote update only", async () => {
    const { old, draft } = await revised();
    const results = await Promise.all([pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true }),
      pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true })]);
    expect(results.every(r => r.status === "issued")).toBe(true);
    expect(fx.request.mock.calls.filter(c => c[1] === "POST")).toHaveLength(1);
    expect((await get(old.id)).status).toBe("superseded");
  });
  it("keeps completed job/campaign mirrors effective during editing and after promotion and payment pull", async () => {
    const old = await issued();
    const [type] = await db.insert(ticketTypes).values({ companyId, name: `Task ${randomUUID()}`, typeKey: "task", category: "quick_task" }).returning();
    const statuses = await db.insert(ticketTypeStatuses).values([
      { ticketTypeId: type.id, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 0 },
      { ticketTypeId: type.id, name: "Done", statusKey: "closed_won", displayOrder: 1, isFinal: "true" },
    ]).returning();
    const completedAt = new Date("2026-01-09T18:00:00Z");
    const [job] = await db.insert(tickets).values({ companyId, customerId, ticketTypeId: type.id, currentStatusId: statuses[1].id,
      title: "Completed revision fixture", createdById: actorId, completedAt, invoiceNumber: `PR-${old.invoiceSeq}` }).returning();
    const [campaign] = await db.insert(campaigns).values({ companyId, title: "Fixture work", category: "extra_billable",
      windowStart: "2026-01-01", windowEnd: "2026-01-31", createdById: actorId }).returning();
    await db.insert(campaignItems).values({ companyId, campaignId: campaign.id, customerId, customerName: "Fixture", ticketId: job.id, billingStatus: "invoiced" });
    await db.update(invoiceLines).set({ sourceType: "ticket", sourceId: job.id }).where(eq(invoiceLines.invoiceId, old.id));
    const draft = await reviseInvoice(companyId, actorId, old.id);
    await db.transaction(async tx => { await lockVisitCompany(tx, companyId); await invoiceSourceSync(tx, old, "payment"); });
    expect((await db.select().from(campaignItems).where(eq(campaignItems.ticketId, job.id)))[0].billingStatus).toBe("invoiced");
    expect((await sourceInvoicePanel(companyId, "ticket", job.id)).invoices).toHaveLength(2);
    await pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true });
    expect((await db.select().from(tickets).where(eq(tickets.id, job.id)))[0]).toMatchObject({
      currentStatusId: statuses[1].id, completedAt, invoiceNumber: draft.number });
    remote.get(old.qboInvoiceId!).Balance = 0;
    await pullPayments(companyId);
    expect((await get(draft.id)).paymentState).toBe("paid");
    expect((await db.select().from(campaignItems).where(eq(campaignItems.ticketId, job.id)))[0].billingStatus).toBe("paid");
  });
  it("leaves the old invoice intact on rejection, permits edits and retry", async () => {
    const { old, draft } = await revised(), before = await get(old.id); fail = true;
    await expect(pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true })).rejects.toMatchObject({ status: 502 });
    expect(await get(old.id)).toEqual(before);
    expect((await get(draft.id)).status).toBe("draft");
    expect((await get(draft.id)).lastPushError).toMatchObject({ code: "QBO_REQUEST_FAILED" });
    await patchDraftInvoice(companyId, actorId, draft.id, { memo: "Corrected" });
    fail = false;
    expect((await pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true })).status).toBe("issued");
  });
  it("rolls back supersession on local failure and freezes draft edits/cancel until recovery succeeds", async () => {
    const { old, draft } = await revised(); fx.rollback = true;
    await expect(pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true })).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    expect((await get(old.id)).status).toBe("issued"); expect((await get(draft.id)).status).toBe("draft");
    await expect(patchDraftInvoice(companyId, actorId, draft.id, { title: "Unsafe" })).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    await expect(cancelDraftInvoice(companyId, actorId, draft.id, "Unsafe")).rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    expect((await pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true })).status).toBe("issued");
  });
  it("rejects a newly paid remote invoice before any revision write", async () => {
    const { old, draft } = await revised(); remote.get(old.qboInvoiceId!).Balance = 0;
    await expect(pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true })).rejects.toMatchObject({ error: "INVOICE_PAID" });
    expect(fx.request.mock.calls.filter(c => c[1] === "POST")).toHaveLength(0);
    expect((await get(old.id)).status).toBe("issued");
  });
  it.each(["rollback", "timeout"])("recovers an accepted update after %s and payment polling marks the predecessor paid", async failure => {
    const old = await issued({ paymentState: "partial", balanceCents: 5000 });
    const draft = await reviseInvoice(companyId, actorId, old.id);
    await patchInvoiceLine(companyId, actorId, draft.id, draft.lines[0].id, { quantity: "0.50" });
    fx.rollback = failure === "rollback"; timeout = failure === "timeout";
    await expect(pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true })).rejects.toBeTruthy();
    const acceptedToken = remote.get(old.qboInvoiceId!).SyncToken;
    expect((await get(old.id)).status).toBe("issued");
    await pullPayments(companyId);
    expect((await get(old.id)).paymentState).toBe("paid");
    await expect(cancelDraftInvoice(companyId, actorId, draft.id, "Cannot abandon an accepted update"))
      .rejects.toMatchObject({ error: "PUSH_RECOVERY_REQUIRED" });
    const recovered = await pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true });
    expect(recovered).toMatchObject({ status: "issued", paymentState: "paid", totalCents: 5000, balanceCents: 0 });
    expect((await get(old.id)).status).toBe("superseded");
    expect(remote.get(old.qboInvoiceId!).SyncToken).toBe(acceptedToken);
    const posts = fx.request.mock.calls.filter(c => c[1] === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1][2]).toBe(posts[0][2]);
  });
  it("shows revised wording only after a real successful predecessor send and exposes both sends", async () => {
    const { old, draft } = await revised();
    await pushInvoice(companyId, actorId, draft.id, { acknowledgeWarnings: true });
    const deps = { storage: issuedInvoicePdfs, send: vi.fn(), senders: vi.fn().mockResolvedValue([]) };
    const user = { id: actorId, activeCompanyId: companyId } as any;
    expect((await previewInvoiceEmail(user, draft.id, {}, deps)).subject).not.toContain("Revised");
    await db.insert(invoiceSends).values({ companyId, invoiceId: old.id, revision: 0, status: "failed", toAddresses: ["fixture@example.invalid"] });
    expect((await previewInvoiceEmail(user, draft.id, {}, deps)).subject).not.toContain("Revised");
    await db.insert(invoiceSends).values({ companyId, invoiceId: old.id, revision: 0, status: "sent", toAddresses: ["fixture@example.invalid"], sentAt: new Date("2026-01-15T18:00:00Z") });
    const preview = await previewInvoiceEmail(user, draft.id, {}, deps);
    expect(preview.subject).toContain("Revised invoice"); expect(preview.text).toContain("Jan 15, 2026");
    await db.insert(invoiceSends).values({ companyId, invoiceId: draft.id, revision: 1, status: "sent", toAddresses: ["fixture@example.invalid"], sentAt: new Date() });
    expect((await get(draft.id)).revisionSends?.map(s => s.revision).sort()).toEqual([0, 1]);
  });
  it("permits admin/office only, returns exact paid error and keeps flag/company boundaries", async () => {
    const old = await issued({ paymentState: "paid" });
    for (const role of ["admin", "office", "account_manager"]) {
      const app = express(); app.use(express.json());
      app.use((req, _res, next) => { req.user = { id: actorId, activeCompanyId: companyId, activeRole: role, activeTags: ["billing"] } as any;
        req.isAuthenticated = (() => true) as any; next(); });
      registerInvoiceRoutes(app);
      const result = await request(app).post(`/api/invoices/${old.id}/revise`).set("X-Company-Id", companyId).send({});
      expect(result.status).toBe(role === "account_manager" ? 403 : 409);
      if (role !== "account_manager") expect(result.body).toEqual({ error: "INVOICE_PAID", message: "Paid invoices can't be revised. Ask the bookkeeper about a credit." });
      expect((await request(app).post(`/api/invoices/${old.id}/revise`).set("X-Company-Id", "another-company").send({})).status).toBe(409);
    }
    await expect(reviseInvoice("another-company", actorId, old.id)).rejects.toMatchObject({ status: 404 });
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: actorId, activeCompanyId: companyId, activeRole: "office" } as any;
      req.isAuthenticated = (() => true) as any; next(); }); registerInvoiceRoutes(app);
    await db.update(settings).set({ featureFlags: '{"invoiceCenter":false}' }).where(eq(settings.companyId, companyId));
    expect((await request(app).post(`/api/invoices/${old.id}/revise`).set("X-Company-Id", companyId).send({})).status).toBe(404);
    await db.update(settings).set({ featureFlags: '{"invoiceCenter":true,"qbo_write":true}' }).where(eq(settings.companyId, companyId));
  });
});
