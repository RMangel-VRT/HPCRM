import type { InvoiceLineDto } from "@workspace/db/invoice-contracts";
type Line = Pick<InvoiceLineDto, "id" | "category" | "description" | "sectionLabel" | "displayOrder" | "quantity" | "unit" | "rateCents" | "amountCents"> & Partial<Pick<InvoiceLineDto, "detail">>;
const facts = (l: Line) => JSON.stringify([l.category, l.description, l.detail ?? null, l.sectionLabel, l.displayOrder, l.quantity, l.unit, l.rateCents, l.amountCents]);
export function invoiceRevisionDiff(before: Line[], after: Line[], ids: Record<string, string>, beforeCents: number, afterCents: number) {
  const current = new Map(after.map(l => [l.id, l]));
  let removed = 0, changed = 0;
  for (const line of before) {
    const copy = current.get(ids[line.id]);
    if (!copy) removed++;
    else if (facts(line) !== facts(copy)) changed++;
  }
  const copied = new Set(Object.values(ids));
  return { added: after.filter(l => !copied.has(l.id)).length, removed, changed, beforeCents, afterCents };
}
