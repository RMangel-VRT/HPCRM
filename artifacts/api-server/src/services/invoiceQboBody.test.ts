import { describe, expect, it } from "vitest";
import type { InvoiceDetailDto } from "@workspace/db/invoice-contracts";
import { POSTING_KEYS } from "@workspace/db/revenue-grid";
import { buildInvoiceQboBody, centsDollars, dollarsCents, qboOwnerTag, qboPrivateNote } from "./invoiceQboBody";
import { invoiceQboMirrors, qboRequestId } from "./invoiceQbo";
import { categoryLabel } from "./documents/categories";

describe("QuickBooks encoded request IDs", () => {
  it("uses the first 40 lowercase SHA-256 hex characters even for short keys", () => {
    expect(qboRequestId("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a3");
    expect(qboRequestId("abc", 0)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a3-0");
    expect(qboRequestId("abc", 1)).not.toBe(qboRequestId("abc", 0));
    expect(qboRequestId("different")).not.toBe(qboRequestId("abc"));
  });
  it.each(["create", "void", "update"])("keeps %s IDs stable and URL-safe for retries 0–999", operation => {
    const key = `inv:12345678-1234-1234-1234-123456789abc:r999:${operation}`;
    const base = qboRequestId(key);
    expect(base).toMatch(/^[a-f0-9]{40}$/);
    expect(base).toBe(qboRequestId(key));
    expect(encodeURIComponent(base)).toBe(base);
    for (let retry = 0; retry <= 999; retry++) {
      const id = qboRequestId(key, retry);
      expect(id).toBe(`${base}-${retry}`);
      expect(id).toBe(qboRequestId(key, retry));
      expect(id).toMatch(/^[A-Za-z0-9-]+$/);
      expect(encodeURIComponent(id)).toBe(id);
      expect(encodeURIComponent(id).length).toBeLessThanOrEqual(50);
    }
  });
});
const detail = (over: object = {}) => ({
  id: "invoice-proof", revision: 2, number: "PR-1001", title: "Property work", memo: "Use west gate", poNumber: "TEST-1", txnDate: null,
  laborDiscountCents: 1, laborDiscountKind: "percent", laborDiscountValue: 1000, laborDiscountLabel: "Winter labor discount",
  totalDiscountCents: 500, totalDiscountKind: "amount", totalDiscountValue: 500, totalDiscountLabel: null,
  lines: [
    { id: "z", displayOrder: 1, category: "irrigation_labor", description: "Irrigation work", quantity: "1.00", rateCents: 10000, amountCents: 10000 },
    { id: "a", displayOrder: 0, category: "landscape_labor", description: "Landscape work", quantity: "1.25", rateCents: 8000, amountCents: 10000 },
    { id: "p", displayOrder: 2, category: "plants", description: "Plants", quantity: "2", rateCents: 1251, amountCents: 2502 },
  ], ...over,
} as InvoiceDetailDto);
const items = { landscape_labor: "labor-item", irrigation_labor: "irrigation-item", plants: "plants-item" };
describe("exact shared invoice QuickBooks body", () => {
  it("sends ordered sales lines, deterministic labor remainder, amount total discount, memo and safe email settings", () => {
    const body = buildInvoiceQboBody(detail(), "customer-proof", items, "2026-11-25");
    expect(body).toEqual({
      CustomerRef: { value: "customer-proof" }, DocNumber: "PR-1001", TxnDate: "2026-11-25", ApplyTaxAfterDiscount: true,
      CustomerMemo: { value: "Property work\nUse west gate\nPO TEST-1" }, PrivateNote: "Property work · PO TEST-1 · Rev 2 · CRM invoice-", EmailStatus: "NotSet",
      Line: [
        { DetailType: "SalesItemLineDetail", Description: "Landscape work", Amount: 100, SalesItemLineDetail: { ItemRef: { value: "labor-item" }, Qty: 1.25, UnitPrice: 80 } },
        { DetailType: "SalesItemLineDetail", Description: "Irrigation work", Amount: 100, SalesItemLineDetail: { ItemRef: { value: "irrigation-item" }, Qty: 1, UnitPrice: 100 } },
        { DetailType: "SalesItemLineDetail", Description: "Plants", Amount: 25.02, SalesItemLineDetail: { ItemRef: { value: "plants-item" }, Qty: 2, UnitPrice: 12.51 } },
        { DetailType: "SalesItemLineDetail", Description: "Winter labor discount (10%)", Amount: -0.01, SalesItemLineDetail: { ItemRef: { value: "labor-item" }, Qty: 1, UnitPrice: -0.01 } },
        { DetailType: "DiscountLineDetail", Description: "Discount", Amount: 5, DiscountLineDetail: { PercentBased: false } },
      ],
    });
    expect(body).not.toHaveProperty("BillEmail"); expect(body).not.toHaveProperty("TxnTaxDetail");
  });
  it("uses category gross weights and a stable first-position tie break, never revision in DocNumber", () => {
    const d = detail({ laborDiscountCents: 1501, txnDate: "2026-10-31" });
    const body = buildInvoiceQboBody(d, "c", items, "2026-11-25");
    expect(body.DocNumber).toBe("PR-1001"); expect(body.TxnDate).toBe("2026-10-31");
    const discount = body.Line.filter((l: any) => l.Amount < 0);
    expect(discount).toMatchObject([{ Amount: -7.51 }, { Amount: -7.5 }]);
    expect(discount.reduce((sum: number, l: any) => sum + Math.round(l.Amount * 100), 0)).toBe(-1501);
  });
  it("omits all zero-discount rows and joins only non-empty memo parts", () => {
    const body = buildInvoiceQboBody(detail({ laborDiscountCents: 0, totalDiscountCents: 0, memo: "  ", poNumber: null }), "c", items, "2026-11-25");
    expect(body.Line).toHaveLength(3); expect(body.CustomerMemo.value).toBe("Property work");
  });
  it("caps CustomerMemo at 1,000 characters with a trailing ellipsis", () => {
    const longMemo = "A".repeat(1200);
    const body = buildInvoiceQboBody(detail({ memo: longMemo }), "c", items, "2026-11-25");
    expect(body.CustomerMemo.value.length).toBe(1000);
    expect(body.CustomerMemo.value.endsWith("…")).toBe(true);
  });
  it("round-trips exact cents at the JSON boundary and rejects unsupported remote values", () => {
    for (const cents of [0, 1, 29, 10001, 2147483647]) expect(dollarsCents(centsDollars(cents))).toBe(cents);
    for (const invalid of [undefined, null, "1.005", "-0.01", "NaN", Infinity, "1e4"]) expect(() => dollarsCents(invalid)).toThrow();
  });
  it("validates the read-back identity and only projects designated mirrors", () => {
    expect(invoiceQboMirrors({ Id: "42", SyncToken: "0", DocNumber: "PR-1001", TotalAmt: 112.51, Balance: 112.51,
      TxnTaxDetail: { TotalTax: 12.5 }, DueDate: "2026-12-25", SalesTermRef: { name: "Net 30" }, CustomerMemo: "do not copy" }, "PR-1001"))
      .toEqual({ qboInvoiceId: "42", qboSyncToken: "0", qboDocNumber: "PR-1001", totalCents: 11251, balanceCents: 11251,
        taxCents: 1250, dueDate: "2026-12-25", termsLabel: "Net 30" });
    expect(() => invoiceQboMirrors({ Id: "42", SyncToken: "0", DocNumber: "foreign" }, "PR-1001")).toThrow();
  });
  it("splits labor discount across maintenance_labor and landscape_labor on one invoice using LABOR_POSTING_KEYS", () => {
    const d = detail({
      laborDiscountCents: 1501,
      totalDiscountCents: 0,
      lines: [
        { id: "m1", displayOrder: 0, category: "maintenance_labor", description: "Maintenance crew", quantity: "2.00", rateCents: 5000, amountCents: 10000 },
        { id: "l1", displayOrder: 1, category: "landscape_labor", description: "Landscape crew", quantity: "1.00", rateCents: 10000, amountCents: 10000 },
        { id: "p1", displayOrder: 2, category: "plants", description: "Shrubs", quantity: "1", rateCents: 5000, amountCents: 5000 },
      ],
    });
    const body = buildInvoiceQboBody(d, "customer-proof", {
      ...items,
      maintenance_labor: "maint-labor-item",
    }, "2026-11-25");
    const discountLines = body.Line.filter((l: any) => l.Amount < 0);
    expect(discountLines).toEqual([
      {
        DetailType: "SalesItemLineDetail",
        Description: "Winter labor discount (10%)",
        Amount: -7.51,
        SalesItemLineDetail: { ItemRef: { value: "maint-labor-item" }, Qty: 1, UnitPrice: -7.51 },
      },
      {
        DetailType: "SalesItemLineDetail",
        Description: "Winter labor discount (10%)",
        Amount: -7.5,
        SalesItemLineDetail: { ItemRef: { value: "labor-item" }, Qty: 1, UnitPrice: -7.5 },
      },
    ]);
  });
  it("provides a customer-facing PDF label for every posting key without throwing", () => {
    for (const key of POSTING_KEYS) {
      expect(categoryLabel(key)).toBeTruthy();
    }
    expect(() => categoryLabel("not_a_real_key")).toThrow("INVALID_DOCUMENT_CATEGORY");
  });
});

describe("branch memo line", () => {
  const items = { landscape_labor: "1", irrigation_labor: "2", plants: "3" };
  const memo = (over: object) => buildInvoiceQboBody(detail({ customerName: "PNC - FB02", ...over }), "c", items, "2026-11-25").CustomerMemo.value;
  it("is added first only when the invoice bills through a parent", () => {
    const billsThrough = { customerId: "p", name: "PNC" };
    expect(memo({ billsThrough })).toBe("Branch: PNC - FB02\nProperty work\nUse west gate\nPO TEST-1");
    expect(memo({ billsThrough: null })).toBe("Property work\nUse west gate\nPO TEST-1");
  });
  it("stays within the memo cap", () => {
    const value = memo({ billsThrough: { customerId: "p", name: "PNC" }, memo: "x".repeat(2000) });
    expect(value).toHaveLength(1000);
    expect(value.startsWith("Branch: PNC - FB02\n")).toBe(true);
  });
});

describe("readable QuickBooks memo", () => {
  const note = (over: object) => qboPrivateNote(detail({ revision: 0, memo: "Internal gate code", billsThrough: null, ...over }));
  const billsThrough = { customerId: "p", name: "PNC" };
  it.each([
    [{ id: "864812dc-0000-4000-8000-000000000000", billsThrough, customerName: "PNC - FB02 - 136th and Colorado",
      title: "Coloradoscape Conversion - Areas D-G (136th & Colorado) – Progress 1", poNumber: "PO2075543" },
    "PNC - FB02 - 136th and Colorado · Coloradoscape Conversion - Areas D-G (136th & Colorado) – Progress 1 · PO2075543 · CRM 864812dc"],
    [{ id: "1a2b3c4d-0000-4000-8000-000000000000", title: "Entrance beds", poNumber: "4471" }, "Entrance beds · PO 4471 · CRM 1a2b3c4d"],
    [{ id: "28267d8e-0000-4000-8000-000000000000", title: "December 2026 contract billing", poNumber: null }, "December 2026 contract billing · CRM 28267d8e"],
    [{ id: "9f8e7d6c-0000-4000-8000-000000000000", revision: 1, title: "Entrance beds", poNumber: "4471" }, "Entrance beds · PO 4471 · Rev 1 · CRM 9f8e7d6c"],
  ])("reads as plain words ending in the tag: %#", (over, expected) => {
    expect(note(over)).toBe(expected);
    expect(buildInvoiceQboBody(detail({ revision: 0, billsThrough: null, ...over }), "c", items, "2026-11-25").PrivateNote).toBe(expected);
  });
  it.each(["PO 4471", "po 4471", "Po4471"])("does not prefix a stored %s twice", po => {
    expect(note({ title: "Beds", poNumber: po })).toBe(`Beds · ${po} · CRM invoice-`);
  });
  it("skips empty parts and collapses line breaks and spaces", () => {
    expect(qboOwnerTag("12345678-rest")).toBe("CRM 12345678");
    expect(note({ title: "  ", poNumber: null })).toBe("CRM invoice-");
    expect(note({ title: "Beds", poNumber: "  " })).toBe("Beds · CRM invoice-");
    expect(note({ title: " Entrance\r\n  beds\n", poNumber: " 44\n71 " })).toBe("Entrance beds · PO 44 71 · CRM invoice-");
  });
  it("omits the customer name unless the invoice bills through a parent", () => {
    expect(note({ customerName: "PNC - FB02", title: "Beds", poNumber: null })).toBe("Beds · CRM invoice-");
  });
  it("cuts only the readable text at 300 characters and keeps Rev N and the tag", () => {
    expect(note({ title: "x".repeat(300), poNumber: null })).toBe(`${"x".repeat(300)} · CRM invoice-`);
    expect(note({ title: "x".repeat(500), revision: 12 })).toBe(`${"x".repeat(299)}… · Rev 12 · CRM invoice-`);
    // An emoji straddling the cut is dropped whole.
    expect(note({ title: `${"x".repeat(298)}😀tail`, poNumber: null })).toBe(`${"x".repeat(298)}… · CRM invoice-`);
  });
});
