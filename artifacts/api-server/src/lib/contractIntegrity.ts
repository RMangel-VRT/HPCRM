import { and, eq } from "drizzle-orm";
import { agreements, agreementTerms, customers, termBillingMonths, termStatusHistory } from "@workspace/db";
import { db } from "../db";
import type { Reader, Transaction } from "./contractCenterPersistence";
import { ContractCenterError, IN_EFFECT_TERM_STATUSES, monthIndex, validateExplicitWindow, type BillingRow } from "./contractCenterService";
import { addCalendarDays, companyToday } from "./companyDay";

type Season = typeof agreementTerms.$inferSelect;
type Payment = BillingRow & { id?: string; termId: string };
type Evidence = { termId: string; note: string | null };
export const inEffect = (status: string) => IN_EFFECT_TERM_STATUSES.some(s => s === status);
export const outsideSeason = (row: BillingRow, term: Pick<Season, "startDate" | "endDate">) =>
  row.month.slice(0, 7) < term.startDate.slice(0, 7) || row.month.slice(0, 7) > term.endDate.slice(0, 7);
/** Consent is scoped to this season's start month and explicitly named obligations. */
export function authorizedPreStart(row: BillingRow, term: Pick<Season, "id" | "startDate" | "paymentSchedule">, history: Evidence[]) {
  const offset = monthIndex(term.startDate) - monthIndex(row.month);
  return term.paymentSchedule === "explicit" && offset >= 1 && offset <= 2 && history.some(h => h.termId === term.id &&
    h.note?.startsWith(`Authorized pre-start payments for start month ${term.startDate.slice(0, 7)}: `) &&
    h.note.slice(h.note.indexOf(": ") + 2).split(", ").includes(`${row.component} ${row.month}`));
}
export function paymentIsBillable(row: BillingRow, term: Pick<Season, "id" | "startDate" | "endDate" | "paymentSchedule">, history: Evidence[]) {
  return !outsideSeason(row, term) || authorizedPreStart(row, term, history);
}
/** Called inside the common company gate, including sign transitions and imports. */
export async function assertCustomerSchedule(tx: Transaction, companyId: string, term: Season,
  rows: BillingRow[], allowPreStart = false) {
  validateExplicitWindow(rows, term.startDate, term.endDate, allowPreStart);
  if (!inEffect(term.status) || !rows.length) return;
  const relationships = await tx.select().from(agreements).where(eq(agreements.companyId, companyId));
  const peers = await tx.select().from(agreementTerms).where(eq(agreementTerms.companyId, companyId));
  const owner = relationships.find(a => a.id === term.agreementId);
  if (!owner) throw new ContractCenterError(404, "Contract not found");
  const sameAgreements = new Set(relationships.filter(a => a.customerId === owner.customerId).map(a => a.id));
  const sameCustomer = new Map(peers.filter(p => sameAgreements.has(p.agreementId) && p.id !== term.id &&
    inEffect(p.status)).map(p => [p.id, p]));
  if (!sameCustomer.size) return;
  const stored = await tx.select().from(termBillingMonths).where(eq(termBillingMonths.companyId, companyId));
  const history = await tx.select().from(termStatusHistory).where(eq(termStatusHistory.companyId, companyId));
  const keys = new Map(rows.map(r => [JSON.stringify([r.component, r.month]), r]));
  for (const other of stored) {
    const peer = sameCustomer.get(other.termId), incoming = keys.get(JSON.stringify([other.component, other.month]));
    if (!peer || !incoming || !paymentIsBillable(other, peer, history)) continue;
    // The explicit pre-start exception applies only against an earlier season's closing months.
    const incomingException = allowPreStart && incoming.month < term.startDate.slice(0, 7) + "-01" &&
      peer.endDate < term.startDate && incoming.month.slice(0, 7) >= peer.startDate.slice(0, 7) &&
      incoming.month.slice(0, 7) <= peer.endDate.slice(0, 7);
    const peerException = authorizedPreStart(other, peer, history) && term.endDate < peer.startDate &&
      incoming.month.slice(0, 7) >= term.startDate.slice(0, 7) && incoming.month.slice(0, 7) <= term.endDate.slice(0, 7);
    if (!incomingException && !peerException) throw new ContractCenterError(409,
      `${incoming.component} ${incoming.month.slice(0, 7)} is also billed by ${peer.seasonLabel} (${peer.startDate} – ${peer.endDate}).`);
  }
}
export interface ContractIntegrityItem {
  id: string; kind: "outside_window" | "schedule_conflict" | "worked_excluded" | "gap" | "missing_payments";
  agreementId: string; termId: string; customerId: string; customerName: string; seasonLabel: string;
  startDate: string; endDate: string; component?: string; month?: string; excluded?: boolean; warning?: boolean;
  otherTermId?: string; otherSeasonLabel?: string; fromDate?: string; toDate?: string;
}
export function projectContractIntegrity(input: { terms: Season[]; payments: Payment[];
  owners: { id: string; customerId: string }[]; customers: { id: string; name: string }[]; history: Evidence[] }, today = companyToday()) {
  const items: ContractIntegrityItem[] = [], termMap = new Map(input.terms.map(t => [t.id, t]));
  const owners = new Map(input.owners.map(a => [a.id, a.customerId])), names = new Map(input.customers.map(c => [c.id, c.name]));
  const base = (t: Season) => ({ agreementId: t.agreementId, termId: t.id, customerId: owners.get(t.agreementId)!,
    customerName: names.get(owners.get(t.agreementId)!) ?? "Customer unavailable", seasonLabel: t.seasonLabel,
    startDate: t.startDate, endDate: t.endDate });
  const payments = new Map<string, Payment[]>(), collision = new Map<string, { t: Season; r: Payment }[]>();
  for (const r of input.payments) {
    const t = termMap.get(r.termId);
    if (!t || !owners.has(t.agreementId)) continue;
    payments.set(t.id, [...(payments.get(t.id) ?? []), r]);
    if (outsideSeason(r, t)) items.push({ ...base(t), id: `outside:${r.id ?? `${t.id}:${r.component}:${r.month}`}`,
      kind: "outside_window", component: r.component, month: r.month, excluded: !inEffect(t.status) || !paymentIsBillable(r, t, input.history),
      warning: authorizedPreStart(r, t, input.history) });
    if (inEffect(t.status) && paymentIsBillable(r, t, input.history) && !(t.line === "snow" && t.snowPricing === "time_and_materials")) {
      const key = JSON.stringify([owners.get(t.agreementId), r.component, r.month]);
      collision.set(key, [...(collision.get(key) ?? []), { t, r }]);
    }
  }
  for (const group of collision.values()) if (new Set(group.map(x => x.t.id)).size > 1)
    for (const { t, r } of group) {
      const peer = group.find(x => x.t.id !== t.id)!;
      items.push({ ...base(t), id: `conflict:${r.id ?? `${t.id}:${r.component}:${r.month}`}`, kind: "schedule_conflict",
        component: r.component, month: r.month, excluded: true, otherTermId: peer.t.id, otherSeasonLabel: peer.t.seasonLabel,
        warning: authorizedPreStart(r, t, input.history) || authorizedPreStart(peer.r, peer.t, input.history) });
    }
  for (const t of input.terms) {
    const rows = payments.get(t.id) ?? [];
    if (["lost", "cancelled"].includes(t.status) && t.startDate < today && rows.some(r => r.month <= today))
      items.push({ ...base(t), id: `worked:${t.id}`, kind: "worked_excluded", excluded: true });
    if (inEffect(t.status) && !rows.length && t.snowPricing !== "time_and_materials")
      items.push({ ...base(t), id: `missing:${t.id}`, kind: "missing_payments" });
  }
  for (const agreement of input.owners) {
    const seasons = input.terms.filter(t => t.agreementId === agreement.id && inEffect(t.status))
      .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate));
    let previous = seasons[0];
    for (const next of seasons.slice(1)) {
      const fromDate = addCalendarDays(previous.endDate, 1);
      if (fromDate < next.startDate && !(previous.line === "snow" && next.line === "snow")) items.push({ ...base(next), id: `gap:${previous.id}:${next.id}`, kind: "gap",
        fromDate, toDate: addCalendarDays(next.startDate, -1), otherTermId: previous.id, otherSeasonLabel: previous.seasonLabel });
      if (next.endDate > previous.endDate) previous = next;
    }
  }
  return { companyDay: today, count: items.length, items };
}
export async function loadContractIntegrity(companyId: string, reader: Reader = db, today = companyToday()) {
  const terms = await reader.select().from(agreementTerms).where(eq(agreementTerms.companyId, companyId));
  const payments = await reader.select().from(termBillingMonths).where(eq(termBillingMonths.companyId, companyId));
  const owners = await reader.select().from(agreements).where(eq(agreements.companyId, companyId));
  const people = await reader.select().from(customers).where(eq(customers.companyId, companyId));
  const history = await reader.select().from(termStatusHistory).where(eq(termStatusHistory.companyId, companyId));
  return projectContractIntegrity({ terms, payments, owners, customers: people, history }, today);
}
