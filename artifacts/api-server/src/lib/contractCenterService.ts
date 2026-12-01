import { z } from "zod/v4";
import type { AgreementTerm, RateCardItem, TermRate, TermBillingMonth, AgreementLine } from "@workspace/db";
import { SCOPE_CATALOG } from "../shared/contractCatalog";
import { addCalendarDays, companyToday } from "./companyDay";
import { isNotRenewing, NON_RENEWAL_REASONS } from "../shared/contractCatalog";
export { isNotRenewing } from "../shared/contractCatalog";
import { contractState, RENEWAL_WINDOW_DAYS } from "./contractState";
export { contractState, RENEWAL_WINDOW_DAYS } from "./contractState";

export class ContractCenterError extends Error {
  constructor(public status: number, message: string, public allowed?: string[]) { super(message); }
}
export const cents = z.number().int().min(0).max(2147483647);
const optionalText = z.string().max(10000).nullable().optional();
const calendar = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => {
  try { return addCalendarDays(v, 0) === v; } catch { return false; }
}, "Invalid calendar date");
export const nonRenewalSchema = z.object({
  decidedOn: calendar.refine(value => value <= companyToday(), "Decision date cannot be in the future"),
  reason: z.enum(NON_RENEWAL_REASONS),
  competitor: z.string().trim().max(120).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  deactivateCustomer: z.boolean(),
}).strict();
export const termFieldsSchema = z.object({
  seasonLabel: z.string().trim().min(1).max(100), startDate: calendar, endDate: calendar,
  legalName: optionalText, managingAgentName: optionalText, projectContact: optionalText,
  contactPhone: optionalText, contactEmail: optionalText, projectAddress: optionalText,
  snowTriggers: optionalText, po: optionalText, notes: optionalText,
  snowWalksInches: z.preprocess(v => v === "" ? null : v, z.number().min(0).max(48).nullable().optional()),
  snowDrivesInches: z.preprocess(v => v === "" ? null : v, z.number().min(0).max(48).nullable().optional()),
  snowPricing: z.preprocess(v => v === "" || v === null ? undefined : v,
    z.enum(["time_and_materials", "flat_rate"]).optional()),
  snowFlatPriceCents: cents.nullable().optional(),
  needsReview: z.boolean().optional(),
});
export const scopeSchema = z.array(z.object({
  serviceKey: z.string().min(1), included: z.boolean(),
  quantity: z.number().int().min(0).max(2147483647).nullable().optional(), unit: optionalText,
  monthSpread: z.array(z.number().int().min(0).max(2147483647)).length(12).nullable().optional(),
  details: z.record(z.string(), z.unknown()).optional(), priceCents: cents.nullable().optional(), notes: optionalText,
})).max(500);
export const ratesSchema = z.array(z.object({
  rateKey: z.string().min(1).max(100), priceCents: cents.nullable().optional(),
  priceText: optionalText, minimum: optionalText, label: z.string().trim().min(1).optional(),
  unit: z.string().trim().min(1).optional(), category: z.string().trim().min(1).optional(),
  line: z.enum(["landscape", "irrigation", "snow", "general"]).optional(),
})).max(500);
export const paymentsSchema = z.array(z.object({
  component: z.string().trim().min(1).max(150),
  fee: z.boolean().default(false),
  months: z.array(z.object({ month: z.number().int().min(1).max(12), amountCents: cents })).max(12),
})).max(100);
export type Payments = z.input<typeof paymentsSchema>;
export const explicitPaymentsSchema = z.object({
  schedule: z.literal("explicit"),
  rows: z.array(z.object({
    component: z.string().trim().min(1).max(150),
    month: calendar.refine(v => v.endsWith("-01"), "Payment date must be the first of a month"),
    amountCents: cents, fee: z.boolean().default(false),
  })).max(6000),
  allowPreStart: z.boolean().optional(),
}).strict();
export const paymentInputSchema = z.union([paymentsSchema, explicitPaymentsSchema]);
export type PaymentInput = z.input<typeof paymentInputSchema>;
export type BillingRow = { component: string; month: string; amountCents: number; isFee?: boolean };
export const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
export const monthAt = (index: number) => `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, "0")}-01`;
export function validateExplicitWindow(rows: BillingRow[], start: string, end: string, allowPreStart = false,
  previousStart?: string) {
  validateDates(start, end);
  const lower = monthIndex(start);
  const invalid = rows.filter(r => r.month > end || (monthIndex(r.month) < lower &&
    (!allowPreStart || monthIndex(r.month) < lower - 2 ||
      (previousStart !== undefined && (lower > monthIndex(previousStart) || monthIndex(r.month) >= monthIndex(previousStart))))));
  if (invalid.length) throw new ContractCenterError(400,
    `Payments outside the allowed term window: ${invalid.map(r => `${r.component} ${r.month}`).join(", ")}. Edit the schedule first; pre-start rows require explicit authorization.`);
}
export function preparePayments(input: PaymentInput, start: string, end: string, line: AgreementLine, snowPricing?: string | null) {
  const parsed = paymentInputSchema.parse(input);
  if (Array.isArray(parsed)) {
    const summary = paymentSummary(parsed, line, snowPricing);
    return { rows: expandPayments(parsed, start, end), paymentSchedule: "pattern" as const,
      paymentPattern: parsed, annualPriceCents: summary.annualPriceCents, billingType: summary.billingType, preStart: false };
  }
  const flags = new Map<string, boolean>();
  for (const row of parsed.rows) {
    if (flags.has(row.component) && flags.get(row.component) !== row.fee)
      throw new ContractCenterError(400, `Mixed fee flags for payment component ${row.component}`);
    flags.set(row.component, row.fee);
  }
  unique(parsed.rows.map(r => `${r.component}\0${r.month}`), "payment component/month");
  const rows = parsed.rows.map(({ fee, ...r }) => ({ ...r, isFee: fee }));
  validateExplicitWindow(rows, start, end, parsed.allowPreStart);
  const firstYear = rows.filter(r => monthIndex(r.month) >= monthIndex(start) && monthIndex(r.month) < monthIndex(start) + 12);
  const summary = paymentSummary(recoverPayments(firstYear), line, snowPricing);
  // Snow validation must cover all years, not only the annual reporting window.
  paymentSummary(recoverPayments(rows), line, snowPricing);
  const annualPriceCents = line === "snow" && snowPricing === "time_and_materials" ? null :
    rows.some(r => !r.isFee) ? firstYear.filter(r => !r.isFee).reduce((n, r) => n + r.amountCents, 0) : null;
  if (annualPriceCents !== null) cents.parse(annualPriceCents);
  return { rows, paymentSchedule: "explicit" as const, paymentPattern: null, annualPriceCents,
    billingType: summary.billingType, preStart: rows.some(r => r.month < start.slice(0, 7) + "-01") };
}
/** Read-only projection: never persist fee or full-term totals. Preserve unknown legacy annual values. */
export function seasonPaymentSummary(term: { startDate: string; endDate: string; paymentSchedule?: string;
  paymentPattern?: Payments | null; annualPriceCents: number | null; line: AgreementLine; snowPricing?: string | null }, rows: BillingRow[]) {
  const explicit = term.paymentSchedule === "explicit";
  const annualRows = explicit ? rows.filter(r => monthIndex(r.month) >= monthIndex(term.startDate) &&
    monthIndex(r.month) < monthIndex(term.startDate) + 12) : rows;
  const annual = paymentSummary(!explicit && term.paymentPattern != null ? term.paymentPattern : recoverPayments(annualRows), term.line, term.snowPricing);
  const feesAnnualCents = annual.feesAnnualCents;
  const contractRows = rows.filter(r => !r.isFee);
  const contractTotalCents = term.annualPriceCents === null ? null :
    !explicit && inclusiveMonths(term.startDate, term.endDate) <= 12 ? term.annualPriceCents :
      contractRows.reduce((n, r) => n + r.amountCents, 0);
  return { feesAnnualCents, contractTotalCents, durationMonths: inclusiveMonths(term.startDate, term.endDate) };
}
export const createContractSchema = z.object({
  agreementId: z.string().trim().min(1).optional(),
  separateReason: z.string().trim().max(200).optional(),
  bidTicketId: z.string().min(1).optional(),
  customerId: z.string().min(1), line: z.enum(["landscape", "snow", "both"]),
  form: z.enum(["ours", "theirs"]), propertyManagementCompanyId: z.string().min(1).nullable().optional(),
  term: termFieldsSchema, scope: scopeSchema, rates: ratesSchema, payments: paymentInputSchema,
});
export const renewSchema = z.object({
  rebuildSchedule: z.boolean().optional(),
  paymentFees: z.array(z.object({ component: z.string().trim().min(1).max(150), fee: z.boolean() })).max(100).optional(),
  increasePct: z.number().min(-50).max(100).optional(),
  targetAnnualCents: cents.optional(),
  laterYearPcts: z.array(z.number().min(-50).max(100)).max(4).default([]),
  line: z.enum(["landscape", "snow", "both"]).optional(),
  form: z.enum(["ours", "theirs"]).optional(),
  rates: z.union([z.literal("carry"), ratesSchema]).optional(),
  scope: z.enum(["carry", "standard"]).default("carry"),
  roundTo: z.enum(["dollar", "twelve"]), dryRun: z.boolean().default(false),
}).refine(b => (b.increasePct === undefined) !== (b.targetAnnualCents === undefined),
  { message: "Give either an increase or a new annual price" });
export function inclusiveMonths(start: string, end: string): number {
  const [sy, sm] = start.split("-").map(Number), [ey, em] = end.split("-").map(Number);
  return (ey - sy) * 12 + em - sm + 1;
}
export function validateDates(start: string, end: string): void {
  calendar.parse(start); calendar.parse(end);
  if (start > end || Number(start.slice(0, 4)) < 2000 || inclusiveMonths(start, end) > 60)
    throw new ContractCenterError(400, "Contract dates must start in 2000 or later, end on or after the start, and span at most 60 calendar months");
}
function unique(values: string[], what: string) {
  if (new Set(values).size !== values.length) throw new ContractCenterError(400, `Duplicate ${what}`);
}
export function validatePayments(input: Payments): Payments {
  const payments = paymentsSchema.parse(input);
  unique(payments.map(p => p.component), "payment component");
  payments.forEach(p => unique(p.months.map(m => String(m.month)), "payment month"));
  return payments;
}
export function expandPayments(input: Payments, start: string, end: string) {
  validateDates(start, end);
  const payments = validatePayments(input);
  const [year, month] = start.split("-").map(Number);
  const rows: BillingRow[] = [];
  for (const p of payments) {
    const amounts = new Map(p.months.map(m => [m.month, m.amountCents]));
    for (let offset = 0; offset < inclusiveMonths(start, end); offset++) {
      const index = year * 12 + month - 1 + offset, m = index % 12 + 1;
      const amountCents = amounts.get(m);
      if (amountCents) rows.push({ component: p.component, month: `${Math.floor(index / 12)}-${String(m).padStart(2, "0")}-01`, amountCents, isFee: p.fee ?? false });
    }
  }
  return rows;
}
export function recoverPayments(rows: BillingRow[]): Payments {
  const patterns = new Map<string, Map<number, number>>();
  const fees = new Map<string, boolean>();
  for (const row of [...rows].sort((a, b) => a.month.localeCompare(b.month))) {
    if (fees.has(row.component) && fees.get(row.component) !== !!row.isFee)
      throw new ContractCenterError(400, `Mixed fee flags for payment component ${row.component}`);
    fees.set(row.component, !!row.isFee);
    const key = row.component ?? "Contract", month = Number(row.month.slice(5, 7));
    if (!patterns.has(key)) patterns.set(key, new Map());
    const pattern = patterns.get(key)!;
    if (!pattern.has(month)) pattern.set(month, row.amountCents);
  }
  return [...patterns].map(([component, amounts]) => ({ component, ...(fees.get(component) ? { fee: true } : {}),
    months: [...amounts].sort(([a], [b]) => a - b).map(([month, amountCents]) => ({ month, amountCents })) }));
}
export function paymentSummary(payments: Payments, line: AgreementLine, snowPricing?: string | null) {
  payments = validatePayments(payments);
  const feesAnnualCents = payments.filter(p => p.fee).reduce((sum, p) => sum + p.months.reduce((n, m) => n + m.amountCents, 0), 0);
  payments = payments.filter(p => !p.fee);
  const annualPriceCents = payments.length ? payments.reduce((sum, p) => sum + p.months.reduce((n, m) => n + m.amountCents, 0), 0) : null;
  if (annualPriceCents !== null) cents.parse(annualPriceCents);
  if (line === "snow" && snowPricing === "time_and_materials" && payments.some(p => p.months.some(m => m.amountCents)))
    throw new ContractCenterError(400, "Snow time-and-materials terms cannot have payments");
  const equal = payments.length === 1 && payments[0].months.length === 12 && new Set(payments[0].months.map(m => m.amountCents)).size === 1;
  return { feesAnnualCents, annualPriceCents: line === "snow" && snowPricing === "time_and_materials" ? null : annualPriceCents,
    billingType: line === "snow" && snowPricing === "time_and_materials"
    ? "time_and_materials" as const : equal ? "equal_monthly" as const : "monthly_variable" as const };
}
export function validateSnow(line: AgreementLine, term: { snowPricing?: string | null; snowFlatPriceCents?: number | null }) {
  if (line === "landscape") {
    if (term.snowPricing != null || term.snowFlatPriceCents != null) throw new ContractCenterError(400, "Landscape terms cannot have snow pricing");
  } else {
    if (!["time_and_materials", "flat_rate"].includes(term.snowPricing ?? "")) throw new ContractCenterError(400, "Snow pricing is required");
    if (term.snowPricing === "flat_rate") cents.parse(term.snowFlatPriceCents);
    else if (term.snowFlatPriceCents != null) throw new ContractCenterError(400, "Flat snow price is only allowed for flat-rate snow");
  }
}
export function buildScope(input: z.infer<typeof scopeSchema>, line: AgreementLine) {
  const scope = scopeSchema.parse(input); unique(scope.map(s => s.serviceKey), "scope key");
  return scope.map((s, i) => {
    const index = SCOPE_CATALOG.findIndex(c => c.key === s.serviceKey), catalog = SCOPE_CATALOG[index];
    if (!catalog && (!s.serviceKey.startsWith("other:") || typeof s.details?.label !== "string" || !s.details.label.trim()))
      throw new ContractCenterError(400, "Unknown scope key or missing custom scope label");
    return { ...s, details: s.details ?? {}, line: catalog?.line ?? (line === "snow" ? "snow" as const : "landscape" as const),
      sortOrder: index < 0 ? SCOPE_CATALOG.length + i : index };
  }).sort((a, b) => a.sortOrder - b.sortOrder);
}
export function applies(line: AgreementLine, rateLine: string) {
  return line === "both" || rateLine === "general" || (line === "snow" ? rateLine === "snow" : ["landscape", "irrigation"].includes(rateLine));
}
type StoredRateCommitment = Pick<TermRate, "rateKey" | "label" | "unit" | "category" | "line" | "minimum" | "priceCents" | "priceText">;
export function snapshotRates(card: RateCardItem[], input: z.infer<typeof ratesSchema>, line: AgreementLine,
  existing: readonly StoredRateCommitment[] = []) {
  const rates = ratesSchema.parse(input); unique(rates.map(r => r.rateKey), "rate key");
  return rates.map((r, sortOrder) => {
    const standard = card.find(c => c.rateKey === r.rateKey);
    if (standard && !standard.active) {
      // A locked season may already own a retired commitment. Keeping it is not
      // selecting an inactive card default: retain only its exact agreed values.
      const before = existing.find(old => old.rateKey === r.rateKey);
      const fields = ["label", "unit", "category", "line", "minimum", "priceCents", "priceText"] as const;
      if (!before || !applies(line, before.line) || fields.some(key => r[key] !== undefined && r[key] !== before[key]))
        throw new ContractCenterError(400, "Rate is inactive; it may only be retained unchanged from this season");
      return { rateKey: before.rateKey, label: before.label, unit: before.unit, category: before.category, line: before.line,
        minimum: before.minimum, priceCents: before.priceCents, priceText: before.priceText,
        cardPriceCents: standard.priceCents, cardPriceText: standard.priceText, sortOrder };
    }
    if (standard && (!standard.active || !applies(line, standard.line)))
      throw new ContractCenterError(400, "Rate is inactive or does not apply to this contract");
    if (!standard && (!r.label || !r.unit || !r.category || !r.line))
      throw new ContractCenterError(400, "Custom rates require label, unit, category and line");
    return { rateKey: r.rateKey, label: r.label ?? standard!.label, unit: r.unit ?? standard!.unit,
      category: r.category ?? standard!.category, line: r.line ?? standard!.line,
      minimum: r.minimum === undefined ? standard?.minimum ?? null : r.minimum,
      priceCents: r.priceCents === undefined ? standard?.priceCents ?? null : r.priceCents,
      priceText: r.priceText === undefined ? standard?.priceText ?? null : r.priceText,
      cardPriceCents: standard?.priceCents ?? null, cardPriceText: standard?.priceText ?? null, sortOrder };
  });
}
type StatusTerm = Pick<AgreementTerm, "id" | "status" | "startDate" | "endDate" | "renewedFromTermId"> & { nonRenewalOn?: string | null; endedEarlyOn?: string | null };
export function displayStatus(term: StatusTerm, terms: StatusTerm[] = [], today = companyToday()) {
  if (term.endedEarlyOn && ["signed", "active", "renewed"].includes(term.status)) return "ended_early";
  const signedRenewal = terms.some(t => t.renewedFromTermId === term.id && ["signed", "active", "renewed"].includes(t.status));
  if (isNotRenewing(term) && ["signed", "active", "renewed"].includes(term.status) && term.endDate < today && !signedRenewal) return "lost";
  if (["signed", "active", "renewed"].includes(term.status) && term.endDate < today && !signedRenewal) return "expired";
  if (["signed", "renewed"].includes(term.status) && term.startDate <= today && today <= term.endDate) return "active";
  if (term.status === "signed" && term.startDate <= today) return "active";
  return term.status;
}
export function selectRenewalSource<T extends StatusTerm>(terms: T[]): T | undefined {
  // Pending renewals are shown separately, never replacing their source on the board.
  return [...terms].filter(t => t.status !== "cancelled" && !(t.renewedFromTermId && ["draft", "sent", "lost"].includes(t.status)))
    .sort(compareTermPriority)[0];
}
export function compareTermPriority(a: Pick<AgreementTerm, "startDate" | "id">, b: Pick<AgreementTerm, "startDate" | "id">) {
  return b.startDate.localeCompare(a.startDate) || b.id.localeCompare(a.id);
}
export const IN_EFFECT_TERM_STATUSES = ["signed", "active", "renewed"] as const;

export function isTermInEffect(t: Pick<AgreementTerm, "status" | "startDate" | "endDate">, today = companyToday()) {
  return IN_EFFECT_TERM_STATUSES.some(status => status === t.status) && t.startDate <= today && today <= t.endDate;
}
/** Pricing must never use the display selector's historical/future fallback. */
export function selectInEffectTerm<T extends StatusTerm>(terms: T[], today = companyToday()): T | undefined {
  return terms.filter(t => isTermInEffect(t, today)).sort(compareTermPriority)[0];
}
/** Display the in-effect season, independently of the final season used by Renew. */
export function selectCurrent<T extends StatusTerm>(terms: T[], today = companyToday()): T | undefined {
  const inEffect = terms.filter(t => isTermInEffect(t, today));
  return selectRenewalSource(inEffect) ?? selectRenewalSource(terms);
}
export function renewalDue(term: StatusTerm, terms: StatusTerm[] = [], today = companyToday()) {
  const projection = contractState(terms.some(t => t.id === term.id) ? terms : [...terms, term], today);
  return projection.state === "renewal_due";
}
export function allowedMoves(status: string, renewal: boolean, isBid = false) {
  const moves: Record<string, string[]> = { draft: ["sent", "cancelled"], sent: ["signed", "draft", "lost"], signed: ["cancelled"], active: ["cancelled"] };
  return [...new Set([...(moves[status] ?? []), ...((renewal || isBid) && ["draft", "sent"].includes(status) ? ["lost"] : [])])];
}
export function assertMove(term: Pick<AgreementTerm, "status" | "renewedFromTermId"> & { bidTicketId?: string | null }, to: string) {
  const allowed = allowedMoves(term.status, !!term.renewedFromTermId, !!term.bidTicketId);
  if (!allowed.includes(to)) throw new ContractCenterError(409, `Invalid status move; allowed: ${allowed.join(", ") || "none"}`, allowed);
}
export function isTermEditable(term: { status: string; endDate: string }, today = companyToday()) {
  return ["draft", "sent"].includes(term.status) ||
    (["signed", "active", "renewed"].includes(term.status) && term.endDate >= today);
}
export function assertEditable(term: { status: string; endDate: string }, today = companyToday()) {
  if (!isTermEditable(term, today)) throw new ContractCenterError(409,
    ["lost", "cancelled"].includes(term.status) ? "Closed season, read only" : "Past season, read only");
}
/** Undefined means no header; an empty or malformed header is never an ordinary edit. */
export function correctionReason(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  let reason: string;
  try { reason = decodeURIComponent(header).trim(); }
  catch { throw new ContractCenterError(400, "Invalid correction reason encoding"); }
  if (reason.length < 5 || reason.length > 500)
    throw new ContractCenterError(400, "Correction reason must be 5–500 characters");
  return reason;
}
export function assertCorrectable(term: { status: string; endDate: string },
  user: { accessRole: string }, reason: string, today = companyToday()) {
  if (user.accessRole !== "admin")
    throw new ContractCenterError(403, "Only an admin can correct a past season.");
  if (reason.trim().length < 5 || reason.trim().length > 500)
    throw new ContractCenterError(400, "Correction reason must be 5–500 characters");
  if (["lost", "cancelled"].includes(term.status))
    throw new ContractCenterError(409, "Closed season, read only");
  if (isTermEditable(term, today))
    throw new ContractCenterError(409, "This season can be edited normally");
  if (!["signed", "active", "renewed"].includes(term.status) || term.endDate >= today)
    throw new ContractCenterError(409, "Past season correction is not available");
}
export function assertCorrectionDates(
  term: { id: string; seasonLabel: string; startDate: string; endDate: string; nonRenewalReason?: string | null },
  next: { seasonLabel: string; startDate: string; endDate: string },
  seasons: { id: string; seasonLabel: string; status: string; startDate: string; endDate: string }[],
) {
  if (term.startDate === next.startDate && term.endDate === next.endDate) return;
  if (term.nonRenewalReason)
    throw new ContractCenterError(409, `Undo Not renewing on ${term.seasonLabel} before changing its dates.`);
  assertSeasonDates({ ...next, id: term.id, status: "active" }, seasons);
}
export function assertSeasonDates(
  next: { id?: string; seasonLabel: string; status: string; startDate: string; endDate: string },
  seasons: { id: string; seasonLabel: string; status: string; startDate: string; endDate: string }[],
) {
  if (!["draft", "sent", ...IN_EFFECT_TERM_STATUSES].includes(next.status)) return;
  const overlap = seasons.find(t => t.id !== next.id && ["draft", "sent", ...IN_EFFECT_TERM_STATUSES].includes(t.status)
    && next.startDate <= t.endDate && next.endDate >= t.startDate);
  if (overlap) throw new ContractCenterError(409,
    `${next.seasonLabel} would overlap ${overlap.seasonLabel} (${overlap.startDate} – ${overlap.endDate}).`);
}
export function increasedPayments(payments: Payments, pct: number, roundTo: "dollar" | "twelve"): Payments {
  return validatePayments(payments).map(p => {
    if (p.fee) return p;
    const months = p.months.filter(m => m.amountCents > 0).sort((a, b) => a.month - b.month);
    const total = months.reduce((sum, m) => sum + m.amountCents, 0), increased = total * (100 + pct) / 100;
    const twelveUnits = increased / 1200;
    const target = roundTo === "dollar" ? Math.round(increased / 100) * 100
      : Math.ceil(twelveUnits - Number.EPSILON * Math.abs(twelveUnits)) * 1200;
    cents.parse(target);
    let allocated = 0;
    return { component: p.component, fee: false, months: months.map((m, i) => {
      const proposed = roundTo === "dollar" ? Math.round(m.amountCents * (100 + pct) / 10000) * 100 : Math.floor(target * m.amountCents / total);
      // Very small patterns can otherwise round earlier payments past the entire
      // annual total, making the reconciliation payment negative.
      const amountCents = i === months.length - 1 ? target - allocated : Math.min(proposed, target - allocated);
      allocated += amountCents; cents.parse(amountCents);
      return { month: m.month, amountCents };
    }) };
  });
}
export function renewalDates(term: Pick<AgreementTerm, "startDate" | "endDate">) {
  validateDates(term.startDate, term.endDate);
  const startDate = addCalendarDays(term.endDate, 1), date = new Date(`${startDate}T00:00:00Z`), day = date.getUTCDate();
  date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + inclusiveMonths(term.startDate, term.endDate));
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  const endDate = addCalendarDays(date.toISOString().slice(0, 10), -1);
  validateDates(startDate, endDate);
  const sy = startDate.slice(0, 4), ey = endDate.slice(0, 4);
  return { startDate, endDate, seasonLabel: sy === ey ? sy : `${sy}–${ey.slice(-2)}` };
}
export function renewalRates(old: TermRate[], card: RateCardItem[], line: AgreementLine) {
  const rates = [...old].sort((a, b) => a.sortOrder - b.sortOrder).filter(r => applies(line, r.line)).map((r, sortOrder) => {
    const standard = card.find(c => c.rateKey === r.rateKey);
    return { rateKey: r.rateKey, line: r.line, category: r.category, label: r.label, unit: r.unit,
      minimum: r.minimum, priceCents: r.priceCents, priceText: r.priceText, sortOrder,
      cardPriceCents: standard?.priceCents ?? null, cardPriceText: standard?.priceText ?? null };
  });
  return { rates, changes: rateChanges(old, rates).map(c => c.reason === "removed" ? c : { ...c, reason: "carried", fields: [] }) };
}

type StatedRate = Pick<TermRate, "rateKey" | "label" | "unit" | "line" | "category" | "minimum" | "priceCents" | "priceText" | "sortOrder">;
export function rateChanges(old: StatedRate[], rates: StatedRate[]) {
  const fields = ["label", "unit", "line", "category", "minimum", "priceCents", "priceText", "sortOrder"] as const;
  return [...rates.map(r => {
    const before = old.find(o => o.rateKey === r.rateKey);
    return { rateKey: r.rateKey, label: r.label, old: { priceCents: before?.priceCents ?? null, priceText: before?.priceText ?? null },
      new: { priceCents: r.priceCents, priceText: r.priceText },
      reason: !before ? "added" : fields.some(k => before[k] !== r[k]) ? "changed" : "carried",
      fields: before ? fields.filter(k => before[k] !== r[k]).map(k => ({ field: k, old: before[k], new: r[k] }))
        : fields.map(k => ({ field: k, old: null, new: r[k] })) };
  }), ...old.filter(o => !rates.some(r => r.rateKey === o.rateKey)).map(r => ({
    rateKey: r.rateKey, label: r.label, old: { priceCents: r.priceCents, priceText: r.priceText },
    new: { priceCents: null, priceText: null }, reason: "removed",
    fields: fields.map(k => ({ field: k, old: r[k], new: null })) }))];
}

/** Exact annual target, retaining every line/month's share of the original total. */
export function scaledPayments(input: Payments, target: number, roundTo: "dollar" | "twelve"): Payments {
  cents.parse(target);
  const fees = validatePayments(input).filter(p => p.fee);
  const payments = validatePayments(input).filter(p => !p.fee);
  const total = payments.reduce((n, p) => n + p.months.reduce((s, m) => s + m.amountCents, 0), 0);
  cents.parse(total);
  if (!total) {
    const share = Math.floor(target / 12);
    return [...fees, { component: "Grounds maintenance", months: Array.from({ length: 12 }, (_, i) =>
      ({ month: i + 1, amountCents: i === 11 ? target - share * 11 : share })) }];
  }
  const paid = payments.flatMap((p, pi) => p.months.filter(m => m.amountCents > 0)
    .sort((a, b) => a.month - b.month).map(m => ({ pi, ...m })));
  let allocated = 0;
  const result = payments.map(p => ({ component: p.component, months: [] as Payments[number]["months"] }));
  paid.forEach((m, i) => {
    // Products of two supported cent amounts exceed JS's exact integer range.
    const numerator = BigInt(target) * BigInt(m.amountCents), denominator = BigInt(total);
    const rounded = roundTo === "dollar"
      ? Number((numerator + denominator * 50n) / (denominator * 100n)) * 100
      : Number(numerator / denominator);
    const amountCents = i === paid.length - 1 ? target - allocated : Math.min(rounded, target - allocated);
    cents.parse(amountCents); allocated += amountCents;
    result[m.pi].months.push({ month: m.month, amountCents });
  });
  return validatePayments([...result, ...fees]);
}

/** Coverage changes run before repricing and are shared with explicit-source imports. */
export function renewalCoverage(source: Pick<AgreementTerm, "line" | "snowPricing" | "snowFlatPriceCents">,
  line: AgreementLine, input: Payments) {
  let payments = validatePayments(input);
  const addingSnow = source.line === "landscape" && line !== "landscape";
  const snowPricing = line === "landscape" ? null : addingSnow ? "time_and_materials" as const : source.snowPricing;
  const snowFlatPriceCents = line === "landscape" || addingSnow ? null : source.snowFlatPriceCents;
  if (line === "landscape") payments = payments.filter(p => p.fee || p.component !== "Snow");
  if (line === "snow") payments = payments.filter(p => p.fee || (snowPricing !== "time_and_materials" && p.component === "Snow"));
  return { payments, snowPricing, snowFlatPriceCents };
}

type SetTerm = StatusTerm & { agreementId: string; companyId: string; createdAt: Date; createdAtExact?: string; renewalNote?: string | null };
/** Chain AND transaction timestamp AND positive creation-note evidence on every member.
 * Ordinary audit/Copy histories also share transaction timestamps, but are not renewal sets. */
export function renewalSet<T extends SetTerm>(terms: T[], member: T): T[] {
  const stamp = (t: T) => t.createdAtExact ?? t.createdAt.toISOString();
  const note = (t: T) => t.renewalNote?.match(/\(year ([1-5]) of (.+) renewal,/);
  const memberNote = note(member);
  if (!memberNote) return [member];
  const same = (t: T) => t.agreementId === member.agreementId && t.companyId === member.companyId && stamp(t) === stamp(member)
    && note(t)?.[2] === memberNote[2];
  let first = member;
  const visited = new Set<string>();
  while (first.renewedFromTermId && !visited.has(first.id)) {
    visited.add(first.id);
    const parent = terms.find(t => t.id === first.renewedFromTermId && same(t));
    if (!parent || Number(note(parent)![1]) + 1 !== Number(note(first)![1])) break;
    first = parent;
  }
  if (note(first)?.[1] !== "1") return [member];
  const result = [first];
  while (true) {
    const children = terms.filter(t => t.renewedFromTermId === result[result.length - 1].id && same(t) && !result.some(r => r.id === t.id));
    if (children.length !== 1 || Number(note(children[0])![1]) !== result.length + 1) break;
    result.push(children[0]);
  }
  return result.some(t => t.id === member.id) ? result : [member];
}
