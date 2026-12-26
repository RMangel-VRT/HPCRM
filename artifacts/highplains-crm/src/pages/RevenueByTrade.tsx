import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Redirect } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InvoicingLayout } from "@/components/invoices/InvoicingRail";
import { TradeChip, TypeIcon, tradeColorVar } from "@/components/revenue/RevenueTradeUI";
import { useAuth } from "@/hooks/use-auth";
import { useRevenueGrid } from "@/hooks/use-revenue-grid";
import { formatCents } from "@/lib/hardscapeCatalog";
import { INVOICES_API, INVOICING_BASE, invoiceEditorPath, invoiceErrorMessage, invoiceGet, invoiceKeys, useInvoiceCenterFeature } from "@/lib/invoices";
import { shiftMonthStart } from "@/lib/statements";
import { POSTING_KEYS, POSTING_KEY_META, REVENUE_TRADES, REVENUE_TYPES, type RevenueTrade, type RevenueType } from "@shared/estimateSetup";
import type { RevenueByTradeCellDto, RevenueByTradeReportDto } from "@shared/schema";

const coloradoMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);

export default function RevenueByTradePage() {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const feature = useInvoiceCenterFeature(companyId, userId);
  if (!feature.settled) return null;
  if (!feature.enabled) return <Redirect to={INVOICING_BASE} replace />;
  return (
    <InvoicingLayout activeKey="revenue_by_trade" companyId={companyId} userId={userId}>
      <Report key={`${companyId}:${userId}`} companyId={companyId} userId={userId} />
    </InvoicingLayout>
  );
}

function Report({ companyId, userId }: { companyId: string; userId: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [month, setMonth] = useState(coloradoMonth);
  const [selected, setSelected] = useState<string | null>(null);
  const { itemByKey } = useRevenueGrid(companyId);
  const query = useQuery<RevenueByTradeReportDto>({
    queryKey: [...invoiceKeys.all(companyId, userId), "revenue-by-trade", month],
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/reports/revenue-by-trade?month=${month}`, companyId, signal),
    refetchOnMount: "always",
  });
  const report = query.data;
  const money = (cents: number) => formatCents(cents, lang);
  const pick = (value: string) => { setMonth(value); setSelected(null); };
  const shift = (by: number) => pick(shiftMonthStart(`${month}-01`, by).slice(0, 7));

  const cells = new Map((report?.cells ?? []).map((c) => [`${c.trade}:${c.type}`, c]));
  const max = Math.max(1, ...(report?.cells ?? []).map((c) => c.amountCents));
  const total = (match: (c: RevenueByTradeCellDto) => boolean) => (report?.cells ?? []).filter(match).reduce((n, c) => n + c.amountCents, 0);
  const cell = selected ? cells.get(selected) : undefined;
  /** Where this cell posts today: the items of the keys behind it, else of the cell's keys in the grid. */
  const destination = (c: RevenueByTradeCellDto) => {
    const keys = c.lines.length ? c.lines.map((l) => l.category)
      : POSTING_KEYS.filter((k) => POSTING_KEY_META[k].trade === c.trade && POSTING_KEY_META[k].type === c.type);
    return [...new Set(keys.map((k) => itemByKey.get(k)?.qboItemName || t("qboSetup.notLinkedShort")))].join(", ");
  };
  const label = (trade: RevenueTrade, type: RevenueType) => `${t(`qboSetup.trade.${trade}`)} · ${t(`qboSetup.typeCol.${type}`)}`;

  return (
    <div data-testid="page-revenue-by-trade">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("invoiceCenter.revenueByTrade.title")}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">{t("invoiceCenter.revenueByTrade.sub")}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="icon" variant="outline" onClick={() => shift(-1)} aria-label={t("invoiceCenter.revenueByTrade.previous")} data-testid="button-month-previous"><ChevronLeft className="h-4 w-4" /></Button>
          <Input type="month" value={month} onChange={(e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) pick(e.target.value); }}
            aria-label={t("invoiceCenter.revenueByTrade.month")} className="w-44" data-testid="input-report-month" />
          <Button size="icon" variant="outline" onClick={() => shift(1)} aria-label={t("invoiceCenter.revenueByTrade.next")} data-testid="button-month-next"><ChevronRight className="h-4 w-4" /></Button>
        </div>
      </div>

      {query.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border bg-card px-4 py-6 text-sm">
          <span className="text-destructive">{invoiceErrorMessage(query.error, t)}</span>
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>{t("invoiceCenter.retry")}</Button>
        </div>
      ) : !report ? (
        <div role="status" className="h-64 animate-pulse rounded-md bg-muted" />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">{t("invoiceCenter.revenueByTrade.invoiceCount", { count: report.invoiceCount })}</span>
            {report.notInQuickBooksCount === 0 && report.differsInQuickBooksCount === 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border bg-card px-2 py-0.5 font-semibold" data-testid="badge-qbo-matches">
                <Check aria-hidden className="h-3 w-3" />{t("invoiceCenter.revenueByTrade.matches")}
              </span>
            )}
            {report.notInQuickBooksCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border bg-card px-2 py-0.5 font-semibold" data-testid="badge-qbo-missing">
                <AlertTriangle aria-hidden className="h-3 w-3" />{t("invoiceCenter.revenueByTrade.notInQbo", { count: report.notInQuickBooksCount })}
              </span>
            )}
            {report.differsInQuickBooksCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border bg-card px-2 py-0.5 font-semibold" data-testid="badge-qbo-differs">
                <AlertTriangle aria-hidden className="h-3 w-3" />{t("invoiceCenter.revenueByTrade.differs", { count: report.differsInQuickBooksCount })}
              </span>
            )}
          </div>

          <div className="overflow-x-auto rounded-md border bg-card">
            <table className="w-full text-sm tabular-nums" data-testid="table-revenue-by-trade">
              <thead className="bg-muted/80 text-xs">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">{t("invoiceCenter.revenueByTrade.trade")}</th>
                  {REVENUE_TYPES.map((type) => (
                    <th key={type} className="px-3 py-2 text-right font-semibold">
                      <span className="inline-flex items-center gap-1"><TypeIcon type={type} className="h-3 w-3" />{t(`qboSetup.typeCol.${type}`)}</span>
                    </th>
                  ))}
                  <th className="px-3 py-2 text-right font-semibold">{t("invoiceCenter.revenueByTrade.total")}</th>
                </tr>
              </thead>
              <tbody>
                {REVENUE_TRADES.map((trade) => (
                  <tr key={trade} className="border-t" data-testid={`row-trade-${trade}`}>
                    <th className="px-3 py-1.5 text-left"><TradeChip trade={trade} /></th>
                    {REVENUE_TYPES.map((type) => {
                      const key = `${trade}:${type}`;
                      const value = cells.get(key);
                      if (!value) return <td key={type} className="px-3 py-1.5 text-right text-muted-foreground/50">—</td>;
                      const intensity = Math.round(8 + 32 * Math.max(0, value.amountCents) / max);
                      return (
                        <td key={type} className="p-0.5">
                          <button type="button" aria-pressed={selected === key} onClick={() => setSelected(selected === key ? null : key)}
                            data-testid={`cell-${trade}-${type}`}
                            className={`w-full rounded px-2.5 py-1.5 text-right ${selected === key ? "outline outline-2 outline-foreground" : ""}`}
                            style={{ background: `color-mix(in srgb, ${tradeColorVar(trade)} ${intensity}%, transparent)` }}>
                            {money(value.amountCents)}
                          </button>
                        </td>
                      );
                    })}
                    <td className="px-3 py-1.5 text-right font-semibold" data-testid={`total-trade-${trade}`}>{money(total((c) => c.trade === trade))}</td>
                  </tr>
                ))}
                <tr className="border-t-2 font-semibold" data-testid="row-all-trades">
                  <th className="px-3 py-2 text-left">{t("invoiceCenter.revenueByTrade.allTrades")}</th>
                  {REVENUE_TYPES.map((type) => <td key={type} className="px-3 py-2 text-right">{money(total((c) => c.type === type))}</td>)}
                  <td className="px-3 py-2 text-right" data-testid="total-all-trades">{money(total(() => true))}</td>
                </tr>
                <tr className="border-t text-muted-foreground" data-testid="row-discounts">
                  <th className="px-3 py-2 text-left font-normal">{t("invoiceCenter.revenueByTrade.discounts")}</th>
                  <td colSpan={REVENUE_TYPES.length} />
                  <td className="px-3 py-2 text-right" data-testid="total-discounts">{money(-report.discountCents)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {cell && (
            <section className="mt-4 overflow-hidden rounded-md border bg-card" data-testid="panel-drilldown">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
                <h2 className="text-sm font-semibold">{label(cell.trade, cell.type)} · {money(cell.amountCents)}</h2>
                <span className="rounded border px-1.5 py-px text-[11px] text-muted-foreground" data-testid="tag-cell-qbo">
                  {t("projectBilling.breakdown.qboTag", { items: destination(cell) })}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px] tabular-nums">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      {(["invoice", "customer", "line", "category"] as const).map((column) => (
                        <th key={column} className="px-3 py-1.5 text-left font-medium">{t(`invoiceCenter.revenueByTrade.col.${column}`)}</th>
                      ))}
                      <th className="px-3 py-1.5 text-right font-medium">{t("invoiceCenter.revenueByTrade.col.amount")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cell.lines.map((line) => (
                      <tr key={line.id} className="border-t" data-testid={`row-drilldown-${line.id}`}>
                        <td className="whitespace-nowrap px-3 py-1.5">
                          <Link href={invoiceEditorPath(line.invoiceId)} className="font-mono text-primary underline">{line.invoiceNumber}</Link>
                        </td>
                        <td className="px-3 py-1.5">{line.customerName}</td>
                        <td className="px-3 py-1.5">{line.description}</td>
                        <td className="px-3 py-1.5">{line.reportCategory}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-right">{money(line.amountCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
