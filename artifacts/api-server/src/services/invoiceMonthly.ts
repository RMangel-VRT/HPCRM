import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { customers, invoices, invoiceLines, invoiceComponentCategories } from "@workspace/db";
import { monthlyRunInput, componentCategoryInput, formatInvoiceNumber,
  type MonthlyReadyLine, type MonthlyException, type MonthlyRunGroup, type MonthlyRunDto,
  type MonthlyCreateResult, type InvoiceCategory, type UnbilledContractDto, type UnbilledContractMonth } from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { loadContractRevenueRows, countInEffectSnowTm, type ContractBillingRevenueRow as ContractRevenueRow } from "../lib/contractRevenue";
import { lockContractCompany } from "../lib/contractCenterPersistence";
import { companyToday, monthOf } from "../lib/companyDay";
import { contractBillingStart } from "../lib/contractBillingStart";
import { monthAt, monthIndex } from "../lib/contractCenterService";
import { invoicePayload, currentInvoiceRow } from "./invoiceReads";
import { materializeMonthlyDraft } from "./invoices";
import { InvoiceError } from "./invoiceErrors";
import { loadInvoiceRecipients } from "./invoiceRecipients";

export { contractBillingStart };
type Reader = AppTransaction | typeof db;
type ContractCategory = "grounds_contract" | "chemical_contract" | "snow_contract";
export function monthlyCategory(row: Pick<ContractRevenueRow, "component" | "isFee">,
  choices: ReadonlyMap<string, ContractCategory>): InvoiceCategory | null {
  if (row.isFee) return "fees_surcharges";
  if (row.component === "Snow") return "snow_contract";
  if (row.component === "Chemical") return "chemical_contract";
  if (row.component === "Contract" || row.component === "Grounds maintenance") return "grounds_contract";
  return choices.get(row.component) ?? null;
}
export function monthlyPrefix(row: Pick<ContractRevenueRow, "line" | "isFee">, category: InvoiceCategory): "MA" | "SN" {
  return category === "snow_contract" || (row.isFee && row.line === "snow") ? "SN" : "MA";
}
export function monthlyPeriod(month: string) {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${month}T12:00:00Z`));
}
function total(lines: Array<{ amountCents: number }>) {
  const sum = lines.reduce((n, l) => n + BigInt(l.amountCents), 0n);
  if (sum > 2147483647n || sum < 0n) throw new RangeError("AMOUNT_OUT_OF_RANGE");
  return Number(sum);
}
export function classifyMonthlyRows(rows: ContractRevenueRow[], choices: ReadonlyMap<string, ContractCategory>,
  billed: ReadonlyMap<string, string>, recipients: ReadonlyMap<string, number> = new Map(),
  sameRunPaymentIds: ReadonlySet<string> = new Set()) {
  const exceptions: MonthlyException[] = [], groups = new Map<string, MonthlyRunGroup>();
  const keys = new Map<string, Set<string>>();
  const conflictKey = (r: ContractRevenueRow) => JSON.stringify([r.customerId, r.component, r.month]);
  for (const row of rows) {
    if (!["signed", "active", "renewed"].includes(row.status) ||
      (row.snowPricing === "time_and_materials" && (row.line === "snow" || monthlyCategory(row, choices) === "snow_contract"))) continue;
    const key = conflictKey(row), terms = keys.get(key) ?? new Set<string>();
    terms.add(row.termId); keys.set(key, terms);
  }
  for (const row of [...rows].sort((a, b) => a.customerName.localeCompare(b.customerName) ||
    a.seasonLabel.localeCompare(b.seasonLabel) || a.termId.localeCompare(b.termId) ||
    a.component.localeCompare(b.component) || a.paymentId.localeCompare(b.paymentId))) {
    const { paymentId, termId, agreementId, customerId, customerName, seasonLabel, form, billingType, component, isFee, amountCents, po, reviewNote } = row;
    const source = { paymentId, termId, agreementId, customerId, customerName, seasonLabel, form, billingType, component, isFee, amountCents, po, reviewNote };
    const reasons: MonthlyException["reasons"] = [];
    const category = monthlyCategory(row, choices);
    if (row.snowPricing === "time_and_materials" && (row.line === "snow" || category === "snow_contract")) continue;
    // Claimed sources never become groups, but keep any independent remediation reason.
    if (billed.has(paymentId)) reasons.push("already_billed");
    // Unsigned seasons are listed only: no link or conflict checks, never billed.
    if (row.status === "sent") reasons.push("unsigned");
    else if (row.status === "draft") reasons.push("renewal_draft");
    else {
      if ((keys.get(conflictKey(row))?.size ?? 0) > 1) reasons.push("schedule_conflict");
      if (!row.qboCustomerId) reasons.push("customer_unlinked");
      if (row.needsReview) reasons.push("needs_review");
      if (!category) reasons.push("category_missing");
    }
    if (reasons.length) {
      if (reasons.length === 1 && reasons[0] === "already_billed" && sameRunPaymentIds.has(paymentId)) continue;
      exceptions.push({ ...source, reasons, ...(billed.has(paymentId) ? { invoiceNumber: billed.get(paymentId) } : {}) });
      continue;
    }
    const prefix = monthlyPrefix(row, category!), key = `${customerId}:${prefix}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, customerId, customerName, prefix, lines: [], amountCents: 0, poNumber: null, memo: null,
        contractName: "", recipientCount: recipients.get(customerId) ?? 0, termsLabel: null };
      groups.set(key, group);
    }
    group.lines.push({ ...source, category: category! });
  }
  for (const group of groups.values()) {
    group.amountCents = total(group.lines);
    const pos = [...new Set(group.lines.map(l => l.po?.trim()).filter((p): p is string => !!p))].sort();
    group.poNumber = pos.length === 1 ? pos[0] : null;
    group.memo = pos.length > 1 ? `Purchase orders:\n${pos.join("\n")}` : null;
    group.contractName = [...new Set(group.lines.map(l => `${l.seasonLabel} · ${l.form}`))].join("; ");
  }
  return { groups: [...groups.values()], exceptions };
}
/** Payments already claimed by a live invoice line (draft or issued). */
async function billingClaims(reader: Reader, companyId: string, sourceIds: string[]) {
  if (!sourceIds.length) return [];
  return reader.select({ sourceId: invoiceLines.sourceId, prefix: invoices.invoicePrefix, seq: invoices.invoiceSeq,
    kind: invoices.kind, month: invoices.periodMonth })
    .from(invoiceLines).innerJoin(invoices, and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.companyId, companyId)))
    .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.sourceType, "term_billing_month"),
      eq(invoiceLines.live, true), inArray(invoiceLines.sourceId, sourceIds)));
}
async function componentChoices(reader: Reader, companyId: string) {
  const choices = await reader.select().from(invoiceComponentCategories).where(eq(invoiceComponentCategories.companyId, companyId));
  return new Map(choices.map(c => [c.component, c.category]));
}
async function sourceProjection(reader: Reader, companyId: string, month: string, hideSameRun = false) {
  // Same reader and exact month as Contract Center. Sent rows and draft renewals are
  // requested only for this exception projection.
  const rows = await loadContractRevenueRows(reader, companyId, month, month, undefined, true);
  const choices = await componentChoices(reader, companyId);
  const existing = await billingClaims(reader, companyId, rows.map(r => r.paymentId));
  const recipients = await loadInvoiceRecipients(reader, companyId);
  return classifyMonthlyRows(rows, choices,
    new Map(existing.map(e => [e.sourceId!, formatInvoiceNumber(e.prefix, e.seq)])),
    new Map([...recipients].map(([id, value]) => [id, value.defaultTo.length])),
    new Set(hideSameRun ? existing.filter(e => e.kind === "monthly" && e.month === month).map(e => e.sourceId!) : []));
}
/** Contract payments from the billing start through the current month that no invoice
 * carries. Eligibility is classifyMonthlyRows, applied one month at a time. */
export async function unbilledContractPayments(companyId: string, today = companyToday()): Promise<UnbilledContractDto> {
  return db.transaction(async tx => {
    const billingStartMonth = await contractBillingStart(tx, companyId);
    const current = monthOf(today);
    if (!billingStartMonth || billingStartMonth > current) return { billingStartMonth, months: [], count: 0 };
    const rows = await loadContractRevenueRows(tx, companyId, billingStartMonth, current, undefined, true);
    const choices = await componentChoices(tx, companyId);
    const claims = await billingClaims(tx, companyId, rows.map(r => r.paymentId));
    const billed = new Map(claims.map(e => [e.sourceId!, formatInvoiceNumber(e.prefix, e.seq)]));
    const records = await tx.select({ customerId: invoices.customerId, prefix: invoices.invoicePrefix, seq: invoices.invoiceSeq,
      month: invoices.periodMonth, status: invoices.status }).from(invoices).where(and(eq(invoices.companyId, companyId),
      eq(invoices.kind, "monthly"), gte(invoices.periodMonth, billingStartMonth), lte(invoices.periodMonth, current),
      inArray(invoices.status, ["draft", "issued"]))).orderBy(invoices.invoiceSeq);
    const issued = new Map<string, string>();
    for (const r of records) {
      const key = JSON.stringify([r.month, r.customerId, r.prefix]);
      if (r.status === "issued" && !issued.has(key)) issued.set(key, formatInvoiceNumber(r.prefix, r.seq));
    }
    const byMonth = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = byMonth.get(monthOf(row.month));
      if (list) list.push(row); else byMonth.set(monthOf(row.month), [row]);
    }
    const months: UnbilledContractMonth[] = [];
    let count = 0;
    for (const month of [...byMonth.keys()].sort()) {
      const projection = classifyMonthlyRows(byMonth.get(month)!, choices, billed);
      const ready = projection.groups.flatMap(group => {
        const lines = group.lines.filter(l => l.amountCents > 0);
        return lines.length ? [{ customerId: group.customerId, customerName: group.customerName, prefix: group.prefix,
          amountCents: total(lines), components: lines.map(l => l.component),
          issuedInvoiceNumber: issued.get(JSON.stringify([month, group.customerId, group.prefix])) ?? null }] : [];
      });
      const blocked = projection.exceptions.filter(e => e.amountCents > 0 && !e.reasons.includes("already_billed"));
      if (!ready.length && !blocked.length) continue;
      const notRun = month === current && !records.some(r => r.month === month);
      count += notRun ? 1 : new Set([...ready, ...blocked].map(x => x.customerId)).size;
      months.push({ month, notRun, ready, blocked });
    }
    return { billingStartMonth, months, count };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
export async function previewMonthlyRun(companyId: string, rawMonth: string): Promise<MonthlyRunDto> {
  const { month } = monthlyRunInput.parse({ month: rawMonth });
  return db.transaction(async tx => {
    const billingStartMonth = await contractBillingStart(tx, companyId);
    const beforeBillingStart = !!billingStartMonth && month < billingStartMonth;
    const projection: Awaited<ReturnType<typeof sourceProjection>> = beforeBillingStart
      ? { groups: [], exceptions: [] } : await sourceProjection(tx, companyId, month, true);
    const records = await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId),
      eq(invoices.kind, "monthly"), eq(invoices.periodMonth, month), inArray(invoices.status, ["draft", "issued"]), currentInvoiceRow()));
    const details = [];
    for (const record of records) details.push(await invoicePayload(tx, companyId, record));
    // Every actual invoice counts; a ready group adds one unless it will append to an open draft.
    const open = new Set(details.filter(i => i.status === "draft" && !i.supersedesInvoiceId).map(i => `${i.customerId}:${i.invoicePrefix}`));
    const all = [...projection.groups.map(g => ({ prefix: g.prefix, amountCents: g.amountCents, isNew: !open.has(g.key) })),
      ...details.map(i => ({ prefix: i.invoicePrefix, amountCents: i.preTaxTotalCents, isNew: true }))];
    const counted = all.filter(x => x.isNew);
    return { month, period: monthlyPeriod(month), ...projection, invoices: details, billingStartMonth, beforeBillingStart,
      snowTmCount: beforeBillingStart ? 0 : await countInEffectSnowTm(tx, companyId, month),
      totals: { invoiceCount: counted.length, maCount: counted.filter(x => x.prefix === "MA").length,
        snCount: counted.filter(x => x.prefix === "SN").length, amountCents: total(all),
        needsAttention: projection.exceptions.filter(e => e.reasons.some(r => !["already_billed", "unsigned", "renewal_draft"].includes(r))).length } };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
export async function saveComponentCategories(companyId: string, raw: unknown) {
  const { components, category } = componentCategoryInput.parse(raw);
  return db.transaction(async tx => {
    await lockContractCompany(tx, companyId);
    for (const component of [...new Set(components)].sort()) {
      // Fixed house categories cannot be overridden by saved choices.
      if (monthlyCategory({ component, isFee: false }, new Map())) continue;
      await tx.insert(invoiceComponentCategories).values({ companyId, component, category })
        .onConflictDoUpdate({ target: [invoiceComponentCategories.companyId, invoiceComponentCategories.component], set: { category } });
    }
    return { ok: true };
  });
}
export async function createMonthlyRun(companyId: string, actorId: string | null, raw: unknown): Promise<MonthlyCreateResult> {
  const { month } = monthlyRunInput.parse(raw);
  const start = await contractBillingStart(db, companyId);
  if (start && month < start) throw new InvoiceError(409, "BEFORE_BILLING_START");
  const initial = await sourceProjection(db, companyId, month);
  const result: MonthlyCreateResult = { created: 0, skipped: initial.exceptions.filter(e => e.reasons.includes("already_billed")).length,
    waiting: initial.exceptions.filter(e => !e.reasons.includes("already_billed")).length, errors: [] };
  const customerIds = [...new Set(initial.groups.map(g => g.customerId))].sort();
  for (const customerId of customerIds) {
    try {
      const outcome = await db.transaction(async tx => {
        // All contract corrections take this gate. Re-read after it and the customer lock;
        // never generate from a preview that could have become stale.
        await lockContractCompany(tx, companyId);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`monthly-invoices:${companyId}:${month}:${customerId}`},0))`);
        await tx.select({ id: customers.id }).from(customers)
          .where(and(eq(customers.companyId, companyId), eq(customers.id, customerId))).for("share");
        const current = await sourceProjection(tx, companyId, month);
        const groups = current.groups.filter(g => g.customerId === customerId);
        let created = 0;
        for (const group of groups) {
          const saved = await materializeMonthlyDraft(tx, companyId, actorId, month, monthlyPeriod(month), group);
          if (saved.created) created++;
        }
        const readyIds = new Set(initial.groups.filter(g => g.customerId === customerId).flatMap(g => g.lines.map(l => l.paymentId)));
        return { created, skipped: current.exceptions.filter(e => readyIds.has(e.paymentId) && e.reasons.includes("already_billed")).length };
      });
      result.created += outcome.created;
      result.skipped += outcome.skipped;
    } catch (error) {
      result.errors.push({ customerId, error: error instanceof InvoiceError ? error.error :
        error instanceof RangeError ? "AMOUNT_OUT_OF_RANGE" : "MONTHLY_CREATE_FAILED" });
    }
  }
  const final = await sourceProjection(db, companyId, month);
  result.waiting = final.exceptions.filter(e => !e.reasons.includes("already_billed")).length;
  return result;
}
export async function monthlyRunReminder(companyId: string, today = companyToday()) {
  const month = monthAt(monthIndex(today) + 1);
  const [existing] = await db.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.companyId, companyId),
    eq(invoices.kind, "monthly"), eq(invoices.periodMonth, month), inArray(invoices.status, ["draft", "issued"]))).limit(1);
  return { month, show: Number(today.slice(8, 10)) >= 15 && !existing };
}
