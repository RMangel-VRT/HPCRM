import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
const qbo = vi.hoisted(() => vi.fn());
vi.mock("./qboClient", async original => ({ ...await original<typeof import("./qboClient")>(), qboRequest: qbo }));
import { companies, customers, users, settings, tickets, ticketTypes, ticketTypeStatuses, estimates, estimateVersions,
  estimateSections, estimateLines, estimateQuickItems, estimateServiceCategories, ticketWorkLines, invoices,
  qboItemCache, revenueIncomeAccounts, UMBRELLA_KEYS, pool as schemaPool } from "@workspace/db";
import { INVOICE_CATEGORIES_BY_PREFIX } from "@workspace/db/invoice-contracts";
import { LABOR_POSTING_KEYS, TICKET_WORK_POSTING_KEYS } from "@workspace/db/revenue-grid";
import { db, pool } from "../db";
import { lockVisitCompany } from "../lib/visitLocks";
import { postgresCode } from "./estimateErrors";
import { createDraftFromJob } from "./invoiceFeeders";
import { createDraftInvoice, createInvoiceLine, patchDraftInvoice, setInvoiceStatus } from "./invoices";
import { readInvoice } from "./invoiceReads";
import { invoiceQboContext } from "./invoiceReadiness";
import { buildInvoiceQboBody, splitLaborDiscount } from "./invoiceQboBody";
import { linkItem, provisionUmbrellas, setUmbrellaActive } from "./qboItems";
import { revenueByTradeReport } from "./revenueByTradeReport";
import { tieOutReport } from "./tieOutReport";

/** AI1: the landscape_all_in posting key. Real PostgreSQL; QuickBooks transport is mocked and never called. */
const companyId = `ai1-${randomUUID()}`, actor = randomUUID();
const KEY = "landscape_all_in" as const;
let customerId: string, typeId: string, statusId: string;

beforeAll(async () => {
  qbo.mockRejectedValue(new Error("Unexpected QuickBooks call"));
  const migration = await readFile(new URL("../../../../.migration-backup/migrations/0140_landscape_all_in_posting_key.sql", import.meta.url), "utf8");
  await db.execute(sql.raw(migration)); await db.execute(sql.raw(migration));
  await db.insert(companies).values({ id: companyId, slug: companyId, name: "AI1 disposable" });
  await db.insert(users).values({ id: actor, name: "AI1 Fixture", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "AI1 disposable", featureFlags: '{"invoiceCenter":true}' });
  customerId = (await db.insert(customers).values({ companyId, name: "AI1 property", street: "1 Test", city: "Test", state: "CO", zip: "00000" }).returning())[0].id;
  typeId = (await db.insert(ticketTypes).values({ companyId, name: "Task", typeKey: "task", category: "quick_task" }).returning())[0].id;
  statusId = (await db.insert(ticketTypeStatuses).values({ ticketTypeId: typeId, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 0 }).returning())[0].id;
  await provisionUmbrellas(companyId);
});
afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});

describe("AI1 landscape all-in", { timeout: 60_000 }, () => {
  it("is an estimate and PR key only, and is never a labor or ticket-work key", () => {
    expect(UMBRELLA_KEYS).toContain(KEY);
    expect(INVOICE_CATEGORIES_BY_PREFIX.PR).toContain(KEY);
    expect(INVOICE_CATEGORIES_BY_PREFIX.MA).not.toContain(KEY);
    expect(INVOICE_CATEGORIES_BY_PREFIX.SN).not.toContain(KEY);
    expect(LABOR_POSTING_KEYS as readonly string[]).not.toContain(KEY);
    expect(TICKET_WORK_POSTING_KEYS as readonly string[]).not.toContain(KEY);
    expect(splitLaborDiscount([
      { id: "a", displayOrder: 0, category: KEY, amountCents: 90_000 },
      { id: "b", displayOrder: 1, category: "landscape_labor", amountCents: 10_000 },
    ], 1_000)).toEqual([{ category: "landscape_labor", shareCents: 1_000 }]);
  });

  it("is accepted by the catalog tables and refused on MA, SN and ticket work lines", async () => {
    const [category] = await db.insert(estimateServiceCategories).values({ companyId, name: "Conversions", defaultUmbrellaKey: KEY, defaultUnit: "SF" }).returning();
    await db.insert(estimateQuickItems).values({ companyId, kind: "service", label: "Conversion", serviceCategoryId: category.id, umbrellaKey: KEY });
    for (const prefix of ["MA", "SN"] as const) {
      const draft = await createDraftInvoice(companyId, actor, { customerId, prefix, kind: "standalone", title: prefix });
      await expect(createInvoiceLine(companyId, actor, draft.id, { category: KEY, description: "no", unit: "EA", quantity: "1", rateCents: 1 }))
        .rejects.toBeTruthy();
      expect((await readInvoice(companyId, draft.id)).lines).toEqual([]);
    }
    const [ticket] = await db.insert(tickets).values({ companyId, customerId, ticketTypeId: typeId, currentStatusId: statusId,
      title: "Ticket work", createdById: actor }).returning();
    const error = await db.insert(ticketWorkLines).values({ companyId, ticketId: ticket.id, lineType: "custom", name: "no", unit: "EA",
      quantity: "1", unitPriceCents: 1, category: KEY as never, priceSource: "custom" }).then(() => null, e => e);
    expect(postgresCode(error)).toBe("23514");
  });

  it("carries an accepted estimate line to a PR invoice, posts to its own item and reports under All-in", async () => {
    const [ticket] = await db.insert(tickets).values({ companyId, customerId, ticketTypeId: typeId, currentStatusId: statusId,
      title: "Conversion", workType: "extra_work", billingBehavior: "invoice_required", createdById: actor }).returning();
    const [estimate] = await db.insert(estimates).values({ companyId, ticketId: ticket.id, customerId, estimateNumber: `EST-${randomUUID()}`, title: "Conversion" }).returning();
    const [version] = await db.insert(estimateVersions).values({ companyId, estimateId: estimate.id, versionNumber: 1, status: "accepted",
      acceptedAt: new Date(), acceptedOn: "2026-12-01", frozenSubtotalCents: 100_000, frozenTotalCents: 99_000,
      laborDiscountKind: "percent", laborDiscountValue: 1000, frozenLaborDiscountCents: 1_000 }).returning();
    await db.update(estimates).set({ currentVersionId: version.id }).where(eq(estimates.id, estimate.id));
    const [section] = await db.insert(estimateSections).values({ companyId, versionId: version.id, name: "Areas", sortOrder: 0 }).returning();
    const line = { companyId, versionId: version.id, sectionId: section.id, priceSource: "manual" as const, unit: "EA", quantity: "1.00" };
    await db.insert(estimateLines).values([
      { ...line, lineType: "custom", name: "Conversion", unitPriceCents: 90_000, extendedCents: 90_000, umbrellaKey: KEY, sortOrder: 0 },
      { ...line, lineType: "labor", name: "Crew", unitPriceCents: 10_000, extendedCents: 10_000, umbrellaKey: "landscape_labor", sortOrder: 1 },
    ]);
    let draft = await createDraftFromJob(companyId, ticket.id, actor);
    expect(draft.invoicePrefix).toBe("PR");
    expect(draft.lines.map(l => l.category)).toEqual([KEY, "landscape_labor"]);
    expect(draft.laborDiscountCents).toBe(1_000);

    await db.insert(qboItemCache).values([
      { companyId, qboId: "labor", name: "Labor", type: "Service", incomeAccountId: "80", fetchedAt: new Date() },
      { companyId, qboId: "all-in", name: "Projects", type: "Service", incomeAccountId: "81", fetchedAt: new Date() },
    ]);
    await linkItem(companyId, "landscape_labor", "labor");
    draft = await readInvoice(companyId, draft.id);
    expect(draft.pushReadiness.ready).toBe(false);
    expect(draft.pushReadiness.problems).toContainEqual({ code: "CATEGORY_NOT_LINKED", categories: [KEY] });

    await setUmbrellaActive(companyId, KEY, true);
    await linkItem(companyId, KEY, "all-in");
    draft = await readInvoice(companyId, draft.id);
    expect(draft.pushReadiness.problems.map(p => p.code)).not.toContain("CATEGORY_NOT_LINKED");
    const context = await invoiceQboContext(db, companyId, customerId);
    const posted = buildInvoiceQboBody(draft, "customer", context.items, "2026-12-15").Line as
      { Amount: number; SalesItemLineDetail: { ItemRef: { value: string } } }[];
    expect(posted.map(l => [l.SalesItemLineDetail.ItemRef.value, l.Amount])).toEqual([["all-in", 900], ["labor", 100], ["labor", -10]]);

    await db.transaction(async tx => {
      await lockVisitCompany(tx, companyId);
      await setInvoiceStatus(tx, companyId, draft.id, "issued");
      await tx.update(invoices).set({ txnDate: "2026-12-15", qboInvoiceId: "1", qboState: "reconciled",
        qboItemMap: { [KEY]: "all-in", landscape_labor: "labor" } }).where(eq(invoices.id, draft.id));
    });
    const report = await revenueByTradeReport(companyId, "2026-12");
    expect(report.cells.map(c => [c.trade, c.type, c.amountCents]).sort()).toEqual([
      ["landscape", "all_in", 90_000], ["landscape", "labor", 9_000]]);
    await db.insert(revenueIncomeAccounts).values([
      { companyId, qboAccountId: "80", accountName: "Labor income" }, { companyId, qboAccountId: "81", accountName: "All-in income" }]);
    const tieOut = await tieOutReport(companyId, "2026-12");
    expect(tieOut.unknown).toEqual([]);
    expect(tieOut.accounts.map(a => [a.accountId, a.crmCents]).sort()).toEqual([["80", 9_000], ["81", 90_000]]);
  });
});
