import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import type { StatementDetail } from "@workspace/db/statement-contracts";
import { documentSettingsModel } from "@workspace/db/document-contracts";
import { statementDocumentHtml } from "./statement";
import { renderDocumentPdf, closeDocumentBrowser } from "./render";

afterAll(closeDocumentBrowser);
function fixture(count = 3): StatementDetail {
  return { id: "fixture", companyId: "fixture", customerId: "fixture", customerName: "Example Bank",
    customerAddress: "100 Test Lane\nDenver, CO 80202", periodMonth: "2026-11-01", number: "ST-2026-11",
    status: "draft", displayStatus: "ready", sentAt: null, sentById: null, communicationId: null, pdfObjectKey: null,
    poNumber: "PO-example", invoices: Array.from({ length: count }, (_, n) => ({ id: String(n), invoiceId: n === 0 ? "ma" : null,
      qboInvoiceId: n ? String(n) : null, number: n === 0 ? "MA-1001" : `IR-${n + 1000}`, included: true, sortOrder: n,
      source: n === 0 ? "crm" : "quickbooks", prefix: n === 0 ? "MA" : null, date: "2026-11-15",
      description: n === 0 ? "November maintenance" : `Branch irrigation ${n}`, amountCents: 12542, balanceCents: n ? 2542 : 12542,
      missing: false, pdfReady: true })), branches: [{ code: "FB58", name: "FB58 · Tech Center", maintenanceCents: 12542,
      irrigationCents: (count - 1) * 12542, projectsCents: 0, totalCents: count * 12542 }],
    unassignedCount: 0, amountDueCents: 12542 + (count - 1) * 2542, crmCount: 1, externalCount: count - 1,
    locked: false, checks: { contractInvoicesInQuickBooks: true, externalFound: count - 1, missingCount: 0 } };
}
const model = (count = 3) => ({
  statement: fixture(count), companyName: "Example Property Maintenance", customerName: "Example Bank",
  customerAddress: "100 Test Lane\nDenver, CO 80202",
  companyDocument: documentSettingsModel({ remitTo: "100 Office Way\nDenver, CO 80202",
    paymentInstructions: "Make checks payable to {company name}." }),
});
async function render(count = 3) {
  return renderDocumentPdf({ html: statementDocumentHtml(model(count)), shortHeaderNumber: "ST-2026-11",
    footerLabel: "Statement ST-2026-11 · Example Bank", draft: false });
}
describe("shared-kit statement template golden", () => {
  it("prints only included invoices, live balances, branch columns and check instructions", () => {
    const m = model(); m.statement.invoices.push({ ...m.statement.invoices[0], id: "hidden", number: "PR-9999", included: false });
    const html = statementDocumentHtml(m);
    expect(html).toContain("Invoices on this statement"); expect(html).not.toContain("PR-9999");
    expect(html).toContain("Reference ST-2026-11 on your check.");
    expect(html).not.toMatch(/<th[^>]*>Snow<\/th>/);
    expect(html).not.toContain("fixture");
  });
  it("matches the rendered PDF text golden and keeps the PDF as ignored evidence", async () => {
    const pdf = await render();
    const text = execFileSync("pdftotext", ["-layout", "-", "-"], { input: pdf }).toString()
      .split("\n").map(line => line.trim()).filter(Boolean).join("\n");
    expect(text).toMatchSnapshot();
    const dir = new URL("../../../../../generated-artifacts/ic11/", import.meta.url);
    mkdirSync(dir, { recursive: true }); writeFileSync(new URL("ST-2026-11.pdf", dir), pdf);
  }, 60000);
  it("keeps every page's footer, page numbers and last-page clearance on a long statement", async () => {
    const pdf = await render(80);
    const pages = execFileSync("pdftotext", ["-layout", "-", "-"], { input: pdf }).toString().split("\f").filter(p => p.trim());
    expect(pages.length).toBeGreaterThan(1);
    for (const [n, page] of pages.entries()) {
      expect(page).toContain("Statement ST-2026-11"); expect(page).toContain(`Page ${n + 1} of ${pages.length}`);
    }
    const bbox = execFileSync("pdftotext", ["-bbox", "-", "-"], { input: pdf }).toString();
    const last = bbox.split(/<page\b/).at(-1)!;
    const words = [...last.matchAll(/<word xMin="([^"]+)" yMin="([^"]+)" xMax="([^"]+)" yMax="([^"]+)"[^>]*>(.*?)<\/word>/g)];
    const body = words.filter(w => Number(w[2]) < 745);
    expect(Math.max(...body.map(w => Number(w[4])))).toBeLessThanOrEqual(681.75);
    expect(pages.join(" ")).toContain("IR-1079"); expect(pages.at(-1)).toContain("How to pay");
  }, 60000);
});
