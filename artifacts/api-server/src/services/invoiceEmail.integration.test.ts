import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import express from "express";
import request from "supertest";
import { companies, communications, customers, invoices, invoiceSends, invoiceEvents, mailboxAccounts, qboCustomerCache, settings, users,
  pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import type { UserWithContext } from "../auth";
import { emailInvoice, previewInvoiceEmail } from "./invoiceEmail";
import { issuedInvoicePdfs } from "./invoiceIssuedPdf";
import { visibleEstimateSenders } from "./estimateEmailOptions";
import { registerInvoiceRoutes } from "../routes/invoices";
import { listConversations, readConversation, conversationScope } from "./conversations";
import { DEFAULT_WORDING } from "./outgoingEmail/wording";
import { listCompanyWording, saveCompanyWording } from "./outgoingEmail/wordingAdmin";
import { renderWordingPreview } from "./outgoingEmail/wordingPreview";
import * as invoiceReads from "./invoiceReads";
import { monthlySendList } from "./invoiceMonthlySendList";

const companyId = `ic5-${randomUUID()}`, foreign = `ic5-${randomUUID()}`, actor = randomUUID();
const user = { id: actor, activeCompanyId: companyId, activeRole: "office", name: "IC5 test" } as UserWithContext;
let customerId: string, mailboxId: string, seq = 11000;
const send = vi.fn();
// Transport/claim tests inject capability so background sync can never discover fake OAuth rows.
const fixtureSenders: typeof visibleEstimateSenders = async (_user, id) => !id || id === mailboxId
  ? [{ id: mailboxId, displayName: "Approved info fixture", emailAddress: "info@highplainsprop.com", accountType: "shared" }] : [];
const deps = { send, senders: fixtureSenders, storage: { ...issuedInvoicePdfs, read: vi.fn(async () => Buffer.from("%PDF local fixture")) } };
const to = ["owner@example.test"];
const where = (id: string) => and(eq(invoices.companyId, companyId), eq(invoices.id, id));
async function fresh(overrides: Partial<typeof invoices.$inferInsert> = {}) {
  return (await db.insert(invoices).values({ companyId, customerId, invoicePrefix: "PR", invoiceSeq: seq++, title: "Disposable IC5 test",
    kind: "standalone", status: "issued", pdfObjectKey: `invoices/${companyId}/fixture.pdf`, subtotalCents: 10000,
    taxCents: 50, balanceCents: 10050, dueDate: "2026-12-25", ...overrides }).returning())[0];
}
async function sends(id: string) { return db.select().from(invoiceSends).where(eq(invoiceSends.invoiceId, id)); }
async function logs(id: string) {
  const attempts = await sends(id);
  return db.select().from(communications).where(and(eq(communications.companyId, companyId),
    inArray(communications.id, attempts.flatMap(a => a.communicationId ? [a.communicationId] : []))));
}
beforeAll(async () => {
  await db.insert(companies).values([{ id: companyId, name: "IC5 disposable", slug: companyId }, { id: foreign, name: "Other", slug: foreign }]);
  await db.insert(users).values({ id: actor, name: "IC5 actor", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "IC5 disposable", featureFlags: '{"invoiceCenter":true}' });
  customerId = (await db.insert(customers).values({ companyId, name: "IC5 fixture", qboCustomerId: "qbo-fixture", street: "Test",
    city: "Test", state: "CO", zip: "00000" }).returning())[0].id;
  await db.insert(qboCustomerCache).values({ companyId, qboId: "qbo-fixture", displayName: "IC5 fixture", email: "one@example.test; TWO@example.test,one@example.test;invalid" });
  mailboxId = (await db.insert(mailboxAccounts).values({ companyId, displayName: "Approved info fixture", emailAddress: "info@highplainsprop.com",
    accountType: "shared", syncStatus: "not_connected", syncEnabled: false }).returning())[0].id;
});
beforeEach(() => {
  send.mockReset().mockImplementation(async (_mailbox, _message, reserved) => ({
    gmailId: "gmail-fixture", threadId: `gmail-${randomUUID()}`, messageId: reserved, reservedMessageId: reserved, confirmedReservation: true,
  }));
  deps.storage.read.mockReset().mockResolvedValue(Buffer.from("%PDF local fixture"));
});
afterAll(async () => {
  await db.delete(companies).where(inArray(companies.id, [companyId, foreign]));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});
describe("invoice Gmail claims with real PostgreSQL, mocked transport only", () => {
  it("retains successful delivery when the final response projection fails, and the send-list remains sent and blocked", async () => {
    const i = await fresh({ kind: "monthly", periodMonth: "2038-02-01" });
    const projection = vi.spyOn(invoiceReads, "readInvoice").mockRejectedValueOnce(new Error("Synthetic response projection failure"));
    try {
      await expect(emailInvoice(user, i.id, { to }, deps)).rejects.toThrow("Synthetic response projection failure");
    } finally { projection.mockRestore(); }
    expect(send).toHaveBeenCalledTimes(1);
    expect((await sends(i.id))[0].status).toBe("sent");
    expect((await db.select().from(invoices).where(where(i.id)))[0].deliveryState).toBe("sent");
    expect((await monthlySendList(companyId, "2038-02-01")).find(row => row.id === i.id))
      .toMatchObject({ deliveryState: "sent", blocked: "INVOICE_ALREADY_SENT" });
  });
  it("exposes all three new wording keys in the editor, saves and previews them", async () => {
    for (const key of ["invoice_snow", "invoice_revised", "statement"] as const) {
      const saved = await saveCompanyWording(companyId, { id: actor, name: "Test" }, key, DEFAULT_WORDING[key]);
      expect(saved).toMatchObject({ key, group: "invoices", isCustom: true });
      expect((await renderWordingPreview(key, saved.wording, companyId)).text).not.toMatch(/\{[a-zA-Z]+\}/);
      expect((await listCompanyWording(companyId)).find(entry => entry.key === key)?.isCustom).toBe(true);
    }
  });
  it("previews only stored bytes, projects QBO recipients without writing them, and sends exactly one visible thread message", async () => {
    const i = await fresh();
    const preview = await previewInvoiceEmail(user, i.id, {}, deps);
    expect(preview.defaultTo).toEqual(["one@example.test", "TWO@example.test"]);
    expect(preview.sender).toBe("info@highplainsprop.com"); expect(preview.attachment.filename).toContain("PR-");
    expect(await sends(i.id)).toEqual([]);
    send.mockImplementationOnce(async (box, message, reserved) => {
      expect(box).toBe(mailboxId); expect(message.to).toEqual(to);
      expect(message.attachments[0].content.toString()).toBe("%PDF local fixture");
      const [claim] = await logs(i.id);
      expect(claim).toMatchObject({ status: "draft", deliveryStatus: "pending", deliveryProvider: "gmail", providerMessageId: reserved,
        routingMethod: "invoice_email", sentById: actor });
      expect(claim.deletedAt).not.toBeNull();
      // A Sent-folder import with Gmail's replaced ID must merge into the reservation.
      await db.insert(communications).values({ companyId, customerId, mailboxAccountId: mailboxId, type: "email", direction: "outbound",
        status: "sent", providerMessageId: "<actual@gmail.test>", body: "import", subject: message.subject });
      return { gmailId: "g1", threadId: "t1", messageId: "<actual@gmail.test>", reservedMessageId: reserved };
    });
    const detail = await emailInvoice(user, i.id, { to, subject: "Edited subject", note: "Office note" }, deps);
    expect(detail.deliveryState).toBe("sent"); expect(detail.lastSentTo).toEqual(to); expect(detail.lastSentAt).toBeTruthy();
    const [attempt] = await sends(i.id), [comm] = await logs(i.id);
    expect(attempt).toMatchObject({ status: "sent", sentById: actor, emailLogId: null, communicationId: comm.id });
    expect(comm).toMatchObject({ status: "sent", deliveryStatus: "sent", deletedAt: null, providerMessageId: "<actual@gmail.test>", subject: "Edited subject" });
    const visible = await db.select().from(communications).where(and(eq(communications.companyId, companyId), eq(communications.providerMessageId, "<actual@gmail.test>")));
    expect(visible).toHaveLength(1);
    const scope = await conversationScope(user);
    const threads = await listConversations(scope, "sent", "", 1);
    expect(JSON.stringify(threads)).toContain("Edited subject");
    const thread = threads.items.find(t => t.subject === "Edited subject")!;
    expect((await readConversation(scope, thread.key))?.messages).toHaveLength(1);
    const events = await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, i.id));
    expect(events).toContainEqual(expect.objectContaining({ kind: "sent", actorId: actor, detail: expect.objectContaining({ recipients: to }) }));
    expect((await db.select().from(qboCustomerCache).where(eq(qboCustomerCache.companyId, companyId)))[0].email)
      .toBe("one@example.test; TWO@example.test,one@example.test;invalid");
    await emailInvoice(user, i.id, { to: ["resend@example.test"] }, deps);
    expect(await sends(i.id)).toHaveLength(2); expect(await logs(i.id)).toHaveLength(2);
    const history = (await previewInvoiceEmail(user, i.id, {}, deps)).history;
    expect(history.filter(s => s.status === "sent")).toHaveLength(2); expect(history[0].sentAt).toBeTruthy();
  });
  it("releases definitive rejections, records safe failure and allows retry", async () => {
    const i = await fresh();
    send.mockRejectedValueOnce(new Error("Gmail authentication failed. Please reconnect your Gmail account."));
    await expect(emailInvoice(user, i.id, { to }, deps)).rejects.toMatchObject({ error: "INVOICE_EMAIL_FAILED" });
    expect((await sends(i.id))[0]).toMatchObject({ status: "failed", communicationId: null, emailLogId: null, sentAt: null });
    expect((await db.select().from(invoices).where(where(i.id)))[0].deliveryState).toBe("failed");
    expect((await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, i.id)))[0]).toMatchObject({ kind: "send_failed", actorId: actor });
    await emailInvoice(user, i.id, { to }, deps);
    expect((await sends(i.id)).map(s => s.status).sort()).toEqual(["failed", "sent"]);
  });
  it("retains uncertain claims and blocks duplicate sends", async () => {
    const i = await fresh();
    send.mockRejectedValueOnce(new Error("Connection reset after Gmail accepted PRIVATE data"));
    await expect(emailInvoice(user, i.id, { to }, deps)).rejects.toMatchObject({ error: "INVOICE_EMAIL_DELIVERY_UNCERTAIN" });
    expect((await sends(i.id))[0].status).toBe("uncertain");
    const [claim] = await logs(i.id); expect(claim.deletedAt).not.toBeNull(); expect(claim.deliveryStatus).toBe("pending");
    await expect(emailInvoice(user, i.id, { to }, deps)).rejects.toMatchObject({ error: "INVOICE_EMAIL_DELIVERY_UNCERTAIN" });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await previewInvoiceEmail(user, i.id, {}, deps)).blocked).toBe("INVOICE_EMAIL_DELIVERY_UNCERTAIN");
  });
  it("blocks overlapping attempts before transport and retains claim when receipt cannot persist", async () => {
    const i = await fresh();
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    send.mockImplementationOnce(async (_b, _m, reserved) => {
      entered(); await gate;
      return { gmailId: "g", threadId: "t", messageId: reserved, reservedMessageId: reserved };
    });
    const first = emailInvoice(user, i.id, { to }, deps); await started;
    await expect(emailInvoice(user, i.id, { to }, deps)).rejects.toMatchObject({ error: "INVOICE_EMAIL_IN_PROGRESS" });
    expect((await previewInvoiceEmail(user, i.id, {}, deps)).blocked).toBe("INVOICE_EMAIL_IN_PROGRESS");
    // Simulate lost acknowledgement persistence by invalidating the receipt claim's status.
    const [claim] = await logs(i.id);
    await db.update(communications).set({ deliveryStatus: "failed" }).where(eq(communications.id, claim.id));
    release();
    await expect(first).rejects.toMatchObject({ error: "INVOICE_EMAIL_RECEIPT_FAILED" });
    expect((await sends(i.id))[0].status).toBe("pending");
    await expect(emailInvoice(user, i.id, { to }, deps)).rejects.toMatchObject({ error: "INVOICE_EMAIL_IN_PROGRESS" });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("requires issued state, stored PDF, mirror and approved visible company info sender", async () => {
    for (const status of ["draft", "void", "superseded", "cancelled"] as const) {
      const i = await fresh({ status });
      await expect(emailInvoice(user, i.id, { to }, deps)).rejects.toMatchObject({ error: "INVOICE_NOT_ISSUED" });
      await expect(previewInvoiceEmail(user, i.id, {}, deps)).rejects.toMatchObject({ error: "INVOICE_NOT_ISSUED" });
    }
    const missing = await fresh({ pdfObjectKey: null });
    await expect(emailInvoice(user, missing.id, { to }, deps)).rejects.toMatchObject({ error: "PDF_NOT_READY" });
    const i = await fresh();
    await expect(previewInvoiceEmail({ ...user, activeCompanyId: foreign }, i.id, {}, deps)).rejects.toMatchObject({ status: 404 });
    deps.storage.read.mockResolvedValueOnce(null as never);
    await expect(emailInvoice(user, i.id, { to }, deps)).rejects.toMatchObject({ error: "PDF_NOT_READY" });
    const noMirror = await fresh({ balanceCents: null });
    await expect(emailInvoice(user, noMirror.id, { to }, deps)).rejects.toMatchObject({ error: "INVOICE_EMAIL_MIRROR_MISSING" });
    await expect(emailInvoice(user, i.id, { to }, { ...deps, senders: async () => [] })).rejects.toMatchObject({ error: "INVOICE_EMAIL_MAILBOX_UNAVAILABLE" });
    const other = { id: "bad", emailAddress: "personal@example.test", displayName: "Other", accountType: "shared" as const };
    await expect(emailInvoice(user, i.id, { to }, { ...deps, senders: async () => [other] })).rejects.toMatchObject({ error: "INVOICE_EMAIL_MAILBOX_UNAVAILABLE" });
    expect(send).not.toHaveBeenCalled();
  });
  it("rechecks sender capability after reservation and releases without transport", async () => {
    const i = await fresh();
    const senders = vi.fn().mockResolvedValueOnce(await fixtureSenders(user)).mockResolvedValue([]);
    await expect(emailInvoice(user, i.id, { to }, { ...deps, senders })).rejects.toMatchObject({ error: "INVOICE_EMAIL_MAILBOX_UNAVAILABLE" });
    expect((await sends(i.id))[0]).toMatchObject({ status: "failed", communicationId: null });
    expect(send).not.toHaveBeenCalled();
  });
});
it("guards both invoice email routes with flag, billing and captured-company checks", async () => {
  const i = await fresh();
  async function call(method: "get" | "post", role: string, header?: string, company = companyId, authenticated = true) {
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => {
      req.isAuthenticated = (() => authenticated) as typeof req.isAuthenticated;
      req.user = { ...user, activeRole: role, activeCompanyId: company } as Express.User; next();
    }); registerInvoiceRoutes(app);
    let r = request(app)[method](`/api/invoices/${i.id}/${method === "get" ? "send-preview" : "send"}`);
    if (header) r = r.set("X-Company-Id", header);
    return r.send(method === "post" ? { to } : undefined);
  }
  for (const method of ["get", "post"] as const) {
    expect((await call(method, "office", companyId, companyId, false)).status).toBe(401);
    expect((await call(method, "field", companyId)).status).toBe(403);
    expect((await call(method, "office", foreign)).status).toBe(409);
    expect((await call(method, "office", foreign, foreign)).status).toBe(404);
  }
});
it("replays widened wording and send checks, preserves rows, saves invoice_snow on a migration-built schema", async () => {
  const schema = `ic5_migration_${randomUUID().replaceAll("-", "")}`;
  const migration = readFileSync(new URL("../../../../.migration-backup/migrations/0099_invoice_email.sql", import.meta.url), "utf8");
  const wording = readFileSync(new URL("../../../../.migration-backup/migrations/0093_company_email_wording.sql", import.meta.url), "utf8");
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schema}"; SET LOCAL search_path TO "${schema}", public;
      CREATE TABLE companies(id varchar PRIMARY KEY); CREATE TABLE users(id varchar PRIMARY KEY);
      CREATE TABLE communications(id varchar PRIMARY KEY);
      CREATE TABLE invoice_sends(id varchar PRIMARY KEY,company_id varchar,invoice_id varchar,status text CHECK(status IN ('sent','failed')));
      INSERT INTO companies VALUES ('fixture');`));
    await tx.execute(sql.raw(wording)); await tx.execute(sql.raw(migration)); await tx.execute(sql.raw(migration));
    await tx.execute(sql.raw(`INSERT INTO company_email_wording(company_id,email_key,subject,preview,eyebrow,headline,intro,closing)
      VALUES ('fixture','invoice_snow','Snow subject','Preview','Snow','Headline','Intro','Closing')`));
    await tx.execute(sql.raw(migration));
    const saved = await tx.execute(sql.raw("SELECT email_key,subject FROM company_email_wording"));
    expect(saved.rows).toEqual([{ email_key: "invoice_snow", subject: "Snow subject" }]);
    const checks = await tx.execute<{ conname: string }>(sql`SELECT conname FROM pg_constraint WHERE connamespace=${schema}::regnamespace AND contype='c'`);
    expect(checks.rows.map(r => r.conname).sort()).toEqual(["company_email_wording_email_key_v2_check", "invoice_sends_status_v2_check"]);
    await tx.execute(sql.raw(`INSERT INTO invoice_sends VALUES ('a','fixture','invoice','uncertain',NULL)`));
    await tx.execute(sql.raw(`DROP SCHEMA "${schema}" CASCADE`));
  });
});
