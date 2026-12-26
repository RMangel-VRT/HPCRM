import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "wouter";
import { ChevronDown, ChevronRight, Pencil, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { money } from "./contractFormat";
import { FeeTag } from "./PaymentEditor";
import { feeSummary } from "./ContractWidgets";
import type { BillingProjection, MonthKey, ProjectionMonth } from "./billingProjection";
import type { DetailTerm } from "./contractTypes";
import { TONE, billingLineTone, invoiceTone, wash } from "./contractTone";

/** Always two decimals: bills are exact amounts. */
export const cents2 = (c: number) =>
  `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "Dec 2026" in the active language, never shifted by the browser time zone. */
export function monthText(k: MonthKey, lang: string) {
  const [y, m] = k.split("-").map(Number);
  return new Intl.DateTimeFormat(lang?.startsWith("es") ? "es-US" : "en-US", { month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, 15))).replace(".", "");
}

/** CI3: line colors come from the shared contractTone source. */
export const lineColor = billingLineTone;

const FLASH_CSS = "@keyframes billing-row-flash{0%{background:color-mix(in srgb, var(--ts-done) 32%, transparent)}100%{background:transparent}}.billing-row-flash>*{animation:billing-row-flash 1.6s ease-out}@media (prefers-reduced-motion: reduce){.billing-row-flash>*{animation:none;background:color-mix(in srgb, var(--ts-done) 18%, transparent)}}";
const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export interface BillingFocus { key: MonthKey; n: number }

export function BillingSection({
  term, billingStartMonth, projection, open, onToggle, focus, snow, snowLineOnly, canEdit, editing, editDisabled, chargeDisabled,
  onEditSchedule, onAddCharge, onEndCharge, onChangeCharge, editor, notices,
}: {
  term: DetailTerm; billingStartMonth?: string | null; projection: BillingProjection; open: boolean; onToggle: (open: boolean) => void; focus: BillingFocus | null;
  snow: boolean; snowLineOnly: boolean; canEdit: boolean; editing: boolean; editDisabled: boolean; chargeDisabled: boolean;
  onEditSchedule: () => void; onAddCharge: () => void; onEndCharge: (component: string) => void; onChangeCharge: () => void;
  editor: ReactNode; notices?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const p = projection;
  const [year, setYear] = useState(0);
  const [flash, setFlash] = useState<MonthKey | null>(null);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableSectionElement>(null);
  const bodyId = `billing-body-${term.id}`;
  const tm = snow && term.snowPricing !== "flat_rate";
  const perStormOnly = snowLineOnly && tm && term.billingMonths.length === 0;
  const fees = feeSummary(term);
  const yearIdx = Math.min(year, p.years.length - 1);

  useEffect(() => { setYear(0); }, [term.id]);

  // Jump to a month: pick its contract year, then scroll and briefly highlight once rendered.
  const [pendingJump, setPendingJump] = useState<{ key: MonthKey; n: number } | null>(null);
  useEffect(() => {
    if (!focus) return;
    const m = p.months.find(x => x.key === focus.key);
    if (m) setYear(m.year);
    setPendingJump(focus);
  }, [focus, p.months]);
  useEffect(() => {
    if (!pendingJump || !open || editing) return;
    const raf = requestAnimationFrame(() => {
      const row = tableRef.current?.querySelector<HTMLElement>(`[data-month="${pendingJump.key}"]`);
      if (!row) return;
      row.scrollIntoView?.({ behavior: reducedMotion() ? "auto" : "smooth", block: "center" });
      row.focus({ preventScroll: true });
      setFlash(pendingJump.key);
      setPendingJump(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [pendingJump, open, editing, yearIdx]);
  useEffect(() => {
    if (!flash) return;
    const h = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(h);
  }, [flash]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [menu]);

  const yearMonths = useMemo(() => p.months.filter(m => m.year === yearIdx), [p.months, yearIdx]);
  const billedYear = yearMonths.filter(m => !m.outside);
  const barMonths = billedYear.slice(0, 12);
  const max = Math.max(1, ...barMonths.map(m => m.totalCents));
  const barTotal = barMonths.reduce((s, m) => s + m.totalCents, 0);
  const paidCount = barMonths.filter(m => m.totalCents > 0).length;
  const next = p.nextBill;
  const jump = (key: MonthKey) => setPendingJump({ key, n: Date.now() });

  const invoiceCell = (m: ProjectionMonth) => {
    if (m.outside) return <span className="text-muted-foreground">{"\u2014"}</span>;
    if (m.invoice) {
      return <span className="flex flex-col gap-1">{m.invoices.map(invoice => {
      const st = invoice.status;
      const c = invoiceTone(st);
      return <Link key={invoice.id} href={`/dashboard/invoicing/invoices/${invoice.id}`} className="inline-flex w-fit items-center gap-1.5 rounded-full border px-2 py-px text-xs font-medium underline-offset-4 hover:underline"
        style={{ background: `color-mix(in srgb, ${c} 12%, transparent)`, borderColor: `color-mix(in srgb, ${c} 40%, transparent)` }}
        data-testid={`link-invoice-${m.key}`}>
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} aria-hidden />
        {invoice.number} · {t(`billingSection.invoiceStatus.${st}`, { defaultValue: st })}
      </Link>;
      })}</span>;
    }
    // MB1: a past month with money and no invoice was either missed or billed before the CRM.
    const start = billingStartMonth?.slice(0, 7);
    const owed = !!start && m.past && m.totalCents > 0;
    const beforeStart = owed && m.key < start;
    const missed = owed && !beforeStart && ["signed", "active", "renewed"].includes(term.status)
      && !(snowLineOnly && term.snowPricing === "time_and_materials");
    const color = missed ? TONE.amber : TONE.grey;
    return <span className={cn("inline-flex w-fit items-center gap-1.5 rounded-full border px-2 py-px text-xs", missed ? "font-medium" : "text-muted-foreground")}
      style={{ borderColor: `color-mix(in srgb, ${color} 40%, transparent)`, ...(missed ? { background: `color-mix(in srgb, ${color} 12%, transparent)` } : {}) }} data-testid={`text-invoice-none-${m.key}`}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} aria-hidden />
      {t(missed ? "billingSection.notInvoiced" : beforeStart ? "billingSection.beforeCrm" : m.past ? "billingSection.noInvoice" : "billingSection.notBilled")}</span>;
  };

  return (
    <section className={cn("min-w-0 rounded-lg border bg-card text-card-foreground", editing && "ring-2 ring-primary/40 border-primary/50")}
      data-testid="section-billing" aria-label={t("billingSection.title")}>
      <style>{FLASH_CSS}</style>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-t-lg border-b px-4 py-2.5" style={{ background: wash(TONE.green, 8) }}>
        <Button type="button" size="sm" variant="outline" className="h-8 gap-1 pl-2" aria-expanded={open} aria-controls={bodyId}
          onClick={() => onToggle(!open)} data-testid="button-toggle-billing">
          {open ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
          <span className="font-semibold">{t("billingSection.title")}</span>
        </Button>
        <span className="min-w-0 text-sm" data-testid="text-next-bill">
          {perStormOnly ? t("billingSection.perStorm") : next ? <>
            {t("billingSection.nextBill", { month: monthText(next.key, lang) })}{" "}
            <b className="tabular-nums">{cents2(next.totalCents)}</b>{" "}
            <span className="text-xs text-muted-foreground">({p.lines.filter(l => (next.amounts[l.name] ?? 0) > 0).map(l => `${l.name} ${cents2(next.amounts[l.name])}`).join(" + ")})</span>
          </> : <span className="text-muted-foreground">{t("billingSection.noMoreBills")}</span>}
        </span>
        {canEdit && (
          <span className="ml-auto flex flex-wrap gap-2">
            <Button type="button" size="sm" className="h-8" disabled={chargeDisabled} onClick={onAddCharge} data-testid="button-add-charge">
              <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />{t("billingSection.addCharge")}
            </Button>
            {!editing && <Button type="button" size="sm" variant="outline" className="h-8" disabled={editDisabled} onClick={onEditSchedule} data-testid="button-edit-billing">
              <Pencil className="mr-1 h-3.5 w-3.5" aria-hidden />{t("billingSection.editSchedule")}
            </Button>}
          </span>
        )}
      </div>
      {notices && <div className="space-y-2 px-4 pt-3 empty:hidden">{notices}</div>}
      <div id={bodyId} hidden={!open} data-testid="billing-body">
        {open && (editing ? <div className="p-4">{editor}</div> : (
          <div className="divide-y">
            <div className="space-y-2 px-4 py-3" data-testid="billing-sub-season">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("billingSection.thisSeason")}</h3>
              {snow && !perStormOnly && <p className="text-sm" data-testid="text-snow-billing">
                {tm ? "Snow billed per event (time and materials)" : `Flat rate ${money(term.snowFlatPriceCents)}, paid on the Snow line`}</p>}
              {perStormOnly ? <p className="text-sm" data-testid="text-snow-billing">{t("billingSection.perStorm")}</p>
                : !p.lines.length ? <p className="text-sm text-muted-foreground" data-testid="empty-billing">{t("billingSection.empty")}</p> : (
                <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,12rem),1fr))]">
                  {p.lines.map(l => (
                    <div key={l.name} className="min-w-0 rounded-md border border-l-4 border-t-[3px] bg-background px-3 py-2" style={{ borderLeftColor: lineColor(p.lines, l.name), borderTopColor: lineColor(p.lines, l.name) }} data-testid={`billing-line-${l.name}`}>
                      <div className="flex items-center gap-1 truncate text-xs text-muted-foreground">{l.name}{l.fee && <FeeTag testId={`tag-fee-${l.name}`} />}</div>
                      <div className="text-base font-semibold tabular-nums">{money(l.yearCents)}<span className="text-xs font-normal text-muted-foreground"> {t("billingSection.perYear")}</span></div>
                    </div>
                  ))}
                  {fees.cents > 0 && term.annualPriceCents != null && <div className="rounded-md border bg-background px-3 py-2" data-testid="text-contract-split">
                    <div className="text-xs text-muted-foreground">{t("billingSection.contractPlusFees")}</div>
                    <div className="text-base font-semibold tabular-nums">{money(term.annualPriceCents + fees.cents)}</div>
                    <div className="text-xs text-muted-foreground">{t("contractFees.split", { contract: money(term.annualPriceCents), fees: money(fees.cents), names: fees.names.join(", ") })}</div>
                  </div>}
                  {(term.durationMonths ?? 0) > 12 && term.contractTotalCents != null && <div className="rounded-md border bg-background px-3 py-2" data-testid="text-billing-contract-total">
                    <div className="text-xs text-muted-foreground">{t("billingSection.contractTotal", { count: term.durationMonths })}</div>
                    <div className="text-base font-semibold tabular-nums">{money(term.contractTotalCents)}</div>
                  </div>}
                </div>
              )}
            </div>
            {!perStormOnly && p.lines.length > 0 && <>
              <div className="space-y-2 px-4 py-3" data-testid="billing-sub-bars">
                <div className="flex flex-wrap items-baseline gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("billingSection.monthlyTotals")}</h3>
                  <span className="text-xs text-muted-foreground" data-testid="text-billing-summary">
                    {t("billingSection.barSummary", { total: money(barTotal), count: paidCount,
                      from: barMonths[0] ? monthText(barMonths[0].key, lang) : "", through: barMonths.length ? monthText(barMonths[barMonths.length - 1].key, lang) : "" })}</span>
                </div>
                <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${Math.max(barMonths.length, 1)}, minmax(0, 1fr))` }} data-testid="strip-billing-months">
                  {barMonths.map((m, i) => (
                    <button key={m.key} type="button" onClick={() => jump(m.key)} className="group rounded-sm border p-0.5 text-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                      title={`${monthText(m.key, lang)}: ${cents2(m.totalCents)}`} aria-label={`${monthText(m.key, lang)}: ${cents2(m.totalCents)}`} data-testid={`bar-billing-${i}`}>
                      <div className={cn("flex h-12 flex-col-reverse overflow-hidden rounded-sm bg-muted", m.current && "ring-1 ring-primary")}>
                        {p.lines.map(l => (m.amounts[l.name] ?? 0) > 0 && (
                          <i key={l.name} className="block w-full flex-none transition-opacity group-hover:opacity-100"
                            style={{ height: `${((m.amounts[l.name] ?? 0) / max) * 100}%`, background: lineColor(p.lines, l.name), opacity: m.current ? 1 : 0.7 }} />
                        ))}
                      </div>
                      <div className={cn("mt-1 text-[10px]", m.current ? "font-semibold text-foreground" : "text-muted-foreground")}>{monthText(m.key, "en").slice(0, 3)}</div>
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">{t("billingSection.barHint")}</p>
              </div>
              <div className="space-y-2 px-4 py-3" data-testid="billing-sub-months">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("billingSection.monthByMonth")}</h3>
                  <span className="text-xs text-muted-foreground">{t("billingSection.caption")}</span>
                  <span className="ml-auto flex flex-wrap items-center gap-2">
                    {p.years.length > 1 && (
                      <div className="inline-flex rounded-md border p-0.5" role="group" aria-label={t("billingSection.contractYear")} data-testid="seg-billing-year">
                        {p.years.map(y => (
                          <button key={y.index} type="button" aria-pressed={y.index === yearIdx} onClick={() => setYear(y.index)}
                            className={cn("rounded border px-2.5 py-1 text-xs tabular-nums transition-colors", y.index === yearIdx ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                            data-testid={`button-billing-year-${y.index}`}>{monthText(y.from, lang)} {"\u2013"} {monthText(y.through, lang)}</button>
                        ))}
                      </div>
                    )}
                    {canEdit && (
                      <div className="relative" ref={menuRef}>
                        <Button type="button" size="sm" variant="outline" className="h-8" aria-expanded={menu} aria-haspopup="menu" disabled={chargeDisabled}
                          onClick={() => setMenu(!menu)} data-testid="button-charge-menu">{t("billingSection.endOrChange")}<ChevronDown className="ml-1 h-3.5 w-3.5" aria-hidden /></Button>
                        {menu && (
                          <div role="menu" className="absolute right-0 z-20 mt-1 flex min-w-[15rem] flex-col gap-0.5 rounded-md border bg-popover p-1.5 shadow-md" data-testid="menu-charge">
                            {p.lines.map(l => (
                              <button key={l.name} type="button" role="menuitem" className="rounded border px-2 py-1.5 text-left text-sm hover:bg-muted"
                                onClick={() => { setMenu(false); onEndCharge(l.name); }} data-testid={`menu-end-${l.name}`}>{t("billingSection.endLine", { name: l.name })}</button>
                            ))}
                            <button type="button" role="menuitem" className="rounded border px-2 py-1.5 text-left text-sm hover:bg-muted"
                              onClick={() => { setMenu(false); onChangeCharge(); }} data-testid="menu-change-amount">{t("billingSection.changeAmount")}</button>
                          </div>
                        )}
                      </div>
                    )}
                  </span>
                </div>
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-sm tabular-nums" data-testid="table-billing-months">
                    <caption className="sr-only">{t("billingSection.caption")}</caption>
                    <thead>
                      <tr className="text-xs" style={{ background: wash(TONE.green, 8) }}>
                        <th scope="col" className="px-3 py-2 text-left font-semibold">{t("billingSection.month")}</th>
                        {p.lines.map(l => <th key={l.name} scope="col" className="px-3 py-2 text-right font-semibold whitespace-nowrap" style={l.fee ? { background: wash(TONE.grey, 14) } : undefined}>
                          <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: lineColor(p.lines, l.name) }} aria-hidden />
                          {l.name}{l.fee ? ` ${t("billingSection.feeSuffix")}` : ""}</th>)}
                        <th scope="col" className="px-3 py-2 text-right font-semibold">{t("billingSection.total")}</th>
                        <th scope="col" className="px-3 py-2 text-left font-semibold">{t("billingSection.invoice")}</th>
                      </tr>
                    </thead>
                    <tbody ref={tableRef}>
                      {yearMonths.map((m, ri) => (
                        <tr key={m.key} id={`billing-${m.key}`} data-month={m.key} tabIndex={-1}
                          className={cn("border-t outline-none focus-visible:ring-2 focus-visible:ring-primary/50", m.outside && "text-muted-foreground", m.current && !m.outside && "bg-primary/10", !m.current && ri % 2 === 1 && "bg-muted/40", flash === m.key && "billing-row-flash")}
                          data-testid={`row-billing-month-${m.key}`}>
                          <th scope="row" className="px-3 py-1.5 text-left font-normal whitespace-nowrap">
                            <span className={cn(m.outside && "line-through decoration-muted-foreground/50")}>{monthText(m.key, lang)}</span>
                            {m.outside && <span className="block text-xs font-medium" style={{ color: "var(--ts-waiting)" }}>{t("contractIntegrity.outside")}</span>}
                          </th>
                          {p.lines.map(l => <td key={l.name} className="px-3 py-1.5 text-right" style={l.fee ? { background: `color-mix(in srgb, ${TONE.grey} 7%, transparent)` } : undefined}>{(m.amounts[l.name] ?? 0) ? cents2(m.amounts[l.name]) : "\u2014"}</td>)}
                          <td className="px-3 py-1.5 text-right font-medium" data-testid={`text-month-total-${m.key}`}>{cents2(m.totalCents)}</td>
                          <td className="px-3 py-1.5 text-left whitespace-nowrap" data-testid={`cell-invoice-${m.key}`}>{invoiceCell(m)}</td>
                        </tr>
                      ))}
                      <tr className="border-t-2 font-semibold" style={{ background: wash(TONE.green, 12) }} data-testid="row-billing-year-total">
                        <th scope="row" className="px-3 py-1.5 text-left">{t("billingSection.yearTotal")}</th>
                        {p.lines.map(l => <td key={l.name} className="px-3 py-1.5 text-right">{cents2(billedYear.reduce((s, m) => s + (m.amounts[l.name] ?? 0), 0))}</td>)}
                        <td className="px-3 py-1.5 text-right" data-testid="text-year-total">{cents2(billedYear.reduce((s, m) => s + m.totalCents, 0))}</td>
                        <td />
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </>}
          </div>
        ))}
      </div>
    </section>
  );
}
