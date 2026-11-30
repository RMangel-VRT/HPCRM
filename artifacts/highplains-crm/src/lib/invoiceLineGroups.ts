import type { InvoiceCategory, InvoiceLineDto } from "@shared/schema";

/** Ticket and estimate source lines carry the draft's claim on its job; they can be edited but never deleted. */
export const isSourceLine = (l: Pick<InvoiceLineDto, "sourceType">) => l.sourceType === "ticket" || l.sourceType === "estimate_line";

/** Lines with any section label group by section (estimate invoices); all others group by category, matching the PDF. */
export const isSectioned = (lines: InvoiceLineDto[]) => lines.some((l) => !!l.sectionLabel);
const groupKey = (l: InvoiceLineDto, sectioned: boolean) => sectioned ? `section:${l.sectionLabel ?? ""}` : l.category;
export function groupLines(lines: InvoiceLineDto[]) {
  const sectioned = isSectioned(lines);
  const groups: { key: string; category: InvoiceCategory; section: string | null; lines: InvoiceLineDto[] }[] = [];
  for (const l of [...lines].sort((a, b) => a.displayOrder - b.displayOrder)) {
    const key = groupKey(l, sectioned);
    const g = groups.find((x) => x.key === key);
    if (g) g.lines.push(l); else groups.push({ key, category: l.category, section: sectioned ? (l.sectionLabel ?? "") : null, lines: [l] });
  }
  return groups;
}
