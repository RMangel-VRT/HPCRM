import { describe, expect, it } from "vitest";
import type { InvoiceDetailDto } from "@workspace/db/invoice-contracts";
import { buildInvoiceDocumentModel } from "../invoicePdf";
import { invoiceDocumentHtml } from "./invoice";
import { createHash } from "node:crypto";
import { invoiceFixture } from "./fixtures";
import { qboLineDescription, QBO_DESCRIPTION_MAX } from "../invoiceQboBody";
const detail = {
  id: "secret-id", companyId: "secret-company", customerId: "secret-customer", number: "MA-1001", revision: 1, status: "draft",
  title: "<script>title</script>", memo: "<script>memo</script>", txnDate: null, dueDate: "2026-12-01", termsLabel: "Net 30",
  poNumber: "PO <script>", subtotalCents: 83, taxCents: 999, totalCents: 9999, balanceCents: 9999,
  qboInvoiceId: "secret-qbo", sourceSummary: "secret-source", billToSnapshot: { name: "Frozen Bill", address: "Frozen billing", privateId: "secret" },
  workLocationSnapshot: { name: "Frozen Work", address: "Frozen address", private: "secret" },
  lines: [{ id: "secret-line", category: "plants", description: "<script>line</script>", quantity: "2.50", unit: "5-GAL", rateCents: 33, amountCents: 83,
    sourceId: "secret-source", sourceType: "ticket", sourceLabel: "secret-label", live: true, addedById: "secret-actor" }],
} as unknown as InvoiceDetailDto;
const display = { companyName: "Company $& <script>", customerName: "Live name", customerAddress: "Live address" };
describe("allowlisted read-only invoice model", () => {
  it("matches the discounted invoice deterministic rendering golden", () => {
    const model = { ...invoiceFixture(13), preTaxTotalCents: 285000, discounts: [
      { kind: "labor" as const, label: "Winter labor", displayValue: "10%", cents: 10000 },
      { kind: "total" as const, label: "Courtesy", displayValue: null, cents: 5000 },
    ] };
    expect(createHash("sha256").update(invoiceDocumentHtml(model)).digest("hex"))
      .toBe("1b8bbaaa6505fe945aa1c608587695972179a320427caa896bef547ad92edbab");
  });
  it.each([
    [false, "0b6c731051efaac1578a31fe5930a469b399818765dc3e143aa451cbf113a687"],
    [true, "8478adffd66c27ed218d8cf3d10a98ebf6d208b6f4e3940137604e0f1a50dc6a"],
  ] as const)("preserves predecessor undiscounted deterministic PDF input bytes (issued=%s)", (issued, hash) => {
    expect(createHash("sha256").update(invoiceDocumentHtml(invoiceFixture(13, issued))).digest("hex")).toBe(hash);
  });
  it("renders named discounts safely while leaving gross category amounts unchanged", () => {
    const model = buildInvoiceDocumentModel({ ...detail, subtotalCents: 20000,
      laborDiscountKind: "percent", laborDiscountValue: 1000, laborDiscountLabel: "<script>Winter</script>",
      laborDiscountCents: 2000, totalDiscountKind: "amount", totalDiscountValue: 500, totalDiscountCents: 500,
      preTaxTotalCents: 17500, workLocationLabel: "West", workLocationDescription: "Gate" }, display, "2026-11-02");
    expect(model.groups[0].lines[0].amountCents).toBe(83);
    expect(model.workLocation).toBe("West\nGate");
    const html = invoiceDocumentHtml(model);
    expect(html).toContain("&lt;script&gt;Winter&lt;/script&gt; (10%)");
    expect(html).toContain('data-discount="total"');
    expect(html).toContain("−20.00"); expect(html).toContain("−5.00");
    expect(html).toContain("$175.00"); expect(html).toContain("$200.00");
    expect(html).not.toContain("<script>Winter</script>");
  });
  it("uses captured cents, omits internal data and ignores QBO final mirrors for drafts", () => {
    const m = buildInvoiceDocumentModel(detail, display, "2026-11-02");
    expect(m.documentDate).toBe("2026-11-02"); expect(m.subtotalCents).toBe(83);
    expect(m.totalCents).toBeNull(); expect(m.taxCents).toBeNull(); expect(m.balanceCents).toBeNull();
    expect(m.customerName).toBe("Live name"); expect(m.groups[0].lines[0].amountCents).toBe(83); expect(m.groups[0].lines[0].unit).toBe("5-GAL");
    const json = JSON.stringify(m);
    for (const key of ["secret", '"id"', "companyId", "sourceId", "sourceLabel", "live", "qboInvoiceId", "category", "cost", "margin"]) expect(json).not.toContain(key);
    const html = invoiceDocumentHtml(m);
    for (const word of ["title", "memo", "line"]) expect(html).toContain(`&lt;script&gt;${word}&lt;/script&gt;`);
    expect(html).toContain("Company $&amp; &lt;script&gt;");
    expect(html).not.toContain("{company name}");
  });
  it("explicit frozen display allowlists win for non-drafts without leaking arbitrary snapshot properties", () => {
    const m = buildInvoiceDocumentModel({ ...detail, status: "issued", txnDate: "2026-10-01" }, display, "2026-11-02");
    expect(m.customerName).toBe("Frozen Bill"); expect(m.customerAddress).toBe("Frozen billing");
    expect(m.workLocation).toBe("Frozen Work\nFrozen address"); expect(m.documentDate).toBe("2026-10-01");
    expect(JSON.stringify(m)).not.toContain("secret");
  });
  it("rejects impossible calendar dates instead of silently projecting another day", () => {
    expect(() => buildInvoiceDocumentModel(detail, display, "2026-02-30")).toThrow("INVALID_DOCUMENT_DATE");
  });
});
describe("IC12 line detail on the invoice document and QuickBooks body", () => {
  it("old lines keep the exact model shape and QuickBooks description", () => {
    const m = buildInvoiceDocumentModel(detail, display, "2026-11-02");
    expect(Object.keys(m.groups[0].lines[0])).toEqual(["description", "quantity", "unit", "rateCents", "amountCents"]);
    expect(qboLineDescription("Mulch refresh", null, null)).toBe("Mulch refresh");
    expect(qboLineDescription("Mulch refresh", "", "custom")).toBe("Mulch refresh");
  });
  it("shows a customer-safe detail on the PDF and appends it in QuickBooks", () => {
    const withDetail = { ...detail, lines: [{ ...detail.lines[0], description: "Rip rap", lineType: "hardscape", detail: "6in · HS-114" }] } as unknown as InvoiceDetailDto;
    const m = buildInvoiceDocumentModel(withDetail, display, "2026-11-02");
    expect(m.groups[0].lines[0].detail).toBe("6in");
    expect(invoiceDocumentHtml(m)).toContain('<div class="secondary">6in</div>');
    expect(qboLineDescription("Rip rap", "6in · HS-114", "hardscape")).toBe("Rip rap — 6in");
    expect(qboLineDescription("Labor", "x".repeat(5000), "labor")).toHaveLength(QBO_DESCRIPTION_MAX);
  });
});
