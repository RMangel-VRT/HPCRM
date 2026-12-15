import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { formatCents } from "@/lib/hardscapeCatalog";
import { storeInvoiceDetail, useCompanyGuard, type InvoiceDetailDto } from "@/lib/invoices";
import {
  billProjectDeposit,
  computeDepositPreview,
  formatPct,
  invalidateProjectBilling,
  projectBillingErrorMessage,
} from "@/lib/projectBilling";
import type { ProjectLedgerDto } from "@shared/schema";

export interface BillDepositDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ledger: ProjectLedgerDto;
  companyId: string;
  userId: string;
  onSaved?: (detail: InvoiceDetailDto) => void;
}

export function BillDepositDialog({
  open,
  onOpenChange,
  ledger,
  companyId,
  userId,
  onSaved,
}: BillDepositDialogProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { toast } = useToast();
  const sameCompany = useCompanyGuard(companyId);

  const [percentText, setPercentText] = useState("25");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existingDraft = useMemo(
    () => ledger.invoices.find((i) => i.status === "draft") ?? null,
    [ledger.invoices],
  );

  useEffect(() => {
    if (open) {
      setPercentText("25");
      setError(null);
    }
  }, [open, ledger.estimate.estimateId]);

  const parsedPercent = Number(percentText);
  const validPercent = Number.isFinite(parsedPercent) && parsedPercent >= 1 && parsedPercent <= 100;
  const effectivePercent = validPercent ? parsedPercent : Math.max(1, Math.min(100, Number.isFinite(parsedPercent) ? parsedPercent : 25));

  const preview = useMemo(
    () => computeDepositPreview(ledger, effectivePercent, existingDraft?.id ?? null),
    [ledger, effectivePercent, existingDraft?.id],
  );

  const hasEarlierInvoices = ledger.invoices.length > 0;

  async function handleSubmit() {
    if (!validPercent || saving) return;
    const captured = companyId;
    setSaving(true);
    setError(null);
    try {
      const detail = await billProjectDeposit(captured, ledger.estimate.estimateId, parsedPercent);
      if (!sameCompany(captured)) return;
      storeInvoiceDetail(captured, userId, detail);
      invalidateProjectBilling(captured, userId, ledger.estimate.estimateId, ledger.estimate.ticketId);
      toast({
        title: existingDraft
          ? t("projectBilling.toast.updated", { number: detail.number })
          : t("projectBilling.toast.created", { number: detail.number }),
      });
      onOpenChange(false);
      onSaved?.(detail);
    } catch (err) {
      if (!sameCompany(captured)) return;
      setError(projectBillingErrorMessage(err, t));
    } finally {
      if (sameCompany(captured)) setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="max-w-xl" data-testid="dialog-bill-deposit">
        <DialogHeader>
          <DialogTitle>{t("projectBilling.deposit.title")}</DialogTitle>
          <DialogDescription>{t("projectBilling.deposit.description")}</DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-3 overflow-y-auto py-1">
          {hasEarlierInvoices && (
            <div
              role="status"
              data-testid="banner-deposit-existing-invoices"
              className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t("projectBilling.deposit.existingInvoicesWarning", { pct: formatPct(effectivePercent / 100) })}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="alert-deposit-error"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="input-deposit-percent" className="text-sm font-semibold">
              {t("projectBilling.deposit.percentLabel")}
            </Label>
            <Input
              id="input-deposit-percent"
              type="number"
              min={1}
              max={100}
              step="any"
              value={percentText}
              onChange={(e) => {
                setPercentText(e.target.value);
                setError(null);
              }}
              className="h-8 w-24 text-right tabular-nums"
              data-testid="input-deposit-percent"
            />
            <span className="text-sm text-muted-foreground">{t("projectBilling.deposit.percentSuffix")}</span>
          </div>

          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm tabular-nums" data-testid="table-deposit-preview">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">{t("projectBilling.deposit.colSection")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("projectBilling.deposit.colEstimate")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("projectBilling.deposit.colThisDeposit")}</th>
                </tr>
              </thead>
              <tbody>
                {preview.sections.map((sec) => (
                  <tr key={sec.section} className="border-t">
                    <td className="px-3 py-2 text-left font-medium">{sec.section}</td>
                    <td className="px-3 py-2 text-right text-muted-foreground">{formatCents(sec.estimateCents, lang)}</td>
                    <td className="px-3 py-2 text-right font-semibold">{formatCents(sec.depositCents, lang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <DialogFooter className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm" data-testid="text-deposit-total">
            {t("projectBilling.deposit.footerPrefix")}{" "}
            <strong className="tabular-nums">{formatCents(preview.netCents, lang)}</strong>{" "}
            <span className="text-xs text-muted-foreground">
              {t("projectBilling.deposit.footerDetail", {
                pct: formatPct(effectivePercent / 100),
                discount: formatCents(preview.discountCents, lang),
              })}
            </span>
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" disabled={saving} onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              disabled={saving || !validPercent}
              onClick={() => void handleSubmit()}
              data-testid="button-submit-deposit"
            >
              {existingDraft
                ? t("projectBilling.actions.updateDraft", { number: existingDraft.number })
                : t("projectBilling.deposit.submitCreate")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
