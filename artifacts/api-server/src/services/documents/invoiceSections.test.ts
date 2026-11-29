import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { invoiceFixture } from "./fixtures";
import { invoiceDocumentHtml } from "./invoice";

describe("IC8 invoice section output", () => {
  it("keeps the undiscounted unsectioned document byte-identical to the predecessor", () => {
    // Hash captured from the original source in an isolated HEAD archive.
    expect(createHash("sha256").update(invoiceDocumentHtml(invoiceFixture())).digest("hex"))
      .toBe("0b6c731051efaac1578a31fe5930a469b399818765dc3e143aa451cbf113a687");
  });
  it("prints frozen section order, section totals and carried extensions", () => {
    const model = invoiceFixture(2);
    model.sectioned = true;
    model.groups = [
      { label: "Front entrance", lines: [{ description: "Prune ash limb", quantity: "2.50", unit: "hour", rateCents: 938, amountCents: 2345 }] },
      { label: "Mailboxes", lines: [{ description: "Juniper", quantity: "1", unit: "lot", rateCents: 10000, amountCents: 10001 }] },
    ];
    model.subtotalCents = 12346; model.preTaxTotalCents = 12346;
    const html = invoiceDocumentHtml(model);
    expect(html.indexOf("Front entrance")).toBeLessThan(html.indexOf("Mailboxes"));
    expect(html).toContain("Front entrance total"); expect(html).toContain("Mailboxes total");
    expect(html).toContain(">100.01<"); expect(html).toContain(">23.45<");
    expect(createHash("sha256").update(html).digest("hex"))
      .toBe("213a3553d458e6d616ff46c5af5585c6faff69cdd8179bc1a6b5230ae774c561");
  });
});
