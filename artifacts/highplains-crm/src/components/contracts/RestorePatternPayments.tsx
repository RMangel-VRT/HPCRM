import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { errorText } from "./contractFormat";
import { linesFromPayments, paymentsPayload } from "./paymentDraft";
import type { PaymentWire } from "./paymentDraft";
import type { DetailTerm } from "./contractTypes";

/** In-window dated months ("YYYY-MM") the saved full pattern bills but no stored row covers (e.g. after end-early undo). */
export function missingPatternMonths(term: Pick<DetailTerm, "startDate" | "endDate" | "billingMonths" | "paymentPattern">): { component: string; month: string; amountCents: number }[] {
  if (!term.paymentPattern?.length) return [];
  const have = new Set(term.billingMonths.filter(b => !b.excludedFromBilling).map(b => `${b.component}|${b.month.slice(0, 7)}`));
  const out: { component: string; month: string; amountCents: number }[] = [];
  let [y, m] = term.startDate.slice(0, 7).split("-").map(Number);
  const end = term.endDate.slice(0, 7);
  for (let guard = 0; guard < 120; guard++) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    if (ym > end) break;
    for (const p of term.paymentPattern) {
      const amount = p.months.find(x => x.month === m)?.amountCents ?? 0;
      if (amount > 0 && !have.has(`${p.component.trim()}|${ym}`)) out.push({ component: p.component.trim(), month: ym, amountCents: amount });
    }
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/** The unchanged saved full pattern, in the same wire shape the Billing panel saves. */
export const restorePayload = (term: Pick<DetailTerm, "paymentPattern">, feesOnly: boolean): PaymentWire[] =>
  paymentsPayload(linesFromPayments(term.paymentPattern ?? []).filter(l => !feesOnly || l.fee));

/** CI1: confirmed re-save of the saved pattern so missing dated obligations come back. Undo itself stays dates-only. */
export function RestorePatternPayments({ term, feesOnly, disabled, save }: {
  term: DetailTerm; feesOnly: boolean; disabled?: boolean; save: (payload: PaymentWire[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = missingPatternMonths(term);
  if (!missing.length) return null;
  const confirm = async () => {
    setBusy(true); setError(null);
    try { await save(restorePayload(term, feesOnly)); setOpen(false); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm" data-testid="strip-restore-pattern"
      style={{ borderColor: "color-mix(in srgb, var(--ts-waiting) 45%, transparent)", backgroundColor: "color-mix(in srgb, var(--ts-waiting) 8%, transparent)" }}>
      <span data-testid="text-restore-missing">{t("restorePattern.missing", { count: missing.length })}</span>
      <Button size="sm" variant="outline" className="ml-auto" disabled={disabled} onClick={() => { setError(null); setOpen(true); }} data-testid="button-restore-pattern">
        <RotateCcw className="mr-1 h-3.5 w-3.5" aria-hidden />{t("restorePattern.action")}
      </Button>
      <AlertDialog open={open} onOpenChange={o => { if (!o && !busy) setOpen(false); }}>
        <AlertDialogContent data-testid="dialog-restore-pattern">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("restorePattern.title", { season: term.seasonLabel })}</AlertDialogTitle>
            <AlertDialogDescription>{t("restorePattern.body", { count: missing.length })}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p className="text-sm text-destructive" role="alert" data-testid="error-restore-pattern">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy} data-testid="button-cancel-restore-pattern">{t("restorePattern.cancel")}</AlertDialogCancel>
            <Button disabled={busy} onClick={() => void confirm()} data-testid="button-confirm-restore-pattern">
              {busy ? t("restorePattern.saving") : t("restorePattern.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
