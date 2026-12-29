import type { StatementBranch } from "@workspace/db/statement-contracts";

export const branchCode = (text: string, atStart = false) =>
  (atStart ? /^\s*(FB\d[0-9A-F])\b/i : /\b(FB\d[0-9A-F])\b/i).exec(text)?.[1].toUpperCase() ?? null;
export interface BranchInput {
  prefix: string; totalCents: number; workLocation: string; branchCustomerName: string;
  lines: { description: string; amountCents: number }[];
}
/** Display only. No billing allocations, invoice writes or branch reparenting.
 * Tax/discount differences remain explicitly Unassigned rather than being prorated. */
export function statementBranches(invoices: BranchInput[], branchNames: Map<string, string> = new Map()) {
  const branches = new Map<string, StatementBranch>(); let unassignedCount = 0;
  const add = (code: string | null, kind: "maintenanceCents" | "irrigationCents" | "projectsCents", cents: number) => {
    if (!code) unassignedCount++;
    const key = code ?? "unassigned";
    const row = branches.get(key) ?? { code: key, name: code ? branchNames.get(code) || code : "Unassigned",
      maintenanceCents: 0, irrigationCents: 0, projectsCents: 0, totalCents: 0 };
    row[kind] = sumCents([row[kind], cents]); row.totalCents = sumCents([row.totalCents, cents]); branches.set(key, row);
  };
  for (const invoice of invoices) {
    if (invoice.prefix === "SN") continue; // Never invent a PNC snow allocation.
    if (invoice.prefix === "PR") { add(branchCode(invoice.workLocation) ?? branchCode(invoice.branchCustomerName), "projectsCents", invoice.totalCents); continue; }
    const kind = invoice.prefix === "MA" ? "maintenanceCents" : "irrigationCents";
    for (const line of invoice.lines) {
      add(branchCode(line.description, invoice.prefix === "MA") ??
        (invoice.prefix === "external" ? branchCode(invoice.branchCustomerName) : null), kind, line.amountCents);
    }
    const remainder = sumCents([invoice.totalCents, -sumCents(invoice.lines.map(l => l.amountCents))]);
    if (remainder || !invoice.lines.length) add(null, kind, remainder);
  }
  return { branches: [...branches.values()].sort((a, b) => a.code === "unassigned" ? 1 : b.code === "unassigned" ? -1 : a.code.localeCompare(b.code, undefined, { numeric: true })),
    unassignedCount };
}
export function sumCents(values: number[]) {
  const sum = values.reduce((s, v) => {
    if (!Number.isSafeInteger(v)) throw new RangeError("Invalid cents");
    return s + BigInt(v);
  }, 0n);
  if (sum > BigInt(Number.MAX_SAFE_INTEGER) || sum < BigInt(Number.MIN_SAFE_INTEGER)) throw new RangeError("Amount out of range");
  return Number(sum);
}
