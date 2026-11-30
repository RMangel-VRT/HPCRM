import type { StatementDetail } from "@workspace/db/statement-contracts";
import { renderEmailLayout, type Block, type EmailCompany } from "./layout";
import { fillWording, getEmailWording, PLACEHOLDERS, type EmailWording } from "./wording";
import { greetingFor } from "./text";
import { invoiceEmailPeriod } from "./invoiceEmail";
import { money } from "../documents/layout";

export async function buildStatementEmail(input: {
  detail: StatementDetail; company: EmailCompany & { paymentInstructions: string };
  attachments: { filename: string }[]; subject?: string; note?: string;
  connection?: Parameters<typeof getEmailWording>[2]; wording?: EmailWording;
}) {
  const { detail: d, company } = input;
  if (d.amountDueCents === null) throw new Error("STATEMENT_INVOICE_UNAVAILABLE");
  const values = { period: invoiceEmailPeriod(d.periodMonth), amountDue: money(d.amountDueCents, true), statementNumber: d.number,
    customerName: d.customerName, companyName: company.name, companyPhone: company.phone, companyEmail: company.email };
  const wording = input.wording ?? await getEmailWording(d.companyId, "statement", input.connection);
  const fill = (s: string) => fillWording(s, values, PLACEHOLDERS.statement);
  const subject = input.subject ?? fill(wording.subject), preview = fill(wording.preview);
  const blocks: Block[] = [
    ...(input.note ? [{ kind: "note" as const, text: input.note }] : []),
    { kind: "facts", rows: [{ label: "Statement", value: d.number }, { label: "Period", value: values.period },
      { label: "Invoices", value: String(d.crmCount + d.externalCount) }], total: { label: "Amount due", value: values.amountDue } },
    { kind: "info", tone: "lime", title: "How to pay",
      text: `Please send one check payable to ${company.name}, referencing ${d.number}. ${company.paymentInstructions.replaceAll("{company name}", () => company.name)}` },
    { kind: "attachments", items: input.attachments.map(a => ({ title: a.filename, filename: a.filename })) },
  ];
  return { subject, preview, ...renderEmailLayout({ company, subject, preview, docType: "Statement", docNumber: d.number,
    stripe: "lime", blocks, greeting: greetingFor(d.customerName), wording: { eyebrow: fill(wording.eyebrow),
      headline: fill(wording.headline), intro: fill(wording.intro), closing: fill(wording.closing) } }) };
}
