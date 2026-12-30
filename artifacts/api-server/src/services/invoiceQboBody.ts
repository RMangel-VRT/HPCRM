import type { InvoiceDetailDto, InvoiceCategory } from "@workspace/db/invoice-contracts";
import { LABOR_POSTING_KEYS } from "@workspace/db/revenue-grid";
import { allocate, basisPointsToPercentString } from "@workspace/db/estimate-math";
import { InvoiceError } from "./invoiceErrors";
import { customerSafeDetail } from "./documents/customerSafeDetail";
import { invoiceSurchargeLabel } from "./invoiceSurcharge";

/** QuickBooks' line Description limit. */
export const QBO_DESCRIPTION_MAX = 4000;
/** Include the ellipsis inside QuickBooks' 1,000-character limit; do not split surrogate pairs. */
export function qboCustomerMemo(value: string): string {
  if (value.length <= 1000) return value;
  return `${value.slice(0, 999).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
/** Short marker ending every PrivateNote; create recovery checks ownership with it. */
export function qboOwnerTag(invoiceId: string): string {
  return `CRM ${invoiceId.slice(0, 8)}`;
}
/** The readable QuickBooks memo. QuickBooks can print it on statements: no prices, memo text or internal notes. */
export function qboPrivateNote(d: Pick<InvoiceDetailDto, "id" | "revision" | "title" | "poNumber" | "billsThrough" | "customerName">): string {
  const oneLine = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
  const po = oneLine(d.poNumber);
  let text = [d.billsThrough ? oneLine(d.customerName) : "", oneLine(d.title),
    !po || /^po/i.test(po) ? po : `PO ${po}`].filter(Boolean).join(" · ");
  // The limit includes the ellipsis; Rev N and the tag are appended afterwards, so they are never cut.
  if (text.length > 300) text = `${text.slice(0, 299).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
  return [text, d.revision > 0 ? `Rev ${d.revision}` : "", qboOwnerTag(d.id)].filter(Boolean).join(" · ");
}
/** Lines without a customer-safe detail are sent byte for byte as before IC12. */
export function qboLineDescription(description: string, detail: string | null | undefined, lineType: string | null | undefined): string {
  const safe = customerSafeDetail(detail ?? null, lineType ?? undefined);
  return safe ? `${description} — ${safe}`.slice(0, QBO_DESCRIPTION_MAX) : description;
}

/** Decimal boundary only: all monetary calculations happen in integer cents. */
export function centsDollars(cents: number): number {
  if (!Number.isSafeInteger(cents)) throw new RangeError("Invalid cents");
  const n = BigInt(cents), abs = n < 0n ? -n : n;
  return Number(`${n < 0n ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`);
}
export function dollarsCents(value: unknown): number {
  if (typeof value !== "number" && typeof value !== "string") throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!m) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  const cents = (BigInt(m[2]) * 100n + BigInt((m[3] ?? "").padEnd(2, "0"))) * (m[1] ? -1n : 1n);
  if (cents < 0n || cents > 2147483647n) throw new InvoiceError(502, "QBO_INVALID_RESPONSE");
  return Number(cents);
}
function label(d: InvoiceDetailDto, kind: "labor" | "total") {
  const text = (kind === "labor" ? d.laborDiscountLabel : d.totalDiscountLabel) || (kind === "labor" ? "Labor discount" : "Discount");
  const setting = kind === "labor" ? d.laborDiscountKind : d.totalDiscountKind;
  const value = kind === "labor" ? d.laborDiscountValue : d.totalDiscountValue;
  return setting === "percent" && value != null ? `${text} (${basisPointsToPercentString(value)}%)` : text;
}
/** RC2: posting keys an invoice's QuickBooks body uses. Labor-discount lines
 * reuse their lines' labor keys; the fuel surcharge posts on fees_surcharges. */
export function invoiceQboKeys(d: Pick<InvoiceDetailDto, "lines" | "fuelSurchargeCents">): InvoiceCategory[] {
  const keys = new Set<InvoiceCategory>(d.lines.map(l => l.category));
  if (d.fuelSurchargeCents > 0) keys.add("fees_surcharges");
  return [...keys];
}
/** RC2 rule 8: frozen items win; current bindings only for keys new to the invoice. */
export function mergeQboItems(frozen: Partial<Record<InvoiceCategory, string>> | null | undefined,
  current: Partial<Record<InvoiceCategory, string>>): Partial<Record<InvoiceCategory, string>> {
  const merged: Partial<Record<InvoiceCategory, string>> = { ...current };
  for (const [key, item] of Object.entries(frozen ?? {})) if (typeof item === "string" && item) merged[key as InvoiceCategory] = item;
  return merged;
}
/** The map an invoice records: the item for each key it used, kept alongside earlier frozen keys. */
export function usedQboItemMap(keys: readonly InvoiceCategory[], items: Partial<Record<InvoiceCategory, string>>,
  frozen?: Partial<Record<InvoiceCategory, string>> | null): Partial<Record<InvoiceCategory, string>> {
  const map: Partial<Record<InvoiceCategory, string>> = { ...(frozen ?? {}) };
  for (const key of keys) if (items[key] && !map[key]) map[key] = items[key];
  return map;
}
/** The labor discount per labor posting key, exactly as QuickBooks receives it
 * (RC4: the Revenue by trade report reuses this). Split by category, not line:
 * a category's first display position/id breaks ties. */
export function splitLaborDiscount(all: readonly { id: string; displayOrder: number; category: InvoiceCategory; amountCents: number | null }[],
  laborDiscountCents: number): { category: InvoiceCategory; shareCents: number }[] {
  const lines = [...all].sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id));
  const categories = [...new Set(lines.filter(l => (LABOR_POSTING_KEYS as readonly string[]).includes(l.category)).map(l => l.category))];
  const weights = categories.map(c => lines.filter(l => l.category === c).reduce((n, l) => n + BigInt(l.amountCents ?? 0), 0n));
  const shares = allocate(BigInt(laborDiscountCents), weights, categories.map(c => {
    const l = lines.find(l => l.category === c)!; return { id: l.id, sortOrder: l.displayOrder };
  }));
  return shares.flatMap((share, i) => share > 0n ? [{ category: categories[i], shareCents: Number(share) }] : []);
}
export function buildInvoiceQboBody(d: InvoiceDetailDto, customerId: string, items: Partial<Record<InvoiceCategory, string>>, today: string) {
  const sales = (category: InvoiceCategory, description: string, qty: number, unitPrice: number, amount: number) => {
    const item = items[category];
    if (!item) throw new InvoiceError(409, "CATEGORY_NOT_LINKED");
    return { DetailType: "SalesItemLineDetail", Description: description, Amount: centsDollars(amount),
      SalesItemLineDetail: { ItemRef: { value: item }, Qty: qty, UnitPrice: unitPrice } };
  };
  const lines = [...d.lines].sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id));
  const Line: unknown[] = lines.map(l => {
    if (l.quantity === null || l.rateCents === null || l.amountCents === null) throw new InvoiceError(409, "UNPRICED_LINE");
    return sales(l.category, qboLineDescription(l.description, l.detail, l.lineType), Number(l.quantity), centsDollars(l.rateCents), l.amountCents);
  });
  for (const { category, shareCents } of splitLaborDiscount(lines, d.laborDiscountCents))
    Line.push(sales(category, label(d, "labor"), 1, centsDollars(-shareCents), -shareCents));
  if (d.totalDiscountCents > 0) Line.push({ DetailType: "DiscountLineDetail", Description: label(d, "total"),
    Amount: centsDollars(d.totalDiscountCents), DiscountLineDetail: { PercentBased: false } });
  if (d.fuelSurchargeCents > 0) Line.push(sales("fees_surcharges", invoiceSurchargeLabel(d), 1,
    centsDollars(d.fuelSurchargeCents), d.fuelSurchargeCents));
  return { CustomerRef: { value: customerId }, DocNumber: d.number, TxnDate: d.txnDate ?? today, Line,
    ApplyTaxAfterDiscount: true,
    CustomerMemo: { value: qboCustomerMemo([d.billsThrough ? `Branch: ${d.customerName}` : null, d.title, d.memo, d.poNumber?.trim() ? `PO ${d.poNumber}` : null].filter(p => p?.trim()).join("\n")) },
    // The closing tag distinguishes our timed-out writes from unrelated number collisions.
    PrivateNote: qboPrivateNote(d),
    EmailStatus: "NotSet" };
}
