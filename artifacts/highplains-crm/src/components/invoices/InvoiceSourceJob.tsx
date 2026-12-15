import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { AlertTriangle, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatCents } from "@/lib/hardscapeCatalog";
import { formatDenver, type InvoiceDetailDto } from "@/lib/invoices";
import { splitDollarFigures } from "@/lib/invoiceSources";

const card = "rounded-md border bg-card";
const head = "border-b px-4 py-2.5 text-sm font-semibold";

/** Note body with dollar figures marked; display only, nothing is copied to the invoice. */
export function HighlightedNote({ body, testId }: { body: string; testId?: string }) {
  return (
    <p className="whitespace-pre-wrap break-words text-sm leading-snug" data-testid={testId}>
      {splitDollarFigures(body).map((p, i) => p.dollar
        ? <mark key={i} className="rounded-sm bg-[hsl(var(--est-warn-bg))] px-0.5 font-semibold tabular-nums text-[hsl(var(--est-warn))]" data-testid="highlight-dollar">{p.text}</mark>
        : <span key={i}>{p.text}</span>)}
    </p>
  );
}

/** Right-rail Source job card for ticket-sourced drafts: job identity, quoted price, and pricing notes. */
export function SourceJobCard({ invoice, editable, busy, onApplyQuote }: {
  invoice: InvoiceDetailDto; editable: boolean; busy: boolean; onApplyQuote: () => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const job = invoice.sourceJob;
  if (!job) return null;
  const notes = [...job.notes].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const done = job.workCompletedDate ?? job.completedAt;
  return (
    <>
      <section className={card} data-testid="card-source-job">
        <h2 className={head}>{t("invoiceCenter.ic8.sourceJob")}</h2>
        <div className="space-y-2 px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-sm border px-1.5 py-px text-[11px] font-semibold text-[color:var(--tt-project)]" data-testid="badge-source-job-type">{job.typeName}</span>
            <span className="text-[11px] text-muted-foreground" data-testid="text-source-job-status">{job.statusName}</span>
          </div>
          <Link href={`/dashboard/tickets/${encodeURIComponent(job.id)}`} className="inline-flex items-start gap-1 font-medium leading-snug hover:underline" data-testid="link-source-job">
            {job.title}<ExternalLink aria-hidden className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
          </Link>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            <dt className="text-muted-foreground">{t("invoiceCenter.ic8.completed")}</dt>
            <dd data-testid="text-source-job-completed">{done ? formatDenver(done, lang, false) : t("invoiceCenter.ic8.notCompleted")}</dd>
          </dl>
          {invoice.billingStage != null || invoice.progressEstimateId != null ? (
            <p className="text-xs text-muted-foreground" data-testid="text-source-job-closes">
              {t("projectBilling.sourceJobStaysOpen")}
            </p>
          ) : invoice.status === "draft" ? (
            <p className="text-xs text-muted-foreground" data-testid="text-source-job-closes">
              {t("invoiceCenter.ic8.closesOnPush")}
            </p>
          ) : null}
        </div>
        <div className="border-t px-4 py-3 text-sm" data-testid="box-quoted-price">
          <div className="text-xs font-medium text-muted-foreground">{t("invoiceCenter.ic8.quotedPrice")}</div>
          {job.quotedPriceCents != null ? (
            <>
              <div className="text-base font-semibold tabular-nums" data-testid="text-quoted-price">{formatCents(job.quotedPriceCents, lang)}</div>
              {(job.quotedBy || job.quotedAt) && (
                <div className="text-[11px] text-muted-foreground" data-testid="text-quoted-by">
                  {t("invoiceCenter.ic8.quotedBy", { name: job.quotedBy ?? "—", date: formatDenver(job.quotedAt, lang, false) })}
                </div>
              )}
            </>
          ) : <div className="text-xs text-muted-foreground" data-testid="text-no-quote">{t("invoiceCenter.ic8.noQuote")}</div>}
          {job.quoteChanged && editable && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[hsl(var(--est-warn))]/40 bg-[hsl(var(--est-warn-bg))]/60 px-2.5 py-2" role="status" data-testid="banner-quote-changed">
              <span className="text-xs font-medium text-[hsl(var(--est-warn))]">
                {job.quotedPriceCents != null ? t("invoiceCenter.ic8.quoteChanged", { amount: formatCents(job.quotedPriceCents, lang) }) : t("invoiceCenter.ic8.quoteCleared")}
              </span>
              <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => void onApplyQuote()} data-testid="button-apply-quote">{t("invoiceCenter.ic8.apply")}</Button>
            </div>
          )}
        </div>
      </section>
      <section className={card} data-testid="card-pricing-notes">
        <h2 className={head}>{t("invoiceCenter.ic8.pricingNotes")}</h2>
        <div className="max-h-80 overflow-y-auto px-4 py-3">
          {notes.length === 0 ? <p className="text-xs text-muted-foreground" data-testid="empty-pricing-notes">{t("invoiceCenter.ic8.noNotes")}</p> : (
            <ol className="space-y-3">
              {notes.map((n) => (
                <li key={n.id} data-testid={`pricing-note-${n.id}`}>
                  <HighlightedNote body={n.body} />
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">{[n.author, formatDenver(n.createdAt, lang)].filter(Boolean).join(" · ")}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="mt-3 text-[11px] text-muted-foreground">{t("invoiceCenter.ic8.notesNotCopied")}</p>
        </div>
      </section>
    </>
  );
}

/** Blocking estimate-total mismatch: both figures, and a required note to acknowledge. */
export function EstimateMismatchBanner({ invoice, editable, busy, onAcknowledge }: {
  invoice: InvoiceDetailDto; editable: boolean; busy: boolean; onAcknowledge: (note: string) => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [invalid, setInvalid] = useState(false);
  const p = invoice.pushReadiness?.problems.find((x) => x.code === "ESTIMATE_TOTAL_MISMATCH" || x.code === "SUPPLEMENT_TOTAL_MISMATCH");
  if (!p || (p.code !== "ESTIMATE_TOTAL_MISMATCH" && p.code !== "SUPPLEMENT_TOTAL_MISMATCH") || invoice.status !== "draft") return null;
  const est = invoice.acceptedEstimate;
  async function submit() {
    if (!note.trim()) { setInvalid(true); return; }
    if (await onAcknowledge(note.trim())) { setNote(""); setOpen(false); }
  }
  return (
    <div className="rounded-md border border-[hsl(var(--est-warn))]/40 bg-[hsl(var(--est-warn-bg))]/50 px-4 py-3 text-sm" role="alert" data-testid="banner-estimate-mismatch">
      <div className="flex items-start gap-2">
        <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(var(--est-warn))]" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium text-[hsl(var(--est-warn))]">{p.code === "SUPPLEMENT_TOTAL_MISMATCH"
            ? t("invoiceCenter.ic10.mismatch", { actual: formatCents(p.actualCents, i18n.language), expected: formatCents(p.expectedCents, i18n.language) })
            : t("invoiceCenter.ic8.mismatchTitle")}</p>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
            <span>{est ? t("invoiceCenter.ic8.acceptedTotalOf", { number: est.number, version: est.version }) : t("invoiceCenter.ic8.acceptedTotal")}{" "}
              <strong className="tabular-nums" data-testid="text-mismatch-expected">{formatCents(p.expectedCents, i18n.language)}</strong></span>
            <span>{t("invoiceCenter.ic8.draftTotal")} <strong className="tabular-nums" data-testid="text-mismatch-actual">{formatCents(p.actualCents, i18n.language)}</strong></span>
          </div>
          {editable && !open && (
            <Button size="sm" variant="outline" className="mt-1 h-7" onClick={() => setOpen(true)} data-testid="button-acknowledge-mismatch">{t("invoiceCenter.ic8.acknowledge")}</Button>
          )}
          {editable && open && (
            <div className="mt-2 space-y-1.5">
              <label htmlFor="mismatch-note" className="text-xs font-medium text-muted-foreground">{t("invoiceCenter.ic8.acknowledgeNote")}</label>
              <Textarea id="mismatch-note" rows={2} value={note} aria-invalid={invalid} onChange={(e) => { setNote(e.target.value); setInvalid(false); }} data-testid="input-mismatch-note" />
              {invalid && <p className="text-xs text-destructive" data-testid="text-mismatch-note-required">{t("invoiceCenter.ic8.noteRequired")}</p>}
              <div className="flex gap-2">
                <Button size="sm" disabled={busy || !note.trim()} onClick={() => void submit()} data-testid="button-acknowledge-mismatch-confirm">{t("invoiceCenter.ic8.acknowledgeConfirm")}</Button>
                <Button size="sm" variant="outline" onClick={() => { setOpen(false); setInvalid(false); }} data-testid="button-acknowledge-mismatch-cancel">{t("common.cancel")}</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
