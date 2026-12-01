import { describe, expect, it } from "vitest";
import type { InvoiceDetailDto } from "@workspace/db/invoice-contracts";
import { invoiceGoodsTotalCents, patchInvoiceSchema } from "@workspace/db/invoice-contracts";
import { computeInvoiceTotals } from "./invoiceMath";
import { buildInvoiceQboBody, dollarsCents } from "./invoiceQboBody";
import { invoiceQboMirrors } from "./invoiceQbo";
import { extendInvoiceReadiness } from "./invoiceReadiness";
import { changeOrderDifference } from "./invoiceChangeOrderMath";
import { buildInvoiceDocumentModel } from "./invoicePdf";
import { invoiceDocumentHtml } from "./documents/invoice";
import { buildInvoiceEmail } from "./outgoingEmail/invoiceEmail";
import { DEFAULT_WORDING } from "./outgoingEmail/wording";

const line = { id: "l", displayOrder: 0, category: "grounds_contract" as const, description: "Grounds",
  quantity: "1", unit: "month", rateCents: 200000, amountCents: 200000 };
const fuel = { kind: "percent" as const, value: 299 };
const total = { total: { kind: "percent" as const, value: 1000 } };
const invoice = {
  id: "i", companyId: "c", number: "MA-1001", invoicePrefix: "MA", status: "draft", revision: 0,
  kind: "standalone", periodMonth: null, title: "Grounds", txnDate: "2026-12-01", poNumber: null,
  dueDate: "2026-12-31", taxCents: 0, balanceCents: 185382, customerName: "Fixture",
  totalDiscountKind: "percent", totalDiscountValue: 1000, totalDiscountLabel: null,
  fuelSurchargeKind: "percent", fuelSurchargeValue: 299, fuelSurchargeLabel: "Fuel <fee>",
  lines: [line], ...computeInvoiceTotals([line], total, fuel),
} as unknown as InvoiceDetailDto;
describe("IC15 invoice-owned fuel surcharge", () => {
  it("adds 2.99% after discounts, and removal restores exactly the original total", () => {
    expect(computeInvoiceTotals([line], {}, fuel)).toMatchObject({ fuelSurchargeCents: 5980, preTaxTotalCents: 205980 });
    expect(computeInvoiceTotals([line], total, fuel)).toMatchObject({ fuelSurchargeCents: 5382, preTaxTotalCents: 185382 });
    expect(computeInvoiceTotals([line], total, null)).toMatchObject({ fuelSurchargeCents: 0, preTaxTotalCents: 180000 });
    const both = computeInvoiceTotals([{ ...line, category: "landscape_labor" }], { labor: total.total, ...total }, fuel);
    expect(both).toMatchObject({ laborDiscountCents: 20000, totalDiscountCents: 18000, fuelSurchargeCents: 4844, preTaxTotalCents: 166844 });
  });
  it("rounds half up with BigInt; flat surcharge has no discount cap", () => {
    expect(computeInvoiceTotals([{ ...line, amountCents: 50 }], {}, { kind: "percent", value: 100 }).fuelSurchargeCents).toBe(1);
    expect(computeInvoiceTotals([{ ...line, amountCents: 49 }], {}, { kind: "percent", value: 100 }).fuelSurchargeCents).toBe(0);
    expect(computeInvoiceTotals([{ ...line, amountCents: 1 }], {}, { kind: "amount", value: 50000 }).preTaxTotalCents).toBe(50001);
    expect(() => computeInvoiceTotals([line], {}, { kind: "amount", value: 2147483647 })).toThrow(RangeError);
    expect(() => computeInvoiceTotals([line], {}, { kind: "percent", value: 10001 })).toThrow(RangeError);
  });
  it("converts the nullable optional PATCH using the existing exact decimal contract", () => {
    expect(patchInvoiceSchema.parse({ fuelSurcharge: { kind: "percent", value: "2.99", label: "Fuel" } }).fuelSurcharge?.value).toBe("2.99");
    expect(patchInvoiceSchema.parse({ fuelSurcharge: null }).fuelSurcharge).toBeNull();
    expect(patchInvoiceSchema.parse({ title: "Only title" }).fuelSurcharge).toBeUndefined();
  });
  it("keeps goods/comparison totals separate from payable totals, including supplemental cohorts", () => {
    expect(invoiceGoodsTotalCents(invoice)).toBe(180000);
    expect(changeOrderDifference(180000, [invoice])).toBe(0);
    expect(changeOrderDifference(200000, [invoice])).toBe(20000);
  });
  it("appends one Fees & Surcharges line after the fixed-value percent discount and reconciles excluding tax", () => {
    const body = buildInvoiceQboBody(invoice, "customer", { grounds_contract: "grounds", fees_surcharges: "fees" }, "2026-12-01");
    expect(body.Line).toHaveLength(3);
    expect(body.Line[1]).toMatchObject({ DetailType: "DiscountLineDetail", Amount: 200, DiscountLineDetail: { PercentBased: false } });
    expect(body.Line[2]).toEqual({ DetailType: "SalesItemLineDetail", Description: "Fuel <fee> (2.99%)", Amount: 53.82,
      SalesItemLineDetail: { ItemRef: { value: "fees" }, Qty: 1, UnitPrice: 53.82 } });
    const net = body.Line.reduce<number>((sum, row) => {
      const l = row as { DetailType: string; Amount: number };
      return sum + (l.DetailType === "DiscountLineDetail" ? -1 : 1) * dollarsCents(l.Amount);
    }, 0);
    expect(net).toBe(invoice.preTaxTotalCents);
    const mirrors = invoiceQboMirrors({ Id: "remote", SyncToken: "0", DocNumber: invoice.number, TotalAmt: 1953.82,
      Balance: 1953.82, TxnTaxDetail: { TotalTax: 100 } }, invoice.number);
    expect(mirrors.totalCents - mirrors.taxCents).toBe(invoice.preTaxTotalCents);
    const context = { items: { grounds_contract: "grounds" }, connection: { status: "connected" }, writeEnabled: true,
      customer: { qboCustomerId: "customer" }, customerClean: true, hasBillingEmail: true } as never;
    const base = { ready: true, problems: [], warnings: [] };
    expect(extendInvoiceReadiness(base, ["grounds_contract"], context, 5382).problems)
      .toContainEqual({ code: "CATEGORY_NOT_LINKED", categories: ["fees_surcharges"] });
    expect(extendInvoiceReadiness(base, ["grounds_contract"], context, 0).ready).toBe(true);
    expect(() => buildInvoiceQboBody(invoice, "c", { grounds_contract: "grounds" }, "2026-12-01")).toThrow("CATEGORY_NOT_LINKED");
  });
  it("renders an escaped positive PDF and email row after discounts; zero and absent stay identical", async () => {
    const display = { companyName: "High Plains", customerName: "Fixture", customerAddress: "Test address" };
    const html = invoiceDocumentHtml(buildInvoiceDocumentModel(invoice, display, "2026-12-01"));
    expect(html).toContain("Fuel &lt;fee&gt; (2.99%)");
    expect(html).toContain("+$53.82");
    expect(html.indexOf('data-discount="total"')).toBeLessThan(html.indexOf('data-surcharge="fuel"'));
    const company = { name: "High Plains", addressLine: "Test", phone: "", email: "", website: "", paymentInstructions: "" };
    const build = (i: InvoiceDetailDto) => buildInvoiceEmail({ invoice: i, company, attachment: { filename: "invoice.pdf" }, wording: DEFAULT_WORDING.invoice_contract });
    const email = await build(invoice);
    expect(email.html).toContain("Fuel &lt;fee&gt; (2.99%)"); expect(email.text).toContain("+$53.82");
    expect(email.text.indexOf("Discount")).toBeLessThan(email.text.indexOf("Fuel"));
    const zero = { ...invoice, fuelSurchargeKind: null, fuelSurchargeValue: null, fuelSurchargeLabel: null, fuelSurchargeCents: 0 };
    const absent = { ...zero }; delete (absent as Partial<InvoiceDetailDto>).fuelSurchargeCents;
    expect(await build(zero)).toEqual(await build(absent));
    expect(invoiceDocumentHtml(buildInvoiceDocumentModel(zero, display, "2026-12-01")))
      .toBe(invoiceDocumentHtml(buildInvoiceDocumentModel(absent, display, "2026-12-01")));
  });
});
