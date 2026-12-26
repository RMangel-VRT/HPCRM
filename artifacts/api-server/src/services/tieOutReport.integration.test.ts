import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
const qbo = vi.hoisted(() => vi.fn());
vi.mock("./qboClient", async original => ({ ...await original<typeof import("./qboClient")>(), qboRequest: qbo }));
import { companies, customers, users, settings, invoices, qboConnections, qboItemCache, qboUmbrellaItems,
  revenueIncomeAccounts, revenueQboIncomeMonths, revenueQboIncomeYears, pool as schemaPool } from "@workspace/db";
import type { InvoiceCategory } from "@workspace/db/invoice-contracts";
import { db, pool } from "../db";
import { lockVisitCompany } from "../lib/visitLocks";
import { createDraftInvoice, createInvoiceLine, patchDraftInvoice, setInvoiceStatus } from "./invoices";
import { createItem, linkItem, pullItems } from "./qboItems";
import { tieOutReport } from "./tieOutReport";

/** RC5 tie-out: real PostgreSQL, mocked QuickBooks transport. */
const companyId = `rc5-${randomUUID()}`, actor = randomUUID();
let customerId: string;

beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, slug: companyId, name: "RC5 disposable" });
  await db.insert(users).values({ id: actor, name: "RC5 Fixture", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "RC5 disposable", featureFlags: '{"invoiceCenter":true}' });
  customerId = (await db.insert(customers).values({ companyId, name: "RC5 property", street: "1 Test", city: "Test", state: "CO", zip: "00000" }).returning())[0].id;
  await db.insert(qboConnections).values({ companyId, realmId: "rc5-realm", environment: "sandbox", status: "connected",
    accessTokenEnc: "not-a-token", refreshTokenEnc: "not-a-token", tokenExpiresAt: new Date() });
});
afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});
beforeEach(async () => {
  qbo.mockReset().mockRejectedValue(new Error("Unexpected QuickBooks call"));
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  for (const table of [qboItemCache, qboUmbrellaItems, revenueIncomeAccounts, revenueQboIncomeMonths, revenueQboIncomeYears])
    await db.delete(table).where(eq(table.companyId, companyId));
});

const item = (qboId: string, incomeAccountId: string | null, incomeAccountName = "Old spelling") => db.insert(qboItemCache)
  .values({ companyId, qboId, name: `Item ${qboId}`, type: "Service", incomeAccountId, incomeAccountName, fetchedAt: new Date() });
const account = (qboAccountId: string, accountName: string) =>
  db.insert(revenueIncomeAccounts).values({ companyId, qboAccountId, accountName });
async function income(month: string, rows: [string, number][]) {
  await db.insert(revenueQboIncomeYears).values({ companyId, year: Number(month.slice(0, 4)), fetchedAt: new Date() }).onConflictDoNothing();
  if (rows.length) await db.insert(revenueQboIncomeMonths).values(rows.map(([qboAccountId, amountCents]) =>
    ({ companyId, qboAccountId, month: `${month}-01`, amountCents, fetchedAt: new Date() })));
}
async function issued(lines: [InvoiceCategory, number][], qboItemMap: Partial<Record<InvoiceCategory, string>> | null,
  extra: Partial<typeof invoices.$inferInsert> = {}, discountCents = 0) {
  const draft = await createDraftInvoice(companyId, actor, { customerId, prefix: "PR", kind: "standalone", title: "RC5" });
  for (const [category, rateCents] of lines)
    await createInvoiceLine(companyId, actor, draft.id, { category, description: category, unit: "EA", quantity: "1", rateCents });
  if (discountCents) await patchDraftInvoice(companyId, actor, draft.id, { totalDiscount: { kind: "amount", value: (discountCents / 100).toFixed(2) } });
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await setInvoiceStatus(tx, companyId, draft.id, "issued");
    await tx.update(invoices).set({ txnDate: "2026-11-15", qboInvoiceId: `${Math.floor(Math.random() * 1e9)}`,
      qboState: "reconciled", qboItemMap, ...extra }).where(eq(invoices.id, draft.id));
  });
  return (await db.select().from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.id, draft.id))))[0];
}

describe("RC5 QuickBooks tie-out", { timeout: 60_000 }, () => {
  it("matches by account ID, keeps frozen items after a link change and separates outside-CRM income", async () => {
    await item("old", "80", "Sales - Landscape");
    await item("new", "81", "Somewhere else");
    await account("80", "4000 Landscape Income");
    await account("90", "4900 IrrigoPro");
    await account("91", "4950 Idle");
    await income("2026-11", [["80", 30_000], ["90", 12_345], ["91", 0]]);
    await db.insert(qboUmbrellaItems).values({ companyId, key: "landscape_labor", label: "Labor", qboItemId: "old", qboItemType: "Service" });
    const ok = await issued([["landscape_labor", 10_000]], { landscape_labor: "old" });
    const odd = await issued([["landscape_labor", 15_000], ["plants", 5_000]],
      { landscape_labor: "old", landscape_materials: "old" }, { qboState: "drift" });
    await linkItem(companyId, "landscape_labor", "new").catch(() => undefined);
    await db.update(qboUmbrellaItems).set({ qboItemId: "new" }).where(eq(qboUmbrellaItems.companyId, companyId));

    const report = await tieOutReport(companyId, "2026-11");
    expect(report).toMatchObject({ connected: true, hasQboIncome: true, unknown: [] });
    expect(report.accounts).toHaveLength(1);
    expect(report.accounts[0]).toMatchObject({ accountId: "80", name: "4000 Landscape Income", crmCents: 30_000, qboCents: 30_000 });
    expect(report.accounts[0].lines).toHaveLength(3);
    expect(report.accounts[0].unreconciled.map(i => i.invoiceId)).toEqual([odd.id]);
    expect(report.accounts[0].unreconciled.map(i => i.invoiceId)).not.toContain(ok.id);
    expect(report.outside).toEqual([{ accountId: "90", name: "4900 IrrigoPro", qboCents: 12_345 }]);
  });

  it("never guesses an account for items without an ID or invoices without a frozen item", async () => {
    await item("bare", null, "4000 Landscape Income");
    await account("80", "4000 Landscape Income");
    await income("2026-11", [["80", 1_000]]);
    await issued([["landscape_labor", 700]], { landscape_labor: "bare" });
    await issued([["irrigation_labor", 300]], null);
    const report = await tieOutReport(companyId, "2026-11");
    expect(report.accounts).toEqual([]);
    expect(report.unknown).toMatchObject([
      { reason: "no_account", crmCents: 700, items: ["Item bare"] },
      { reason: "no_item", crmCents: 300, items: [] },
    ]);
    expect(report.outside).toMatchObject([{ accountId: "80", qboCents: 1_000 }]);
  });

  it("tells a year that is not loaded apart from a loaded month with no income", async () => {
    await item("old", "80");
    await issued([["landscape_labor", 500]], { landscape_labor: "old" });
    const before = await tieOutReport(companyId, "2026-11");
    expect(before).toMatchObject({ loadedAt: null, hasQboIncome: false, accounts: [{ qboCents: null }] });
    await income("2026-11", []);
    const after = await tieOutReport(companyId, "2026-11");
    expect(after.loadedAt).not.toBeNull();
    expect(after).toMatchObject({ hasQboIncome: false, accounts: [{ qboCents: 0, name: "Old spelling" }] });
  });

  it("compares total discounts only when QuickBooks identifies one income account", async () => {
    await item("old", "80");
    await account("80", "Sales");
    await account("85", "Discounts given");
    await income("2026-11", [["80", 10_000], ["85", -500]]);
    const invoice = await issued([["landscape_labor", 10_000]], { landscape_labor: "old" }, {}, 500);
    const reply = (accountId?: string) => qbo.mockResolvedValue(Response.json({ QueryResponse: { Invoice: [{ Id: invoice.qboInvoiceId,
      Line: [{ DetailType: "DiscountLineDetail", DiscountLineDetail: accountId ? { DiscountAccountRef: { value: accountId } } : {} }] }] } }));

    reply("85");
    let report = await tieOutReport(companyId, "2026-11");
    expect(report.discount).toMatchObject({ status: "compared", crmCents: -500, qboCents: -500, name: "Discounts given" });
    expect(report.outside).toEqual([]);
    expect(qbo.mock.calls.every(call => call[1] === "GET")).toBe(true);

    reply("80"); // Posted into a sales account: folded into that account's row.
    report = await tieOutReport(companyId, "2026-11");
    expect(report.discount).toMatchObject({ status: "in_account", name: "Sales" });
    expect(report.accounts[0]).toMatchObject({ accountId: "80", crmCents: 9_500 });

    for (const unidentified of [undefined, "999"]) {
      reply(unidentified);
      report = await tieOutReport(companyId, "2026-11");
      expect(report.discount).toMatchObject({ status: "not_compared", crmCents: -500, qboCents: null });
    }
  });

  it("fills income_account_id from the item pull and from item creation", async () => {
    const remote = (Id: string, value: string) => ({ Id, Name: `Item ${Id}`, Type: "Service", Active: true,
      IncomeAccountRef: { value, name: "Sales" } });
    const reply = (body: unknown) => qbo.mockResolvedValueOnce(Response.json(body));
    const stored = async () => Object.fromEntries((await db.select().from(qboItemCache)
      .where(eq(qboItemCache.companyId, companyId))).map(r => [r.qboId, r.incomeAccountId]));
    await item("1", null);
    reply({ QueryResponse: { Item: [remote("1", "80"), remote("2", "81")] } });
    await pullItems(companyId);
    expect(await stored()).toEqual({ "1": "80", "2": "81" });
    reply({ QueryResponse: {} });
    reply({ QueryResponse: { Account: [{ Id: "82", Name: "Sales" }] } });
    reply({ Item: remote("3", "82") });
    await createItem(companyId, { key: "fees_surcharges", name: "Item 3", incomeAccountId: "82" });
    expect((await stored())["3"]).toBe("82");
  });
});
