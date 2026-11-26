import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatDenver, invoiceErrorMessage, type InvoiceDetailDto } from "@/lib/invoices";
import { useInvoicePayments } from "@/lib/invoicePayments";

export function PaymentCheck({ companyId, userId }: { companyId: string; userId: string }) {
  const { t, i18n } = useTranslation();
  const payments = useInvoicePayments(companyId, userId, true);
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground" data-testid="payment-check">
      <div aria-live="polite">
        <p>{payments.data?.lastCheckedAt ? t("invoiceCenter.payments.checked", { time: formatDenver(payments.data.lastCheckedAt, i18n.language) }) : t("invoiceCenter.payments.notChecked")}</p>
        {payments.error && <p role="alert" className="text-destructive">{invoiceErrorMessage(payments.error, t)}</p>}
      </div>
      <Button size="sm" variant="outline" disabled={payments.checking} onClick={() => void payments.checkNow()} data-testid="button-check-payments">
        {t(payments.checking ? "invoiceCenter.payments.checking" : "invoiceCenter.payments.checkNow")}
      </Button>
    </div>
  );
}
export function InvoiceDriftBanner({ invoice, busy, onRepush, onAccept }: {
  invoice: InvoiceDetailDto; busy: boolean; onRepush: () => Promise<boolean>; onAccept: (note: string) => Promise<boolean>;
}) {
  const { user } = useAuth();
  const { t } = useTranslation();
  const [accepting, setAccepting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState("");
  const role = user?.activeRole;
  if (invoice.status !== "issued" || invoice.qboState !== "drift") return null;
  return (
    <section role="alert" className="space-y-3 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm" data-testid="banner-qbo-drift">
      <p className="font-medium text-destructive">{t("invoiceCenter.drift.banner")}</p>
      <div className="flex flex-wrap gap-2">
        {(role === "admin" || role === "office") && <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(true)} data-testid="button-repush">{t("invoiceCenter.drift.repush")}</Button>}
        {role === "admin" && <Button size="sm" variant="outline" disabled={busy} onClick={() => setAccepting(true)} data-testid="button-accept-drift">{t("invoiceCenter.drift.accept")}</Button>}
      </div>
      {confirming && <div className="space-y-2" data-testid="confirm-repush">
        <p>{t("invoiceCenter.drift.confirmBody")}</p>
        <Button size="sm" disabled={busy} onClick={async () => { if (await onRepush()) setConfirming(false); }} data-testid="button-repush-confirm">{t("invoiceCenter.drift.repush")}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>{t("common.cancel")}</Button>
      </div>}
      {accepting && role === "admin" && <div className="space-y-2">
        <label htmlFor="drift-note">{t("invoiceCenter.drift.note")}</label>
        <Textarea id="drift-note" value={note} maxLength={10000} onChange={e => setNote(e.target.value)} data-testid="input-drift-note" />
        <Button size="sm" disabled={busy || !note.trim()} onClick={async () => { if (await onAccept(note.trim())) { setAccepting(false); setNote(""); } }} data-testid="button-accept-drift-confirm">{t("invoiceCenter.drift.accept")}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAccepting(false)}>{t("common.cancel")}</Button>
      </div>}
    </section>
  );
}
