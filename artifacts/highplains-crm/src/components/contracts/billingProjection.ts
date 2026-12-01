/**
 * CI2: shared dated-month read projection of a season's billing rows.
 * Used by the Billing section (month-by-month table, bars, next bill) and
 * intended for the CI3 "Next bill" tile. Pure: no React, no Date-in-local-time.
 */
import type { DetailTerm, TermBillingRow, TermInvoiceRef } from "./contractTypes";

export type MonthKey = string; // "YYYY-MM"

export const monthKey = (d: string): MonthKey => d.slice(0, 7);
export const monthStart = (k: MonthKey) => `${k}-01`;
export function addMonthKey(k: MonthKey, n: number): MonthKey {
  const [y, m] = k.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}
export const monthDiff = (a: MonthKey, b: MonthKey) => {
  const [ay, am] = a.split("-").map(Number), [by, bm] = b.split("-").map(Number);
  return (by - ay) * 12 + bm - am;
};
/** Months from a through b inclusive. */
export function monthRange(a: MonthKey, b: MonthKey): MonthKey[] {
  const n = monthDiff(a, b);
  return n < 0 ? [] : Array.from({ length: Math.min(n + 1, 240) }, (_, i) => addMonthKey(a, i));
}
/** Mondays in a calendar month (the "weeks in each month" count). */
export function mondaysIn(k: MonthKey): number {
  const [y, m] = k.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  let n = 0;
  for (let d = 0; d < days; d++) if ((firstDow + d) % 7 === 1) n++;
  return n;
}

export interface ProjectionLine { name: string; fee: boolean; yearCents: number }
export interface ProjectionMonth {
  key: MonthKey;
  /** Contract-year index (0-based) this month belongs to. */
  year: number;
  /** Outside the season window (CI1 excluded rows): shown, never billed. */
  outside: boolean;
  amounts: Record<string, number>;
  totalCents: number;
  invoice: TermInvoiceRef | null;
  invoices: TermInvoiceRef[];
  past: boolean;
  current: boolean;
}
export interface ContractYear { index: number; from: MonthKey; through: MonthKey }
export interface BillingProjection {
  lines: ProjectionLine[];
  months: ProjectionMonth[];
  years: ContractYear[];
  seasonMonths: MonthKey[];
  todayMonth: MonthKey;
  nextBill: ProjectionMonth | null;
  /** Months (in season) that carry a live invoice on any line. */
  invoiced: Set<MonthKey>;
  /** Last billed in-season month for each line. */
  lastMonthOf: Record<string, MonthKey | undefined>;
}

const rowName = (r: TermBillingRow) => r.component.trim();

export function projectBilling(term: Pick<DetailTerm, "startDate" | "endDate" | "billingMonths"> &
  Partial<Pick<DetailTerm, "paymentPattern" | "paymentSchedule">>, today: string): BillingProjection {
  const start = monthKey(term.startDate), end = monthKey(term.endDate);
  const seasonMonths = monthRange(start, end);
  const todayMonth = monthKey(today);
  const inSeason = new Set(seasonMonths);
  const rows = term.billingMonths;
  const extra = rows.filter(r => r.excludedFromBilling || !inSeason.has(monthKey(r.month))).map(r => monthKey(r.month));
  const keys = [...new Set([...seasonMonths, ...extra])].sort();
  const yearCount = Math.max(1, Math.ceil(seasonMonths.length / 12));
  const names: string[] = [];
  const fee: Record<string, boolean> = {};
  for (const r of rows) {
    const n = rowName(r);
    if (!names.includes(n)) names.push(n);
    if (r.isFee) fee[n] = true;
  }
  if (term.paymentSchedule !== "explicit") for (const line of term.paymentPattern ?? []) {
    if (!names.includes(line.component)) names.push(line.component);
    if (line.fee) fee[line.component] = true;
  }
  const months: ProjectionMonth[] = keys.map(key => {
    const here = rows.filter(r => monthKey(r.month) === key);
    const outside = here.length > 0 && here.every(r => r.excludedFromBilling ||
      (!inSeason.has(key) && r.excludedFromBilling !== false));
    const amounts: Record<string, number> = {};
    for (const r of here) amounts[rowName(r)] = (amounts[rowName(r)] ?? 0) + r.amountCents;
    const invoice = here.find(r => r.invoice)?.invoice ?? null;
    const invoices = [...new Map(here.flatMap(r => r.invoice ? [[r.invoice.id, r.invoice] as const] : [])).values()];
    const offset = monthDiff(start, key);
    return {
      key, year: Math.min(yearCount - 1, Math.max(0, Math.floor(offset / 12))), outside, amounts,
      totalCents: Object.values(amounts).reduce((s, n) => s + n, 0), invoice, invoices,
      past: key < todayMonth, current: key === todayMonth,
    };
  });
  const billed = months.filter(m => !m.outside);
  const lines = names.map(name => ({
    name, fee: !!fee[name],
    yearCents: term.paymentSchedule !== "explicit" && term.paymentPattern != null
      ? (term.paymentPattern.find(l => l.component === name)?.months ?? []).reduce((s, m) => s + m.amountCents, 0)
      : billed.filter(m => m.key >= start && m.key < addMonthKey(start, 12)).reduce((s, m) => s + (m.amounts[name] ?? 0), 0),
  }));
  const years = Array.from({ length: yearCount }, (_, i) => ({
    index: i, from: addMonthKey(start, i * 12), through: i === yearCount - 1 ? end : addMonthKey(start, i * 12 + 11),
  }));
  const lastMonthOf: Record<string, MonthKey | undefined> = {};
  for (const m of billed) for (const n of Object.keys(m.amounts)) lastMonthOf[n] = m.key;
  return {
    lines, months, years, seasonMonths, todayMonth,
    nextBill: billed.find(m => monthStart(m.key) >= today && m.totalCents > 0) ?? null,
    invoiced: new Set(billed.filter(m => m.invoice).map(m => m.key)),
    lastMonthOf,
  };
}

/** Line invoiced months for one component. */
export function invoicedMonthsOf(term: Pick<DetailTerm, "billingMonths">, component: string): MonthKey[] {
  return term.billingMonths.filter(r => !r.excludedFromBilling && r.invoice && rowName(r) === component).map(r => monthKey(r.month));
}

export type AmountMode = "flat" | "weekly";
export type Spread = "even" | "weeks";
export interface AmountInput { mode: AmountMode; amountCents: number; units: number; rateCents: number; spread: Spread }

/** Per-month cents for a charge over the given months, mirroring the server's rules. */
export function chargeAmounts(a: AmountInput, months: MonthKey[]): number[] {
  if (a.mode === "flat" && (!Number.isSafeInteger(a.amountCents) || a.amountCents < 0)) return months.map(() => 0);
  if (a.mode === "weekly" && (!Number.isSafeInteger(a.units) || !Number.isSafeInteger(a.rateCents) ||
    a.units < 1 || a.rateCents < 0)) return months.map(() => 0);
  return months.map(k => a.mode === "flat" ? a.amountCents
    : a.spread === "even" ? Number((BigInt(a.units) * BigInt(a.rateCents) * 52n + 6n) / 12n)
    : Number(BigInt(a.units) * BigInt(a.rateCents) * BigInt(mondaysIn(k))));
}

/** Request body fields for the amount part of charges and charges/change. */
export function amountBody(a: AmountInput): Record<string, unknown> {
  return a.mode === "flat" ? { mode: "flat", amountCents: a.amountCents }
    : { mode: "weekly", units: a.units, rateCents: a.rateCents, spread: a.spread };
}

/** Invoiced months inside [from, through]. */
export const invoicedIn = (invoiced: Set<MonthKey>, from: MonthKey, through: MonthKey) =>
  monthRange(from, through).filter(k => invoiced.has(k));
