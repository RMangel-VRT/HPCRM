import type { InvoiceCategory, InvoicePushReadiness, InvoiceReadinessProblem, InvoiceReadinessWarning } from "@workspace/db/invoice-contracts";
import { LABOR_POSTING_KEYS } from "@workspace/db/revenue-grid";
import { calculateExtendedCents } from "./estimateMath";
import { applyDiscount, allocate, type VersionDiscounts, type DiscountSetting } from "@workspace/db/estimate-math";

type MoneyLine = { id?: string; displayOrder?: number; category: InvoiceCategory; amountCents: number | null };
export function computeInvoiceTotals(lines: readonly MoneyLine[], discounts: VersionDiscounts = {}, surcharge?: DiscountSetting | null) {
  const subtotalCents = computeInvoiceSubtotal(lines);
  const revenues = lines.map(l => BigInt(l.amountCents ?? 0));
  const isLabor = (l: MoneyLine) => (LABOR_POSTING_KEYS as readonly string[]).includes(l.category);
  const laborWeights = lines.map((l, i) => isLabor(l) ? revenues[i] : 0n);
  const laborBase = laborWeights.reduce((s, v) => s + v, 0n);
  const labor = applyDiscount(laborBase, discounts.labor);
  const order = lines.map(l => ({ id: l.id, sortOrder: l.displayOrder }));
  const laborShares = allocate(labor.cents, laborWeights, order);
  const afterLabor = revenues.map((v, i) => v - laborShares[i]);
  const total = applyDiscount(BigInt(subtotalCents) - labor.cents, discounts.total);
  const totalShares = allocate(total.cents, afterLabor, order);
  const hasLabor = lines.some(isLabor);
  const goods = BigInt(subtotalCents) - labor.cents - total.cents;
  // Reuse discount validation and half-up percent rounding, but never cap a flat surcharge.
  if (surcharge) applyDiscount(0n, surcharge);
  const fuel = !surcharge ? 0n : surcharge.kind === "percent"
    ? applyDiscount(goods, surcharge).cents : BigInt(surcharge.value);
  if (goods + fuel > 2147483647n) throw new RangeError("Invoice total exceeds supported range");
  return { subtotalCents, laborBaseCents: Number(laborBase), laborDiscountCents: Number(labor.cents),
    totalDiscountCents: Number(total.cents), fuelSurchargeCents: Number(fuel), preTaxTotalCents: Number(goods + fuel),
    laborDiscountCapped: labor.capped && hasLabor, totalDiscountCapped: total.capped,
    laborDiscountNoLaborLines: !!discounts.labor && !hasLabor,
    lineNetCents: afterLabor.map((v, i) => Number(v - totalShares[i])) };
}

export function invoiceLineAmount(quantity: string | null, rateCents: number | null): number | null {
  return quantity === null || rateCents === null ? null : calculateExtendedCents(quantity, rateCents);
}
export function computeInvoiceSubtotal(lines: readonly { amountCents: number | null }[]): number {
  let sum = 0n;
  for (const { amountCents } of lines) {
    if (amountCents === null) continue;
    if (!Number.isSafeInteger(amountCents) || amountCents < 0) throw new RangeError("Invalid amount");
    sum += BigInt(amountCents);
  }
  if (sum > 2147483647n) throw new RangeError("Subtotal exceeds supported range");
  return Number(sum);
}
export function pushReadiness(detail: {
  lines: readonly { id: string; quantity: string | null; rateCents: number | null; resolvedRateCents?: number | null }[];
  subtotalCents: number; preTaxTotalCents?: number; qboCustomerId: string | null;
  laborDiscountNoLaborLines?: boolean; laborDiscountCapped?: boolean; totalDiscountCapped?: boolean;
}): InvoicePushReadiness {
  const problems: InvoiceReadinessProblem[] = [];
  if (!detail.lines.length) problems.push({ code: "NO_LINES" });
  const lineIds = detail.lines.filter(l => l.quantity === null || l.rateCents === null).map(l => l.id);
  if (lineIds.length) problems.push({ code: "UNPRICED_LINE", lineIds });
  if (detail.qboCustomerId === null) problems.push({ code: "CUSTOMER_NOT_LINKED" });
  if ((detail.preTaxTotalCents ?? detail.subtotalCents) === 0) problems.push({ code: "ZERO_TOTAL" });
  const warnings: InvoiceReadinessWarning[] = [];
  const differing = detail.lines.filter(l => l.resolvedRateCents != null && l.rateCents !== l.resolvedRateCents).map(l => l.id);
  if (differing.length) warnings.push({ code: "RATE_DIFFERS_FROM_CONTRACT", lineIds: differing });
  if (detail.laborDiscountNoLaborLines) warnings.push({ code: "LABOR_DISCOUNT_NO_LABOR_LINES" });
  if (detail.laborDiscountCapped || detail.totalDiscountCapped) warnings.push({ code: "DISCOUNT_CAPPED" });
  return { ready: problems.length === 0, problems, warnings };
}
