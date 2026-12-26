import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight } from "lucide-react";
import { TradeChip, TypeIcon, tradeColorVar } from "@/components/revenue/RevenueTradeUI";
import { typeShade } from "@/components/revenue/tradeShades";
import { useRevenueGrid } from "@/hooks/use-revenue-grid";
import { formatCents } from "@/lib/hardscapeCatalog";
import { formatPct } from "@/lib/projectBilling";
import { POSTING_KEY_META, REVENUE_TRADES, REVENUE_TYPES, type RevenueTrade, type RevenueType } from "@shared/estimateSetup";
import type { ProjectLedgerDto, ProjectLedgerLineDto } from "@shared/schema";

interface Totals { amountCents: number; billedCents: number }
interface CategoryNode extends Totals { name: string; lines: ProjectLedgerLineDto[] }
interface TypeNode extends Totals { type: RevenueType; categories: CategoryNode[] }
interface TradeNode extends Totals { trade: RevenueTrade; keys: ProjectLedgerLineDto["category"][]; types: TypeNode[] }

const sum = (lines: readonly ProjectLedgerLineDto[]): Totals => ({
  amountCents: lines.reduce((n, l) => n + l.amountCents, 0),
  billedCents: lines.reduce((n, l) => n + l.billedCents, 0),
});

/** Trade > type > report category > line. Lines removed by a change order stay only while they carry billing. */
export function revenueTree(lines: readonly ProjectLedgerLineDto[]): TradeNode[] {
  const shown = lines.filter((l) => !l.removed || l.billedCents !== 0);
  return REVENUE_TRADES.flatMap((trade) => {
    const own = shown.filter((l) => POSTING_KEY_META[l.category].trade === trade);
    if (!own.length) return [];
    const types = REVENUE_TYPES.flatMap((type) => {
      const typed = own.filter((l) => POSTING_KEY_META[l.category].type === type);
      if (!typed.length) return [];
      const categories = [...new Set(typed.map((l) => l.reportCategory))].sort((a, b) => a.localeCompare(b)).map((name) => {
        const rows = typed.filter((l) => l.reportCategory === name);
        return { name, lines: rows, ...sum(rows) };
      });
      return [{ type, categories, ...sum(typed) }];
    });
    return [{ trade, types, keys: [...new Set(own.map((l) => l.category))], ...sum(own) }];
  });
}

export function RevenueBreakdownCard({ ledger, companyId }: { ledger: ProjectLedgerDto; companyId: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { itemByKey, hasData } = useRevenueGrid(companyId);
  const [open, setOpen] = useState(false);
  // Nodes that differ from their default: trades and categories start open, types start closed.
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const trades = useMemo(() => (open ? revenueTree(ledger.lines) : []), [open, ledger.lines]);
  const projectCents = trades.reduce((n, x) => n + x.amountCents, 0);
  const discounted = ledger.estimate.laborDiscountCents + ledger.estimate.totalDiscountCents > 0;
  const money = (cents: number) => formatCents(cents, lang);
  const toggle = (id: string) => setToggled((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const destination = (keys: TradeNode["keys"]) => [...new Set(keys.map((k) => itemByKey.get(k)?.qboItemName || t("qboSetup.notLinkedShort")))].join(", ");

  const row = (id: string, depth: number, expanded: boolean, label: React.ReactNode, totals: Totals, className = "") => (
    <tr key={id} className={`border-t ${className}`}>
      <td className="py-1.5 pr-3" style={{ paddingLeft: `${12 + depth * 20}px` }}>
        <button type="button" aria-expanded={expanded} onClick={() => toggle(id)} data-testid={`button-breakdown-${id}`}
          className="flex w-full flex-wrap items-center gap-1.5 text-left">
          {expanded ? <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0" />}
          {label}
        </button>
      </td>
      <td className="whitespace-nowrap px-3 py-1.5 text-right">{money(totals.amountCents)}</td>
      <td className="whitespace-nowrap px-3 py-1.5 text-right">{money(totals.billedCents)}</td>
    </tr>
  );

  return (
    <section className="overflow-hidden rounded-xl border bg-card shadow-xs" data-testid="card-revenue-breakdown">
      <h2>
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="button-revenue-breakdown"
          className="flex w-full items-center gap-2 bg-muted/40 px-4 py-2.5 text-left text-sm font-semibold">
          {open ? <ChevronDown aria-hidden className="h-4 w-4" /> : <ChevronRight aria-hidden className="h-4 w-4" />}
          {t("projectBilling.breakdown.title")}
        </button>
      </h2>
      {open && (
        <div className="border-t">
          <div className="grid gap-2.5 p-4 sm:grid-cols-2 lg:grid-cols-3">
            {trades.filter((x) => x.amountCents > 0).map((x) => (
              <div key={x.trade} className="rounded-lg border border-t-[3px] bg-background px-3 py-2"
                style={{ borderTopColor: tradeColorVar(x.trade) }} data-testid={`card-trade-${x.trade}`}>
                <div className="flex items-center justify-between gap-2">
                  <TradeChip trade={x.trade} />
                  <span className="text-xs text-muted-foreground">{t("projectBilling.breakdown.share", { pct: formatPct(projectCents > 0 ? x.amountCents / projectCents : 0) })}</span>
                </div>
                <div className="mt-1 text-lg font-bold tabular-nums">{money(x.amountCents)}</div>
                <div className="mt-1 flex h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  {x.types.map((y) => (
                    <i key={y.type} className="block h-full" data-testid={`bar-${x.trade}-${y.type}`}
                      style={{ width: `${(y.amountCents / x.amountCents) * 100}%`, background: typeShade(tradeColorVar(x.trade), y.type) }} />
                  ))}
                </div>
                <ul className="mt-1.5 space-y-0.5 text-xs">
                  {x.types.filter((y) => y.amountCents > 0).map((y) => (
                    <li key={y.type} className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5">
                        <i aria-hidden className="h-2 w-2 rounded-sm" style={{ background: typeShade(tradeColorVar(x.trade), y.type) }} />
                        <TypeIcon type={y.type} className="h-3 w-3 text-muted-foreground" />
                        {t(`qboSetup.typeCol.${y.type}`)}
                      </span>
                      <span className="tabular-nums">{money(y.amountCents)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto border-t">
            <table className="w-full text-[13px] tabular-nums" data-testid="table-revenue-breakdown">
              <thead className="bg-muted/80 text-xs">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">{t("projectBilling.breakdown.colName")}</th>
                  <th className="px-3 py-2 text-right font-semibold">{t("projectBilling.breakdown.colEstimate")}</th>
                  <th className="px-3 py-2 text-right font-semibold">{t("projectBilling.breakdown.colBilled")}</th>
                </tr>
              </thead>
              <tbody>
                {trades.flatMap((x) => {
                  const tradeOpen = !toggled.has(x.trade);
                  const rows = [row(x.trade, 0, tradeOpen, (
                    <>
                      <TradeChip trade={x.trade} />
                      {hasData && (
                        <span className="rounded border px-1.5 py-px text-[11px] text-muted-foreground" data-testid={`tag-qbo-${x.trade}`}>
                          {t("projectBilling.breakdown.qboTag", { items: destination(x.keys) })}
                        </span>
                      )}
                    </>
                  ), x, "font-semibold")];
                  if (!tradeOpen) return rows;
                  for (const y of x.types) {
                    const typeId = `${x.trade}-${y.type}`;
                    const typeOpen = toggled.has(typeId);
                    rows.push(row(typeId, 1, typeOpen, (
                      <><TypeIcon type={y.type} />{t(`qboSetup.typeCol.${y.type}`)}</>
                    ), y));
                    if (!typeOpen) continue;
                    for (const category of y.categories) {
                      const categoryId = `${typeId}-${category.name}`;
                      const categoryOpen = !toggled.has(categoryId);
                      rows.push(row(categoryId, 2, categoryOpen, category.name, category, "text-muted-foreground"));
                      if (!categoryOpen) continue;
                      rows.push(...category.lines.map((l) => (
                        <tr key={l.id} className="border-t" data-testid={`row-breakdown-line-${l.id}`}>
                          <td className="py-1.5 pr-3" style={{ paddingLeft: "92px" }}>{l.name}</td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right">{money(l.amountCents)}</td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right">{money(l.billedCents)}</td>
                        </tr>
                      )));
                    }
                  }
                  return rows;
                })}
              </tbody>
            </table>
          </div>
          {discounted && <p className="border-t px-4 py-2 text-xs text-muted-foreground">{t("projectBilling.breakdown.beforeDiscounts")}</p>}
        </div>
      )}
    </section>
  );
}
