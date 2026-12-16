import { describe, expect, it } from "vitest";
import { invoiceEmailInput, parseInvoiceRecipients } from "@workspace/db/invoice-contracts";
import { buildInvoiceEmail, invoiceEmailFilename, type InvoiceEmailFacts } from "./invoiceEmail";
import { DEFAULT_WORDING } from "./wording";
const company = { name: "High Plains", addressLine: "Test street", phone: "303-555-0100", email: "info@highplainsprop.com",
  website: "", paymentInstructions: "Please remit by check payable to {company name}. Reference the invoice number." };
export const invoiceFacts: InvoiceEmailFacts = {
  companyId: "test", number: "PR-1001", invoicePrefix: "PR", customerName: "Test <Property>", title: "Project <title>",
  kind: "standalone", periodMonth: null, dueDate: "2026-12-25", poNumber: "PO-20", subtotalCents: 200000,
  laborDiscountKind: null, laborDiscountValue: null, laborDiscountLabel: null, laborDiscountCents: 0,
  totalDiscountKind: null, totalDiscountValue: null, totalDiscountLabel: null, totalDiscountCents: 0,
  taxCents: 10000, balanceCents: 123456,
};
describe("invoice recipients", () => {
  it.each([
    [" a@example.com, b@example.com; c@example.com ", ["a@example.com", "b@example.com", "c@example.com"]],
    ["First@example.com;first@example.com, FIRST@example.com", ["First@example.com"]],
    ["invalid;name <a@example.com>; valid@example.com; a@; a b@example.com", ["valid@example.com"]],
    ["", []], [null, []], [undefined, []], ["  ; , \t", []],
  ])("projects validated send-local addresses from %s", (raw, expected) => expect(parseInvoiceRecipients(raw)).toEqual(expected));
  it("rejects invalid payloads and removes duplicates without altering spelling", () => {
    expect(invoiceEmailInput.parse({ to: ["A@example.com", "a@example.com"] }).to).toEqual(["A@example.com"]);
    for (const body of [{ to: [] }, { to: ["bad"] }, { to: ["ok@example.com"], subject: "x\r\nBcc: bad" },
      { to: ["ok@example.com"], customerId: "other" }]) expect(invoiceEmailInput.safeParse(body).success).toBe(false);
  });
});
describe("issued invoice M-family layout", () => {
  it.each(["PR", "MA", "SN"] as const)("builds %s with and without both discounts and uses mirrored balance", async prefix => {
    for (const discount of [false, true]) {
      const invoice: InvoiceEmailFacts = { ...invoiceFacts, invoicePrefix: prefix, number: `${prefix}-1001`,
        kind: prefix === "PR" ? "standalone" : "monthly", periodMonth: prefix === "PR" ? null : "2026-11-01",
        ...(discount ? { laborDiscountKind: "percent", laborDiscountValue: 1000, laborDiscountCents: 10000,
          totalDiscountKind: "amount", totalDiscountValue: 5000, totalDiscountCents: 5000, totalDiscountLabel: "Customer <credit>" } : {}) };
      const key = prefix === "PR" ? "invoice_project" : prefix === "MA" ? "invoice_contract" : "invoice_snow";
      const result = await buildInvoiceEmail({ invoice, company, attachment: { filename: invoiceEmailFilename(invoice) },
        completedDate: prefix === "PR" ? "2026-11-20" : null, wording: DEFAULT_WORDING[key], note: "Staff <note>" });
      expect(result.html).toContain("Staff &lt;note&gt;");
      expect(result.html).toContain("Test &lt;Property&gt;");
      expect(result.text).toContain("$2,000.00"); expect(result.text).toContain("$1,234.56");
      expect(result.text).not.toContain("Sales tax"); expect(result.html).not.toContain("Sales tax");
      expect(result.text).toContain("PO-20"); expect(result.text).toContain("Amount due");
      expect(result.text).toContain("Please remit by check payable to High Plains");
      expect(result.text).not.toMatch(/\bACH\b|routing number|pay online|It covers|undefined|null|\{[a-zA-Z]+\}/i);
      expect(result.html).not.toContain("Project <title>");
      expect(result.text.includes("Labor discount")).toBe(discount);
      if (discount) {
        expect(result.text).toContain("Labor discount (10%)");
        expect(result.html).toContain("Customer &lt;credit&gt;");
        expect(result.text.indexOf("Subtotal")).toBeLessThan(result.text.indexOf("Labor discount"));
        expect(result.text.indexOf("Labor discount")).toBeLessThan(result.text.indexOf("Customer <credit>"));
      }
      if (prefix !== "PR") expect(result.text).toContain("November 2026");
      if (prefix === "SN") expect(result.subject).toBe("Invoice SN-1001 – Test <Property> – November 2026");
      expect({ subject: result.subject, text: result.text }).toMatchSnapshot(`${prefix} discounts ${discount}`);
      if (prefix === "PR" && !discount) expect(result.html).toMatchSnapshot("shared branded invoice HTML");
    }
  });
  it("omits absent source-owned sentences; includes contract facts only when supplied", async () => {
    const input = { invoice: { ...invoiceFacts, invoicePrefix: "MA" as const, kind: "monthly" as const, periodMonth: "2026-11-01" },
      company, attachment: { filename: "MA-1001.pdf" }, wording: DEFAULT_WORDING.invoice_contract };
    const absent = await buildInvoiceEmail(input);
    expect(absent.text).toContain("Your invoice for November 2026 is attached.");
    expect(absent.text).not.toContain("It covers");
    const present = await buildInvoiceEmail({ ...input, contractName: "2026 Maintenance", paymentOf: "payment 11 of 12" });
    expect(present.text).toContain("It covers payment 11 of 12 on your 2026 Maintenance.");
    const project = await buildInvoiceEmail({ invoice: invoiceFacts, company, attachment: { filename: "file.pdf" },
      wording: DEFAULT_WORDING.invoice_project, subject: "Edited subject" });
    expect(project.subject).toBe("Edited subject"); expect(project.text).not.toContain("We finished");
    await expect(buildInvoiceEmail({ ...input, invoice: { ...input.invoice, balanceCents: null } })).rejects.toThrow("MIRROR_MISSING");
  });
  it.each(["MA", "SN"] as const)("keeps standalone %s readable without inventing a monthly period", async prefix => {
    const invoice = { ...invoiceFacts, invoicePrefix: prefix, number: `${prefix}-1001` };
    const result = await buildInvoiceEmail({ invoice, company, attachment: { filename: invoiceEmailFilename(invoice) },
      wording: DEFAULT_WORDING[prefix === "MA" ? "invoice_contract" : "invoice_snow"] });
    expect(result.subject).toBe(`Invoice ${prefix}-1001 – Project <title>`);
    expect(result.text).toContain("Your invoice is attached.");
    expect(result.text).not.toMatch(/Service period|undefined|\{[a-zA-Z]+\}/);
  });
});
