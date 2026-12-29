import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
const fx = vi.hoisted(() => ({ request: vi.fn(), render: vi.fn() }));
vi.mock("./qboClient", async original => ({ ...await original<typeof import("./qboClient")>(), qboRequest: fx.request }));
vi.mock("./documents/render", () => ({ renderDocumentPdf: fx.render }));
import { companies, customers, settings, invoices, qboConnections, qboItemCache, qboUmbrellaItems, qboCustomerCache,
  qboCustomerReviews, users, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { createDraftInvoice, createInvoiceLine, patchDraftInvoice, reviseInvoice } from "./invoices";
import { listInvoices, readInvoice } from "./invoiceReads";
import { pushInvoice, voidInvoice } from "./invoiceQbo";
import { issuedInvoicePdfs } from "./invoiceIssuedPdf";
import { renderInvoicePdf } from "./invoicePdf";

const companyId = `branch-${randomUUID()}`, foreignId = `branch-foreign-${randomUUID()}`, actor = randomUUID();
const remoteInvoices = new Map<string, any>();
let parentId: string, branchId: string, timeout = false;
const BRANCH = "PNC - FB02 - 136th and Colorado", ADDRESS = "136 Branch Ave\nThornton CO 80602";

const posts = () => fx.request.mock.calls.filter(c => c[1] === "POST");
const setParent = (values: Partial<typeof customers.$inferInsert>) => db.update(customers).set(values).where(eq(customers.id, parentId));
const setBranch = (values: Partial<typeof customers.$inferInsert>) => db.update(customers).set(values).where(eq(customers.id, branchId));
const push = (id: string) => pushInvoice(companyId, null, id, { acknowledgeWarnings: true });
const stored = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
const listed = async (id: string) => (await listInvoices(companyId, {})).find(i => i.id === id)!;
const printed = () => String(fx.render.mock.calls.at(-1)![0].html).replace(/<[^>]+>/g, "\n");
async function draft(extra: Record<string, unknown> = {}) {
  const created = await createDraftInvoice(companyId, null, { customerId: branchId, prefix: "PR", kind: "standalone",
    title: "Branch repair", txnDate: "2026-11-25" });
  await createInvoiceLine(companyId, null, created.id, { category: "landscape_labor", description: "Work", unit: "hour", quantity: "1", rateCents: 10000 });
  if (Object.keys(extra).length) await patchDraftInvoice(companyId, null, created.id, extra);
  return readInvoice(companyId, created.id);
}

beforeAll(async () => {
  await db.insert(companies).values([companyId, foreignId].map(id => ({ id, slug: id, name: "Branch disposable" })));
  await db.insert(users).values({ id: actor, name: "Branch test actor", passwordHash: "not-a-login" });
  parentId = (await db.insert(customers).values({ companyId, name: "PNC", isParent: "true", branchBillingMode: "master",
    street: "1 Head Office", city: "Denver", state: "CO", zip: "80202" }).returning())[0].id;
  branchId = (await db.insert(customers).values({ companyId, name: BRANCH, parentCustomerId: parentId,
    street: "136 Branch Ave", city: "Thornton", state: "CO", zip: "80602" }).returning())[0].id;
  await db.insert(settings).values({ companyId, companyName: "Branch disposable", featureFlags: '{"invoiceCenter":true,"qbo_write":true}' });
  await db.insert(qboConnections).values({ companyId, realmId: "disposable-realm", environment: "sandbox", status: "connected",
    customerBaselineAt: new Date(), accessTokenEnc: "not-a-token", refreshTokenEnc: "not-a-token", tokenExpiresAt: new Date() });
  await db.insert(qboCustomerCache).values({ companyId, qboId: "pnc-qbo", displayName: "PNC", email: "ap@example.invalid" });
  await db.insert(qboItemCache).values({ companyId, qboId: "labor", name: "Labor", type: "Service", active: true, fetchedAt: new Date() });
  await db.insert(qboUmbrellaItems).values({ companyId, key: "landscape_labor", label: "Labor", qboItemId: "labor", qboSyncedAt: new Date() });
  vi.spyOn(issuedInvoicePdfs, "read").mockResolvedValue(null);
  vi.spyOn(issuedInvoicePdfs, "save").mockResolvedValue(undefined);
});
beforeEach(async () => {
  timeout = false;
  await db.delete(qboCustomerReviews).where(eq(qboCustomerReviews.companyId, companyId));
  await db.update(qboCustomerCache).set({ active: true }).where(eq(qboCustomerCache.companyId, companyId));
  await setParent({ qboCustomerId: "pnc-qbo", qboSyncState: "in_sync", branchBillingMode: "master" });
  await setBranch({ parentCustomerId: parentId, status: "active", qboSyncState: "via_parent", qboCustomerId: null });
  fx.render.mockReset().mockResolvedValue(Buffer.from("%PDF fixture"));
  fx.request.mockReset().mockImplementation(async (_company: string, method: string, path: string, body: any) => {
    const url = new URL(`https://example.invalid${path}`);
    const respond = (value: unknown) => new Response(JSON.stringify(value));
    if (method === "GET" && url.pathname === "/query") {
      const number = /DocNumber = '([^']+)'/.exec(url.searchParams.get("query")!)![1];
      return respond({ QueryResponse: { Invoice: remoteInvoices.has(number) ? [remoteInvoices.get(number)] : [] } });
    }
    const existing = (id: string) => [...remoteInvoices.values()].find(i => i.Id === id);
    if (method === "GET") return respond({ Invoice: { ...existing(url.pathname.split("/").pop()!), SyncToken: "fresh" } });
    if (url.searchParams.get("operation") === "void") return respond({ Invoice: { Id: body.Id, SyncToken: "voided" } });
    const total = body.Line.reduce((n: number, l: any) => n + l.Amount, 0);
    const invoice = { ...existing(body.Id), ...body, Id: body.Id ?? `remote-${randomUUID()}`, SyncToken: body.Id ? "2" : "0",
      TotalAmt: total, Balance: total, TxnTaxDetail: { TotalTax: 0 } };
    remoteInvoices.set(invoice.DocNumber, invoice);
    if (timeout) { timeout = false; throw new Error("Synthetic lost response"); }
    return respond({ Invoice: invoice });
  });
});
afterAll(async () => {
  await db.delete(companies).where(inArray(companies.id, [companyId, foreignId]));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});

describe("master-billed branch invoices (mocked QuickBooks, real PostgreSQL)", { timeout: 20000 }, () => {
  it("posts to the parent, keeps the branch in the CRM and names it in memo, work location and PDFs", async () => {
    const before = await draft({ memo: "Memo line", poNumber: "T-1" });
    expect(before.pushReadiness).toMatchObject({ ready: true, problems: [] });
    expect(before.billsThrough).toEqual({ customerId: parentId, name: "PNC" });
    expect((await listed(before.id)).pushReadiness.ready).toBe(true);
    await renderInvoicePdf(companyId, before.id);
    const preview = printed();
    for (const text of [BRANCH, "136 Branch Ave", "1 Head Office"]) expect(preview).toContain(text);

    const issued = await push(before.id);
    expect(issued).toMatchObject({ status: "issued", customerId: branchId });
    expect(posts()).toHaveLength(1);
    expect(posts()[0][3].CustomerRef).toEqual({ value: "pnc-qbo" });
    expect(posts()[0][3].CustomerMemo.value).toBe(`Branch: ${BRANCH}\nBranch repair\nMemo line\nPO T-1`);
    const row = await stored(issued.id);
    expect(row.customerId).toBe(branchId);
    expect(row.workLocationSnapshot).toEqual({ name: BRANCH, address: ADDRESS });
    expect(row.billToSnapshot).toMatchObject({ name: "PNC" });
    // The issued PDF prints the same work location the draft preview did.
    for (const text of [BRANCH, "136 Branch Ave", "1 Head Office"]) expect(printed()).toContain(text);
  });
  it("lets an explicit work-location label win", async () => {
    const issued = await push((await draft({ workLocationLabel: "North lot" })).id);
    expect((await stored(issued.id)).workLocationSnapshot).toEqual({ name: "North lot", address: "" });
  });
  it.each([
    ["unlinked", "CUSTOMER_NOT_LINKED", () => setParent({ qboCustomerId: null })],
    ["out of sync", "CUSTOMER_NOT_SYNCED", () => setParent({ qboSyncState: "pending_push" })],
    ["under review", "CUSTOMER_NOT_SYNCED", () => db.insert(qboCustomerReviews).values({ companyId, customerId: parentId, kind: "name_taken" })],
    ["inactive in QuickBooks", "CUSTOMER_NOT_SYNCED", () => db.update(qboCustomerCache).set({ active: false }).where(eq(qboCustomerCache.companyId, companyId))],
  ] as const)("blocks a parent that is %s", async (_name, code, arrange) => {
    const d = await draft();
    await arrange();
    expect((await readInvoice(companyId, d.id)).pushReadiness.problems).toContainEqual({ code });
    if (code === "CUSTOMER_NOT_LINKED") expect((await listed(d.id)).pushReadiness.problems).toContainEqual({ code });
    await expect(push(d.id)).rejects.toMatchObject({ error: code });
    expect(posts()).toHaveLength(0);
  });
  it("leaves a separate-mode branch with no link blocked", async () => {
    const d = await draft();
    await setParent({ branchBillingMode: "separate" });
    const detail = await readInvoice(companyId, d.id);
    expect(detail.billsThrough).toBeNull();
    for (const view of [detail, await listed(d.id)]) expect(view.pushReadiness.problems).toContainEqual({ code: "CUSTOMER_NOT_LINKED" });
    await expect(push(d.id)).rejects.toMatchObject({ error: "CUSTOMER_NOT_LINKED" });
    expect(posts()).toHaveLength(0);
  });
  it("invoices a prospect branch without activating or linking it", async () => {
    await setBranch({ status: "prospect" });
    expect((await push((await draft()).id)).status).toBe("issued");
    const [branch] = await db.select().from(customers).where(eq(customers.id, branchId));
    expect(branch).toMatchObject({ status: "prospect", qboCustomerId: null, qboSyncState: "via_parent" });
  });
  it("recovers, revises and voids against the originally issued CustomerRef", async () => {
    const d = await draft();
    timeout = true;
    await expect(push(d.id)).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    await setParent({ qboCustomerId: "pnc-qbo-new" });
    const issued = await push(d.id);
    expect(issued.status).toBe("issued");
    expect(posts()).toHaveLength(1);

    const revision = await reviseInvoice(companyId, actor, issued.id);
    const revised = await push(revision.id);
    expect(revised.status).toBe("issued");
    expect(posts()[1][3].CustomerRef).toEqual({ value: "pnc-qbo" });
    expect(posts()[1][3].CustomerMemo.value).toBe(`Branch: ${BRANCH}\nBranch repair`);
    expect((await stored(revision.id)).workLocationSnapshot).toEqual({ name: BRANCH, address: ADDRESS });

    expect((await voidInvoice(companyId, actor, revision.id, { reason: "Test" })).status).toBe("void");
    expect(posts()[2][3]).toMatchObject({ Id: revised.qboInvoiceId });
    expect(remoteInvoices.get(issued.number).CustomerRef).toEqual({ value: "pnc-qbo" });
  });
  it("never uses a parent from another company", async () => {
    const [foreign] = await db.insert(customers).values({ companyId: foreignId, name: "Foreign parent", isParent: "true", street: "9 Far St", city: "Elsewhere", state: "CO", zip: "80000",
      branchBillingMode: "master", qboCustomerId: "foreign-qbo", qboSyncState: "in_sync" }).returning();
    await setBranch({ parentCustomerId: foreign.id });
    const d = await draft();
    expect(d.billsThrough).toBeNull();
    for (const view of [d, await listed(d.id)]) expect(view.pushReadiness.problems).toContainEqual({ code: "CUSTOMER_NOT_LINKED" });
    await expect(push(d.id)).rejects.toMatchObject({ error: "CUSTOMER_NOT_LINKED" });
    expect(posts()).toHaveLength(0);
  });
});
