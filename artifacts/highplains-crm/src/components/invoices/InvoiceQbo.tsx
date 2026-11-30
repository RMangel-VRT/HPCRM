import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { formatCents } from "@/lib/hardscapeCatalog";
import { cn } from "@/lib/utils";
import { formatDenver, pushErrorDetail, pushErrorText, type InvoiceDetailDto } from "@/lib/invoices";

type Tr = (k: string, o?: Record<string, unknown>) => string;

/** Warning copy for the push confirmation; same wording as the readiness card. */
export function warningTexts(invoice: InvoiceDetailDto, t: Tr): { key: string; text: string }[] {
  return (invoice.pushReadiness?.warnings ?? []).map((w) => ({
    key: w.code,
    text: w.code === "RATE_DIFFERS_FROM_CONTRACT" ? t("invoiceCenter.ready.RATE_DIFFERS_FROM_CONTRACT", { count: w.lineIds.length }) : t(`invoiceCenter.ready.${w.code}`),
  }));
}

/** Persisted, already-safe push failure shown above the editor until the next push. */
export function PushErrorBanner({ invoice }: { invoice: InvoiceDetailDto }) {
  const { t } = useTranslation();
  if (invoice.status !== "draft" || !invoice.lastPushError) return null;
  // Rendered as a text node only: QuickBooks wording is never interpreted as markup.
  const detail = pushErrorDetail(invoice.lastPushError);
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-2.5 text-sm" data-testid="banner-push-error">
      <CircleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
      <div className="min-w-0">
        <p className="font-medium text-destructive">{t("invoiceCenter.pushDialog.failedTitle")}</p>
        <p className="text-xs text-foreground/80" data-testid="text-push-error">{pushErrorText(invoice.lastPushError, t)}</p>
        {detail && (
          <p className="mt-1 break-words text-xs text-muted-foreground" data-testid="text-push-error-detail">
            <span className="font-medium">{t("invoiceCenter.pushDialog.qboReason")}</span> {detail}
          </p>
        )}
      </div>
    </div>
  );
}

export function PushDialog({ open, onOpenChange, invoice, onPush, canConfirm }: {
  canConfirm: boolean; open: boolean; onOpenChange: (o: boolean) => void; invoice: InvoiceDetailDto; onPush: (acknowledgeWarnings: boolean) => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const [ack, setAck] = useState(false);
  const [saving, setSaving] = useState(false);
  const warnings = warningTexts(invoice, t);
  const needsAck = warnings.length > 0;
  async function submit() {
    setSaving(true);
    const ok = await onPush(needsAck && ack);
    setSaving(false);
    if (ok) { setAck(false); onOpenChange(false); }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) { onOpenChange(o); if (!o) setAck(false); } }}>
      <DialogContent className="max-w-md" data-testid="dialog-push-qbo">
        <DialogHeader>
          <DialogTitle>{t("invoiceCenter.pushDialog.title", { number: invoice.number })}</DialogTitle>
          <DialogDescription>{t(invoice.supersedesInvoiceId ? "invoiceRevisions.pushDesc" : "invoiceCenter.pushDialog.desc")}</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <dt className="text-muted-foreground">{t("invoiceCenter.col.customer")}</dt><dd className="truncate">{invoice.customerName}</dd>
          <dt className="text-muted-foreground">{t("invoiceCenter.col.lines")}</dt><dd className="tabular-nums">{invoice.lineCount}</dd>
          <dt className="text-muted-foreground">{t("invoiceCenter.totals.preTax")}</dt>
          <dd className="font-medium tabular-nums" data-testid="text-push-pretax">{formatCents(invoice.preTaxTotalCents, i18n.language)}</dd>
        </dl>
        <ul className="space-y-1 text-xs text-muted-foreground">
          <li>{t("invoiceCenter.pushDialog.noEmail")}</li>
          <li>{t("invoiceCenter.pushDialog.taxNote")}</li>
          <li>{t("invoiceCenter.pushDialog.locked")}</li>
        </ul>
        {needsAck && (
          <div className="space-y-2 rounded-md border border-[hsl(var(--est-warn)/0.35)] bg-[hsl(var(--est-warn-bg))] px-3 py-2.5" data-testid="push-warnings">
            <ul className="space-y-1 text-sm text-[hsl(var(--est-warn))]">
              {warnings.map((w) => (
                <li key={w.key} className="flex items-start gap-1.5" data-testid={`push-warning-${w.key}`}>
                  <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />{w.text}
                </li>
              ))}
            </ul>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} className="mt-0.5" data-testid="checkbox-push-ack" />
              <span>{t("invoiceCenter.pushDialog.ack")}</span>
            </label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)} data-testid="button-push-cancel">{t("invoiceCenter.pushDialog.back")}</Button>
          <Button disabled={saving || !canConfirm || (needsAck && !ack)} onClick={() => void submit()} data-testid="button-push-confirm">
            {saving ? t("invoiceCenter.pushDialog.pushing") : t("invoiceCenter.push")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function VoidDialog({ open, onOpenChange, number, onVoid }: {
  open: boolean; onOpenChange: (o: boolean) => void; number: string; onVoid: (reason: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  async function submit() {
    if (!reason.trim()) { setInvalid(true); return; }
    setSaving(true);
    const ok = await onVoid(reason.trim());
    setSaving(false);
    if (ok) { setReason(""); onOpenChange(false); }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) { onOpenChange(o); if (!o) setInvalid(false); } }}>
      <DialogContent className="max-w-md" data-testid="dialog-void-invoice">
        <DialogHeader>
          <DialogTitle>{t("invoiceCenter.void.title", { number })}</DialogTitle>
          <DialogDescription>{t("invoiceCenter.void.desc", { number })}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <label htmlFor="void-reason" className="text-xs font-medium text-muted-foreground">{t("invoiceCenter.void.reason")}</label>
          <Textarea id="void-reason" rows={3} value={reason} aria-invalid={invalid} onChange={(e) => { setReason(e.target.value); setInvalid(false); }} data-testid="input-void-reason" />
          {invalid && <p role="alert" className="text-xs text-destructive" data-testid="text-void-reason-required">{t("invoiceCenter.void.reasonRequired")}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)} data-testid="button-void-keep">{t("invoiceCenter.void.keep")}</Button>
          <Button variant="destructive" disabled={saving} onClick={() => void submit()} data-testid="button-void-confirm">{t("invoiceCenter.void.confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Tile({ label, tone, value, sub, testId }: { label: string; tone: "ok" | "bad" | "info" | "muted"; value: string; sub?: React.ReactNode; testId: string }) {
  return (
    <div className="min-w-0 rounded-md border bg-card px-3.5 py-2.5" data-testid={testId}>
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("mt-0.5 text-sm font-semibold", {
        "text-[hsl(var(--success))]": tone === "ok", "text-destructive": tone === "bad",
        "text-[color:var(--ts-active)]": tone === "info", "text-muted-foreground": tone === "muted",
      })} data-testid={`${testId}-value`}>{value}</p>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

/** QuickBooks pre-tax = TotalAmt − TotalTax; compared to the CRM pre-tax total. */
export function qboPreTaxCents(invoice: Pick<InvoiceDetailDto, "totalCents" | "taxCents">): number | null {
  return invoice.totalCents == null ? null : invoice.totalCents - (invoice.taxCents ?? 0);
}

export function IssuedTiles({ invoice }: { invoice: InvoiceDetailDto }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qboPre = qboPreTaxCents(invoice);
  const mismatch = invoice.qboState === "mismatch" || (invoice.qboState !== "reconciled" && qboPre != null && qboPre !== invoice.preTaxTotalCents);
  const payment = invoice.paymentState;
  return (
    <div className="space-y-3">
      {invoice.status === "void" && (
        <div className="rounded-md border border-dashed bg-muted/50 px-4 py-2.5 text-sm font-medium" data-testid="banner-void">{t("invoiceCenter.void.banner")}</div>
      )}
      {mismatch && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-4 py-2.5 text-sm" data-testid="banner-qbo-mismatch">
          <p className="font-medium text-destructive">{t("invoiceCenter.issued.mismatchTitle")}</p>
          <p className="text-xs text-foreground/80">{t("invoiceCenter.issued.mismatchBody", {
            crm: formatCents(invoice.preTaxTotalCents, lang), qbo: qboPre == null ? "—" : formatCents(qboPre, lang),
          })}</p>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-3" data-testid="issued-tiles">
        <Tile testId="tile-qbo" label={t("invoiceCenter.issued.qbo")} tone={mismatch || ["drift", "error"].includes(invoice.qboState) ? "bad" : "ok"}
          value={["drift", "error"].includes(invoice.qboState) ? t(`invoiceCenter.qboState.${invoice.qboState}`) : mismatch ? t("invoiceCenter.issued.mismatch") : t("invoiceCenter.issued.match")}
          sub={mismatch
            ? <span className="tabular-nums">{t("invoiceCenter.issued.crmFigure", { amount: formatCents(invoice.preTaxTotalCents, lang) })} · {t("invoiceCenter.issued.qboFigure", { amount: qboPre == null ? "—" : formatCents(qboPre, lang) })}</span>
            : invoice.qboLastSyncedAt ? t("invoiceCenter.issued.synced", { when: formatDenver(invoice.qboLastSyncedAt, lang) }) : null} />
        <Tile testId="tile-payment" label={t("invoiceCenter.issued.payment")}
          tone={payment === "paid" ? "ok" : payment === "voided_in_qbo" ? "muted" : "info"}
          value={payment === "partial" ? t("invoiceCenter.payments.partial", { balance: formatCents(invoice.balanceCents ?? 0, lang) })
            : payment === "paid" && invoice.paidAt ? t("invoiceCenter.payments.paidOn", { date: formatDenver(invoice.paidAt, lang, false) })
            : t(`invoiceCenter.issued.paymentState.${payment}`)}
          sub={<span className="tabular-nums">
            {invoice.balanceCents != null && t("invoiceCenter.issued.balance", { amount: formatCents(invoice.balanceCents, lang) })}
            {invoice.balanceCents != null && invoice.dueDate && " · "}
            {invoice.dueDate && t("invoiceCenter.issued.due", { date: formatDenver(`${invoice.dueDate}T12:00:00Z`, lang, false) })}
          </span>} />
        <Tile testId="tile-sent" label={t("invoiceCenter.issued.sent")} tone={invoice.deliveryState === "sent" ? "ok" : invoice.deliveryState === "failed" ? "bad" : "muted"}
          value={t(`invoiceCenter.issued.delivery.${invoice.deliveryState}`)}
          sub={invoice.lastSentAt ? (
            <span data-testid="text-tile-sent-detail">
              <span className="tabular-nums">{invoice.deliveryState === "sent" ? formatDenver(invoice.lastSentAt, lang) : t("invoiceCenter.issued.lastSent", { when: formatDenver(invoice.lastSentAt, lang) })}</span>
              {invoice.lastSentTo?.length ? <span className="block truncate" title={invoice.lastSentTo.join(", ")}>{t("invoiceCenter.issued.sentTo", { to: invoice.lastSentTo.join(", ") })}</span> : null}
            </span>
          ) : null} />
      </div>
      {(invoice.revisionSends?.length ?? 0) > 0 && (invoice.revisions?.length ?? 0) > 1 && (
        <section className="rounded-md border bg-card p-3 text-xs" data-testid="revision-send-history">
          <h3 className="font-semibold">{t("invoiceRevisions.sends")}</h3>
          <ul>{invoice.revisionSends!.map(s => <li key={s.id}>
            {t("invoiceRevisions.rev", { revision: s.revision })} · {formatDenver(s.sentAt, lang)} · {s.to.join(", ")}
          </li>)}</ul>
        </section>
      )}
    </div>
  );
}
