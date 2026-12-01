import { z } from "zod/v4";
import { termBillingMonths } from "@workspace/db";
import {
  ContractCenterError, cents, monthAt, monthIndex, assertEditable, assertCorrectable,
  preparePayments, type BillingRow,
} from "./contractCenterService";
import { lockTerm, termWhere, replaceRows, writeTerm, liveBillingClaims, type Transaction } from "./contractCenterPersistence";

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])(?:-01)?$/)
  .transform(v => v.length === 7 ? `${v}-01` : v);
const identity = { component: z.string().trim().min(1).max(150), reason: z.string().trim().min(5).max(500) };
const amount = {
  mode: z.enum(["flat", "weekly"]), amountCents: cents.optional(),
  units: z.number().int().min(1).max(2147483647).optional(), rateCents: cents.optional(),
  spread: z.enum(["even", "weeks"]).optional(),
};
const validAmount = (v: { mode: string; amountCents?: number; units?: number; rateCents?: number; spread?: string }) =>
  v.mode === "flat" ? v.amountCents !== undefined && v.units === undefined && v.rateCents === undefined && v.spread === undefined :
    v.units !== undefined && v.rateCents !== undefined && v.spread !== undefined && v.amountCents === undefined;
export const addChargeSchema = z.object({ ...identity, ...amount, fee: z.boolean().default(true),
  fromMonth: month, throughMonth: month }).strict().refine(validAmount, "Supply only the fields for the selected amount mode");
export const endChargeSchema = z.object({ ...identity, lastMonth: month }).strict();
export const changeChargeSchema = z.object({ ...identity, ...amount, fromMonth: month }).strict()
  .refine(validAmount, "Supply only the fields for the selected amount mode");
type Amount = z.infer<typeof changeChargeSchema>;
type Input = z.infer<typeof addChargeSchema> | z.infer<typeof endChargeSchema> | Amount;
export function mondaysInMonth(month: string) {
  const [year, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(year, m - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return 1 + Math.floor((days - 1 - ((8 - first) % 7)) / 7);
}
export function chargeAmount(input: Pick<Amount, "mode" | "amountCents" | "units" | "rateCents" | "spread">, month: string) {
  if (input.mode === "flat") return cents.parse(input.amountCents);
  const weekly = BigInt(input.units!) * BigInt(input.rateCents!);
  const computed = input.spread === "even" ? (weekly * 52n + 6n) / 12n : weekly * BigInt(mondaysInMonth(month));
  if (computed > 2147483647n) throw new ContractCenterError(400, "Charge amount exceeds the supported amount");
  return Number(computed);
}
const label = (month: string) => new Date(`${month}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const description = (body: Amount) => body.mode === "flat" ? `$${(body.amountCents! / 100).toFixed(2)}/month` :
  `${body.units} units × $${(body.rateCents! / 100).toFixed(2)}/week (${body.spread === "even" ? "52 ÷ 12" : "Mondays per month"})`;

export async function mutateCharge(tx: Transaction, companyId: string, userId: string, termId: string,
  operation: "add" | "end" | "change", body: Input, user: { accessRole: string }, correction?: string) {
  const { term } = await lockTerm(tx, companyId, termId);
  if (correction === undefined) assertEditable(term); else assertCorrectable(term, user, correction);
  const stored = await tx.select().from(termBillingMonths).where(termWhere(termBillingMonths, companyId, termId));
  const componentRows = stored.filter(r => r.component === body.component).sort((a, b) => a.month.localeCompare(b.month));
  const within = (value: string) => {
    if (value.slice(0, 7) < term.startDate.slice(0, 7) || value.slice(0, 7) > term.endDate.slice(0, 7))
      throw new ContractCenterError(400, "Charge months must be within this season.");
  };
  let rows: BillingRow[], firstChangedMonth: string, note: string;
  const claims = await liveBillingClaims(tx, companyId, stored.map(r => r.id));
  const claimedIds = new Set(claims.map(r => r.sourceId));
  const billed = () => { throw new ContractCenterError(409, "Billed payments cannot be changed or removed. Cancel the draft or void its QuickBooks invoice first."); };
  if ("throughMonth" in body) {
    within(body.fromMonth); within(body.throughMonth);
    if (body.fromMonth > body.throughMonth) throw new ContractCenterError(400, "Through month must be on or after From.");
    if (componentRows.some(r => r.month >= body.fromMonth && r.month <= body.throughMonth))
      throw new ContractCenterError(409, "This line already bills in those months — use Change an amount");
    if (stored.some(r => r.month >= body.fromMonth && r.month <= body.throughMonth && claimedIds.has(r.id))) billed();
    const added = Array.from({ length: monthIndex(body.throughMonth) - monthIndex(body.fromMonth) + 1 }, (_, i) => {
      const month = monthAt(monthIndex(body.fromMonth) + i);
      return { component: body.component, month, isFee: body.fee, amountCents: chargeAmount(body, month) };
    });
    if (componentRows.some(r => r.isFee !== body.fee)) throw new ContractCenterError(400, "All months of a charge must use the same fee classification.");
    rows = [...stored, ...added]; firstChangedMonth = body.fromMonth;
    note = `Added charge ${body.component} ${description(body)}, ${label(body.fromMonth)} – ${label(body.throughMonth)} (${body.fee ? "fee" : "contract"}): ${body.reason}`;
  } else {
    if (!componentRows.length) throw new ContractCenterError(404, "Charge not found");
    const from = "lastMonth" in body ? body.lastMonth : body.fromMonth;
    within(from);
    const affected = componentRows.filter(r => "lastMonth" in body ? r.month > body.lastMonth : r.month >= body.fromMonth);
    if (!affected.length) throw new ContractCenterError(400, "No charge months would change.");
    affected.forEach(r => within(r.month));
    if (affected.some(r => claimedIds.has(r.id))) billed();
    const ids = new Set(affected.map(r => r.id));
    rows = stored.flatMap(r => !ids.has(r.id) ? [r] : "lastMonth" in body ? [] :
      [{ ...r, amountCents: chargeAmount(body, r.month) }]);
    firstChangedMonth = affected[0].month;
    note = "lastMonth" in body ? `Ended ${body.component} after ${label(body.lastMonth)}: ${body.reason}` :
      `Changed ${body.component} from ${label(body.fromMonth)} to ${description(body)}: ${body.reason}`;
  }
  // Preserve retained legacy exclusions verbatim; only billable rows participate in annual math.
  const billable = rows.filter(r => r.month.slice(0, 7) >= term.startDate.slice(0, 7) && r.month.slice(0, 7) <= term.endDate.slice(0, 7));
  const { rows: _rows, preStart: _pre, ...fields } = preparePayments({ schedule: "explicit",
    rows: billable.map(r => ({ component: r.component, month: r.month, amountCents: r.amountCents, fee: !!r.isFee })) },
    term.startDate, term.endDate, term.line, term.snowPricing);
  await replaceRows(tx, companyId, termId, termBillingMonths, rows, { retainExcluded: true });
  const updated = await writeTerm(tx, companyId, userId, term, fields,
    correction === undefined ? note : `Corrected past season (${correction}): ${note}`, "outcome");
  return { term: updated, firstChangedMonth };
}
