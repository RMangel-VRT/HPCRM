import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
const fx = vi.hoisted(() => ({ request: vi.fn(), render: vi.fn() }));
vi.mock("./qboClient", async original => ({ ...await original<typeof import("./qboClient")>(), qboRequest: fx.request }));
vi.mock("./documents/render", () => ({ renderDocumentPdf: fx.render }));
import { companies, customers, settings, invoices, invoiceLines, invoiceQboPushes, qboConnections, qboCustomerCache,
  qboItemCache, qboUmbrellaItems, users, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { createDraftInvoice, createInvoiceLine, reviseInvoice } from "./invoices";
import { readInvoice } from "./invoiceReads";
import { pushInvoice, updateQboInvoice } from "./invoiceQbo";
import { issuedInvoicePdfs } from "./invoiceIssuedPdf";
import { countUnfrozenIssuedInvoices, freezeIssuedInvoiceItems } from "./invoiceQboFreeze";
import { createItem, linkItem, unlinkItem, QboItemError } from "./qboItems";

/** RC2: issued invoices keep the QuickBooks items they first posted to.
 * Real PostgreSQL, mocked QuickBooks transport. */
const actor = randomUUID();
const flowCompany = `rc2-flow-${randomUUID()}`, guardCompany = `rc2-guard-${randomUUID()}`;
const customerOf = new Map<string, string>();
const remote = new Map<string, any>();
const objects = new Map<string, Buffer>();
let seq = 7000;

async function setupCompany(companyId: string) {
  await db.insert(companies).values({ id: companyId, name: "RC2 disposable", slug: companyId });
  const [customer] = await db.insert(customers).values({ companyId, name: "RC2 property", street: "1 Test", city: "Test", state: "CO",
    zip: "00000", qboCustomerId: "customer", qboSyncState: "in_sync" }).returning();
  customerOf.set(companyId, customer.id);
  await db.insert(settings).values({ companyId, companyName: "RC2", featureFlags: '{"invoiceCenter":true,"qbo_write":true}' });
  await db.insert(qboConnections).values({ companyId, realmId: "rc2-realm", environment: "sandbox", status: "connected",
    customerBaselineAt: new Date(), accessTokenEnc: "not-a-token", refreshTokenEnc: "not-a-token", tokenExpiresAt: new Date() });
  await db.insert(qboCustomerCache).values({ companyId, qboId: "customer", displayName: "RC2", active: true,
    email: "rc2@example.invalid", syncedAt: new Date() });
}
async function cacheItem(companyId: string, qboId: string) {
  await db.insert(qboItemCache).values({ companyId, qboId, name: qboId, type: "Service", active: true, fetchedAt: new Date() })
    .onConflictDoNothing();
}
/** Direct binding write, as RC1's link would leave it (the guard has its own tests). */
async function bindDirect(companyId: string, key: typeof qboUmbrellaItems.$inferInsert.key, qboId: string | null) {
  if (qboId) await cacheItem(companyId, qboId);
  await db.insert(qboUmbrellaItems).values({ companyId, key, label: key, qboItemId: qboId, qboItemType: qboId ? "Service" : null,
    qboItemName: qboId, qboSyncedAt: qboId ? new Date() : null })
    .onConflictDoUpdate({ target: [qboUmbrellaItems.companyId, qboUmbrellaItems.key],
      set: { qboItemId: qboId, qboItemName: qboId, qboItemType: qboId ? "Service" : null, qboSyncedAt: qboId ? new Date() : null } });
}
const posts = () => fx.request.mock.calls.filter(c => c[1] === "POST").map(c => c[3]);
const itemsByDescription = (body: any) => Object.fromEntries(body.Line.filter((l: any) => l.DetailType === "SalesItemLineDetail")
  .map((l: any) => [l.Description, l.SalesItemLineDetail.ItemRef.value]));

beforeAll(async () => {
  await db.insert(users).values({ id: actor, name: "RC2 actor", passwordHash: "not-a-login" });
  await setupCompany(flowCompany);
  await setupCompany(guardCompany);
  vi.spyOn(issuedInvoicePdfs, "read").mockImplementation(async key => objects.get(key) ?? null);
  vi.spyOn(issuedInvoicePdfs, "save").mockImplementation(async (key, bytes) => { objects.set(key, bytes); });
});
afterAll(async () => {
  for (const id of [flowCompany, guardCompany]) {
    await db.delete(invoices).where(eq(invoices.companyId, id));
    await db.delete(companies).where(eq(companies.id, id));
  }
  await db.delete(users).where(eq(users.id, actor));
  vi.restoreAllMocks();
  await Promise.all([pool.end(), schemaPool.end()]);
});
beforeEach(() => {
  fx.render.mockReset().mockResolvedValue(Buffer.from("%PDF-rc2"));
  fx.request.mockReset().mockImplementation(async (_company: string, method: string, path: string, body: any) => {
    const url = new URL(`https://fixture.invalid${path}`);
    const respond = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method === "GET" && url.pathname === "/query") {
      const number = /DocNumber = '([^']+)'/.exec(url.searchParams.get("query")!)![1];
      return respond({ QueryResponse: { Invoice: [...remote.values()].filter(r => r.DocNumber === number) } });
    }
    if (method === "GET" && url.pathname.startsWith("/invoice/")) return respond({ Invoice: remote.get(decodeURIComponent(url.pathname.slice(9))) });
    if (method !== "POST" || url.pathname !== "/invoice") throw new Error(`Unexpected QuickBooks call ${method} ${path}`);
    const sales = body.Line.filter((l: any) => l.DetailType === "SalesItemLineDetail").reduce((n: number, l: any) => n + Math.round(l.Amount * 100), 0);
    const discount = body.Line.filter((l: any) => l.DetailType === "DiscountLineDetail").reduce((n: number, l: any) => n + Math.round(l.Amount * 100), 0);
    const total = (sales - discount) / 100;
    if (body.sparse) {
      const updated = { ...remote.get(body.Id), ...body, TotalAmt: total, Balance: total, SyncToken: String(Number(remote.get(body.Id).SyncToken) + 1) };
      remote.set(body.Id, updated);
      return respond({ Invoice: updated });
    }
    const created = { ...body, Id: `remote-${randomUUID()}`, SyncToken: "0", TotalAmt: total, Balance: total, TxnTaxDetail: { TotalTax: 0 } };
    remote.set(created.Id, created);
    return respond({ Invoice: created });
  });
});

async function issueLandscape(companyId: string) {
  const draft = await createDraftInvoice(companyId, null, { customerId: customerOf.get(companyId)!, prefix: "PR", kind: "standalone",
    title: "RC2 proof", txnDate: "2026-12-15" });
  await createInvoiceLine(companyId, null, draft.id, { category: "landscape_labor", description: "Landscape 2026", unit: "hour", quantity: "1", rateCents: 10000 });
  await createInvoiceLine(companyId, null, draft.id, { category: "plants", description: "Plants 2026", unit: "ea", quantity: "1", rateCents: 5000 });
  return pushInvoice(companyId, null, draft.id, { acknowledgeWarnings: true });
}

describe("RC2 frozen QuickBooks item maps", { timeout: 120000 }, () => {
  beforeAll(async () => {
    await bindDirect(flowCompany, "landscape_labor", "labor-2026");
    // plants has no binding of its own: it follows landscape_materials (RC1 fallback).
    await bindDirect(flowCompany, "landscape_materials", "materials-2026");
  });

  it("records the items a create used in its claim and on the issued invoice", async () => {
    const issued = await issueLandscape(flowCompany);
    expect(issued.status).toBe("issued");
    const expected = { landscape_labor: "labor-2026", plants: "materials-2026" };
    const [row] = await db.select().from(invoices).where(eq(invoices.id, issued.id));
    expect(row.qboItemMap).toEqual(expected);
    const [claim] = await db.select().from(invoiceQboPushes).where(eq(invoiceQboPushes.invoiceId, issued.id));
    expect((claim.requestSnapshot as any).itemMap).toEqual(expected);
    expect(itemsByDescription(posts()[0])).toEqual({ "Landscape 2026": "labor-2026", "Plants 2026": "materials-2026" });
  });

  it("copies the map onto a recovered create claimed before its outcome was known", async () => {
    const draft = await createDraftInvoice(flowCompany, null, { customerId: customerOf.get(flowCompany)!, prefix: "PR", kind: "standalone",
      title: "RC2 recovery", txnDate: "2026-12-15" });
    await createInvoiceLine(flowCompany, null, draft.id, { category: "landscape_labor", description: "Recovered", unit: "hour", quantity: "1", rateCents: 100 });
    const original = fx.request.getMockImplementation()!;
    fx.request.mockImplementationOnce(original).mockImplementationOnce(async (...args: any[]) => {
      await original(...args); throw new Error("Synthetic lost response");
    });
    await expect(pushInvoice(flowCompany, null, draft.id, { acknowledgeWarnings: true })).rejects.toMatchObject({ error: "QBO_OUTCOME_UNKNOWN" });
    // A rebind between claim and recovery must not change what the invoice records.
    await bindDirect(flowCompany, "landscape_labor", "labor-other");
    try {
      const issued = await pushInvoice(flowCompany, null, draft.id, { acknowledgeWarnings: true });
      expect(issued.status).toBe("issued");
      expect((await db.select().from(invoices).where(eq(invoices.id, draft.id)))[0].qboItemMap).toEqual({ landscape_labor: "labor-2026" });
      expect(posts()).toHaveLength(1);
    } finally { await bindDirect(flowCompany, "landscape_labor", "labor-2026"); }
  });

  it("posts a revision's existing keys to the frozen items and a new key to its current item, then stores the merged map", async () => {
    const issued = await issueLandscape(flowCompany);
    const draft = await reviseInvoice(flowCompany, actor, issued.id);
    expect((await db.select().from(invoices).where(eq(invoices.id, draft.id)))[0].qboItemMap)
      .toEqual({ landscape_labor: "labor-2026", plants: "materials-2026" });
    // Dec 31 cutover: every bound key moves to a 2027 item; irrigation is bound for the first time.
    await bindDirect(flowCompany, "landscape_labor", "labor-2027");
    await bindDirect(flowCompany, "landscape_materials", "materials-2027");
    await bindDirect(flowCompany, "irrigation_labor", "irrigation-2027");
    try {
      await createInvoiceLine(flowCompany, null, draft.id, { category: "irrigation_labor", description: "Irrigation added", unit: "hour", quantity: "1", rateCents: 2000 });
      fx.request.mockClear();
      const result = await pushInvoice(flowCompany, actor, draft.id, { acknowledgeWarnings: true });
      expect(result.status).toBe("issued");
      const [body] = posts();
      expect(body.sparse).toBe(true);
      expect(itemsByDescription(body)).toEqual({ "Landscape 2026": "labor-2026", "Plants 2026": "materials-2026", "Irrigation added": "irrigation-2027" });
      expect((await db.select().from(invoices).where(eq(invoices.id, draft.id)))[0].qboItemMap)
        .toEqual({ landscape_labor: "labor-2026", plants: "materials-2026", irrigation_labor: "irrigation-2027" });
    } finally {
      await bindDirect(flowCompany, "landscape_labor", "labor-2026");
      await bindDirect(flowCompany, "landscape_materials", "materials-2026");
    }
  });

  it("does not require a current link for frozen keys on a revision", async () => {
    const issued = await issueLandscape(flowCompany);
    const draft = await reviseInvoice(flowCompany, actor, issued.id);
    await bindDirect(flowCompany, "landscape_labor", null);
    try {
      const detail = await readInvoice(flowCompany, draft.id);
      expect(detail.pushReadiness.problems.find(p => p.code === "CATEGORY_NOT_LINKED")).toBeUndefined();
      await createInvoiceLine(flowCompany, null, draft.id, { category: "irrigation_materials", description: "Unlinked new key", unit: "ea", quantity: "1", rateCents: 100 });
      const blocked = await readInvoice(flowCompany, draft.id);
      expect(blocked.pushReadiness.problems).toContainEqual({ code: "CATEGORY_NOT_LINKED", categories: ["irrigation_materials"] });
      await expect(pushInvoice(flowCompany, actor, draft.id, { acknowledgeWarnings: true })).rejects.toMatchObject({ error: "CATEGORY_NOT_LINKED" });
    } finally { await bindDirect(flowCompany, "landscape_labor", "labor-2026"); }
  });

  it("drift repair keeps frozen items and uses current bindings only for keys missing from the map", async () => {
    const issued = await issueLandscape(flowCompany);
    // Simulate a map that lacks plants: plants must use its current binding, landscape its frozen item.
    await db.update(invoices).set({ qboState: "drift", qboItemMap: { landscape_labor: "labor-2026" } }).where(eq(invoices.id, issued.id));
    await bindDirect(flowCompany, "landscape_labor", "labor-2027");
    await bindDirect(flowCompany, "plants", "plants-2027");
    try {
      fx.request.mockClear();
      const repaired = await updateQboInvoice(flowCompany, actor, issued.id);
      expect(repaired.qboState).toBe("reconciled");
      expect(itemsByDescription(posts()[0])).toEqual({ "Landscape 2026": "labor-2026", "Plants 2026": "plants-2027" });
      expect((await db.select().from(invoices).where(eq(invoices.id, issued.id)))[0].qboItemMap)
        .toEqual({ landscape_labor: "labor-2026", plants: "plants-2027" });
    } finally {
      await bindDirect(flowCompany, "landscape_labor", "labor-2026");
      await bindDirect(flowCompany, "plants", null);
    }
  });
});

/** Legacy issued invoice, as written before RC2 (no map). */
async function legacyIssued(companyId: string, lines: Array<typeof invoiceLines.$inferInsert.category>, fuelSurchargeCents = 0) {
  const n = ++seq;
  const [row] = await db.insert(invoices).values({ companyId, customerId: customerOf.get(companyId)!, invoicePrefix: "PR", invoiceSeq: n,
    kind: "standalone", title: "Legacy", status: "issued", qboState: "reconciled", qboInvoiceId: `legacy-${n}`, qboSyncToken: "0",
    qboDocNumber: `PR-${n}`, txnDate: "2026-06-01", issuedAt: new Date(), fuelSurchargeCents }).returning();
  for (const category of lines) await db.insert(invoiceLines).values({ companyId, invoiceId: row.id, category, description: category,
    quantity: "1.00", unit: "ea", rateCents: 100, amountCents: 100 });
  return row;
}
const mapOf = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0].qboItemMap;

describe("RC2 freeze action and rebind guard", { timeout: 120000 }, () => {
  it("blocks changing a bound key until every issued invoice is frozen; first-time binding is always allowed", async () => {
    await bindDirect(guardCompany, "landscape_labor", "labor-2026");
    await bindDirect(guardCompany, "landscape_materials", "materials-2026");
    await cacheItem(guardCompany, "labor-2027");
    await cacheItem(guardCompany, "irrigation-2026");
    const legacy = await legacyIssued(guardCompany, ["landscape_labor", "plants"]);
    const missing = await legacyIssued(guardCompany, ["irrigation_labor"], 500);
    // Non-issued rows never block the guard.
    await db.insert(invoices).values({ companyId: guardCompany, customerId: customerOf.get(guardCompany)!, invoicePrefix: "PR",
      invoiceSeq: ++seq, kind: "standalone", title: "Void legacy", status: "void", qboInvoiceId: "legacy-void" });
    expect(await countUnfrozenIssuedInvoices(guardCompany)).toBe(2);

    const refused = { status: 409, details: { error: "FREEZE_REQUIRED", unfrozen: 2 } };
    await expect(linkItem(guardCompany, "landscape_labor", "labor-2027")).rejects.toMatchObject(refused);
    await expect(unlinkItem(guardCompany, "landscape_labor")).rejects.toMatchObject(refused);
    // plants follows landscape_materials, so giving it a different item is a change.
    await expect(linkItem(guardCompany, "plants", "labor-2027")).rejects.toMatchObject(refused);
    fx.request.mockClear();
    await expect(createItem(guardCompany, { key: "landscape_labor", name: "Labor 2027", incomeAccountId: "income" })).rejects.toMatchObject(refused);
    expect(fx.request).not.toHaveBeenCalled();
    const error = await linkItem(guardCompany, "landscape_labor", "labor-2027").catch(e => e);
    expect(error).toBeInstanceOf(QboItemError);
    expect(error.message).toContain("Freeze issued invoices");
    const [unchanged] = await db.select().from(qboUmbrellaItems).where(and(eq(qboUmbrellaItems.companyId, guardCompany), eq(qboUmbrellaItems.key, "landscape_labor")));
    expect(unchanged.qboItemId).toBe("labor-2026");

    // First-time binding and same-item links stay allowed.
    await linkItem(guardCompany, "irrigation_labor", "irrigation-2026");
    await linkItem(guardCompany, "landscape_labor", "labor-2026");
    await linkItem(guardCompany, "plants", "materials-2026");
    await unlinkItem(guardCompany, "plants");

    // Freeze: the irrigation invoice also needs fees_surcharges, which is unbound, so it stays unfrozen and reported.
    const first = await freezeIssuedInvoiceItems(guardCompany, 1);
    expect(first).toEqual({ frozen: 1, alreadyFrozen: 0, missingBinding: [`PR-${missing.invoiceSeq}`], remaining: 1 });
    expect(await mapOf(legacy.id)).toEqual({ landscape_labor: "labor-2026", plants: "materials-2026" });
    expect(await mapOf(missing.id)).toBeNull();
    await expect(linkItem(guardCompany, "landscape_labor", "labor-2027")).rejects.toMatchObject({ details: { error: "FREEZE_REQUIRED", unfrozen: 1 } });

    // Binding the missing key for the first time is allowed; a second run completes and is idempotent.
    await bindDirect(guardCompany, "fees_surcharges", "fees-2026");
    expect(await freezeIssuedInvoiceItems(guardCompany)).toEqual({ frozen: 1, alreadyFrozen: 1, missingBinding: [], remaining: 0 });
    expect(await mapOf(missing.id)).toEqual({ irrigation_labor: "irrigation-2026", fees_surcharges: "fees-2026" });
    expect(await freezeIssuedInvoiceItems(guardCompany)).toEqual({ frozen: 0, alreadyFrozen: 2, missingBinding: [], remaining: 0 });
    expect(await mapOf(legacy.id)).toEqual({ landscape_labor: "labor-2026", plants: "materials-2026" });

    // Rebinding is now allowed and never touches frozen maps.
    await linkItem(guardCompany, "landscape_labor", "labor-2027");
    await unlinkItem(guardCompany, "landscape_materials");
    expect(await mapOf(legacy.id)).toEqual({ landscape_labor: "labor-2026", plants: "materials-2026" });
  });
});
