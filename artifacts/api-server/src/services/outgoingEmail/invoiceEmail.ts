import type { InvoiceDto } from "@workspace/db/invoice-contracts";
import { invoiceSurchargeLabel } from "../invoiceSurcharge";
import { basisPointsToPercentString } from "@workspace/db/estimate-math";
import { renderEmailLayout, type Block, type EmailCompany } from "./layout";
import { greetingFor } from "./text";
import { fillWording, getEmailWording, PLACEHOLDERS, type EmailWording } from "./wording";

const money = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
export const invoiceEmailDate = (date: string | null) => date
  ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${date}T12:00:00Z`)) : "";
export const invoiceEmailPeriod = (date: string | null, short = false) => date
  ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: short ? "short" : "long", year: "numeric" }).format(new Date(`${date}T12:00:00Z`)) : "";
export function invoiceEmailFilename(invoice: Pick<InvoiceDto, "kind" | "periodMonth" | "title"> & { number: string; customerName: string }) {
  return `${invoice.number} – ${invoice.kind === "monthly" ? `${invoice.customerName} – ${invoiceEmailPeriod(invoice.periodMonth, true)}` : invoice.title}.pdf`
    .replace(/[\u0000-\u001f\u007f/\\]/gu, "_");
}
export type InvoiceEmailFacts = Pick<InvoiceDto, "companyId" | "invoicePrefix" | "kind" | "periodMonth" | "title" | "dueDate" | "poNumber" |
  "subtotalCents" | "balanceCents" | "taxCents" | "laborDiscountCents" | "totalDiscountCents" | "laborDiscountKind" | "laborDiscountValue" |
  "laborDiscountLabel" | "totalDiscountKind" | "totalDiscountValue" | "totalDiscountLabel">
  & Partial<Pick<InvoiceDto, "fuelSurchargeCents" | "fuelSurchargeKind" | "fuelSurchargeValue" | "fuelSurchargeLabel">>
  & { number: string; customerName: string };
interface Input {
  invoice: InvoiceEmailFacts;
  company: EmailCompany & { paymentInstructions: string }; attachment: { filename: string };
  completedDate?: string | null; contractName?: string | null; paymentOf?: string | null;
  previousSentDate?: string | null;
  subject?: string; note?: string; wording?: EmailWording; connection?: Parameters<typeof getEmailWording>[2];
}
/** Read-only issued facts: no repricing, guessed balance, or invented completion date. */
export async function buildInvoiceEmail({ invoice: i, company, attachment, completedDate, contractName, paymentOf, previousSentDate,
  subject: override, note, wording, connection }: Input) {
  const key = previousSentDate ? "invoice_revised" : i.invoicePrefix === "PR" ? "invoice_project" : i.invoicePrefix === "SN" ? "invoice_snow" : "invoice_contract";
  const template = wording ?? await getEmailWording(i.companyId, key, connection);
  if (i.balanceCents == null || i.taxCents == null || !i.dueDate) throw new Error("INVOICE_EMAIL_MIRROR_MISSING");
  const period = invoiceEmailPeriod(i.periodMonth);
  const values = { customerName: i.customerName, companyName: company.name, companyPhone: company.phone, companyEmail: company.email,
    invoiceNumber: i.number, title: i.title, amountDue: money(i.balanceCents), dueDate: invoiceEmailDate(i.dueDate),
    completedDate: invoiceEmailDate(completedDate ?? null), previousSentDate: invoiceEmailDate(previousSentDate ?? null),
    period, contractName: contractName ?? "", paymentOf: paymentOf ?? "" };
  const fill = (value: string) => fillWording(value, values, PLACEHOLDERS[key]);
  const subject = override ?? (fill(template.subject) || `Invoice ${i.number} – ${i.title}`)
    .replace(/[\s\u0000]+/g, " ").slice(0, 255).trim();
  const preview = fill(template.preview);
  const blocks: Block[] = [];
  if (note?.trim()) blocks.push({ kind: "note", text: note.trim() });
  blocks.push({ kind: "chips", items: [
    ...(completedDate ? [{ label: "Completed", value: values.completedDate }] : period ? [{ label: "Service period", value: period }] : []),
    { label: "Due", value: values.dueDate },
  ] });
  const discounts = (["labor", "total"] as const).flatMap(kind => {
    const cents = kind === "labor" ? i.laborDiscountCents : i.totalDiscountCents;
    const setting = kind === "labor" ? i.laborDiscountKind : i.totalDiscountKind;
    const value = kind === "labor" ? i.laborDiscountValue : i.totalDiscountValue;
    const label = (kind === "labor" ? i.laborDiscountLabel : i.totalDiscountLabel) || (kind === "labor" ? "Labor discount" : "Discount");
    return cents > 0 ? [{ label: setting === "percent" && value != null ? `${label} (${basisPointsToPercentString(value)}%)` : label, value: `−${money(cents)}` }] : [];
  });
  blocks.push({ kind: "facts", rows: [
    { label: "Invoice", value: i.number },
    ...(period ? [{ label: "Service period", value: period }] : [{ label: "Project", value: i.title }]),
    ...(contractName && paymentOf ? [{ label: "Contract", value: `${contractName} · ${paymentOf}` }] : []),
    ...(i.poNumber ? [{ label: "PO", value: i.poNumber }] : []),
    { label: "Subtotal", value: money(i.subtotalCents) }, ...discounts,
    ...((i.fuelSurchargeCents ?? 0) > 0 ? [{ label: invoiceSurchargeLabel({
      fuelSurchargeKind: i.fuelSurchargeKind ?? null, fuelSurchargeValue: i.fuelSurchargeValue ?? null,
      fuelSurchargeLabel: i.fuelSurchargeLabel ?? null }), value: `+${money(i.fuelSurchargeCents!)}` }] : []),
    { label: "Sales tax", value: money(i.taxCents) },
  ], total: { label: "Amount due", value: values.amountDue } });
  if (company.paymentInstructions) blocks.push({ kind: "info", tone: "lime", title: "How to pay",
    text: company.paymentInstructions.replaceAll("{company name}", () => company.name) });
  blocks.push({ kind: "attachments", items: [{ title: "Invoice", filename: attachment.filename }] });
  return { subject, preview, ...renderEmailLayout({ company, subject, preview, docType: "Invoice", docNumber: i.number,
    stripe: "lime", blocks, greeting: greetingFor(i.customerName),
    wording: { eyebrow: fill(template.eyebrow) || "Invoice", headline: fill(template.headline) || "Your invoice is ready",
      intro: fill(template.intro) || "Your invoice is attached.", closing: fill(template.closing) } }) };
}
