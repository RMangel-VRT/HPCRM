import { describe, expect, it } from "vitest";
import { createInvoiceSchema, patchInvoiceSchema, createInvoiceLineSchema, patchInvoiceLineSchema,
  invoiceListQuerySchema, reorderInvoiceLinesSchema, cancelInvoiceSchema, categoryAllowedOnPrefix, formatInvoiceNumber,
  INVOICE_CATEGORIES, INVOICE_PREFIXES } from "@workspace/db/invoice-contracts";
import { invoiceLineAmount, computeInvoiceSubtotal, computeInvoiceTotals, pushReadiness } from "./invoiceMath";
import { normalizeQuantity } from "./estimateMath";
import { computeVersionTotals, discountColumns, type VersionDiscounts } from "@workspace/db/estimate-math";

describe("driver-free invoice contracts and exact math", () => {
  it("formats growing numbers with independent category prefixes", () => {
    expect([1001, 1002, 1003].map(n => formatInvoiceNumber("MA", n))).toEqual(["MA-1001", "MA-1002", "MA-1003"]);
    expect([1001, 1002, 1003].map(n => formatInvoiceNumber("SN", n))).toEqual(["SN-1001", "SN-1002", "SN-1003"]);
    expect(formatInvoiceNumber("MA", 10000)).toBe("MA-10000");
    expect(formatInvoiceNumber("PR", 1001)).toBe("PR-1001");
  });
  it.each(INVOICE_PREFIXES.flatMap(prefix => INVOICE_CATEGORIES.map(category => [prefix, category] as const)))("checks %s/%s eligibility", (prefix, category) => {
    const allowed = category === "fees_surcharges" || (prefix === "SN" ? category.startsWith("snow_")
      : prefix === "MA" ? ["grounds_contract", "chemical_contract"].includes(category)
        : !["grounds_contract", "chemical_contract", "snow_contract", "snow_services", "snow_materials", "snow_equipment"].includes(category));
    expect(categoryAllowedOnPrefix(prefix, category)).toBe(allowed);
  });
  it.each(["0", "-1", "1.001", "1e2", " 1", "10000000000", "NaN", ""])("rejects unsupported quantity %s without rounding", quantity => {
    expect(createInvoiceLineSchema.safeParse({ category: "plants", description: "P", unit: "ea", quantity }).success).toBe(false);
  });
  it.each(["0.01", "2.5", "9999999999.99", 1.25])("accepts exact quantity %s", quantity => {
    const line = createInvoiceLineSchema.parse({ category: "plants", description: "P", unit: "ea", quantity });
    expect(normalizeQuantity(line.quantity!)).toMatch(/^\d+\.\d{2}$/);
  });
  it("handles null, zero, half-up and overflow amounts", () => {
    expect(invoiceLineAmount("2.5", 33)).toBe(83);
    expect(invoiceLineAmount(null, 33)).toBeNull();
    expect(invoiceLineAmount("2", null)).toBeNull();
    expect(invoiceLineAmount(null, null)).toBeNull();
    expect(invoiceLineAmount("2", 0)).toBe(0);
    expect(() => invoiceLineAmount("2", 2147483647)).toThrow(RangeError);
    expect(computeInvoiceSubtotal([{ amountCents: null }, { amountCents: 83 }])).toBe(83);
    expect(computeInvoiceSubtotal([{ amountCents: 2147483647 }])).toBe(2147483647);
    expect(() => computeInvoiceSubtotal([{ amountCents: 2147483647 }, { amountCents: 1 }])).toThrow(RangeError);
  });
  it.each([-1, 0.1, 2147483648, "33"])("rejects invalid cents %s", rateCents => {
    expect(createInvoiceLineSchema.safeParse({ category: "plants", description: "P", unit: "ea", rateCents }).success).toBe(false);
  });
  it("rejects unknown or server-written fields and empty PATCHes", () => {
    for (const schema of [patchInvoiceSchema, patchInvoiceLineSchema]) {
      expect(schema.safeParse({}).success).toBe(false);
      for (const field of ["status", "live", "sourceId", "sourceType", "amountCents", "subtotalCents", "invoiceSeq", "qboState", "paymentState"])
        expect(schema.safeParse({ [field]: "x" }).success).toBe(false);
    }
    expect(patchInvoiceSchema.parse({ memo: null })).toEqual({ memo: null });
    expect(patchInvoiceLineSchema.parse({ quantity: null, rateCents: null })).toEqual({ quantity: null, rateCents: null });
    expect(patchInvoiceLineSchema.parse({ description: "New" })).toEqual({ description: "New" });
    expect(patchInvoiceSchema.safeParse({ title: undefined }).success).toBe(false);
    expect(createInvoiceSchema.safeParse({ customerId: "c", title: "T", kind: "monthly" }).success).toBe(false);
    expect(createInvoiceSchema.parse({ customerId: "c", title: "T", kind: "standalone" }).prefix).toBe("PR");
    expect(createInvoiceSchema.safeParse({ customerId: "c", title: "T", kind: "standalone", sourceId: "x" }).success).toBe(false);
    expect(invoiceListQuerySchema.safeParse({ unknown: "x" }).success).toBe(false);
    expect(reorderInvoiceLinesSchema.safeParse({ lineIds: ["a"], displayOrder: 5 }).success).toBe(false);
    expect(cancelInvoiceSchema.safeParse({ reason: " " }).success).toBe(false);
  });
  it.each(["2026-02-29", "2026-04-31", "2026-13-01", "2026-1-01", "2026-01-01T00:00:00Z"])("rejects invalid calendar date %s", txnDate => {
    expect(patchInvoiceSchema.safeParse({ txnDate }).success).toBe(false);
  });
  it("preserves calendar dates as strings", () => {
    expect(patchInvoiceSchema.parse({ txnDate: "2028-02-29" })).toEqual({ txnDate: "2028-02-29" });
  });
  it("provides informational blockers with unpriced line IDs", () => {
    expect(pushReadiness({ lines: [], subtotalCents: 0, qboCustomerId: null })).toEqual({ ready: false,
      problems: [{ code: "NO_LINES" }, { code: "CUSTOMER_NOT_LINKED" }, { code: "ZERO_TOTAL" }], warnings: [] });
    expect(pushReadiness({ lines: [{ id: "q", quantity: null, rateCents: 2 }, { id: "r", quantity: "1", rateCents: null }],
      subtotalCents: 3, qboCustomerId: "qbo" }).problems).toEqual([{ code: "UNPRICED_LINE", lineIds: ["q", "r"] }]);
    expect(pushReadiness({ lines: [{ id: "l", quantity: "1", rateCents: 1 }], subtotalCents: 1, qboCustomerId: "qbo" })).toEqual({ ready: true, problems: [], warnings: [] });
  });
  it("accepts rateKey-only and rejects a simultaneous client price", () => {
    expect(createInvoiceLineSchema.parse({ rateKey: "labor" })).toEqual({ rateKey: "labor" });
    expect(createInvoiceLineSchema.safeParse({ rateKey: "labor", rateCents: null }).success).toBe(false);
    expect(createInvoiceLineSchema.safeParse({ rateKey: "labor", rateCents: 500 }).success).toBe(false);
  });
  it("applies labor first then total, rounding half up and allocating deterministically", () => {
    const lines = [
      { id: "b", category: "landscape_labor" as const, amountCents: 101, displayOrder: 1 },
      { id: "a", category: "irrigation_labor" as const, amountCents: 101, displayOrder: 0 },
      { id: "c", category: "plants" as const, amountCents: 101 },
    ];
    expect(computeInvoiceTotals(lines, { labor: { kind: "percent", value: 5000 }, total: { kind: "percent", value: 5000 } }))
      .toMatchObject({ subtotalCents: 303, laborBaseCents: 202, laborDiscountCents: 101, totalDiscountCents: 101,
        preTaxTotalCents: 101, lineNetCents: [26, 25, 50] });
    expect(computeInvoiceTotals(lines, { labor: { kind: "amount", value: 999 }, total: { kind: "amount", value: 999 } }))
      .toMatchObject({ laborDiscountCents: 202, totalDiscountCents: 101, preTaxTotalCents: 0, laborDiscountCapped: true, totalDiscountCapped: true });
    expect(computeInvoiceTotals([{ category: "plants", amountCents: 10 }], { labor: { kind: "amount", value: 1 } }))
      .toMatchObject({ laborDiscountNoLaborLines: true, laborDiscountCapped: false, preTaxTotalCents: 10 });
    expect(computeInvoiceTotals([{ category: "landscape_labor", amountCents: null }], { labor: { kind: "amount", value: 1 } }))
      .toMatchObject({ laborDiscountNoLaborLines: false, laborDiscountCapped: true, preTaxTotalCents: 0 });
  });
  it("zero-total uses net and warnings never block", () => {
    expect(pushReadiness({ lines: [{ id: "l", quantity: "1", rateCents: 90, resolvedRateCents: 100 }],
      subtotalCents: 90, preTaxTotalCents: 0, qboCustomerId: "q", laborDiscountNoLaborLines: true, totalDiscountCapped: true }))
      .toEqual({ ready: false, problems: [{ code: "ZERO_TOTAL" }], warnings: [
        { code: "RATE_DIFFERS_FROM_CONTRACT", lineIds: ["l"] }, { code: "LABOR_DISCOUNT_NO_LABOR_LINES" }, { code: "DISCOUNT_CAPPED" }] });
  });
  it.each<VersionDiscounts>([
    {}, { labor: { kind: "percent", value: 1 } }, { labor: { kind: "percent", value: 5000 }, total: { kind: "percent", value: 3333 } },
    { labor: { kind: "amount", value: 1 }, total: { kind: "amount", value: 1 } },
    { labor: { kind: "amount", value: 2147483647 }, total: { kind: "amount", value: 2147483647 } },
    { total: { kind: "percent", value: 10000 } }, { labor: { kind: "percent", value: 10000 } },
  ])("matches unchanged estimate rounding, caps and allocation for %j", discounts => {
    const categories = ["landscape_labor", "plants", "irrigation_labor", "fees_surcharges"] as const;
    const amounts = [1, 101, 203, 509];
    const invoice = computeInvoiceTotals(categories.map((category, i) => ({ id: String(i), category, amountCents: amounts[i] })), discounts);
    const estimate = computeVersionTotals(categories.map((umbrellaKey, i) => ({ id: String(i), quantity: "1", unitPriceCents: amounts[i],
      unitCostCents: null, sectionId: String(i), umbrellaKey, lineType: umbrellaKey.endsWith("_labor") ? "labor" : "material" })), discounts);
    expect(invoice).toMatchObject({ subtotalCents: estimate.subtotalCents, laborBaseCents: estimate.laborBaseCents,
      laborDiscountCents: estimate.laborDiscountCents, totalDiscountCents: estimate.totalDiscountCents,
      preTaxTotalCents: estimate.totalCents, laborDiscountCapped: estimate.laborDiscountCapped,
      totalDiscountCapped: estimate.totalDiscountCapped, laborDiscountNoLaborLines: estimate.laborDiscountNoLaborLines,
      lineNetCents: amounts.map((_, i) => estimate.bySectionNet[String(i)]) });
  });
  it("shares exact wire conversion with estimates, preserving omission and clearing null", () => {
    expect(discountColumns(undefined)).toEqual({ kind: undefined, value: undefined, label: undefined });
    expect(discountColumns(null)).toEqual({ kind: null, value: null, label: null });
    expect(discountColumns({ kind: "percent", value: "7.25", label: "  Winter  " })).toEqual({ kind: "percent", value: 725, label: "Winter" });
    expect(discountColumns({ kind: "amount", value: "12.34", label: "  " })).toEqual({ kind: "amount", value: 1234, label: null });
  });
});
