import { calculateExtendedCents, normalizeQuantity } from "./estimateMath";
import { invoiceGoodsTotalCents } from "@workspace/db/invoice-contracts";

export interface ChangeLine {
  id: string; sectionName: string; name: string; unit: string;
  quantity: string | null; rateCents: number | null; amountCents: number | null;
}
const key = (l: ChangeLine) => JSON.stringify([l.sectionName, l.name, l.unit, l.rateCents]);
function hundredths(quantity: string | null): bigint {
  if (quantity == null) return 0n;
  const [whole, fraction = ""] = normalizeQuantity(quantity).split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}
/** Aggregate duplicate match keys, then consume quantities in stable new-line order.
 * Full new lines preserve accepted extended cents, including legacy rounding. */
export function changeOrderLines(accepted: ChangeLine[], billed: ChangeLine[]) {
  const remaining = new Map<string, bigint>();
  for (const line of billed) remaining.set(key(line), (remaining.get(key(line)) ?? 0n) + hundredths(line.quantity));
  return accepted.flatMap(line => {
    const before = remaining.get(key(line)) ?? 0n;
    const quantity = hundredths(line.quantity);
    remaining.set(key(line), before > quantity ? before - quantity : 0n);
    if (quantity <= before) return [];
    const delta = quantity - before;
    const added = before > 0n || billed.some(b => key(b) === key(line));
    const text = `${delta / 100n}.${String(delta % 100n).padStart(2, "0")}`;
    return [{ ...line, quantity: text, added,
      amountCents: delta === quantity ? line.amountCents : line.rateCents == null ? null : calculateExtendedCents(text, line.rateCents) }];
  });
}
export function changeOrderDifference(total: number, billed: { preTaxTotalCents: number; fuelSurchargeCents?: number }[]) {
  const amount = BigInt(total) - billed.reduce((sum, i) => sum + BigInt(invoiceGoodsTotalCents(i)), 0n);
  if (amount > 2147483647n || amount < -2147483648n) throw new RangeError("Amount out of range");
  return Number(amount);
}
export function increasedDiscount(frozen: number | null, billed: number[]) {
  const delta = BigInt(frozen ?? 0) - billed.reduce((s, n) => s + BigInt(n), 0n);
  return delta > 0n ? Number(delta) : 0;
}
