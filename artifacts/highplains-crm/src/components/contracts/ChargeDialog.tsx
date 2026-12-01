import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiRequest } from "@/lib/queryClient";
import { errorText } from "./contractFormat";
import { cents2, monthText } from "./BillingSection";
import { amountBody, chargeAmounts, invoicedIn, invoicedMonthsOf, monthRange, monthStart, mondaysIn } from "./billingProjection";
import type { AmountMode, BillingProjection, MonthKey, Spread } from "./billingProjection";
import type { DetailTerm } from "./contractTypes";

export type ChargeKind = "add" | "end" | "change";
export interface ChargeTarget { kind: ChargeKind; component?: string }
export interface ChargeResult { firstChangedMonth?: string | null }

export const CHARGE_COMPONENTS_API = "/api/contract-center/charge-components";
const sel = "h-10 w-full rounded-md border bg-background px-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";
const toCents = (v: string) => { const n = Number(v.replace(/[$,\s]/g, "")); return Number.isFinite(n) && v.trim() !== "" ? Math.round(n * 100) : NaN; };

export function ChargeDialog({ target, term, projection, companyId, userId, post, onClose, onSaved }: {
  target: ChargeTarget; term: DetailTerm; projection: BillingProjection; companyId: string; userId?: string;
  post: (url: string, body: unknown) => Promise<ChargeResult>;
  onClose: () => void; onSaved: (firstChangedMonth: MonthKey) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const p = projection;
  const kind = target.kind;
  const season = p.seasonMonths;
  const last = season[season.length - 1];
  const firstOpen = season.find(k => !p.invoiced.has(k) && k >= p.todayMonth) ?? season.find(k => !p.invoiced.has(k)) ?? season[0];
  const [component, setComponent] = useState(target.component ?? (kind === "change" ? p.lines.find(l => p.lastMonthOf[l.name])?.name ?? "" : ""));
  const [fee, setFee] = useState(true);
  const [mode, setMode] = useState<AmountMode>("flat");
  const [flat, setFlat] = useState("");
  const [units, setUnits] = useState("1");
  const [rate, setRate] = useState("");
  const [spread, setSpread] = useState<Spread>("even");
  const defaultFrom = (comp: string): MonthKey => {
    if (kind === "add") return firstOpen;
    const own = p.months.filter(m => !m.outside && Object.hasOwn(m.amounts, comp)).map(m => m.key);
    if (!own.length) return firstOpen;
    const span = monthRange(own[0], own[own.length - 1]);
    const inv = invoicedMonthsOf(term, comp);
    const ok = (k: MonthKey) => kind === "change" ? !inv.some(x => x >= k) : !inv.some(x => x > k);
    const pick = span.find(k => k >= p.todayMonth && ok(k) && (kind === "change" || k < span[span.length - 1]));
    return pick ?? span.find(ok) ?? span[0];
  };
  const [from, setFrom] = useState<MonthKey>(() => defaultFrom(target.component ?? (kind === "change" ? p.lines.find(l => p.lastMonthOf[l.name])?.name ?? "" : "")));
  const [through, setThrough] = useState<MonthKey>(last);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const suggestions = useQuery<string[]>({
    queryKey: [CHARGE_COMPONENTS_API, companyId, userId], enabled: kind === "add", staleTime: 60_000, retry: false,
    queryFn: async () => (await apiRequest("GET", CHARGE_COMPONENTS_API, undefined, { headers: { "X-Company-Id": companyId } })).json(),
  });

  const name = component.trim();
  const existing = p.lines.find(l => l.name === name);
  const feeEff = existing ? existing.fee : fee;
  const compInvoiced = useMemo(() => invoicedMonthsOf(term, name), [term, name]);
  const compLast = p.lastMonthOf[name];
  const compMonths = useMemo(() => p.months.filter(m => !m.outside && Object.hasOwn(m.amounts, name)).map(m => m.key), [p.months, name]);
  const amount = { mode, amountCents: toCents(flat), units: Number(units), rateCents: toCents(rate), spread };
  const amountOk = mode === "flat" ? Number.isSafeInteger(amount.amountCents) && amount.amountCents >= 0 && amount.amountCents <= 2147483647
    : Number.isSafeInteger(amount.units) && amount.units >= 1 && amount.units <= 2147483647 &&
      Number.isSafeInteger(amount.rateCents) && amount.rateCents >= 0 && amount.rateCents <= 2147483647;
  const why = reason.trim();
  const whyOk = why.length >= 5 && why.length <= 500;

  // Range and refusal rules per dialog kind.
  let range: MonthKey[] = [];
  const problems: string[] = [];
  if (kind === "add") {
    range = monthRange(from, through);
    if (!name) problems.push(t("billingSection.dlg.needName"));
    if (through < from) problems.push(t("billingSection.dlg.throughBeforeFrom"));
    else if (from < season[0] || through > last) problems.push(t("billingSection.dlg.outsideSeason"));
    else if (invoicedIn(p.invoiced, from, through).length) problems.push(t("billingSection.dlg.invoicedInside", { months: invoicedIn(p.invoiced, from, through).map(k => monthText(k, lang)).join(", ") }));
    else if (name && range.some(k => compMonths.includes(k))) problems.push(t("billingSection.dlg.alreadyBills"));
  } else if (kind === "change") {
    range = compLast && from <= compLast ? compMonths.filter(k => k >= from) : [];
    if (!name || !compLast) problems.push(t("billingSection.dlg.pickLine"));
    else if (!range.length) problems.push(t("billingSection.dlg.afterLast", { month: monthText(compLast, lang) }));
    else if (compInvoiced.some(k => range.includes(k))) problems.push(t("billingSection.dlg.invoicedInside", { months: compInvoiced.filter(k => range.includes(k)).map(k => monthText(k, lang)).join(", ") }));
  }
  // End: months after lastMonth are removed.
  const endLast = kind === "end" ? from : null;
  const removed = endLast ? compMonths.filter(k => k > endLast) : [];
  if (kind === "end") {
    if (!removed.length) problems.push(t("billingSection.dlg.nothingToEnd"));
    else if (compInvoiced.some(k => k > endLast!)) problems.push(t("billingSection.dlg.invoicedInside", { months: compInvoiced.filter(k => k > endLast!).map(k => monthText(k, lang)).join(", ") }));
  }
  if (kind !== "end" && !amountOk) problems.push(t("billingSection.dlg.needAmount"));
  if (!whyOk) problems.push(t("billingSection.dlg.needReason"));
  const amounts = kind === "end" ? [] : chargeAmounts(amount, range);
  const total = amounts.reduce((s, n) => s + n, 0);
  const valid = problems.length === 0;

  // Month options, with invoiced months disabled and labelled.
  const endOptions = kind === "end" ? (compMonths.length ? monthRange(compMonths[0], compMonths[compMonths.length - 1]) : []) : [];
  const disabledFor = (k: MonthKey) => kind === "add" ? p.invoiced.has(k)
    : kind === "change" ? compInvoiced.some(x => x >= k) : compInvoiced.some(x => x > k);
  const options = (list: MonthKey[]) => list.map(k => {
    const off = disabledFor(k);
    return <option key={k} value={k} disabled={off}>{monthText(k, lang)}{p.invoiced.has(k) ? ` ${t("billingSection.dlg.invoicedTag")}` : ""}</option>;
  });

  const each = mode === "flat" ? t("billingSection.dlg.eachFlat", { amount: cents2(amountOk ? amount.amountCents : 0) })
    : spread === "even" ? t("billingSection.dlg.eachEven", { amount: cents2((amounts[0] ?? Math.round((amount.units * amount.rateCents * 52) / 12)) || 0), units: amount.units || 0, rate: cents2(amount.rateCents || 0) })
    : t("billingSection.dlg.eachWeeks", { four: cents2((amount.units || 0) * (amount.rateCents || 0) * 4), five: cents2((amount.units || 0) * (amount.rateCents || 0) * 5) });

  async function submit() {
    if (!valid || busy) return;
    setBusy(true); setError(null);
    const base = `/api/contract-center/terms/${term.id}`;
    try {
      const result = kind === "add"
        ? await post(`${base}/charges`, { component: name, fee: feeEff, ...amountBody(amount), fromMonth: monthStart(from), throughMonth: monthStart(through), reason: why })
        : kind === "end" ? await post(`${base}/charges/end`, { component: name, lastMonth: monthStart(from), reason: why })
        : await post(`${base}/charges/change`, { component: name, fromMonth: monthStart(from), ...amountBody(amount), reason: why });
      const first = result?.firstChangedMonth?.slice(0, 7) ?? (kind === "end" ? removed[0] ?? from : from);
      onSaved(first);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  const title = t(`billingSection.dlg.${kind}Title`, { name });
  return (
    <Dialog open onOpenChange={v => { if (!v && !busy) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg" data-testid={`dialog-charge-${kind}`}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t(`billingSection.dlg.${kind}Help`, { name, season: term.seasonLabel })}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          {kind === "add" && <label className="block space-y-1 text-xs text-muted-foreground">{t("billingSection.dlg.what")}
            <Input autoFocus value={component} maxLength={120} list="charge-component-suggestions" onChange={e => setComponent(e.target.value)} data-testid="input-charge-component" />
            <datalist id="charge-component-suggestions">{(suggestions.data ?? []).map(s => <option key={s} value={s} />)}</datalist>
          </label>}
          {kind === "change" && <label className="block space-y-1 text-xs text-muted-foreground">{t("billingSection.dlg.line")}
            <select className={sel} value={component} onChange={e => { setComponent(e.target.value); setFrom(defaultFrom(e.target.value)); }} data-testid="select-charge-component">
              {p.lines.filter(l => p.lastMonthOf[l.name]).map(l => <option key={l.name} value={l.name}>{l.name}</option>)}
            </select>
          </label>}
          {kind === "add" && <fieldset className="space-y-1">
            <legend className="text-xs text-muted-foreground">{t("billingSection.dlg.countsAs")}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <label className="flex items-center gap-1.5"><input type="radio" name="charge-kind" checked={feeEff} disabled={!!existing} onChange={() => setFee(true)} data-testid="radio-charge-fee" />{t("billingSection.dlg.fee")}</label>
              <label className="flex items-center gap-1.5"><input type="radio" name="charge-kind" checked={!feeEff} disabled={!!existing} onChange={() => setFee(false)} data-testid="radio-charge-contract" />{t("billingSection.dlg.contract")}</label>
            </div>
          </fieldset>}
          {kind !== "end" && <fieldset className="space-y-2">
            <legend className="text-xs text-muted-foreground">{t("billingSection.dlg.amount")}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <label className="flex items-center gap-1.5"><input type="radio" name="charge-mode" checked={mode === "flat"} onChange={() => setMode("flat")} data-testid="radio-mode-flat" />{t("billingSection.dlg.flat")}</label>
              <label className="flex items-center gap-1.5"><input type="radio" name="charge-mode" checked={mode === "weekly"} onChange={() => setMode("weekly")} data-testid="radio-mode-weekly" />{t("billingSection.dlg.weekly")}</label>
            </div>
            {mode === "flat" ? <label className="block space-y-1 text-xs text-muted-foreground">{t("billingSection.dlg.monthly")}
              <Input inputMode="decimal" value={flat} onChange={e => setFlat(e.target.value)} data-testid="input-charge-flat" />
            </label> : <div className="space-y-2 rounded-md border bg-muted/30 p-2">
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1 text-xs text-muted-foreground">{t("billingSection.dlg.units")}
                  <Input inputMode="numeric" value={units} onChange={e => setUnits(e.target.value)} data-testid="input-charge-units" /></label>
                <label className="space-y-1 text-xs text-muted-foreground">{t("billingSection.dlg.rate")}
                  <Input inputMode="decimal" value={rate} onChange={e => setRate(e.target.value)} data-testid="input-charge-rate" /></label>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                <label className="flex items-center gap-1.5"><input type="radio" name="charge-spread" checked={spread === "even"} onChange={() => setSpread("even")} data-testid="radio-spread-even" />{t("billingSection.dlg.even")}</label>
                <label className="flex items-center gap-1.5"><input type="radio" name="charge-spread" checked={spread === "weeks"} onChange={() => setSpread("weeks")} data-testid="radio-spread-weeks" />{t("billingSection.dlg.weeks")}</label>
              </div>
            </div>}
          </fieldset>}
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-xs text-muted-foreground">{t(kind === "end" ? "billingSection.dlg.lastBilled" : "billingSection.dlg.from")}
              <select className={sel} value={from} onChange={e => setFrom(e.target.value)} data-testid="select-charge-from">
                {options(kind === "end" ? endOptions : kind === "change" ? (compMonths.length ? monthRange(compMonths[0], compLast!) : []) : season)}
              </select>
            </label>
            {kind === "add" ? <label className="space-y-1 text-xs text-muted-foreground">{t("billingSection.dlg.through")}
              <select className={sel} value={through} onChange={e => setThrough(e.target.value)} data-testid="select-charge-through">{options(season)}</select>
            </label> : kind === "change" && compLast ? <div className="space-y-1 text-xs text-muted-foreground">{t("billingSection.dlg.through")}
              <div className="flex h-10 items-center text-sm text-foreground">{monthText(compLast, lang)}</div></div> : null}
          </div>
          <label className="block space-y-1 text-xs text-muted-foreground">{t("billingSection.dlg.why")}
            <Textarea rows={2} value={reason} maxLength={500} onChange={e => setReason(e.target.value)} data-testid="input-charge-reason" />
          </label>
          <div className="rounded-md border border-l-4 bg-muted/30 p-3 text-sm" style={{ borderLeftColor: "#4f8524" }} aria-live="polite" data-testid="preview-charge">
            {kind === "end" ? <>
              <strong>{t("billingSection.dlg.lastBill", { month: monthText(from, lang) })}</strong><br />
              {t("billingSection.dlg.removed", { count: removed.length, total: cents2(removed.reduce((s, k) => s + (p.months.find(m => m.key === k)?.amounts[name] ?? 0), 0)) })}
            </> : <>
              <strong data-testid="text-charge-each">{each}</strong><br />
              <span data-testid="text-charge-total">{t("billingSection.dlg.span", { count: range.length,
                from: range[0] ? monthText(range[0], lang) : "", through: range.length ? monthText(range[range.length - 1], lang) : "", total: cents2(total) })}</span>
              {mode === "weekly" && spread === "weeks" && range.length > 0 && <span className="block text-xs text-muted-foreground">{t("billingSection.dlg.weekCounts", {
                four: range.filter(k => mondaysIn(k) === 4).length, five: range.filter(k => mondaysIn(k) === 5).length })}</span>}
            </>}
            <span className="block text-xs text-muted-foreground">{t("billingSection.dlg.invoicedSafe")}</span>
          </div>
          {problems.length > 0 && (name || reason || flat || rate) && <p className="text-sm" style={{ color: "var(--ts-waiting)" }} data-testid="text-charge-problem">{problems[0]}</p>}
          {error && <p className="text-sm text-destructive" role="alert" data-testid="error-charge">{error}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose} data-testid="button-charge-cancel">{t("billingSection.dlg.cancel")}</Button>
            <Button type="submit" disabled={!valid || busy} data-testid="button-charge-submit">{busy ? t("billingSection.dlg.saving") : t(`billingSection.dlg.${kind}Submit`)}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
