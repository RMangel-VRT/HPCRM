import type { StatementDetail } from "@workspace/db/statement-contracts";
import type { DocumentSettings } from "@workspace/db/document-contracts";
import { displayDate, documentHtml, escapeHtml as e, firstHeader, keyFigureBox, money, multiline, tableHead } from "./layout";

export interface StatementDocumentModel {
  statement: StatementDetail; companyName: string; companyDocument: DocumentSettings;
  customerName: string; customerAddress: string;
}
export function statementDocumentHtml(m: StatementDocumentModel) {
  const s = m.statement;
  if (s.amountDueCents === null) throw new Error("STATEMENT_INVOICE_UNAVAILABLE");
  const period = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${s.periodMonth}T12:00:00Z`));
  const header = firstHeader({ title: "Statement", number: s.number, dateLine: period, draft: false, settings: m.companyDocument });
  const columns = `<div class="columns"><div><div class="label">Bill to</div><strong>${e(m.customerName)}</strong><div class="secondary">${multiline(m.customerAddress)}</div></div>
    <div><div class="label">From</div><strong>${e(m.companyName)}</strong>${s.poNumber ? `<div class="label">PO number</div>${e(s.poNumber)}` : ""}</div>
    ${keyFigureBox("Amount due", s.amountDueCents, "One payment covers these invoices")}</div>`;
  const invoices = s.invoices.filter(i => i.included).map(i => `<tr data-statement-invoice><td>${e(i.number)}</td><td>${i.date ? displayDate(i.date) : "—"}</td>
    <td>${multiline(i.description)}</td><td class="num">${money(i.amountCents!)}</td><td class="num">${money(i.balanceCents!)}</td></tr>`).join("");
  const branches = s.branches.map(b => `<tr data-statement-branch><td>${e(b.name)}</td><td class="num">${money(b.maintenanceCents)}</td><td class="num">${money(b.irrigationCents)}</td>
    <td class="num">${money(b.projectsCents)}</td><td class="num">${money(b.totalCents)}</td></tr>`).join("");
  const payment = m.companyDocument.paymentInstructions.replaceAll("{company name}", () => m.companyName);
  const final = `<div class="final keep" data-totals><div class="final-grid"><div><h2>How to pay</h2>
    <div class="boilerplate">Please send one check for the amount due, payable to ${e(m.companyName)}. Reference ${e(s.number)} on your check.</div>
    ${payment ? `<div class="boilerplate">${multiline(payment)}</div>` : ""}</div>
    <div><div class="pair total"><span>Amount due</span><span>${money(s.amountDueCents, true)}</span></div></div></div>
    ${m.companyDocument.remitTo ? `<div class="remit">Mail to: ${multiline(m.companyDocument.remitTo)}</div>` : ""}
    <div class="secondary">Payments are applied to each invoice in QuickBooks. This statement is not a new invoice.</div><div class="mountain-space"></div></div>`;
  // Statements have two independent tables. Native repeating table headers keep
  // both in document order; the kit's single-pricing-table paginator would move
  // the payment block ahead of the branch table.
  return documentHtml(`${header}<main class="content invoice-content">${columns}<h2>Invoices on this statement</h2>
    <table data-statement-invoices>${tableHead(["Invoice", "Date", "Description", "Amount", "Balance"], [14, 14, 40, 16, 16])}<tbody>${invoices}</tbody></table>
    <h2>By branch</h2><div class="secondary">Display breakdown only; not a billing allocation. Snow invoices appear in the invoice list only.</div>
    <table>${tableHead(["Branch", "Maintenance", "Irrigation", "Projects", "Total"], [36, 16, 16, 16, 16])}<tbody>${branches}</tbody></table>${final}</main>`);
}
