import { invoiceSurchargeLabel } from "./invoiceSurcharge";
import { and, eq } from "drizzle-orm";
import { customers, invoices, settings } from "@workspace/db";
import { invoiceBillTo } from "./invoiceBillTo";
import type { InvoiceDetailDto } from "@workspace/db/invoice-contracts";
import { documentSettingsModel, type DocumentSettings } from "@workspace/db/document-contracts";
import { db } from "../db";
import { requireInvoice, InvoiceError } from "./invoiceErrors";
import { invoicePayload } from "./invoiceReads";
import { readDocumentSettings } from "./documentSettings";
import { coloradoDate } from "./estimatePdf";
import { customerSafeDetail } from "./documents/customerSafeDetail";
import { categoryLabel } from "./documents/categories";
import { invoiceDocumentHtml } from "./documents/invoice";
import { renderDocumentPdf } from "./documents/render";
import { isCalendarDate } from "@workspace/db/estimate-contracts";
import { basisPointsToPercentString } from "@workspace/db/estimate-math";
import { propertyAddress } from "./invoiceReads";

interface InvoiceDisplay {
  companyName: string; customerName: string; customerAddress: string;
  workLocation?: string | null; companyDocument?: Partial<DocumentSettings>;
}
export interface InvoiceDocumentModel {
  companyName: string; companyDocument: DocumentSettings; customerName: string; customerAddress: string; workLocation: string | null;
  number: string; revision: number; draft: boolean; documentDate: string; dueDate: string | null; termsLabel: string | null;
  poNumber: string | null; title: string; memo: string | null; subtotalCents: number;
  preTaxTotalCents?: number;
  fuelSurcharge?: { label: string; cents: number };
  discounts?: { kind: "labor" | "total"; label: string; displayValue: string | null; cents: number }[];
  taxCents: number | null; totalCents: number | null; balanceCents: number | null;
  groups: { label: string; lines: { description: string; detail?: string; quantity: string | null; unit: string; rateCents: number | null; amountCents: number | null }[] }[];
  sectioned?: boolean;
}
function snapshot(value: unknown): { name: string; address: string } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const text = (key: string) => typeof v[key] === "string" ? v[key] as string : "";
  const name = text("name");
  const address = text("address") || [text("addressLine1") || text("street"), text("addressLine2"), [text("city"), text("state"), text("postalCode") || text("zip")].filter(Boolean).join(" ")].filter(Boolean).join("\n");
  return name || address ? { name, address } : null;
}
/** Customer-facing allowlist. Captured invoice amounts are never recomputed or written. */
export function buildInvoiceDocumentModel(detail: InvoiceDetailDto, display: InvoiceDisplay, today: string): InvoiceDocumentModel {
  const draft = detail.status === "draft";
  if (!isCalendarDate(today)) throw new Error("INVALID_DOCUMENT_DATE");
  const bill = !draft ? snapshot(detail.billToSnapshot) : null;
  const work = !draft ? snapshot(detail.workLocationSnapshot) : null;
  const groups: InvoiceDocumentModel["groups"] = [];
  const sectioned = detail.lines.some(l => !!l.sectionLabel);
  for (const line of detail.lines) {
    const label = sectioned ? line.sectionLabel || "Additional work" : categoryLabel(line.category);
    let group = groups.find(g => g.label === label);
    if (!group) { group = { label, lines: [] }; groups.push(group); }
    // Lines without a customer-safe detail keep the exact pre-IC12 model shape.
    const detail = customerSafeDetail(line.detail ?? null, line.lineType ?? undefined);
    group.lines.push({ description: line.description, ...(detail ? { detail } : {}), quantity: line.quantity, unit: line.unit, rateCents: line.rateCents, amountCents: line.amountCents });
  }
  return {
    companyName: display.companyName, companyDocument: documentSettingsModel(display.companyDocument),
    customerName: bill?.name ?? display.customerName, customerAddress: bill?.address ?? display.customerAddress,
    workLocation: work ? [work.name, work.address].filter(Boolean).join("\n")
      : [detail.workLocationLabel?.trim(), detail.workLocationDescription?.trim()].filter(Boolean).join("\n") || display.workLocation || null,
    number: detail.number, revision: detail.revision, draft, documentDate: detail.txnDate ?? today,
    dueDate: detail.dueDate, termsLabel: detail.termsLabel, poNumber: detail.poNumber, title: detail.title, memo: detail.memo,
    subtotalCents: detail.subtotalCents, preTaxTotalCents: detail.preTaxTotalCents ?? detail.subtotalCents,
    ...(detail.fuelSurchargeCents > 0 ? { fuelSurcharge: { label: invoiceSurchargeLabel(detail), cents: detail.fuelSurchargeCents } } : {}),
    discounts: (["labor", "total"] as const).flatMap(kind => {
      const cents = kind === "labor" ? detail.laborDiscountCents : detail.totalDiscountCents;
      const setting = kind === "labor" ? detail.laborDiscountKind : detail.totalDiscountKind;
      const value = kind === "labor" ? detail.laborDiscountValue : detail.totalDiscountValue;
      const label = kind === "labor" ? detail.laborDiscountLabel : detail.totalDiscountLabel;
      return cents > 0 ? [{ kind, label: label || (kind === "labor" ? "Labor discount" : "Discount"),
        displayValue: setting === "percent" && value != null ? `${basisPointsToPercentString(value)}%` : null, cents }] : [];
    }),
    ...(sectioned ? { sectioned: true } : {}),
    taxCents: draft ? null : detail.taxCents,
    totalCents: draft ? null : detail.totalCents, balanceCents: draft ? null : detail.balanceCents, groups,
  };
}
export async function renderInvoicePdf(companyId: string, invoiceId: string): Promise<{ buffer: Buffer; filename: string }> {
  const model = await db.transaction(async tx => {
    const invoice = requireInvoice((await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId))))[0]);
    // This endpoint is a draft preview, not an issued-document regeneration mechanism.
    if (invoice.status !== "draft") throw new InvoiceError(409, "INVOICE_NOT_DRAFT");
    const detail = await invoicePayload(tx, companyId, invoice);
    const customer = requireInvoice((await tx.select().from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.id, invoice.customerId))))[0]);
    const billTo = await invoiceBillTo(tx, companyId, customer);
    const [company] = await tx.select({ name: settings.companyName }).from(settings).where(eq(settings.companyId, companyId));
    return buildInvoiceDocumentModel(detail, { companyName: company?.name || "High Plains Property Maintenance",
      customerName: billTo.name, customerAddress: billTo.address,
      workLocation: propertyAddress(customer),
      companyDocument: await readDocumentSettings(companyId, tx) }, coloradoDate(new Date()));
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  const number = `${model.number}${model.revision > 0 ? ` · Rev ${model.revision}` : ""}`;
  return { buffer: await renderDocumentPdf({ html: invoiceDocumentHtml(model), shortHeaderNumber: number, draft: model.draft,
    footerLabel: `Invoice ${model.number} · ${model.customerName} · ${model.companyDocument.invoiceFooterNote || "Thank you for your business"}` }),
    filename: `${model.number}${model.revision > 0 ? `-rev${model.revision}` : ""}.pdf` };
}
