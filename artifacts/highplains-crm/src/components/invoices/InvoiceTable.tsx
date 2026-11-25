import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { FileText } from "lucide-react";
import { formatCents } from "@/lib/hardscapeCatalog";
import { formatDenver, invoiceEditorPath, type InvoiceListItemDto } from "@/lib/invoices";
import { InvoiceStatusPill, Pill } from "./InvoiceStatusPill";

export function InvoiceTableSkeleton() {
  return (
    <div className="space-y-1.5 p-3" data-testid="invoices-loading" role="status">
      {[0, 1, 2].map((i) => <div key={i} className="h-8 animate-pulse rounded bg-muted" />)}
    </div>
  );
}

export function InvoiceEmpty({ text, testId }: { text: string; testId: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center" data-testid={testId}>
      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[hsl(var(--rail-active))] text-[hsl(var(--rail-active-icon))]">
        <FileText aria-hidden className="h-4 w-4" />
      </span>
      <p className="max-w-sm text-sm text-muted-foreground">{text}</p>
    </div>
  );
}

/** Dense invoice table shared by To invoice, Drafts, In QuickBooks and Paid. */
const QBO_TONE = { reconciled: "ok", mismatch: "warn", drift: "warn", error: "warn", pushed: "info", not_pushed: "muted" } as const;

export function InvoiceTable({ rows, compact = false, qbo = false }: { rows: InvoiceListItemDto[]; compact?: boolean; qbo?: boolean }) {
  const { t, i18n } = useTranslation();
  const [, navigate] = useLocation();
  const lang = i18n.language;
  return (
    <div className="w-full max-w-full overflow-x-auto">
      <table className="w-full min-w-[760px] text-sm" data-testid="table-invoices">
        <thead className="bg-[hsl(var(--table-header))] text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.number")}</th>
            <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.customer")}</th>
            <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.title")}</th>
            {!compact && <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.source")}</th>}
            <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.lines")}</th>
            <th className="px-3 py-2 text-right font-medium">{t("invoiceCenter.col.subtotal")}</th>
            {qbo && <th className="px-3 py-2 text-right font-medium">{t("invoiceCenter.col.balance")}</th>}
            {qbo && <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.qbo")}</th>}
            <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.updated")}</th>
            <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.status")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} tabIndex={0} role="link" aria-label={`${r.number} ${r.title}`}
              onClick={() => navigate(invoiceEditorPath(r.id))}
              onKeyDown={(e) => { if (e.key === "Enter") navigate(invoiceEditorPath(r.id)); }}
              className="cursor-pointer border-t transition-colors hover:bg-[hsl(var(--rail-hover))] focus-visible:bg-[hsl(var(--rail-hover))] focus-visible:outline-none"
              data-testid={`row-invoice-${r.id}`}>
              <td className="whitespace-nowrap px-3 py-2 font-mono text-[13px] font-medium" data-testid={`text-invoice-number-${r.id}`}>{r.number}</td>
              <td className="max-w-[200px] truncate px-3 py-2">{r.customerName}</td>
              <td className="max-w-[260px] truncate px-3 py-2 text-foreground/90">{r.title}</td>
              {!compact && <td className="max-w-[180px] truncate px-3 py-2 text-muted-foreground">{r.sourceSummary}</td>}
              <td className="whitespace-nowrap px-3 py-2 tabular-nums" data-testid={`text-invoice-lines-${r.id}`}>
                {r.lineCount}
                {r.unpricedCount > 0 && <span className="text-[hsl(var(--est-warn))]"> · {t("invoiceCenter.unpricedCount", { count: r.unpricedCount })}</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{formatCents(r.subtotalCents, lang)}</td>
              {qbo && <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums" data-testid={`text-invoice-balance-${r.id}`}>{r.balanceCents == null ? "—" : formatCents(r.balanceCents, lang)}</td>}
              {qbo && <td className="px-3 py-2"><Pill tone={QBO_TONE[r.qboState]} testId={`status-invoice-qbo-${r.id}`}>{t(`invoiceCenter.qboState.${r.qboState}`)}</Pill></td>}
              <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{formatDenver(r.updatedAt, lang)}</td>
              <td className="px-3 py-2"><InvoiceStatusPill invoice={r} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
