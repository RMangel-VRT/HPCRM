import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
const io = vi.hoisted(() => ({ request: vi.fn(), render: vi.fn() }));
vi.mock("./qboClient", async original => ({ ...await original<typeof import("./qboClient")>(), qboRequest: io.request }));
vi.mock("./documents/render", () => ({ renderDocumentPdf: io.render }));
import { companies, customers, agreements, agreementTerms, termBillingMonths, invoices, settings, users,
  qboConnections, qboCustomerCache, qboItemCache, qboUmbrellaItems, mailboxAccounts, invoiceEvents, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import type { UserWithContext } from "../auth";
import { createMonthlyRun, previewMonthlyRun, saveComponentCategories } from "./invoiceMonthly";
import { pushInvoice } from "./invoiceQbo";
import { previewInvoiceEmail, emailInvoice } from "./invoiceEmail";
import { issuedInvoicePdfs } from "./invoiceIssuedPdf";

const companyId = `ic7-delivery-${randomUUID()}`, actor = randomUUID(), month = "2033-01-01";
const user = { id: actor, activeCompanyId: companyId, activeRole: "office", name: "IC7 fixture" } as UserWithContext;
const objects = new Map<string, Buffer>(), remote = new Map<string, Record<string, unknown>>();
const send = vi.fn(async (_box: string, _message: unknown, reserved: string = "<fixture@example.test>") => ({
  gmailId: randomUUID(), threadId: randomUUID(), messageId: reserved, reservedMessageId: reserved, confirmedReservation: true as const,
}));
let failNext = false;
let mailboxId: string;
// Synthetic mailbox is never eligible for a real sync worker. Only this injected
// capability and mocked Gmail transport can use it.
const senders = async () => [{ id: mailboxId, emailAddress: "info@highplainsprop.com", displayName: "IC7 fixture", accountType: "shared" as const }];
beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, name: "IC7 transport fixture", slug: companyId });
  await db.insert(users).values({ id: actor, name: "IC7 fixture", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "IC7 transport fixture", featureFlags: '{"invoiceCenter":true,"qbo_write":true}' });
  await db.insert(qboConnections).values({ companyId, realmId: "disposable-ic7-realm", environment: "sandbox",
    status: "connected", customerBaselineAt: new Date(), accessTokenEnc: "not-a-token", refreshTokenEnc: "not-a-token", tokenExpiresAt: new Date() });
  [mailboxId] = (await db.insert(mailboxAccounts).values({ companyId, emailAddress: "info@highplainsprop.com", displayName: "IC7 fake mailbox",
    accountType: "shared", syncStatus: "not_connected", syncEnabled: false }).returning()).map(m => m.id);
  for (const key of ["grounds_contract", "chemical_contract", "snow_contract", "fees_surcharges"] as const) {
    await db.insert(qboItemCache).values({ companyId, qboId: key, name: key, type: "Service", active: true });
    await db.insert(qboUmbrellaItems).values({ companyId, key, label: key, qboItemId: key, qboItemName: key,
      qboItemType: "Service", qboSyncedAt: new Date() });
  }
  for (const [name, line, components] of [
    ["Grounds", "landscape", ["Grounds maintenance", "Chemical"]],
    ["Snow", "snow", ["Snow"]],
    ["Parent bank", "landscape", ["Branch One", "Branch Two"]],
  ] as const) {
    const qboId = randomUUID();
    const [customer] = await db.insert(customers).values({ companyId, name, street: "Test", city: "Test", state: "CO", zip: "00000",
      qboCustomerId: qboId, qboSyncState: "in_sync" }).returning();
    await db.insert(qboCustomerCache).values({ companyId, qboId, displayName: name, email: "owner@example.test" });
    const [agreement] = await db.insert(agreements).values({ companyId, customerId: customer.id }).returning();
    const [term] = await db.insert(agreementTerms).values({ companyId, agreementId: agreement.id, line, form: "theirs",
      seasonLabel: "2033 season", startDate: month, endDate: "2033-12-31", status: "signed", billingType: "equal_monthly",
      ...(line === "snow" ? { snowPricing: "flat_rate" as const, snowFlatPriceCents: 120000 } : {}) }).returning();
    await db.insert(termBillingMonths).values([...components.map((component, i) => ({
      companyId, termId: term.id, component, month, amountCents: 10001 + i,
    })), { companyId, termId: term.id, component: "Fee", month, amountCents: 101, isFee: true }]);
  }
  await saveComponentCategories(companyId, { components: ["Branch One", "Branch Two"], category: "grounds_contract" });
  vi.spyOn(issuedInvoicePdfs, "read").mockImplementation(async key => objects.get(key) ?? null);
  vi.spyOn(issuedInvoicePdfs, "save").mockImplementation(async (key, bytes) => { objects.set(key, bytes); });
  io.render.mockResolvedValue(Buffer.from("%PDF IC7 local fixture, not a sandbox PDF"));
  io.request.mockImplementation(async (_company: string, method: string, path: string, body: Record<string, any>) => {
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method === "GET" && path.startsWith("/query")) {
      const query = new URL(`https://example.invalid${path}`).searchParams.get("query")!;
      const number = /DocNumber = '([^']+)'/.exec(query)?.[1]!;
      return json({ QueryResponse: { Invoice: remote.has(number) ? [remote.get(number)] : [] } });
    }
    if (method === "POST" && path.startsWith("/invoice")) {
      if (failNext) { failNext = false; return json({ Fault: { Error: [{ code: "2500", Detail: "fixture rejection" }] } }, 400); }
      const cents = body.Line.reduce((n: number, l: Record<string, any>) => n + Math.round(l.Amount * 100), 0);
      const invoice = { ...body, Id: randomUUID(), SyncToken: "0", TotalAmt: cents / 100, Balance: cents / 100,
        TxnTaxDetail: { TotalTax: 0 }, DueDate: "2033-01-31", SalesTermRef: { name: "Net 30" } };
      remote.set(body.DocNumber, invoice);
      return json({ Invoice: invoice });
    }
    throw new Error("Unexpected fake QuickBooks request");
  });
});
afterAll(async () => {
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});
it("creates three contracts, pushes sequentially with retry, and sends frozen monthly wording through mocked I/O only", async () => {
  const created = await createMonthlyRun(companyId, actor, { month });
  expect(created).toMatchObject({ created: 3, errors: [] });
  const drafts = (await previewMonthlyRun(companyId, month)).invoices;
  expect(drafts.filter(i => i.invoicePrefix === "MA")).toHaveLength(2);
  expect(drafts.filter(i => i.invoicePrefix === "SN")).toHaveLength(1);
  failNext = true;
  await expect(pushInvoice(companyId, actor, drafts[0].id, { acknowledgeWarnings: false })).rejects.toThrow();
  for (const draft of drafts) {
    const pushed = await pushInvoice(companyId, actor, draft.id, { acknowledgeWarnings: false });
    expect(pushed).toMatchObject({ status: "issued", qboState: "reconciled", txnDate: month, termsLabel: "Net 30" });
    expect(pushed.preTaxTotalCents).toBe(draft.preTaxTotalCents);
    const mirrored = remote.get(pushed.number)!;
    expect(mirrored.TxnDate).toBe(month);
    expect(mirrored.EmailStatus).not.toBe("NeedToSend");
    const p = await previewInvoiceEmail(user, pushed.id, {}, { send, senders, storage: issuedInvoicePdfs });
    expect(p.defaultTo).toEqual(["owner@example.test"]);
    expect(p.text).toContain("January 2033");
    expect(p.text).toContain("your January payment");
    expect(p.text).toContain("2033 season contract");
    expect(p.html).not.toMatch(/·\s*(ours|theirs)/);
    expect(p.text).not.toMatch(/·\s*(ours|theirs)/);
    // Live term edits must not change the invoice's saved wording.
    await db.update(agreementTerms).set({ seasonLabel: "MUTATED AFTER DRAFT" }).where(eq(agreementTerms.companyId, companyId));
    const sent = await emailInvoice(user, pushed.id, { to: p.defaultTo },
      { send, senders, storage: issuedInvoicePdfs });
    expect(sent.deliveryState).toBe("sent");
    expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ to: ["owner@example.test"] });
  }
  expect(send).toHaveBeenCalledTimes(3); expect(remote.size).toBe(3);
  expect((await createMonthlyRun(companyId, actor, { month })).created).toBe(0);
  const events = await db.select().from(invoiceEvents).where(eq(invoiceEvents.companyId, companyId));
  expect(events.filter(e => e.kind === "sent")).toHaveLength(3);
  expect((await db.select().from(invoices).where(eq(invoices.companyId, companyId))).every(i => i.deliveryState === "sent")).toBe(true);
}, 30000);
