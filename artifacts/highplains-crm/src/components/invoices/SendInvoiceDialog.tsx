import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { CircleAlert, FileText, Mail, Plus, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import {
  INVOICES_API, formatDenver, invoiceEditorPath, invoiceErrorMessage, invoiceGet, invoiceKeys, invoiceSend, parseInvoiceError,
  storeInvoiceDetail, useCompanyGuard, type InvoiceDetailDto,
} from "@/lib/invoices";
import { invoiceEmailAddress, parseInvoiceRecipients, type InvoiceSendDto, type InvoiceSendPreviewDto } from "@shared/schema";

export const HELP_RECIPIENTS = "invoiceCenter.send.toHelp";
const DEBOUNCE_MS = 400;

export const sendPreviewKey = (companyId: string, userId: string, id: string, subject: string, note: string) =>
  [INVOICES_API, companyId, userId, "send-preview", id, subject, note] as const;

/** Builds the preview URL; subject/note only travel when set. */
export function sendPreviewUrl(id: string, subject: string, note: string): string {
  const qs = new URLSearchParams();
  if (subject.trim()) qs.set("subject", subject.trim());
  if (note.trim()) qs.set("note", note);
  const s = qs.toString();
  return `${INVOICES_API}/${encodeURIComponent(id)}/send-preview${s ? `?${s}` : ""}`;
}

function fmtSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Most recent acknowledged send; history survives later failed attempts. */
export function lastSuccessfulSend(history: InvoiceSendDto[]): InvoiceSendDto | null {
  return history.filter((h) => h.status === "sent")
    .sort((a, b) => (b.sentAt ?? b.createdAt).localeCompare(a.sentAt ?? a.createdAt))[0] ?? null;
}

export function SendInvoiceDialog({ open, onOpenChange, invoiceId, companyId, userId }: {
  open: boolean; onOpenChange: (o: boolean) => void; invoiceId: string; companyId: string; userId: string;
}) {
  const sendingRef = useRef(false);
  return (
    <Dialog open={open} onOpenChange={(o) => { if (o || !sendingRef.current) onOpenChange(o); }}>
      {open && <SendBody invoiceId={invoiceId} companyId={companyId} userId={userId} sendingRef={sendingRef} onClose={() => onOpenChange(false)} />}
    </Dialog>
  );
}

function SendBody({ invoiceId, companyId, userId, onClose, sendingRef }: {
  invoiceId: string; companyId: string; userId: string; onClose: () => void; sendingRef: React.MutableRefObject<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { toast } = useToast();
  const sameCompany = useCompanyGuard(companyId);
  const base = `${INVOICES_API}/${encodeURIComponent(invoiceId)}`;

  const detailQ = useQuery<InvoiceDetailDto>({
    queryKey: invoiceKeys.detail(companyId, userId, invoiceId),
    queryFn: ({ signal }) => invoiceGet(base, companyId, signal),
  });
  const invoice = detailQ.data;

  const [subject, setSubject] = useState<string | null>(null); // null = server default
  const [note, setNote] = useState("");
  const [deb, setDeb] = useState({ subject: "", note: "" });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wantSubject = subject ?? "";
  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDeb({ subject: wantSubject, note }), DEBOUNCE_MS);
    return () => clearTimeout(timer.current);
  }, [wantSubject, note]);
  const debouncePending = deb.subject !== wantSubject || deb.note !== note;

  const issued = invoice?.status === "issued";
  const previewQ = useQuery<InvoiceSendPreviewDto>({
    queryKey: sendPreviewKey(companyId, userId, invoiceId, deb.subject, deb.note),
    queryFn: ({ signal }) => invoiceGet(sendPreviewUrl(invoiceId, deb.subject, deb.note), companyId, signal),
    enabled: issued && !!invoice?.pdfObjectKey,
    placeholderData: (prev) => prev,
    retry: false,
  });
  const preview = previewQ.data;
  const stale = debouncePending || previewQ.isFetching || previewQ.isPlaceholderData;

  const [to, setTo] = useState<string[] | null>(null);
  const [draft, setDraft] = useState("");
  const [draftBad, setDraftBad] = useState(false);
  useEffect(() => { if (preview && to === null) setTo(preview.defaultTo); }, [preview, to]);
  const recipients = to ?? [];

  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  function addDraft(): boolean {
    if (!draft.trim()) return true;
    const parts = draft.split(/[,;\s]+/).filter(Boolean);
    const bad = parts.filter((p) => !invoiceEmailAddress.safeParse(p).success);
    const good = parseInvoiceRecipients(parts.join(","));
    if (good.length) {
      setTo((cur) => {
        const seen = new Set((cur ?? []).map((a) => a.toLowerCase()));
        return [...(cur ?? []), ...good.filter((a) => !seen.has(a.toLowerCase()))];
      });
    }
    setDraft(bad.join(", "));
    setDraftBad(bad.length > 0);
    return bad.length === 0;
  }
  const remove = (addr: string) => setTo((cur) => (cur ?? []).filter((a) => a !== addr));

  const previewErr = previewQ.isError ? parseInvoiceError(previewQ.error).code : null;
  const pdfMissing = !!invoice && issued && (!invoice.pdfObjectKey || previewErr === "PDF_NOT_READY");
  const senderMissing = !!preview && !preview.sender;
  const blocked = preview?.blocked ?? null;
  const subjectBad = subject !== null && !subject.trim();
  const canSend = issued && !pdfMissing && !!preview && !stale && !senderMissing && !blocked && recipients.length > 0
    && !subjectBad && !draftBad && !draft.trim() && !previewQ.isError && !sending;

  async function submit() {
    if (draft.trim() || !preview || !canSend) return;
    const captured = companyId;
    sendingRef.current = true; setSending(true); setSendError(null);
    const body: { to: string[]; subject?: string; note?: string } = { to: recipients };
    if (subject !== null && subject.trim()) body.subject = subject.trim();
    if (note.trim()) body.note = note;
    try {
      const detail = await invoiceSend<InvoiceDetailDto>("POST", `${base}/send`, captured, body);
      if (!sameCompany(captured)) return;
      storeInvoiceDetail(captured, userId, detail);
      void queryClient.invalidateQueries({ queryKey: [INVOICES_API, captured, userId, "send-preview", invoiceId] });
      toast({ title: t("invoiceCenter.send.done", { number: detail.number, count: recipients.length }) });
      sendingRef.current = false;
      onClose();
    } catch (err) {
      if (!sameCompany(captured)) return;
      // Failures can still change delivery state and history: refresh everything this send touches.
      void queryClient.invalidateQueries({ queryKey: invoiceKeys.detail(captured, userId, invoiceId) });
      void queryClient.invalidateQueries({ queryKey: invoiceKeys.list(captured, userId) });
      void queryClient.invalidateQueries({ queryKey: invoiceKeys.events(captured, userId, invoiceId) });
      void queryClient.invalidateQueries({ queryKey: [INVOICES_API, captured, userId, "send-preview", invoiceId] });
      setSendError(invoiceErrorMessage(err, t));
    } finally {
      sendingRef.current = false;
      if (sameCompany(captured)) setSending(false);
    }
  }

  const history = preview?.history ?? [];
  const last = lastSuccessfulSend(history);
  const resend = !!last || invoice?.deliveryState === "sent";
  const disabledReason = previewQ.isError ? t("invoiceCenter.send.previewFailed") : draft.trim() ? t("invoiceCenter.send.addPending") : !preview || stale ? t("invoiceCenter.send.previewPending")
    : senderMissing ? null : blocked ? null : recipients.length === 0 ? t("invoiceCenter.send.needRecipient") : null;

  return (
    <DialogContent className="max-h-[92dvh] max-w-5xl overflow-y-auto" data-testid="dialog-send-invoice"
      onInteractOutside={(e) => { if (sending) e.preventDefault(); }} onEscapeKeyDown={(e) => { if (sending) e.preventDefault(); }}>
      <DialogHeader>
        <DialogTitle>{invoice ? t(resend ? "invoiceCenter.send.titleResend" : "invoiceCenter.send.title", { number: invoice.number }) : t("invoiceCenter.send.action")}</DialogTitle>
        <DialogDescription>
          {invoice ? `${invoice.customerName} · ${invoice.title}` : ""}
        </DialogDescription>
      </DialogHeader>

      {detailQ.isLoading ? (
        <div className="space-y-2" role="status" data-testid="send-loading"><div className="h-8 animate-pulse rounded bg-muted" /><div className="h-40 animate-pulse rounded bg-muted" /></div>
      ) : detailQ.isError || !invoice ? (
        <ErrorLine testId="send-detail-error" text={invoiceErrorMessage(detailQ.error, t)} onRetry={() => void detailQ.refetch()} />
      ) : !issued ? (
        <ErrorLine testId="send-not-issued" text={t("invoiceCenter.errors.send.INVOICE_NOT_ISSUED")} />
      ) : pdfMissing ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[hsl(var(--est-warn)/0.35)] bg-[hsl(var(--est-warn-bg))] px-3 py-2.5 text-sm" data-testid="send-pdf-missing">
          <span className="text-[hsl(var(--est-warn))]">{t("invoiceCenter.send.pdfFirst")}</span>
          <Button size="sm" variant="outline" asChild><Link href={invoiceEditorPath(invoice.id)} onClick={onClose} data-testid="link-send-make-pdf">{t("invoiceCenter.send.openToMakePdf")}</Link></Button>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-3">
            <Field label={t("invoiceCenter.send.from")}>
              {previewQ.isLoading ? <div className="h-5 w-40 animate-pulse rounded bg-muted" /> : senderMissing ? (
                <p role="alert" className="flex items-start gap-1.5 text-sm text-destructive" data-testid="text-send-sender-missing">
                  <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />{t("invoiceCenter.errors.send.INVOICE_EMAIL_MAILBOX_UNAVAILABLE")}</p>
              ) : <p className="font-mono text-[13px]" data-testid="text-send-sender">{preview?.sender}</p>}
            </Field>
            <Field label={t("invoiceCenter.send.to")}>
              <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1.5" data-testid="send-recipients">
                {recipients.map((a) => (
                  <span key={a} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted px-2 py-px text-xs" data-testid={`chip-recipient-${a}`}>
                    <span className="truncate">{a}</span>
                    <button type="button" aria-label={t("invoiceCenter.send.remove", { address: a })} onClick={() => remove(a)} disabled={sending}
                      className="rounded-full text-muted-foreground hover:text-foreground" data-testid={`button-remove-recipient-${a}`}><X className="h-3 w-3" /></button>
                  </span>
                ))}
                {to !== null && recipients.length === 0 && <span className="text-xs text-muted-foreground" data-testid="text-no-recipients">{t("invoiceCenter.send.noRecipients")}</span>}
              </div>
              <div className="mt-1.5 flex gap-1.5">
                <Input value={draft} aria-label={t("invoiceCenter.send.addAddress")} placeholder={t("invoiceCenter.send.addPlaceholder")} aria-invalid={draftBad}
                  className="h-8 text-sm" disabled={sending}
                  onChange={(e) => { setDraft(e.target.value); setDraftBad(false); }}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addDraft(); } }}
                  data-testid="input-add-recipient" />
                <Button type="button" size="sm" variant="outline" className="h-8" disabled={!draft.trim() || sending} onClick={() => addDraft()} data-testid="button-add-recipient">
                  <Plus className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.send.add")}</Button>
              </div>
              {draftBad && <p role="alert" className="mt-1 text-xs text-destructive" data-testid="text-recipient-invalid">{t("invoiceCenter.send.invalidAddress")}</p>}
              <p className="mt-1 text-xs text-muted-foreground" data-testid="text-recipient-help">{t(HELP_RECIPIENTS)}</p>
            </Field>
            <Field label={t("invoiceCenter.send.subject")} htmlFor="send-subject">
              <Input id="send-subject" maxLength={255} className="h-8 text-sm" disabled={sending || !preview} aria-invalid={subjectBad}
                value={subject ?? preview?.subject ?? ""} onChange={(e) => setSubject(e.target.value)} data-testid="input-send-subject" />
              {subjectBad && <p role="alert" className="mt-1 text-xs text-destructive">{t("invoiceCenter.send.subjectRequired")}</p>}
            </Field>
            <Field label={t("invoiceCenter.send.note")} htmlFor="send-note">
              <Textarea id="send-note" rows={3} maxLength={10000} value={note} disabled={sending} placeholder={t("invoiceCenter.send.notePlaceholder")}
                onChange={(e) => setNote(e.target.value)} data-testid="input-send-note" />
            </Field>
            {preview && (
              <div className="flex items-center gap-2.5 rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="card-send-attachment">
                <FileText aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate" data-testid="text-attachment-name">
                  {preview.attachment.filename}
                  {(preview.attachment.photoCount ?? 0) > 0 && (
                    <span className="text-muted-foreground" data-testid="text-attachment-photo-count">
                      {" · "}{t("invoiceCenter.photos.includesCount", { count: preview.attachment.photoCount })}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtSize(preview.attachment.size)}</span>
              </div>
            )}
            <SendHistory history={history} lang={lang} />
          </div>

          <div className="min-w-0 space-y-1.5">
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t("invoiceCenter.send.preview")}</p>
            {previewQ.isError && !preview ? (
              <ErrorLine testId="send-preview-error" text={invoiceErrorMessage(previewQ.error, t)} onRetry={() => void previewQ.refetch()} />
            ) : !preview ? (
              <div className="h-[420px] animate-pulse rounded-md bg-muted" role="status" data-testid="send-preview-loading" />
            ) : (
              <div className={cn("relative overflow-hidden rounded-md border bg-card transition-opacity", stale && "opacity-50")} aria-busy={stale || undefined}>
                <iframe sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} title={t("invoiceCenter.send.previewFrame", { number: invoice.number })}
                  className="h-[420px] w-full" data-testid="frame-send-preview" />
                {stale && <span className="absolute right-2 top-2 rounded bg-background/90 px-1.5 py-0.5 text-[11px] text-muted-foreground" data-testid="text-preview-updating">{t("invoiceCenter.send.updating")}</span>}
              </div>
            )}
          </div>
        </div>
      )}

      {blocked && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" data-testid="text-send-blocked">{t(`invoiceCenter.errors.send.${blocked}`)}</p>}
      {previewQ.isError && preview && <ErrorLine testId="send-preview-stale-error" text={invoiceErrorMessage(previewQ.error, t)} onRetry={() => void previewQ.refetch()} />}
      {sendError && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" data-testid="text-send-error">{sendError}</p>}

      <DialogFooter className="items-center gap-2 sm:justify-between">
        <span className="text-xs text-muted-foreground" data-testid="text-send-hint">{issued && !pdfMissing && !canSend && !sending ? disabledReason : null}</span>
        <div className="flex gap-2">
          <Button variant="outline" disabled={sending} onClick={onClose} data-testid="button-send-cancel">{t("invoiceCenter.send.cancel")}</Button>
          <Button disabled={!canSend} onClick={() => void submit()} data-testid="button-send-confirm">
            <Send className="mr-1 h-3.5 w-3.5" />{sending ? t("invoiceCenter.send.sending") : t(resend ? "invoiceCenter.send.resend" : "invoiceCenter.send.send")}
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</label>
      {children}
    </div>
  );
}

function ErrorLine({ text, testId, onRetry }: { text: string; testId: string; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm" data-testid={testId}>
      <span className="text-destructive">{text}</span>
      {onRetry && <Button size="sm" variant="outline" onClick={onRetry} data-testid={`${testId}-retry`}>{t("invoiceCenter.retry")}</Button>}
    </div>
  );
}

function SendHistory({ history, lang }: { history: InvoiceSendDto[]; lang: string }) {
  const { t } = useTranslation();
  if (!history.length) return null;
  const rows = [...history].sort((a, b) => (b.sentAt ?? b.createdAt).localeCompare(a.sentAt ?? a.createdAt));
  return (
    <div className="space-y-1" data-testid="send-history">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t("invoiceCenter.send.history")}</p>
      <ul className="divide-y rounded-md border text-xs">
        {rows.map((h) => (
          <li key={h.id} className="flex items-start gap-2 px-2.5 py-1.5" data-testid={`row-send-${h.id}`}>
            <Mail aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="tabular-nums">{formatDenver(h.sentAt ?? h.createdAt, lang)}</p>
              <p className="truncate text-muted-foreground" title={h.toAddresses.join(", ")}>{h.toAddresses.join(", ")}</p>
            </div>
            <span className={cn("shrink-0 font-medium", {
              "text-[hsl(var(--success))]": h.status === "sent", "text-destructive": h.status === "failed",
              "text-[hsl(var(--est-warn))]": h.status === "uncertain" || h.status === "pending",
            })} data-testid={`status-send-${h.id}`}>{t(`invoiceCenter.send.status.${h.status}`)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
