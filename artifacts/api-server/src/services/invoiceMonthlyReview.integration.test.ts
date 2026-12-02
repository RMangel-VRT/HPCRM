import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import express from "express";
import request from "supertest";
import { companies, customers, invoices, invoiceLines, invoiceSends, invoiceEvents, communications,
  mailboxAccounts, qboCustomerCache, settings, users, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { previewInvoiceEmail, testInvoiceEmail } from "./invoiceEmail";
import { monthlySendList } from "./invoiceMonthlySendList";
import { loadInvoiceRecipients } from "./invoiceRecipients";
import { invoiceContractNames } from "./invoiceContractNames";
import { issuedInvoicePdfs } from "./invoiceIssuedPdf";
import { registerInvoiceRoutes } from "../routes/invoices";
import type { UserWithContext } from "../auth";
import { saveCustomerSetup, setupEnvelope } from "./customerSetup";

const io = vi.hoisted(() => ({ send: vi.fn(), queuePush: vi.fn(), senders: vi.fn() }));
vi.mock("./gmailSender", async original => ({
  ...await original<typeof import("./gmailSender")>(), sendEmail: io.send,
}));
vi.mock("./qboCustomerPush", async original => ({
  ...await original<typeof import("./qboCustomerPush")>(), queueCustomerPush: io.queuePush,
}));
vi.mock("./estimateEmailOptions", async original => ({
  ...await original<typeof import("./estimateEmailOptions")>(), visibleEstimateSenders: (...args: unknown[]) => io.senders(...args),
}));
const companyId = `ic17-${randomUUID()}`, foreign = `ic17-${randomUUID()}`, actor = randomUUID();
const month = "2037-12-01";
const user = { id: actor, activeCompanyId: companyId, activeRole: "office", name: "Review fixture" } as UserWithContext;
let customerId: string, parentId: string, otherId: string, mailboxId: string, seq = 18000;
const pdf = Buffer.from("%PDF synthetic review fixture");
async function fresh(extra: Partial<typeof invoices.$inferInsert> = {}) {
  return (await db.insert(invoices).values({ companyId, customerId, invoicePrefix: "MA", invoiceSeq: seq++,
    kind: "monthly", periodMonth: month, txnDate: month, title: "Synthetic December contract billing", status: "issued",
    subtotalCents: 10200, preTaxTotalCents: 10200, totalCents: 10200, taxCents: 0, balanceCents: 10200,
    dueDate: "2037-12-31", pdfObjectKey: `invoices/${companyId}/fixture.pdf`, ...extra }).returning())[0];
}
function app(role = "office", company = companyId, authenticated = true) {
  const a = express(); a.use(express.json());
  a.use((req, _res, next) => {
    req.isAuthenticated = (() => authenticated) as typeof req.isAuthenticated;
    req.user = { ...user, activeRole: role, activeCompanyId: company } as Express.User; next();
  });
  registerInvoiceRoutes(a); return a;
}
beforeAll(async () => {
  await db.insert(companies).values([companyId, foreign].map(id => ({ id, slug: id, name: "IC17 disposable" })));
  await db.insert(users).values({ id: actor, name: "IC17 fixture", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "IC17 fixture", featureFlags: '{"invoiceCenter":true}' });
  const address = { street: "Synthetic Street", city: "Test", state: "CO", zip: "00000" };
  parentId = (await db.insert(customers).values({ ...address, companyId, name: "Master billing fixture", isParent: "true",
    branchBillingMode: "master", qboCustomerId: "parent-qbo", billingEmails: ["crm@example.test"], sendMonthlyStatement: true }).returning())[0].id;
  customerId = (await db.insert(customers).values({ ...address, companyId, name: "Branch fixture", parentCustomerId: parentId,
    qboCustomerId: "branch-qbo", billingEmails: ["branch@example.test"] }).returning())[0].id;
  otherId = (await db.insert(customers).values({ ...address, companyId: foreign, name: "Other company master", isParent: "true",
    branchBillingMode: "master", billingEmails: ["foreign@example.test"] }).returning())[0].id;
  await db.insert(qboCustomerCache).values([
    { companyId, qboId: "parent-qbo", displayName: "Parent fixture", email: "cached@example.test;INVALID" },
    { companyId, qboId: "branch-qbo", displayName: "Branch fixture", email: "cached-branch@example.test" },
    { companyId: foreign, qboId: "parent-qbo", displayName: "Foreign collision", email: "foreign@example.test" },
  ]);
  // Credential-free and undiscoverable by sync workers; sender capability is injected.
  mailboxId = (await db.insert(mailboxAccounts).values({ companyId, displayName: "Synthetic approved mailbox",
    emailAddress: "info@highplainsprop.com", accountType: "shared", syncStatus: "not_connected",
    syncEnabled: false }).returning())[0].id;
  vi.spyOn(issuedInvoicePdfs, "read").mockResolvedValue(pdf);
});
beforeEach(() => {
  io.send.mockReset().mockResolvedValue({ gmailId: "synthetic", messageId: "<synthetic@test.invalid>" });
  io.senders.mockReset().mockImplementation(async (u: UserWithContext, id?: string) =>
    u.activeCompanyId === companyId && (!id || id === mailboxId)
      ? [{ id: mailboxId, displayName: "Synthetic approved mailbox", emailAddress: "info@highplainsprop.com", accountType: "shared" }] : []);
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(companies).where(inArray(companies.id, [companyId, foreign]));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});

describe("IC17 company-scoped recipient ownership", () => {
  it("uses the effective parent's CRM list, falls back only when empty, and never crosses companies", async () => {
    let projected = (await loadInvoiceRecipients(db, companyId, [customerId])).get(customerId)!;
    expect(projected).toEqual({ defaultTo: ["crm@example.test"], billingCustomerId: parentId,
      billingCustomerName: "Master billing fixture", sendMonthlyStatement: true });
    await db.update(customers).set({ billingEmails: [] }).where(eq(customers.id, parentId));
    expect((await loadInvoiceRecipients(db, companyId, [customerId])).get(customerId)?.defaultTo).toEqual(["cached@example.test"]);
    await db.update(customers).set({ billingEmails: ["bad legacy value"] }).where(eq(customers.id, parentId));
    expect((await loadInvoiceRecipients(db, companyId, [customerId])).get(customerId)?.defaultTo).toEqual([]);
    await db.update(customers).set({ billingEmails: ["crm@example.test"] }).where(eq(customers.id, parentId));
    await db.update(customers).set({ parentCustomerId: otherId }).where(eq(customers.id, customerId));
    projected = (await loadInvoiceRecipients(db, companyId, [customerId])).get(customerId)!;
    expect(projected.defaultTo).toEqual(["branch@example.test"]); expect(projected.billingCustomerId).toBe(customerId);
    expect((await loadInvoiceRecipients(db, foreign, [customerId])).size).toBe(0);
    await db.update(customers).set({ parentCustomerId: parentId }).where(eq(customers.id, customerId));
  });
  it("retains consolidated setup validation and the normal customer push when saving recipients", async () => {
    let parent = (await db.select().from(customers).where(eq(customers.id, parentId)))[0];
    const tooLong = [`${"a".repeat(45)}@example.test`, `${"b".repeat(45)}@example.test`];
    await expect(saveCustomerSetup(companyId, actor, setupEnvelope.parse({
      customer: { billingEmails: tooLong }, expectedUpdatedAt: parent.updatedAt.toISOString(),
    }), parentId)).rejects.toMatchObject({ message: "BILLING_EMAILS_TOO_LONG" });
    expect(io.queuePush).not.toHaveBeenCalled();
    await saveCustomerSetup(companyId, actor, setupEnvelope.parse({
      customer: { billingEmails: ["changed@example.test"] }, expectedUpdatedAt: parent.updatedAt.toISOString(),
    }), parentId);
    parent = (await db.select().from(customers).where(eq(customers.id, parentId)))[0];
    expect(parent.billingEmails).toEqual(["changed@example.test"]); expect(parent.qboSyncState).toBe("pending_push");
    expect(io.queuePush).toHaveBeenCalledWith(companyId, parentId);
    expect((await loadInvoiceRecipients(db, companyId, [customerId])).get(customerId)?.defaultTo).toEqual(["changed@example.test"]);
    await db.update(customers).set({ billingEmails: ["crm@example.test"] }).where(eq(customers.id, parentId));
  });
});

describe("IC17 test delivery and customer wording", () => {
  it("uses season names, strips legacy tags and joins names without modifying the events", async () => {
    const i = await fresh();
    await db.insert(invoiceLines).values({ companyId, invoiceId: i.id, category: "grounds_contract", description: "Fixture", unit: "month",
      sourceType: "term_billing_month", sourceId: randomUUID(), sourceLabel: "2026–28", displayOrder: 0 });
    const detail = { contractNames: ["2026–28 · theirs", "2027 · ours"] };
    await db.insert(invoiceEvents).values({ companyId, invoiceId: i.id, revision: 0, kind: "monthly_sources_added", detail });
    const preview = await previewInvoiceEmail(user, i.id, {});
    expect(preview.defaultTo).toEqual(["crm@example.test"]);
    for (const body of [preview.html, preview.text]) {
      expect(body).toContain("2026–28 contract and 2027 contract");
      expect(body).not.toMatch(/·\s*(ours|theirs)/);
      expect(body).toContain("your December payment");
    }
    expect(preview.text).toContain("It covers your December payment on your 2026–28 contract and 2027 contract.");
    expect((await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, i.id)))[0].detail).toEqual(detail);
    expect(invoiceContractNames(["2026 · ours", "2026 · theirs", "2027 contract"])).toBe("2026 contract and 2027 contract");
    const before = (await db.select().from(invoices).where(eq(invoices.id, i.id)))[0];
    const communicationsBefore = await db.select({ id: communications.id }).from(communications).where(eq(communications.companyId, companyId));
    const result = await request(app()).post(`/api/invoices/${i.id}/send-test`).set("X-Company-Id", companyId)
      .send({ to: ["staff@example.test", "STAFF@example.test"] });
    expect(result.status).toBe(200); expect(result.body).toEqual({ ok: true, number: `MA-${i.invoiceSeq}`, to: ["staff@example.test"] });
    expect(io.send).toHaveBeenCalledTimes(1);
    expect(io.send.mock.calls[0][1]).toMatchObject({ to: ["staff@example.test"], subject: `[Test] ${preview.subject}`,
      bodyHtml: preview.html, bodyText: preview.text, attachments: [{ filename: preview.attachment.filename, mimeType: "application/pdf", content: pdf }] });
    expect(await db.select().from(invoiceSends).where(eq(invoiceSends.invoiceId, i.id))).toEqual([]);
    expect(await db.select({ id: communications.id }).from(communications).where(eq(communications.companyId, companyId))).toEqual(communicationsBefore);
    expect((await db.select().from(invoices).where(eq(invoices.id, i.id)))[0]).toEqual(before);
    const events = await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, i.id), eq(invoiceEvents.kind, "test_sent")));
    expect(events).toHaveLength(1); expect(events[0].detail).toEqual({ to: ["staff@example.test"] });
    expect((await monthlySendList(companyId, month)).find(r => r.id === i.id)).toMatchObject({ lastSentAt: null, deliveryState: "not_sent", blocked: null });
  });
  it("validates 1–5 addresses, gates mailbox and company, and never records a failed test as sent", async () => {
    const i = await fresh();
    for (const to of [[], ["bad"], Array(6).fill("valid@example.test"), ["header@example.test\r\nBcc:bad@example.test"]]) {
      expect((await request(app()).post(`/api/invoices/${i.id}/send-test`).set("X-Company-Id", companyId).send({ to })).status).toBe(400);
    }
    await expect(testInvoiceEmail(user, i.id, { to: ["staff@example.test"] }, {
      send: io.send, senders: async () => [], storage: issuedInvoicePdfs,
    })).rejects.toMatchObject({ error: "INVOICE_EMAIL_MAILBOX_UNAVAILABLE" });
    await expect(testInvoiceEmail({ ...user, activeCompanyId: foreign }, i.id, { to: ["staff@example.test"] }))
      .rejects.toMatchObject({ error: "INVOICE_EMAIL_MAILBOX_UNAVAILABLE" });
    const denied = await request(app("crew_member")).post(`/api/invoices/${i.id}/send-test`).send({ to: ["staff@example.test"] });
    expect(denied.status).toBe(403);
    expect((await request(app()).post(`/api/invoices/${i.id}/send-test`).set("X-Company-Id", foreign).send({ to: ["staff@example.test"] })).status).toBe(409);
    expect((await request(app("office", companyId, false)).post(`/api/invoices/${i.id}/send-test`).send({ to: ["staff@example.test"] })).status).toBe(401);
    io.send.mockRejectedValueOnce(new Error("synthetic rejection"));
    await expect(testInvoiceEmail(user, i.id, { to: ["staff@example.test"] })).rejects.toMatchObject({ error: "INVOICE_EMAIL_FAILED" });
    expect(await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, i.id))).toEqual([]);
    expect(await db.select().from(invoiceSends).where(eq(invoiceSends.invoiceId, i.id))).toEqual([]);
  });
});

it("projects every issued row, status, statement preference and last error without rendering or reading PDFs", async () => {
  const ready = await fresh(), sent = await fresh({ deliveryState: "sent" }), failed = await fresh({ deliveryState: "failed" }),
    uncertain = await fresh({ deliveryState: "failed" }), pending = await fresh(), noPdf = await fresh({ pdfObjectKey: null });
  const draft = await fresh({ status: "draft" }), otherMonth = await fresh({ periodMonth: "2037-11-01" });
  const sentAt = new Date("2037-12-02T19:00:00Z");
  await db.insert(invoiceSends).values([
    { companyId, invoiceId: sent.id, revision: 0, status: "sent", sentAt, toAddresses: ["crm@example.test"] },
    { companyId, invoiceId: uncertain.id, revision: 0, status: "uncertain", toAddresses: ["crm@example.test"] },
    { companyId, invoiceId: pending.id, revision: 0, status: "pending", toAddresses: ["crm@example.test"] },
  ]);
  await db.insert(invoiceEvents).values({ companyId, invoiceId: failed.id, revision: 0, kind: "send_failed", detail: { errorCode: "INVOICE_EMAIL_FAILED" } });
  vi.mocked(issuedInvoicePdfs.read).mockClear();
  const res = await request(app()).get(`/api/invoices/runs/monthly/send-list?month=${month}`).set("X-Company-Id", companyId);
  expect(res.status).toBe(200);
  const rows = res.body as Awaited<ReturnType<typeof monthlySendList>>;
  expect(rows.find(r => r.id === ready.id)).toMatchObject({ defaultTo: ["crm@example.test"], billingCustomerId: parentId,
    sendMonthlyStatement: true, blocked: null, amountCents: 10200 });
  expect(rows.find(r => r.id === sent.id)).toMatchObject({ blocked: "INVOICE_ALREADY_SENT", lastSentAt: sentAt.toISOString() });
  expect(rows.find(r => r.id === failed.id)).toMatchObject({ blocked: null, lastError: "INVOICE_EMAIL_FAILED" });
  expect(rows.find(r => r.id === uncertain.id)?.blocked).toBe("INVOICE_EMAIL_DELIVERY_UNCERTAIN");
  expect(rows.find(r => r.id === pending.id)?.blocked).toBe("INVOICE_EMAIL_IN_PROGRESS");
  expect(rows.find(r => r.id === noPdf.id)?.blocked).toBe("PDF_NOT_READY");
  expect(rows.some(r => [draft.id, otherMonth.id].includes(r.id))).toBe(false);
  expect(issuedInvoicePdfs.read).not.toHaveBeenCalled(); expect(io.send).not.toHaveBeenCalled();
  expect((await request(app()).get(`/api/invoices/runs/monthly/send-list?month=${month}`).set("X-Company-Id", foreign)).status).toBe(409);
  expect((await request(app("office", foreign)).get(`/api/invoices/runs/monthly/send-list?month=${month}`).set("X-Company-Id", foreign)).body).toEqual({ error: "INVOICE_CENTER_DISABLED" });
});
