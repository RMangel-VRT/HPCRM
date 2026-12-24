import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRecordRecent } from "@/hooks/useRecordRecent";
import { SupplementalContext } from "@/components/invoices/InvoiceChangeOrders";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link, Redirect, useLocation, useParams, useSearch } from "wouter";
import { ArrowLeft, Ban, FileText, RefreshCw, Send, Upload, XCircle } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DocumentPdfPreviewDialog } from "@/components/estimates/PdfPreviewDialog";
import { InvoicingLayout } from "@/components/invoices/InvoicingRail";
import { InvoiceStatusPill, Pill } from "@/components/invoices/InvoiceStatusPill";
import { InvoiceDetailsCard } from "@/components/invoices/InvoiceDetailsCard";
import { InvoiceLineEditor } from "@/components/invoices/InvoiceLineEditor";
import { InvoiceTotalsCard } from "@/components/invoices/InvoiceTotalsCard";
import { InvoicePhotosCard } from "@/components/invoices/InvoicePhotosCard";
import { ActivityCard, CancelDraftDialog, ReadinessCard } from "@/components/invoices/InvoiceSideRail";
import { IssuedTiles, PushDialog, PushErrorBanner, VoidDialog } from "@/components/invoices/InvoiceQbo";
import { EstimateMismatchBanner, SourceJobCard } from "@/components/invoices/InvoiceSourceJob";
import { ProjectBillingInvoiceBox } from "@/components/projectBilling/ProjectBillingInvoiceBox";
import { SendInvoiceDialog } from "@/components/invoices/SendInvoiceDialog";
import { InvoiceDriftBanner } from "@/components/invoices/InvoicePayments";
import { RevisionBanner, RevisionHistory } from "@/components/invoices/InvoiceRevisions";
import { useInvoicePayments } from "@/lib/invoicePayments";
import { queryClient } from "@/lib/queryClient";
import {
  INVOICES_API, INVOICING_BASE, INVOICING_DRAFTS_PATH, invoiceErrorMessage, invoiceGet, invoiceKeys, invoiceSend, isFeatureDisabledError,
  noteInvoiceError, parseInvoiceError, storeInvoiceDetail, useCompanyGuard, useInvoiceCenterFeature, invoiceEditorPath, type InvoiceDetailDto,
} from "@/lib/invoices";
import type { PatchInvoiceInput } from "@shared/schema";

export default function InvoiceEditorPage() {
  const { user } = useAuth();
  const params = useParams<{ id: string }>();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const feature = useInvoiceCenterFeature(companyId, userId, !!user);
  const detail = useQuery<InvoiceDetailDto>({
    queryKey: invoiceKeys.detail(companyId, userId, params.id ?? ""),
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/${encodeURIComponent(params.id ?? "")}`, companyId, signal),
    enabled: !!user && !!params.id && feature.enabled,
  });
  const loaded = detail.data;
  const activeKey = !loaded || loaded.status === "draft" || loaded.status === "cancelled" ? "drafts"
    : loaded.status === "issued" && loaded.paymentState === "paid" ? "paid" : "in_quickbooks";
  if (!user || !params.id) return null;
  if (!feature.enabled) return feature.settled ? <Redirect to={INVOICING_BASE} replace /> : <EditorSkeleton />;
  return (
    <InvoicingLayout key={`${companyId}:${userId}`} activeKey={activeKey} companyId={companyId} userId={userId}>
      <InvoiceEditor key={`${companyId}:${userId}:${params.id}`} id={params.id} companyId={companyId} userId={userId} isAdmin={user.activeRole === "admin"} canRevise={["admin", "office"].includes(user.activeRole)} />
    </InvoicingLayout>
  );
}

function EditorSkeleton() {
  return (
    <div className="space-y-4" role="status" data-testid="invoice-editor-loading">
      <div className="h-6 w-64 animate-pulse rounded bg-muted" />
      <div className="grid gap-4 min-[1100px]:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-4"><div className="h-48 animate-pulse rounded-md bg-muted" /><div className="h-64 animate-pulse rounded-md bg-muted" /></div>
        <div className="h-56 animate-pulse rounded-md bg-muted" />
      </div>
    </div>
  );
}

export function InvoiceEditor({ id, companyId, userId, isAdmin = false, canRevise = isAdmin }: { id: string; companyId: string; userId: string; isAdmin?: boolean; canRevise?: boolean }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const search = useSearch();
  const fromTicketId = new URLSearchParams(search).get("fromTicket")?.trim() || null;
  const sameCompany = useCompanyGuard(companyId);
  const [pdfOpen, setPdfOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [issuedPdfOpen, setIssuedPdfOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [reviseOpen, setReviseOpen] = useState(false);
  const detailKey = invoiceKeys.detail(companyId, userId, id);
  const q = useQuery<InvoiceDetailDto>({
    queryKey: detailKey,
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/${encodeURIComponent(id)}`, companyId, signal),
    refetchOnMount: true,
    refetchInterval: 30_000,
  });
  const invoice = q.data;
  useRecordRecent("invoice", invoice ? id : null);
  useInvoicePayments(companyId, userId, invoice?.status === "issued");
  const base = `${INVOICES_API}/${encodeURIComponent(id)}`;

  useEffect(() => { if (q.error && isFeatureDisabledError(q.error)) navigate(INVOICING_BASE, { replace: true }); }, [q.error, navigate]);

  /** Every mutation: captured company, server detail stored as truth, late responses dropped. */
  // Mutations run one at a time, so each stored detail is newer than the last; no response can overwrite a later one.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [busy, setBusy] = useState(0);
  function run(method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown, opts: { refetchOnError?: boolean; rethrow?: boolean } = {}): Promise<InvoiceDetailDto | null> {
    setBusy((n) => n + 1);
    const next = queue.current.then(() => send(method, url, body, opts)).finally(() => setBusy((n) => n - 1));
    queue.current = next.catch(() => undefined);
    return next;
  }
  async function send(method: "POST" | "PATCH" | "DELETE", url: string, body: unknown, opts: { refetchOnError?: boolean; rethrow?: boolean }): Promise<InvoiceDetailDto | null> {
    const captured = companyId;
    try {
      const detail = await invoiceSend<InvoiceDetailDto>(method, url, captured, body);
      if (!sameCompany(captured)) return null;
      storeInvoiceDetail(captured, userId, detail);
      return detail;
    } catch (err) {
      if (!sameCompany(captured)) return null;
      if (isFeatureDisabledError(err)) { navigate(INVOICING_BASE, { replace: true }); return null; }
      // A failed push refetches the server's readiness (and any saved push error); typed edits live in local state and stay.
      if (opts.refetchOnError || parseInvoiceError(err).code === "INVOICE_NOT_DRAFT") void queryClient.invalidateQueries({ queryKey: detailKey });
      // Custom-line saves show their error inline in the dialog (for example an existing catalog item).
      if (opts.rethrow) throw err;
      toast({ title: invoiceErrorMessage(err, t, invoice?.invoicePrefix), variant: "destructive" });
      return null;
    }
  }
  const runRef = useRef(run);
  runRef.current = run;

  if (q.isLoading) return <EditorSkeleton />;
  if (q.isError || !invoice) {
    return (
      <div className="mx-auto max-w-md rounded-md border bg-card p-6 text-center" role="alert" data-testid="invoice-editor-error">
        <p className="text-sm">{invoiceErrorMessage(q.error, t)}</p>
        <div className="mt-4 flex justify-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void q.refetch()} data-testid="button-invoice-retry">{t("invoiceCenter.retry")}</Button>
          <Button size="sm" asChild><Link href={INVOICING_DRAFTS_PATH}>{t("invoiceCenter.backToDrafts")}</Link></Button>
        </div>
      </div>
    );
  }

  const editable = invoice.status === "draft";
  const issuedLike = invoice.status === "issued" || invoice.status === "void" || invoice.status === "superseded";
  const pushReady = editable && (!invoice.supersedesInvoiceId || canRevise) && invoice.pushReadiness?.ready === true;
  const openRevision = invoice.revisions?.find(r => r.status === "draft" && r.id !== id);
  const canPush = pushReady && busy === 0;
  const pushHint = !editable ? null : !pushReady ? t("invoiceCenter.pushBlocked") : busy > 0 ? t("invoiceCenter.pushWaitSave") : null;
  const patch = async (p: PatchInvoiceInput) => !!(await runRef.current("PATCH", base, p));


  return (
    <div className="space-y-4" data-testid="page-invoice-editor" aria-busy={busy > 0 || undefined}>
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          {fromTicketId && (
            <Link
              href={`/dashboard/tickets/${encodeURIComponent(fromTicketId)}`}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
              data-testid="link-back-to-ticket"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t("invoiceCenter.backToTicket")}
            </Link>
          )}
          <Link href={INVOICING_DRAFTS_PATH} className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground" data-testid="link-back-drafts">
            <ArrowLeft className="h-3.5 w-3.5" />{t("invoiceCenter.backToDrafts")}
          </Link>
        </div>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-[1_1_36rem] space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-mono text-[15px] font-semibold" data-testid="text-invoice-number">{invoice.number}</span>
              {invoice.status === "draft" ? <Pill tone="muted" testId="status-invoice-draft">{t("invoiceCenter.status.draft")}</Pill> : <InvoiceStatusPill invoice={invoice} />}
              <span className="text-muted-foreground" data-testid="text-invoice-type">{t(`invoiceCenter.typeLabel.${invoice.invoicePrefix}`)}</span>
            </div>
            <TitleField key={invoice.id} title={invoice.title} editable={editable} onSave={(title) => patch({ title })} />
            <p className="text-sm text-muted-foreground" data-testid="text-invoice-customer-source">
              {invoice.customerName}{invoice.sourceSummary ? ` · ${invoice.sourceSummary}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {editable && <Button size="sm" variant="outline" disabled={busy > 0} onClick={() => setCancelOpen(true)} data-testid="button-cancel-draft"><Ban className="mr-1 h-3.5 w-3.5" />{t(invoice.supersedesInvoiceId ? "invoiceRevisions.cancel" : "invoiceCenter.cancel.action")}</Button>}
            {invoice.status === "issued" && canRevise && (
              openRevision ? <Button size="sm" asChild variant="outline"><Link href={invoiceEditorPath(openRevision.id)}>{t("invoiceRevisions.open")}</Link></Button>
                : <Button size="sm" variant="outline" data-testid="button-revise-invoice" disabled={busy > 0 || !["unpaid", "partial"].includes(invoice.paymentState)}
                    title={invoice.paymentState === "paid" ? t("invoiceRevisions.paid") : undefined} onClick={() => setReviseOpen(true)}>{t("invoiceRevisions.action")}</Button>
            )}
            {issuedLike ? null : editable ? (
              <Button size="sm" variant="outline" onClick={() => setPdfOpen(true)} data-testid="button-preview-pdf"><FileText className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.previewPdf")}</Button>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} data-testid="wrap-preview-pdf"><Button size="sm" variant="outline" disabled data-testid="button-preview-pdf"><FileText className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.previewPdf")}</Button></span>
                </TooltipTrigger>
                <TooltipContent>{t("invoiceCenter.pdfDraftOnly")}</TooltipContent>
              </Tooltip>
            )}
            {issuedLike && (invoice.pdfObjectKey ? (
              <Button size="sm" variant="outline" onClick={() => setIssuedPdfOpen(true)} data-testid="button-issued-pdf"><FileText className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.issued.pdf")}</Button>
            ) : (
              <Button size="sm" variant="outline" disabled={busy > 0} onClick={() => void runRef.current("POST", `${base}/pdf/issued`)} data-testid="button-make-pdf">
                <RefreshCw className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.issued.makePdf")}</Button>
            ))}
            {invoice.status === "issued" && isAdmin && !openRevision && (
              <Button size="sm" variant="outline" disabled={busy > 0} onClick={() => setVoidOpen(true)} data-testid="button-void-invoice"><XCircle className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.void.action")}</Button>
            )}
            {invoice.status === "issued" && invoice.pdfObjectKey && !openRevision && (
              <Button size="sm" disabled={busy > 0} onClick={() => setSendOpen(true)} data-testid="button-send-invoice">
                <Send className="mr-1 h-3.5 w-3.5" />{t(invoice.deliveryState === "sent" || invoice.lastSentAt ? "invoiceCenter.send.resendAction" : "invoiceCenter.send.action")}</Button>
            )}
            {editable && (pushHint ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} data-testid="wrap-push-qbo"><Button size="sm" disabled data-testid="button-push-qbo"><Upload className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.push")}</Button></span>
                </TooltipTrigger>
                <TooltipContent>{pushHint}</TooltipContent>
              </Tooltip>
            ) : (
              <Button size="sm" disabled={!canPush} onClick={() => setPushOpen(true)} data-testid="button-push-qbo"><Upload className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.push")}</Button>
            ))}
          </div>
        </div>
        {invoice.status === "cancelled" && (
          <div className="rounded-md border border-dashed bg-muted/50 px-4 py-2.5 text-sm" data-testid="banner-cancelled">
            <span className="font-medium">{t("invoiceCenter.cancel.banner", { reason: invoice.cancelReason ?? "" })}</span>
            <span className="block text-xs text-muted-foreground">{t("invoiceCenter.cancel.numberUsed", { number: invoice.number })}</span>
          </div>
        )}
        {invoice.status !== "draft" && invoice.status !== "cancelled" && (
          <p className="text-xs text-muted-foreground" data-testid="text-read-only">{t("invoiceCenter.readOnly")}</p>
        )}
        <SupplementalContext invoice={invoice} />
        <EstimateMismatchBanner invoice={invoice} editable={editable} busy={busy > 0}
          onAcknowledge={async (note) => !!(await runRef.current("POST", `${base}/acknowledge-estimate-total`, { note }, { refetchOnError: true }))} />
        <PushErrorBanner invoice={invoice} />
        <RevisionBanner invoice={invoice} />
        {reviseOpen && <section role="dialog" aria-label={t("invoiceRevisions.action")} className="rounded-md border bg-card p-4 text-sm space-y-3">
          <p>{t("invoiceRevisions.confirm")}</p>
          {invoice.paymentState === "partial" && <p role="alert">{t("invoiceRevisions.partial")}</p>}
          <Button variant="outline" size="sm" disabled={busy > 0} onClick={() => setReviseOpen(false)}>{t("invoiceRevisions.notNow")}</Button>{" "}
          <Button size="sm" disabled={busy > 0} data-testid="button-confirm-revise" onClick={async () => {
            const draft = await runRef.current("POST", `${base}/revise`, {}, { refetchOnError: true });
            if (draft) navigate(invoiceEditorPath(draft.id));
          }}>{t("invoiceRevisions.action")}</Button>
        </section>}
        {issuedLike && <IssuedTiles invoice={invoice} />}
        <InvoiceDriftBanner invoice={invoice} busy={busy > 0}
          onRepush={async () => !!(await runRef.current("POST", `${base}/repush`, {}, { refetchOnError: true }))}
          onAccept={async note => !!(await runRef.current("POST", `${base}/acknowledge-drift`, { note }, { refetchOnError: true }))} />
        {issuedLike && !invoice.pdfObjectKey && (
          <p className="text-xs text-[hsl(var(--est-warn))]" data-testid="text-pdf-missing">{t("invoiceCenter.issued.pdfMissing")}</p>
        )}
      </header>

      <div className="grid items-start gap-4 min-[1100px]:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-4">
          <ProjectBillingInvoiceBox invoice={invoice} companyId={companyId} userId={userId} />
          <InvoiceDetailsCard invoice={invoice} editable={editable} companyId={companyId} userId={userId} onPatch={patch} />
          <InvoiceLineEditor invoice={invoice} editable={editable} companyId={companyId} base={base}
            run={(method, url, body, opts) => runRef.current(method, url, body, opts)} />
          <InvoiceTotalsCard invoice={invoice} editable={editable}
            onDiscount={(scope, input) => patch(scope === "fuel" ? { fuelSurcharge: input } : scope === "labor" ? { laborDiscount: input } : { totalDiscount: input } as PatchInvoiceInput)} />
          <InvoicePhotosCard invoiceId={invoice.id} invoicePrefix={invoice.invoicePrefix} companyId={companyId} userId={userId} editable={editable} />
        </div>
        <aside className="space-y-4">
          {editable && <ReadinessCard invoice={invoice} />}
          <SourceJobCard invoice={invoice} editable={editable} busy={busy > 0}
            onApplyQuote={async () => !!(await runRef.current("POST", `${base}/apply-quote`, {}, { refetchOnError: true }))} />
          <ActivityCard invoice={invoice} companyId={companyId} userId={userId} />
          <RevisionHistory invoice={invoice} />
          {editable && (
            <section className="rounded-md border bg-card px-4 py-3 text-sm">
              <h2 className="font-semibold">{t(invoice.supersedesInvoiceId ? "invoiceRevisions.cancel" : "invoiceCenter.cancel.action")}</h2>
              <p className="mt-1 text-xs text-muted-foreground">{t(invoice.supersedesInvoiceId ? "invoiceRevisions.cancelDesc" : "invoiceCenter.cancel.numberUsed", { number: invoice.number })}</p>
              <Button size="sm" variant="outline" className="mt-2" onClick={() => setCancelOpen(true)} data-testid="button-cancel-draft-rail">{t(invoice.supersedesInvoiceId ? "invoiceRevisions.cancel" : "invoiceCenter.cancel.action")}</Button>
            </section>
          )}
        </aside>
      </div>

      <CancelDraftDialog revision={!!invoice.supersedesInvoiceId} open={cancelOpen} onOpenChange={setCancelOpen} number={invoice.number}
        onCancel={async (reason) => !!(await runRef.current("POST", `${base}/cancel`, { reason }))} />
      {editable && (
        <PushDialog canConfirm={pushReady && busy === 0} open={pushOpen} onOpenChange={setPushOpen} invoice={invoice}
          onPush={async (acknowledgeWarnings) => !!(await runRef.current("POST", `${base}/push`, { acknowledgeWarnings }, { refetchOnError: true }))} />
      )}
      {isAdmin && invoice.status === "issued" && (
        <VoidDialog open={voidOpen} onOpenChange={setVoidOpen} number={invoice.number}
          onVoid={async (reason) => !!(await runRef.current("POST", `${base}/void`, { reason }))} />
      )}
      {invoice.status === "issued" && (
        <SendInvoiceDialog open={sendOpen} onOpenChange={setSendOpen} invoiceId={invoice.id} companyId={companyId} userId={userId} />
      )}
      {issuedPdfOpen && invoice.pdfObjectKey && (
        <DocumentPdfPreviewDialog open onClose={() => setIssuedPdfOpen(false)} companyId={companyId} url={`${base}/pdf/issued`}
          fallbackFilename={`${invoice.number}.pdf`} reloadKey={invoice.pdfObjectKey}
          filenameFromResponse={(res) => res.headers.get("Content-Disposition")?.match(/filename="([A-Z]{2}-\d+(?:-rev\d+)?\.pdf)"/)?.[1]}
          onError={(err) => noteInvoiceError(err, companyId)} title={() => invoice.number} description={t("invoiceCenter.issued.pdfDesc")} frameTitle={t("invoiceCenter.pdf.frame", { number: invoice.number })} />
      )}
      {pdfOpen && (
        <DocumentPdfPreviewDialog open onClose={() => setPdfOpen(false)} companyId={companyId} url={`${base}/pdf`}
          fallbackFilename={`${invoice.number}.pdf`} reloadKey={invoice.updatedAt}
          filenameFromResponse={(res) => res.headers.get("Content-Disposition")?.match(/filename="([A-Z]{2}-\d+(?:-rev\d+)?\.pdf)"/)?.[1]}
          onError={(err) => noteInvoiceError(err, companyId)} title={() => invoice.number} description={t("invoiceCenter.pdf.desc")} frameTitle={t("invoiceCenter.pdf.frame", { number: invoice.number })} />
      )}
    </div>
  );
}

function TitleField({ title, editable, onSave }: { title: string; editable: boolean; onSave: (title: string) => Promise<boolean> }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(title);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    const resize = () => { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; };
    resize();
    if (typeof ResizeObserver === "undefined") return;
    let width = el.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const next = el.getBoundingClientRect().width;
      if (next !== width) { width = next; resize(); }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [value, editable]);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setValue(title); }, [title]);
  if (!editable) return <h1 className="text-xl font-semibold tracking-tight" data-testid="text-invoice-title">{title}</h1>;
  return (
    <textarea ref={field} rows={1} value={value} aria-label={t("invoiceCenter.titleLabel")} maxLength={500}
      onFocus={() => { focused.current = true; }}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === "Escape") { e.preventDefault(); setValue(title); e.currentTarget.blur(); }
      }}
      onBlur={async () => {
        focused.current = false;
        const next = value.trim();
        if (!next) { setValue(title); return; }
        if (next !== title && !(await onSave(next))) setValue(title);
      }}
      className="-ml-1.5 block w-full resize-none overflow-hidden rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xl font-semibold tracking-tight hover:border-input focus:border-input focus:bg-background focus:outline-none focus:ring-1 focus:ring-ring"
      data-testid="input-invoice-title" />
  );
}
