import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import express from "express";
import request from "supertest";
import { companies, customers, users, settings, invoices, invoiceLines, qboConnections, qboCustomerCache,
  statements, statementItems, communications, mailboxAccounts, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { buildStatement, readStatement, refreshStatement, selectStatementInvoice } from "./statements";
import { qboRequest } from "./qboClient";
import { emailStatement, previewStatementEmail } from "./statementEmail";
import { renderStatementPdf } from "./statementPdf";
import { fetchExternalPdf, StatementPdfError } from "./statementSources";
import { registerStatementRoutes } from "../routes/statements";
import { closeDocumentBrowser } from "./documents/browser";
import * as receipts from "./gmailReceipt";
import { logger } from "../lib/logger";

vi.mock("./qboClient", () => ({ qboRequest: vi.fn() }));
const companyId = `ic11-${randomUUID()}`, other = `ic11-other-${randomUUID()}`, actor = randomUUID(), mailboxId = randomUUID();
let customerId: string, otherCustomer: string, serial = 1000;
let remote: Record<string, unknown>[] = [], queries: string[] = [];
const month = "2035-11-01";
const binding = { qboRealmId: "fixture-only", qboEnvironment: "sandbox", qboCustomerId: "parent0" };
const user = { id: actor, activeCompanyId: companyId, activeRole: "admin", isSuperAdminBool: false } as any;
const remoteInvoice = (id: string, customer = "branch1", description = "FB58 irrigation") => ({
  Id: id, DocNumber: `IR-${id}`, TxnDate: "2035-11-15", TotalAmt: "125.42", Balance: "25.42",
  CustomerRef: { value: customer }, Line: [{ DetailType: "SalesItemLineDetail", Description: description, Amount: "125.42" }],
});
async function crm(prefix: "MA" | "SN" | "PR" = "MA", extra: Record<string, unknown> = {}) {
  const [invoice] = await db.insert(invoices).values({ companyId, customerId, invoicePrefix: prefix, invoiceSeq: ++serial,
    kind: prefix === "PR" ? "standalone" : "monthly", status: "issued", live: true, title: `${prefix} fixture`,
    txnDate: "2035-11-10", periodMonth: month, subtotalCents: 10000, preTaxTotalCents: 10000,
    taxCents: 0, totalCents: 10000, balanceCents: 10000, qboInvoiceId: `owned${serial}`, pdfObjectKey: `fixture/${serial}.pdf`,
    workLocationSnapshot: { name: "PNC FB60", address: "Test street" }, ...extra } as any).returning();
  await db.insert(invoiceLines).values({ companyId, invoiceId: invoice.id, description: "FB58 grounds",
    category: prefix === "PR" ? "landscape_labor" : prefix === "SN" ? "snow_contract" : "grounds_contract",
    quantity: "1", unit: "EA", rateCents: 10000, amountCents: 10000 });
  return invoice;
}
const send = vi.fn(async (_mailbox, _message, reserved) => ({
  gmailId: String(randomUUID()), threadId: String(randomUUID()), messageId: `<${randomUUID()}@gmail.test>`, reservedMessageId: reserved,
}));
const storage = { read: vi.fn(async () => Buffer.from("%PDF invoice stored")), save: vi.fn(async () => {}) };
const deps = {
  send, senders: vi.fn(async () => [{ id: mailboxId, emailAddress: "info@highplainsprop.com", displayName: "Office", accountType: "shared" as const }]),
  render: vi.fn(async () => ({ buffer: Buffer.from("%PDF statement"), filename: "statement.pdf" })),
  statementStorage: storage, invoiceStorage: storage, externalPdf: vi.fn(async () => Buffer.from("%PDF QBO own bytes")),
};
beforeAll(async () => {
  await db.insert(companies).values([{ id: companyId, name: "IC11 private fixture", slug: companyId },
    { id: other, name: "IC11 other fixture", slug: other }]);
  await db.insert(users).values({ id: actor, name: "Office fixture", email: `${actor}@example.test`, passwordHash: "unused" });
  await db.insert(settings).values({ companyId, companyName: "Test Maintenance", featureFlags: JSON.stringify({ invoiceCenter: true }) });
  [customerId, otherCustomer] = await Promise.all([companyId, other].map(async (companyId, n) =>
    (await db.insert(customers).values({ companyId, name: "Bank fixture", street: "1 Test St", city: "Denver", state: "CO", zip: "80202",
      isParent: "true", sendMonthlyStatement: true, qboCustomerId: `parent${n}` }).returning())[0].id));
  await db.insert(qboConnections).values({ companyId, realmId: "fixture-only", environment: "sandbox", accessTokenEnc: "unused",
    refreshTokenEnc: "unused", tokenExpiresAt: new Date(Date.now() + 3600000) });
  await db.insert(qboCustomerCache).values([
    { companyId, qboId: "parent0", displayName: "Bank fixture", email: "billing@example.test" },
    { companyId, qboId: "branch1", parentQboId: "parent0", displayName: "PNC - FB58 - Tech Center" },
    { companyId, qboId: "branch2", parentQboId: "parent0", displayName: "PNC - FB59 - Branch" },
    { companyId: other, qboId: "foreignBranch", parentQboId: "parent0", displayName: "Foreign" },
  ]);
  await db.insert(mailboxAccounts).values({ id: mailboxId, companyId, displayName: "Office fixture", emailAddress: "info@highplainsprop.com",
    accountType: "shared", oauthProvider: "google", isActive: true });
});
beforeEach(async () => {
  await db.delete(statementItems).where(eq(statementItems.companyId, companyId));
  await db.delete(statements).where(eq(statements.companyId, companyId));
  await db.delete(communications).where(eq(communications.companyId, companyId));
  await db.delete(invoiceLines).where(eq(invoiceLines.companyId, companyId));
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  remote = [remoteInvoice("ir1"), remoteInvoice("ir2", "branch2", "Startup")]; queries = [];
  vi.clearAllMocks();
  vi.mocked(qboRequest).mockImplementation(async (_company, method, path, _body, connection, options) => {
    expect(_company).toBe(companyId); expect(method).toBe("GET");
    expect(connection).toEqual({ realmId: "fixture-only", environment: "sandbox", ...connection });
    if (path.includes("/pdf")) return new Response("%PDF- external bytes", { headers: { "Content-Type": "application/pdf" } });
    const query = decodeURIComponent(path.split("query=")[1]); queries.push(query);
    expect(options).toBeUndefined();
    return new Response(JSON.stringify({ QueryResponse: { Invoice: remote } }));
  });
});
afterAll(async () => {
  await closeDocumentBrowser();
  // Private cluster is removed by the launcher; no managed database cleanup.
  await pool.end(); await schemaPool.end();
});
describe("statement month build and live sources", () => {
  it("reads parent plus two branches, excludes all CRM-owned IDs, defaults MA/SN on and PR off", async () => {
    const ma = await crm(), pr = await crm("PR"), sn = await crm("SN");
    await crm("MA", { txnDate: "2035-10-31" }); await crm("MA", { status: "draft", live: false });
    remote.push({ ...remoteInvoice(ma.qboInvoiceId!), DocNumber: "CRM-owned" }, remoteInvoice("master", "parent0"));
    const detail = await buildStatement(companyId, { customerId, month });
    expect(detail.invoices).toHaveLength(6);
    expect(detail.invoices.find(i => i.invoiceId === pr.id)?.included).toBe(false);
    expect(detail.invoices.find(i => i.invoiceId === sn.id)?.included).toBe(true);
    expect(detail.externalCount).toBe(3);
    for (const id of ["parent0", "branch1", "branch2"]) expect(queries[0]).toContain(`'${id}'`);
    expect(queries[0]).not.toContain("foreignBranch");
    expect(queries[0]).toContain("TxnDate >= '2035-11-01' AND TxnDate < '2035-12-01'");
  });
  it("is idempotent under concurrent builds and preserves unchecked rows on refresh", async () => {
    await crm();
    const [a, b] = await Promise.all([buildStatement(companyId, { customerId, month }), buildStatement(companyId, { customerId, month })]);
    expect(a.id).toBe(b.id); expect(a.invoices).toHaveLength(3);
    await selectStatementInvoice(companyId, a.id, a.invoices[0].id, { included: false });
    remote.push(remoteInvoice("new"));
    const refreshed = await refreshStatement(companyId, a.id);
    expect(refreshed.invoices).toHaveLength(4); expect(refreshed.invoices[0].included).toBe(false);
    expect((await buildStatement(companyId, { customerId, month })).invoices).toHaveLength(4);
  });
  it("keeps a missing QuickBooks invoice selected and unknown rather than paid", async () => {
    const a = await buildStatement(companyId, { customerId, month }); remote = [remote[1]];
    const b = await refreshStatement(companyId, a.id);
    expect(b.invoices.find(i => i.qboInvoiceId === "ir1")).toMatchObject({ included: true, missing: true, amountCents: null, balanceCents: null });
    expect(b.amountDueCents).toBeNull(); expect(b.displayStatus).not.toBe("paid");
    expect(b.checks.missingCount).toBe(1);
  });
  it("projects changed CRM mirrors and external balances without copying them", async () => {
    const ma = await crm(), a = await buildStatement(companyId, { customerId, month });
    expect(a.amountDueCents).toBe(15084);
    await db.update(invoices).set({ balanceCents: 0 }).where(eq(invoices.id, ma.id));
    remote = remote.map(r => ({ ...r, Balance: 0 }));
    const b = await readStatement(companyId, a.id);
    expect(b.amountDueCents).toBe(0); expect(b.displayStatus).toBe("paid"); expect(b.status).toBe("draft");
    const columns = await db.execute<{ column_name: string }>(sql`SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name IN ('statements','statement_items')`);
    expect(columns.rows.map(r => r.column_name).join(" ")).not.toMatch(/amount|balance|total|paid/);
  });
  it("keeps zero selected invoices from being Paid", async () => {
    remote = []; const a = await buildStatement(companyId, { customerId, month });
    expect(a.displayStatus).not.toBe("paid"); expect(a.amountDueCents).toBeNull();
  });
  it("rejects disabled customers and company-crossing reads and selections", async () => {
    await expect(buildStatement(other, { customerId, month })).rejects.toMatchObject({ status: 404 });
    const a = await buildStatement(companyId, { customerId, month });
    await expect(readStatement(other, a.id)).rejects.toMatchObject({ status: 404 });
    await expect(selectStatementInvoice(companyId, a.id, "absent", { included: true })).rejects.toMatchObject({ status: 404 });
    await db.update(customers).set({ sendMonthlyStatement: false }).where(eq(customers.id, customerId));
    await expect(buildStatement(companyId, { customerId, month })).rejects.toMatchObject({ error: "STATEMENT_CUSTOMER_NOT_ENABLED" });
    await db.update(customers).set({ sendMonthlyStatement: true }).where(eq(customers.id, customerId));
  });
  it("fails explicitly on a QuickBooks query failure without building a partial statement", async () => {
    vi.mocked(qboRequest).mockResolvedValue(new Response("fail", { status: 503, headers: { intuit_tid: "tid-stmt" } }));
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    try {
      await expect(buildStatement(companyId, { customerId, month })).rejects.toMatchObject({ error: "STATEMENT_QBO_READ_FAILED" });
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ companyId, operation: "statement_read", step: "statement_read", status: 503,
        tid: "tid-stmt", summary: "QuickBooks statement_read failed (503, tid tid-stmt): reply was not valid JSON" }), "QuickBooks request failed");
    } finally { warn.mockRestore(); }
    expect(await db.select().from(statements).where(eq(statements.companyId, companyId))).toEqual([]);
  });
  it("checks unissued monthly contract invoices instead of declaring them all in QuickBooks", async () => {
    await crm("MA", { status: "draft", qboInvoiceId: null });
    const a = await buildStatement(companyId, { customerId, month });
    expect(a.invoices.every(i => i.source === "quickbooks")).toBe(true);
    expect(a.checks.contractInvoicesInQuickBooks).toBe(false);
    expect(a.branches.find(b => b.code === "FB59")?.name).toBe("PNC - FB59 - Branch");
  });
  it("blocks realm and customer-link changes before querying local remote IDs", async () => {
    const a = await buildStatement(companyId, { customerId, month });
    await db.update(qboConnections).set({ realmId: "new-realm" }).where(eq(qboConnections.companyId, companyId));
    vi.mocked(qboRequest).mockClear();
    await expect(readStatement(companyId, a.id)).rejects.toMatchObject({ error: "STATEMENT_QBO_BINDING_CHANGED" });
    expect(qboRequest).not.toHaveBeenCalled();
    await db.update(qboConnections).set({ realmId: "fixture-only" }).where(eq(qboConnections.companyId, companyId));
    await db.update(customers).set({ qboCustomerId: "other-parent" }).where(eq(customers.id, customerId));
    await expect(refreshStatement(companyId, a.id)).rejects.toMatchObject({ error: "STATEMENT_QBO_BINDING_CHANGED" });
    await db.update(customers).set({ qboCustomerId: "parent0" }).where(eq(customers.id, customerId));
  });
  it("does not call an externally voided zero-total invoice Paid", async () => {
    remote = [{ ...remoteInvoice("zero"), TotalAmt: "0", Balance: "0", Line: [] }];
    const a = await buildStatement(companyId, { customerId, month });
    expect(a.amountDueCents).toBe(0); expect(a.displayStatus).not.toBe("paid");
  });
});
describe("master-billed branch invoices on the parent statement", () => {
  const branches: string[] = [];
  const branch = async (name: string, parent = customerId) => {
    const [row] = await db.insert(customers).values({ companyId, name, parentCustomerId: parent,
      street: "2 Branch St", city: "Denver", state: "CO", zip: "80202" }).returning();
    branches.push(row.id);
    return row.id;
  };
  afterEach(async () => {
    await db.update(customers).set({ branchBillingMode: "separate" }).where(eq(customers.id, customerId));
    await db.delete(statementItems).where(eq(statementItems.companyId, companyId));
    await db.delete(invoiceLines).where(eq(invoiceLines.companyId, companyId));
    await db.delete(invoices).where(eq(invoices.companyId, companyId));
    for (const id of branches.splice(0)) await db.delete(customers).where(eq(customers.id, id));
  });
  it("lists branch PR invoices once, unticked, under the right code, and checks branch contract drafts", async () => {
    await db.update(customers).set({ branchBillingMode: "master" }).where(eq(customers.id, customerId));
    const located = await crm("PR", { customerId: await branch("PNC - FB02 - 136th"), workLocationSnapshot: { name: "PNC FB1B", address: "" } });
    const named = await crm("PR", { customerId: await branch("PNC - FB4A - Arvada"), workLocationSnapshot: { name: "North lot", address: "" } });
    await crm("MA", { customerId: branches[0], status: "draft", qboInvoiceId: null });
    remote.push({ ...remoteInvoice(located.qboInvoiceId!, "parent0"), DocNumber: "CRM-owned" });
    const built = await buildStatement(companyId, { customerId, month });
    const rows = built.invoices.filter(i => i.source === "crm");
    expect(rows.map(i => i.invoiceId).sort()).toEqual([located.id, named.id].sort());
    expect(rows.every(i => !i.included && !i.missing)).toBe(true);
    expect(built.invoices).toHaveLength(4);
    expect(built.checks.contractInvoicesInQuickBooks).toBe(false);
    for (const row of rows) await selectStatementInvoice(companyId, built.id, row.id, { included: true });
    const detail = await refreshStatement(companyId, built.id);
    expect(detail.invoices).toHaveLength(4);
    expect(detail.branches.find(b => b.code === "FB1B")?.projectsCents).toBe(10000);
    expect(detail.branches.find(b => b.code === "FB4A")).toMatchObject({ projectsCents: 10000, name: "PNC - FB4A - Arvada" });
  });
  it("leaves out branches that bill separately", async () => {
    await crm("PR", { customerId: await branch("PNC - FB02 - 136th") });
    const built = await buildStatement(companyId, { customerId, month });
    expect(built.invoices.filter(i => i.source === "crm")).toEqual([]);
  });
});
describe("real PostgreSQL statement constraints", () => {
  it.each([
    { invoiceId: null, qboInvoiceId: null, qboDocNumber: null },
    { invoiceId: null, qboInvoiceId: "123", qboDocNumber: null },
    { invoiceId: null, qboInvoiceId: "", qboDocNumber: "IR-1" },
    { invoiceId: null, qboInvoiceId: "123", qboDocNumber: "" },
  ])("rejects NULL/empty identity combination %#", async identity => {
    const a = await buildStatement(companyId, { customerId, month });
    await expect(db.insert(statementItems).values({ companyId, statementId: a.id, ...identity })).rejects.toMatchObject({ cause: { code: "23514" } });
  });
  it("rejects both identities, cross-company statements/invoices, duplicate items and months", async () => {
    const ma = await crm(), a = await buildStatement(companyId, { customerId, month });
    await expect(db.insert(statementItems).values({ companyId, statementId: a.id, invoiceId: ma.id, qboInvoiceId: "x", qboDocNumber: "IR-x" })).rejects.toMatchObject({ cause: { code: "23514" } });
    await expect(db.insert(statementItems).values({ companyId: other, statementId: a.id, qboInvoiceId: "x", qboDocNumber: "IR-x" })).rejects.toMatchObject({ cause: { code: "23503" } });
    const [foreign] = await db.insert(statements).values({ ...binding, companyId: other, customerId: otherCustomer, periodMonth: month, number: "ST-2035-11" }).returning();
    await expect(db.insert(statementItems).values({ companyId: other, statementId: foreign.id, invoiceId: ma.id })).rejects.toMatchObject({ cause: { code: "23503" } });
    await expect(db.insert(statementItems).values({ companyId, statementId: a.id, invoiceId: ma.id })).rejects.toMatchObject({ cause: { code: "23505" } });
    await expect(db.insert(statements).values({ ...binding, companyId, customerId, periodMonth: month, number: "ST-2035-11" })).rejects.toMatchObject({ cause: { code: "23505" } });
  });
  it("rejects bad month, wrong statement number and sent without evidence", async () => {
    await expect(db.insert(statements).values({ ...binding, companyId, customerId, periodMonth: "2035-11-02", number: "ST-2035-11" })).rejects.toMatchObject({ cause: { code: "23514" } });
    await expect(db.insert(statements).values({ ...binding, companyId, customerId, periodMonth: month, number: "ST-2035-12" })).rejects.toMatchObject({ cause: { code: "23514" } });
    await expect(db.insert(statements).values({ ...binding, companyId, customerId, periodMonth: month, number: "ST-2035-11", status: "sent" })).rejects.toMatchObject({ cause: { code: "23514" } });
  });
});
describe("statement reserved Gmail delivery", () => {
  it("previews QBO recipients and sends statement, stored CRM PDFs, then QBO's PDFs", async () => {
    await crm(); const a = await buildStatement(companyId, { customerId, month });
    const preview = await previewStatementEmail(user, a.id, {}, deps);
    expect(preview.defaultTo).toEqual(["billing@example.test"]);
    expect(preview.attachments.map(a => a.source)).toEqual(["statement", "crm", "quickbooks", "quickbooks"]);
    send.mockImplementationOnce(async (_box, message, reserved) => {
      expect(message.attachments.map((a: any) => a.content.toString())).toEqual(["%PDF statement", "%PDF invoice stored", "%PDF QBO own bytes", "%PDF QBO own bytes"]);
      const locked = await readStatement(companyId, a.id); expect(locked.locked).toBe(true);
      await expect(selectStatementInvoice(companyId, a.id, a.invoices[0].id, { included: false })).rejects.toMatchObject({ error: "STATEMENT_LOCKED" });
      return { gmailId: "gmail", threadId: "thread", messageId: "<delivered@gmail.test>", reservedMessageId: reserved };
    });
    const b = await emailStatement(user, a.id, { to: ["owner@example.test"] }, deps);
    expect(b.status).toBe("sent"); expect(b.sentById).toBe(actor); expect(b.pdfObjectKey).toContain(`/ST-2035-11.pdf`);
    const [comm] = await db.select().from(communications).where(eq(communications.id, b.communicationId!));
    expect(comm).toMatchObject({ routingMethod: "statement_email", deletedAt: null, status: "sent", deliveryStatus: "sent", providerThreadId: "thread" });
    await expect(emailStatement(user, a.id, { to: ["owner@example.test"] }, deps)).rejects.toMatchObject({ error: "STATEMENT_LOCKED" });
    await expect(refreshStatement(companyId, a.id)).rejects.toMatchObject({ error: "STATEMENT_LOCKED" });
    expect(send).toHaveBeenCalledTimes(1); expect(storage.save).toHaveBeenCalledTimes(1);
  });
  it("blocks sending on a named external PDF failure without reserving mail", async () => {
    const a = await buildStatement(companyId, { customerId, month });
    deps.externalPdf.mockRejectedValueOnce(new StatementPdfError("IR-ir1"));
    await expect(emailStatement(user, a.id, { to: ["owner@example.test"] }, deps)).rejects.toMatchObject({ invoiceNumber: "IR-ir1" });
    expect(send).not.toHaveBeenCalled(); expect((await readStatement(companyId, a.id)).locked).toBe(false);
    expect(await db.select().from(communications).where(eq(communications.companyId, companyId))).toEqual([]);
  });
  it("releases definitive failures but retains ambiguous delivery claims", async () => {
    const a = await buildStatement(companyId, { customerId, month });
    send.mockRejectedValueOnce(new Error("Gmail quota exceeded. Please try again later."));
    await expect(emailStatement(user, a.id, { to: ["owner@example.test"] }, deps)).rejects.toMatchObject({ error: "STATEMENT_EMAIL_FAILED" });
    expect((await readStatement(companyId, a.id)).locked).toBe(false);
    send.mockRejectedValueOnce(new Error("connection reset"));
    await expect(emailStatement(user, a.id, { to: ["owner@example.test"] }, deps)).rejects.toMatchObject({ error: "STATEMENT_EMAIL_DELIVERY_UNCERTAIN" });
    expect((await readStatement(companyId, a.id)).locked).toBe(true);
    await expect(emailStatement(user, a.id, { to: ["owner@example.test"] }, deps)).rejects.toMatchObject({ error: "STATEMENT_LOCKED" });
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("uses binary Accept only for the external PDF and names invalid PDF responses", async () => {
    await expect(fetchExternalPdf(companyId, { id: "ir1", number: "IR-1" }, { realmId: "fixture-only", environment: "sandbox" })).resolves.toEqual(Buffer.from("%PDF- external bytes"));
    expect(vi.mocked(qboRequest).mock.calls.at(-1)?.[5]).toEqual({ accept: "application/pdf" });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    const summaries = () => warn.mock.calls.filter(c => c[1] === "QuickBooks request failed").map(c => (c[0] as any).summary);
    try {
      vi.mocked(qboRequest).mockResolvedValue(new Response("{}"));
      await expect(fetchExternalPdf(companyId, { id: "ir1", number: "IR-1" }, { realmId: "fixture-only", environment: "sandbox" }))
        .rejects.toMatchObject({ invoiceNumber: "IR-1" });
      vi.mocked(qboRequest).mockResolvedValue(new Response(JSON.stringify({ Fault: { Error: [{ code: "610", Message: "Object Not Found" }] } }),
        { status: 400, headers: { intuit_tid: "tid-pdf" } }));
      await expect(fetchExternalPdf(companyId, { id: "ir1", number: "IR-1" }, { realmId: "fixture-only", environment: "sandbox" }))
        .rejects.toBeInstanceOf(StatementPdfError);
      vi.mocked(qboRequest).mockRejectedValue(new Error("QuickBooks request timed out after 30 seconds"));
      await expect(fetchExternalPdf(companyId, { id: "ir1", number: "IR-1" }, { realmId: "fixture-only", environment: "sandbox" }))
        .rejects.toMatchObject({ error: "STATEMENT_EXTERNAL_PDF_FAILED", invoiceNumber: "IR-1" });
      expect(summaries()).toEqual([
        "QuickBooks statement_pdf failed (200, tid not provided): reply did not contain a PDF",
        "QuickBooks statement_pdf failed (400, tid tid-pdf): 610 Object Not Found",
        "QuickBooks statement_pdf failed (timeout, tid not provided): no reply received before the deadline",
      ]);
      expect(warn.mock.calls[0][0]).toMatchObject({ companyId, operation: "statement_pdf", qboInvoiceId: "ir1", invoiceNumber: "IR-1" });
    } finally { warn.mockRestore(); }
  });
  it("requires the approved sender in preview and before reserving delivery", async () => {
    const a = await buildStatement(companyId, { customerId, month });
    const noSender = { ...deps, senders: vi.fn(async () => []) };
    expect((await previewStatementEmail(user, a.id, {}, noSender)).blocked).toBe("STATEMENT_MAILBOX_UNAVAILABLE");
    await expect(emailStatement(user, a.id, { to: ["owner@example.test"] }, noSender)).rejects.toMatchObject({ error: "STATEMENT_MAILBOX_UNAVAILABLE" });
    expect(send).not.toHaveBeenCalled();
  });
  it("keeps the claim and frozen PDF when the acknowledged receipt cannot commit", async () => {
    const a = await buildStatement(companyId, { customerId, month });
    const failed = vi.spyOn(receipts, "persistGmailReceipt").mockRejectedValueOnce(new Error("fixture receipt failure"));
    await expect(emailStatement(user, a.id, { to: ["owner@example.test"] }, deps)).rejects.toMatchObject({ error: "STATEMENT_EMAIL_RECEIPT_FAILED" });
    failed.mockRestore();
    const b = await readStatement(companyId, a.id);
    expect(b).toMatchObject({ status: "draft", locked: true }); expect(b.pdfObjectKey).not.toBeNull();
    await expect(emailStatement(user, a.id, { to: ["owner@example.test"] }, deps)).rejects.toMatchObject({ error: "STATEMENT_LOCKED" });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("serializes concurrent send requests into one Gmail delivery", async () => {
    const a = await buildStatement(companyId, { customerId, month });
    const results = await Promise.allSettled([emailStatement(user, a.id, { to: ["owner@example.test"] }, deps),
      emailStatement(user, a.id, { to: ["owner@example.test"] }, deps)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
describe("statement HTTP boundaries", () => {
  function app(role = "admin", authenticated = true) {
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => { req.user = { ...user, activeRole: role, activeTags: role === "field" ? ["billing"] : [] };
      req.isAuthenticated = (() => authenticated) as any; next(); });
    registerStatementRoutes(app); return app;
  }
  it("reads and changes the opt-in only as admin/office and rejects unrelated fields", async () => {
    expect((await request(app()).get(`/api/statements/customer/${customerId}/setting`)).body).toEqual({ enabled: true });
    expect((await request(app("office")).patch(`/api/statements/customer/${customerId}/setting`).send({ enabled: false })).status).toBe(200);
    expect((await request(app("field")).patch(`/api/statements/customer/${customerId}/setting`).send({ enabled: true })).status).toBe(403);
    expect((await request(app()).patch(`/api/statements/customer/${customerId}/setting`).send({ enabled: true, balance: 1 })).status).toBe(400);
    await db.update(customers).set({ sendMonthlyStatement: true }).where(eq(customers.id, customerId));
  });
  it("enforces login, company, flag, strict request and row identity", async () => {
    expect((await request(app("admin", false)).get("/api/statements")).status).toBe(401);
    expect((await request(app()).get("/api/statements").set("X-Company-Id", other)).status).toBe(409);
    expect((await request(app()).post("/api/statements").send({ customerId, month, companyId: other })).status).toBe(400);
    expect((await request(app()).get("/api/statements/absent")).status).toBe(404);
    await db.update(settings).set({ featureFlags: "{}" }).where(eq(settings.companyId, companyId));
    expect((await request(app()).get("/api/statements")).status).toBe(404);
    await db.update(settings).set({ featureFlags: '{"invoiceCenter":true}' }).where(eq(settings.companyId, companyId));
  });
});
describe("real shared-kit statement PDF", () => {
  it("renders the parent/two-branch fixture, invoice amounts and statement number", async () => {
    await crm(); const a = await buildStatement(companyId, { customerId, month });
    const pdf = await db.transaction(tx => renderStatementPdf(tx, a));
    expect(pdf.buffer.subarray(0, 5).toString()).toBe("%PDF-"); expect(pdf.filename).toBe("ST-2035-11.pdf");
    expect(pdf.buffer.length).toBeGreaterThan(5000);
  }, 60000);
});
