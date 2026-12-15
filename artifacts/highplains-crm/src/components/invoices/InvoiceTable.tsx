import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "wouter";
import { FileText, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SendInvoiceDialog } from "./SendInvoiceDialog";
import { formatCents } from "@/lib/hardscapeCatalog";
import { formatDenver, invoiceEditorPath, type InvoiceListItemDto } from "@/lib/invoices";
import { projectBillingPanelHref } from "@/lib/projectBilling";
import { InvoiceStatusPill, Pill } from "./InvoiceStatusPill";
import { invoiceOverdue } from "@/lib/invoicePayments";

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

/** "Sent {date}" / "Not sent" / "Send failed" pill for the In QuickBooks list. */
export function SentPill({ row }: { row: Pick<InvoiceListItemDto, "id" | "deliveryState" | "lastSentAt"> }) {
  const { t, i18n } = useTranslation();
  const testId = `status-invoice-sent-${row.id}`;
  if (row.deliveryState === "failed") return <Pill tone="warn" testId={testId}>{t("invoiceCenter.issued.delivery.failed")}</Pill>;
  if (row.deliveryState === "sent" || row.lastSentAt) return <Pill tone="ok" testId={testId}>{row.lastSentAt ? t("invoiceCenter.send.sentOn", { date: formatDenver(row.lastSentAt, i18n.language, false) }) : t("invoiceCenter.issued.delivery.sent")}</Pill>;
  return <Pill tone="muted" testId={testId}>{t("invoiceCenter.issued.delivery.not_sent")}</Pill>;
}

function ProgressTag({ row }: { row: InvoiceListItemDto }) {
  const { t } = useTranslation();
  const badge = row.progressBadge;
  if (!badge) return null;
  const stageText =
    badge.stage === "deposit"
      ? t("projectBilling.stage.deposit")
      : badge.stage === "final"
        ? t("projectBilling.stage.final")
        : t("projectBilling.stage.progress", { n: badge.progressNumber ?? 1 });
  const href = projectBillingPanelHref(badge.ticketId, badge.estimateId, false);
  return (
    <Link
      href={href}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      data-testid={`tag-progress-invoice-${row.id}`}
      className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2 py-px text-[11px] font-medium text-[#005caa] hover:border-blue-400 hover:underline dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
    >
      {stageText} · {badge.estimateNumber}
    </Link>
  );
}

export function InvoiceTable({ rows, compact = false, qbo = false, send }: {
  rows: InvoiceListItemDto[]; compact?: boolean; qbo?: boolean; send?: { companyId: string; userId: string };
}) {
  const { t, i18n } = useTranslation();
  const [sendId, setSendId] = useState<string | null>(null);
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
            {qbo ? <><th className="px-3 py-2 font-medium">{t("invoiceCenter.payments.invoiceDate")}</th>
              <th className="px-3 py-2 font-medium">{t("invoiceCenter.payments.dueDate")}</th></>
              : <>{!compact && <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.source")}</th>}
              <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.lines")}</th></>}
            <th className="px-3 py-2 text-right font-medium">{t(qbo ? "invoiceCenter.payments.total" : "invoiceCenter.totals.preTax")}</th>
            {qbo && <th className="px-3 py-2 text-right font-medium">{t("invoiceCenter.col.balance")}</th>}
            {qbo && <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.email")}</th>}
            {qbo && <th className="px-3 py-2 font-medium">{t("invoiceCenter.col.qbo")}</th>}
            <th className="px-3 py-2 font-medium">{t(qbo ? "invoiceCenter.payments.paidDate" : "invoiceCenter.col.updated")}</th>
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
              <td className="max-w-[260px] px-3 py-2 text-foreground/90">
                <div className="truncate">{r.title}</div>
                {(compact || qbo) && r.progressBadge && (
                  <div className="mt-0.5"><ProgressTag row={r} /></div>
                )}
              </td>
              {qbo ? <><td className="whitespace-nowrap px-3 py-2">{formatDenver(r.txnDate ? `${r.txnDate}T12:00:00Z` : null, lang, false) || "—"}</td>
                <td className={`whitespace-nowrap px-3 py-2 ${invoiceOverdue(r.dueDate, r.paymentState) ? "text-destructive" : ""}`} data-testid={`text-invoice-due-${r.id}`}>{formatDenver(r.dueDate ? `${r.dueDate}T12:00:00Z` : null, lang, false) || "—"}</td></>
                : <>{!compact && (
                  <td className="max-w-[240px] px-3 py-2 text-muted-foreground">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate">{r.sourceSummary}</span>
                      <ProgressTag row={r} />
                    </div>
                  </td>
                )}
              <td className="whitespace-nowrap px-3 py-2 tabular-nums" data-testid={`text-invoice-lines-${r.id}`}>
                {r.lineCount}
                {r.unpricedCount > 0 && <span className="text-[hsl(var(--est-warn))]"> · {t("invoiceCenter.unpricedCount", { count: r.unpricedCount })}</span>}
              </td></>}
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{qbo ? r.totalCents == null ? "—" : formatCents(r.totalCents, lang) : formatCents(r.preTaxTotalCents ?? r.subtotalCents, lang)}</td>
              {qbo && <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums" data-testid={`text-invoice-balance-${r.id}`}>{r.balanceCents == null ? "—" : formatCents(r.balanceCents, lang)}</td>}
              {qbo && (
                <td className="whitespace-nowrap px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <SentPill row={r} />
                    {send && r.status === "issued" && r.deliveryState !== "sent" && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs"
                        onClick={(e) => { e.stopPropagation(); setSendId(r.id); }} onKeyDown={(e) => e.stopPropagation()}
                        data-testid={`button-send-invoice-${r.id}`}><Send className="mr-1 h-3 w-3" />{t("invoiceCenter.send.short")}</Button>
                    )}
                  </div>
                </td>
              )}
              {qbo && <td className="px-3 py-2"><Pill tone={QBO_TONE[r.qboState]} testId={`status-invoice-qbo-${r.id}`}>{t(`invoiceCenter.qboState.${r.qboState}`)}</Pill></td>}
              <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{qbo ? formatDenver(r.paidAt, lang, false) || "—" : formatDenver(r.updatedAt, lang)}</td>
              <td className="px-3 py-2">{qbo ? <Pill tone={r.paymentState === "paid" ? "ok" : r.paymentState === "partial" ? "info" : "muted"}>{t(`invoiceCenter.issued.paymentState.${r.paymentState}`)}</Pill> : <InvoiceStatusPill invoice={r} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {send && sendId && (
        <SendInvoiceDialog open onOpenChange={(o) => { if (!o) setSendId(null); }} invoiceId={sendId} companyId={send.companyId} userId={send.userId} />
      )}
    </div>
  );
}
