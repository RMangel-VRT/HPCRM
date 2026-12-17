import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { builderPath } from "@/lib/estimateBuilder";
import { formatCents } from "@/lib/hardscapeCatalog";
import { invoiceEditorPath, type InvoiceDetailDto } from "@/lib/invoices";
import {
  computeStageLabelMap,
  formatPct,
  projectBillingPanelHref,
  useEstimateProjectLedger,
} from "@/lib/projectBilling";
import { cn } from "@/lib/utils";

export interface ProjectBillingInvoiceBoxProps {
  invoice: InvoiceDetailDto;
  companyId: string;
  userId: string;
}

export function ProjectBillingInvoiceBox({
  invoice,
  companyId,
  userId,
}: ProjectBillingInvoiceBoxProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;

  const estimateId = invoice.progressEstimateId ?? invoice.acceptedEstimate?.id ?? null;
  const shouldCheck = !!estimateId && (invoice.billingStage != null || invoice.progressEstimateId != null || invoice.lines.some((l) => l.sourceType === "estimate_line"));

  const ledgerQuery = useEstimateProjectLedger(companyId, userId, estimateId, shouldCheck);
  const ledger = ledgerQuery.data;

  const stageLabels = useMemo(
    () => (ledger ? computeStageLabelMap(ledger.invoices, t) : new Map<string, string>()),
    [ledger, t],
  );

  if (!shouldCheck || !ledger) return null;
  if (invoice.billingStage == null && !ledger.hasProgressInvoices) return null;

  const currentIdx = ledger.invoices.findIndex((i) => i.id === invoice.id);
  const currentInv = currentIdx >= 0 ? ledger.invoices[currentIdx] : null;
  const prevBilledCents = currentIdx > 0
    ? ledger.invoices.slice(0, currentIdx).reduce((sum, i) => sum + i.estimateNetCents, 0)
    : 0;
  const thisInvoiceCents = currentInv ? currentInv.estimateNetCents : invoice.preTaxTotalCents;
  const remainingAfterCents = ledger.totals.estimateNetCents - prevBilledCents - thisInvoiceCents;

  const { estimateNetCents, billedCents, paidCents, draftCents, leftToBillCents } = ledger.totals;
  const paidWidth = estimateNetCents > 0 ? Math.min(100, (paidCents / estimateNetCents) * 100) : 0;
  const sentWidth = estimateNetCents > 0 ? Math.min(100 - paidWidth, (Math.max(0, billedCents - paidCents) / estimateNetCents) * 100) : 0;
  const draftWidth = estimateNetCents > 0 ? Math.min(100 - paidWidth - sentWidth, (draftCents / estimateNetCents) * 100) : 0;

  const existingDraft = ledger.invoices.find((i) => i.status === "draft") ?? null;
  const ticketId = ledger.estimate.ticketId ?? invoice.sourceJob?.id ?? null;
  const jobTitle = invoice.sourceJob?.title ?? ledger.estimate.title;
  const currentStageLabel = currentInv
    ? (stageLabels.get(currentInv.id) ?? currentInv.stage)
    : invoice.billingStage === "deposit"
      ? t("projectBilling.stage.deposit")
      : invoice.billingStage === "final"
        ? t("projectBilling.stage.final")
        : t("projectBilling.stage.progressShort");

  const openPanelHref = projectBillingPanelHref(ticketId, ledger.estimate.estimateId, false);
  const billNextHref = existingDraft
    ? invoiceEditorPath(existingDraft.id)
    : projectBillingPanelHref(ticketId, ledger.estimate.estimateId, true);

  return (
    <section
      data-testid="box-invoice-project-billing"
      className="rounded-xl border border-blue-200 border-l-4 border-l-[#005caa] bg-blue-50/50 px-4 py-3 dark:border-blue-900 dark:border-l-blue-500 dark:bg-blue-950/25"
    >
      <div className="flex flex-wrap items-center gap-4">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-[#005caa] dark:text-blue-300">
            {t("projectBilling.title")}
          </div>
          <div className="mt-0.5 text-xs text-foreground">
            {currentStageLabel} {t("projectBilling.of")}{" "}
            <Link
              href={builderPath(ledger.estimate.estimateId)}
              data-testid="link-pb-box-estimate"
              className="font-semibold text-primary underline hover:no-underline"
            >
              {ledger.estimate.estimateNumber} v{ledger.estimate.versionNumber}
            </Link>
            {jobTitle && (
              <>
                {" · "}
                {ticketId ? (
                  <Link
                    href={`/dashboard/tickets/${encodeURIComponent(ticketId)}`}
                    data-testid="link-pb-box-ticket"
                    className="font-semibold text-primary underline hover:no-underline"
                  >
                    {jobTitle}
                  </Link>
                ) : (
                  <span className="font-semibold">{jobTitle}</span>
                )}
              </>
            )}
          </div>
        </div>

        {/* Mini stacked bar */}
        <div className="min-w-[210px] flex-1">
          <div className="text-xs text-muted-foreground" data-testid="text-pb-box-progress">
            {t("projectBilling.invoiceBox.projectProgress", {
              billedPct: formatPct(estimateNetCents > 0 ? billedCents / estimateNetCents : 0),
              paidPct: formatPct(estimateNetCents > 0 ? paidCents / estimateNetCents : 0),
              left: formatCents(leftToBillCents, lang),
            })}
          </div>
          <div className="mt-1 flex h-2.5 overflow-hidden rounded-full bg-muted">
            {paidWidth > 0 && <i style={{ width: `${paidWidth}%` }} className="block h-full bg-[#4f8524]" />}
            {sentWidth > 0 && <i style={{ width: `${sentWidth}%` }} className="block h-full bg-[#2f6cad]" />}
            {draftWidth > 0 && (
              <i
                style={{
                  width: `${draftWidth}%`,
                  background: "repeating-linear-gradient(45deg, var(--money-draft) 0 4px, var(--money-draft-2) 4px 8px)",
                }}
                className="block h-full"
              />
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" asChild data-testid="button-open-project-billing">
            <Link href={openPanelHref}>{t("projectBilling.invoiceBox.openProjectBilling")}</Link>
          </Button>
          <Button size="sm" asChild data-testid="button-bill-next">
            <Link href={billNextHref}>
              {existingDraft
                ? t("projectBilling.invoiceBox.billNextDraft", { number: existingDraft.number })
                : t("projectBilling.invoiceBox.billNext")}
            </Link>
          </Button>
        </div>
      </div>

      {/* Sequence chips */}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs" data-testid="list-pb-sequence-chips">
        {ledger.invoices.map((inv, idx) => {
          const isCurrent = inv.id === invoice.id;
          const statusLabel =
            inv.status === "draft"
              ? t("projectBilling.pill.draft")
              : inv.paymentState === "paid"
                ? t("projectBilling.pill.paid")
                : t("projectBilling.pill.sent");
          const pillTone =
            inv.status === "draft"
              ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
              : inv.paymentState === "paid"
                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                : "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-200";
          return (
            <span key={inv.id} className="inline-flex items-center gap-1.5">
              {idx > 0 && <span className="text-muted-foreground" aria-hidden>→</span>}
              <Link
                href={invoiceEditorPath(inv.id)}
                data-testid={`chip-pb-invoice-${inv.id}`}
                aria-current={isCurrent ? "page" : undefined}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border bg-background px-2 py-0.5 text-foreground transition-colors hover:border-primary/60",
                  isCurrent && "border-[#005caa] font-bold ring-1 ring-[#005caa] dark:border-blue-400 dark:ring-blue-400",
                )}
              >
                <span className="font-mono">{inv.number}</span>
                <span>· {stageLabels.get(inv.id) ?? inv.stage}</span>
                <span className={cn("rounded-full px-1.5 py-px text-[10px] font-semibold", pillTone)}>
                  {statusLabel}
                </span>
              </Link>
            </span>
          );
        })}
      </div>

      {/* Summary line */}
      <div className="mt-2 text-xs text-muted-foreground tabular-nums" data-testid="text-pb-box-summary">
        {t("projectBilling.invoiceBox.thisInvoiceSummary", {
          prev: formatCents(prevBilledCents, lang),
          thisInv: formatCents(thisInvoiceCents, lang),
          remaining: formatCents(remainingAfterCents, lang),
        })}
      </div>
    </section>
  );
}
