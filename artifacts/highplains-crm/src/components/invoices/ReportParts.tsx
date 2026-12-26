import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCents } from "@/lib/hardscapeCatalog";
import { invoiceEditorPath } from "@/lib/invoices";
import { shiftMonthStart } from "@/lib/statements";
import type { ReportDrillLineDto } from "@shared/schema";

export const coloradoMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);

export function MonthPicker({ month, onChange }: { month: string; onChange: (month: string) => void }) {
  const { t } = useTranslation();
  const shift = (by: number) => onChange(shiftMonthStart(`${month}-01`, by).slice(0, 7));
  return (
    <div className="flex items-center gap-1.5">
      <Button size="icon" variant="outline" onClick={() => shift(-1)} aria-label={t("invoiceCenter.revenueByTrade.previous")} data-testid="button-month-previous"><ChevronLeft className="h-4 w-4" /></Button>
      <Input type="month" value={month} onChange={(e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) onChange(e.target.value); }}
        aria-label={t("invoiceCenter.revenueByTrade.month")} className="w-44" data-testid="input-report-month" />
      <Button size="icon" variant="outline" onClick={() => shift(1)} aria-label={t("invoiceCenter.revenueByTrade.next")} data-testid="button-month-next"><ChevronRight className="h-4 w-4" /></Button>
    </div>
  );
}

/** The invoice lines behind a report amount. */
export function DrilldownLines({ lines }: { lines: ReportDrillLineDto[] }) {
  const { t, i18n } = useTranslation();
  return (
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
          {lines.map((line) => (
            <tr key={line.id} className="border-t" data-testid={`row-drilldown-${line.id}`}>
              <td className="whitespace-nowrap px-3 py-1.5">
                <Link href={invoiceEditorPath(line.invoiceId)} className="font-mono text-primary underline">{line.invoiceNumber}</Link>
              </td>
              <td className="px-3 py-1.5">{line.customerName}</td>
              <td className="px-3 py-1.5">{line.description}</td>
              <td className="px-3 py-1.5">{line.reportCategory}</td>
              <td className="whitespace-nowrap px-3 py-1.5 text-right">{formatCents(line.amountCents, i18n.language)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
