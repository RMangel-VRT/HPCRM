import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Check,
  ExternalLink,
  Eye,
  ImagePlus,
  Mail,
  Plus,
  RefreshCw,
  Send,
  Upload,
  X,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatCents } from "@/lib/hardscapeCatalog";
import { queryClient } from "@/lib/queryClient";
import { canViewBilling } from "@/lib/billing";
import {
  INVOICES_API,
  formatDenver,
  invoiceEditorPath,
  invoiceErrorMessage,
  invoiceGet,
  invoiceKeys,
  invoiceSend,
  parseInvoiceError,
  storeInvoiceDetail,
  useCompanyGuard,
  useInvoiceCenterFeature,
  type InvoiceDetailDto,
} from "@/lib/invoices";
import { invalidateInvoiceSources } from "@/lib/invoiceSources";
import { InvoiceDetailsCard } from "./InvoiceDetailsCard";
import { InvoiceLineEditor } from "./InvoiceLineEditor";
import { InvoiceTotalsCard } from "./InvoiceTotalsCard";
import { InvoiceAvailablePhotosDialog } from "./InvoicePhotosCard";
import { ReadinessCard } from "./InvoiceSideRail";
import { PushDialog, PushErrorBanner } from "./InvoiceQbo";
import { EstimateMismatchBanner } from "./InvoiceSourceJob";
import { parseTestRecipients, sameList, validEmail } from "./monthlySend/sendModel";
import {
  INVOICE_MARK_SENT_METHODS,
  type InvoiceAvailablePhotoDto,
  type InvoiceMarkSentMethod,
  type InvoicePhotosResponseDto,
  type InvoiceSendPreviewDto,
  type PatchInvoiceInput,
} from "@shared/schema";

export interface TicketInvoiceGuidedCardProps {
  ticketId: string;
  invoiceId: string;
  onInvoiceUpdated?: (detail: InvoiceDetailDto) => void;
}

export function guidedInvoiceStep(invoice: Pick<InvoiceDetailDto, "status" | "deliveryState">): 1 | 2 | 3 {
  if (invoice.status === "draft") return 1;
  if (invoice.status === "issued" && invoice.deliveryState !== "sent") return 3;
  return 3;
}

export function TicketInvoiceGuidedCard({
  ticketId,
  invoiceId,
  onInvoiceUpdated,
}: TicketInvoiceGuidedCardProps) {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const allowed = !!user && canViewBilling(user);
  const feature = useInvoiceCenterFeature(companyId, userId, allowed);
  if (!allowed || !feature.enabled || !companyId || !userId) return null;

  const canMarkSent =
    user.activeRole === "admin" ||
    user.activeRole === "office" ||
    canViewBilling(user);
  const canRevise = ["admin", "office"].includes(user.activeRole);

  return (
    <TicketInvoiceGuidedCardBody
      key={`${companyId}:${userId}:${invoiceId}`}
      ticketId={ticketId}
      invoiceId={invoiceId}
      companyId={companyId}
      userId={userId}
      userEmail={user.email ?? ""}
      canRevise={canRevise}
      canMarkSent={canMarkSent}
      onInvoiceUpdated={onInvoiceUpdated}
    />
  );
}

function TicketInvoiceGuidedCardBody({
  ticketId,
  invoiceId,
  companyId,
  userId,
  userEmail,
  canRevise,
  canMarkSent,
  onInvoiceUpdated,
}: {
  ticketId: string;
  invoiceId: string;
  companyId: string;
  userId: string;
  userEmail: string;
  canRevise: boolean;
  canMarkSent: boolean;
  onInvoiceUpdated?: (detail: InvoiceDetailDto) => void;
}) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const sameCompany = useCompanyGuard(companyId);

  const detailKey = invoiceKeys.detail(companyId, userId, invoiceId);
  const q = useQuery<InvoiceDetailDto>({
    queryKey: detailKey,
    queryFn: ({ signal }) =>
      invoiceGet(`${INVOICES_API}/${encodeURIComponent(invoiceId)}`, companyId, signal),
    refetchOnMount: true,
    refetchInterval: 30_000,
  });
  const invoice = q.data;
  const base = `${INVOICES_API}/${encodeURIComponent(invoiceId)}`;

  const [pushOpen, setPushOpen] = useState(false);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);
  const [attachingPhotos, setAttachingPhotos] = useState(false);
  const [markSentOpen, setMarkSentOpen] = useState(false);

  const photosKey = invoiceKeys.photos(companyId, userId, invoiceId);
  const photosQuery = useQuery<InvoicePhotosResponseDto>({
    queryKey: photosKey,
    queryFn: ({ signal }) => invoiceGet<InvoicePhotosResponseDto>(`${base}/photos`, companyId, signal),
    enabled: !!invoice && invoice.status === "draft",
    staleTime: 10_000,
  });
  const availablePhotos = photosQuery.data?.available ?? [];
  const attachedPhotoCount = photosQuery.data?.photos?.length ?? 0;

  async function handleAttachJobPhotos(items: InvoiceAvailablePhotoDto[]) {
    const captured = companyId;
    setAttachingPhotos(true);
    try {
      let latest: InvoicePhotosResponseDto | null = null;
      for (const item of items) {
        latest = await invoiceSend<InvoicePhotosResponseDto>("POST", `${base}/photos/attach`, captured, {
          sourceType: item.sourceType,
          sourceRef: item.sourceRef,
        });
      }
      if (latest && sameCompany(captured)) {
        queryClient.setQueryData(photosKey, latest);
        void queryClient.invalidateQueries({ queryKey: invoiceKeys.events(captured, userId, invoiceId) });
      }
    } catch (err) {
      if (sameCompany(captured)) {
        toast({ title: invoiceErrorMessage(err, t, invoice?.invoicePrefix), variant: "destructive" });
      }
    } finally {
      if (sameCompany(captured)) setAttachingPhotos(false);
    }
  }
  const [markSentMethod, setMarkSentMethod] = useState<InvoiceMarkSentMethod>("ariba_or_portal");
  const [markSentNote, setMarkSentNote] = useState("");
  const [markingSent, setMarkingSent] = useState(false);

  // Step 3 email controls (IC17 pieces)
  const [previewOpen, setPreviewOpen] = useState(false);
  const [recipients, setRecipients] = useState<string[] | null>(null);
  const [draftEmail, setDraftEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [saveToCustomer, setSaveToCustomer] = useState(true);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [testTo, setTestTo] = useState(userEmail);
  const [testing, setTesting] = useState(false);

  const needsSend = invoice?.status === "issued" && invoice.deliveryState !== "sent";
  const previewQuery = useQuery<InvoiceSendPreviewDto>({
    queryKey: [...detailKey, "send-preview"],
    queryFn: ({ signal }) => invoiceGet(`${base}/send-preview`, companyId, signal),
    enabled: !!invoice && needsSend && !!invoice.pdfObjectKey,
    staleTime: 10_000,
  });

  useEffect(() => {
    if (previewQuery.data && recipients === null) {
      setRecipients(previewQuery.data.defaultTo);
    }
  }, [previewQuery.data, recipients]);

  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [busy, setBusy] = useState(0);

  function invalidateTicketState(captured: string) {
    void queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId] });
    void queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "details"] });
    void queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "work"] });
    void queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
    invalidateInvoiceSources(captured, userId);
  }

  function run(
    method: "POST" | "PATCH" | "DELETE",
    url: string,
    body?: unknown,
    opts: { refetchOnError?: boolean; rethrow?: boolean } = {},
  ): Promise<InvoiceDetailDto | null> {
    setBusy((n) => n + 1);
    const next = queue.current
      .then(() => sendMutation(method, url, body, opts))
      .finally(() => setBusy((n) => n - 1));
    queue.current = next.catch(() => undefined);
    return next;
  }

  async function sendMutation(
    method: "POST" | "PATCH" | "DELETE",
    url: string,
    body: unknown,
    opts: { refetchOnError?: boolean; rethrow?: boolean },
  ): Promise<InvoiceDetailDto | null> {
    const captured = companyId;
    try {
      const detail = await invoiceSend<InvoiceDetailDto>(method, url, captured, body);
      if (!sameCompany(captured)) return null;
      storeInvoiceDetail(captured, userId, detail);
      invalidateTicketState(captured);
      onInvoiceUpdated?.(detail);
      return detail;
    } catch (err) {
      if (!sameCompany(captured)) return null;
      if (opts.refetchOnError || parseInvoiceError(err).code === "INVOICE_NOT_DRAFT") {
        void queryClient.invalidateQueries({ queryKey: detailKey });
      }
      if (opts.rethrow) throw err;
      toast({
        title: invoiceErrorMessage(err, t, invoice?.invoicePrefix),
        variant: "destructive",
      });
      return null;
    }
  }

  const runRef = useRef(run);
  runRef.current = run;

  const effectiveRecipients = useMemo(
    () => recipients ?? previewQuery.data?.defaultTo ?? [],
    [recipients, previewQuery.data?.defaultTo],
  );
  const recipientsDirty = useMemo(
    () =>
      recipients !== null &&
      previewQuery.data !== undefined &&
      !sameList(recipients, previewQuery.data.defaultTo),
    [recipients, previewQuery.data],
  );

  if (q.isLoading) {
    return (
      <section className="rounded-xl border bg-card p-4 space-y-3" data-testid="card-guided-invoice-loading">
        <div className="h-5 w-64 animate-pulse rounded bg-muted" />
        <div className="h-32 animate-pulse rounded bg-muted" />
      </section>
    );
  }
  if (q.isError || !invoice) {
    return (
      <section className="rounded-xl border bg-card p-4" role="alert" data-testid="card-guided-invoice-error">
        <p className="text-sm text-destructive">{invoiceErrorMessage(q.error, t)}</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => void q.refetch()}>
          {t("invoiceCenter.retry")}
        </Button>
      </section>
    );
  }

  const editable = invoice.status === "draft";
  const issued = invoice.status === "issued";
  const sent = issued && invoice.deliveryState === "sent";
  const pushReady = editable && (!invoice.supersedesInvoiceId || canRevise) && invoice.pushReadiness?.ready === true;
  const canPush = pushReady && busy === 0;
  const patch = async (p: PatchInvoiceInput) => !!(await runRef.current("PATCH", base, p));

  const step1Done = issued;
  const step2Done = issued;
  const step3Done = sent;
  const activeStep = editable ? 1 : !sent ? 3 : 3;

  function addRecipientChip() {
    const cleaned = validEmail(draftEmail);
    if (!cleaned) {
      setEmailError(t("ticketInvoice.invalidEmail"));
      return;
    }
    setEmailError(null);
    const current = effectiveRecipients;
    if (!current.some((e) => e.toLowerCase() === cleaned.toLowerCase())) {
      setRecipients([...current, cleaned]);
    }
    setDraftEmail("");
  }

  function removeRecipientChip(addr: string) {
    setRecipients(effectiveRecipients.filter((e) => e.toLowerCase() !== addr.toLowerCase()));
  }

  async function handleSendInvoice() {
    if (!effectiveRecipients.length || sendingEmail || !invoice) return;
    const captured = companyId;
    setSendingEmail(true);
    try {
      if (recipientsDirty && saveToCustomer) {
        const setupUrl = `/api/customers/${encodeURIComponent(invoice.customerId)}/setup`;
        const setup = await invoiceGet<{ customer?: { updatedAt?: string } }>(setupUrl, captured);
        if (!sameCompany(captured)) return;
        await invoiceSend("PATCH", setupUrl, captured, {
          customer: { billingEmails: effectiveRecipients },
          expectedUpdatedAt: setup?.customer?.updatedAt,
        });
      }
      const detail = await invoiceSend<InvoiceDetailDto>("POST", `${base}/send`, captured, {
        to: effectiveRecipients,
      });
      if (!sameCompany(captured)) return;
      storeInvoiceDetail(captured, userId, detail);
      invalidateTicketState(captured);
      onInvoiceUpdated?.(detail);
      toast({ title: t("ticketInvoice.sentToast", { number: invoice.number }) });
    } catch (err) {
      if (!sameCompany(captured)) return;
      toast({ title: invoiceErrorMessage(err, t, invoice.invoicePrefix), variant: "destructive" });
    } finally {
      if (sameCompany(captured)) setSendingEmail(false);
    }
  }

  async function handleSendTest() {
    const parsed = parseTestRecipients(testTo);
    if (!parsed || !invoice) {
      toast({ title: t("ticketInvoice.invalidEmail"), variant: "destructive" });
      return;
    }
    const captured = companyId;
    setTesting(true);
    try {
      await invoiceSend("POST", `${base}/send-test`, captured, { to: parsed });
      if (!sameCompany(captured)) return;
      setTestOpen(false);
      toast({ title: t("ticketInvoice.testSentToast") });
    } catch (err) {
      if (!sameCompany(captured)) return;
      toast({ title: invoiceErrorMessage(err, t, invoice.invoicePrefix), variant: "destructive" });
    } finally {
      if (sameCompany(captured)) setTesting(false);
    }
  }

  async function handleMarkSent() {
    const note = markSentNote.trim();
    if (!note || markingSent || !invoice) return;
    const captured = companyId;
    setMarkingSent(true);
    try {
      const detail = await invoiceSend<InvoiceDetailDto>("POST", `${base}/mark-sent`, captured, {
        method: markSentMethod,
        note,
      });
      if (!sameCompany(captured)) return;
      storeInvoiceDetail(captured, userId, detail);
      invalidateTicketState(captured);
      onInvoiceUpdated?.(detail);
      setMarkSentOpen(false);
      setMarkSentNote("");
      toast({ title: t("ticketInvoice.markedSentToast", { number: invoice.number }) });
    } catch (err) {
      if (!sameCompany(captured)) return;
      toast({ title: invoiceErrorMessage(err, t, invoice.invoicePrefix), variant: "destructive" });
    } finally {
      if (sameCompany(captured)) setMarkingSent(false);
    }
  }

  const crmAmount = formatCents(invoice.preTaxTotalCents, i18n.language);
  const qboTotalAmount = formatCents(
    invoice.totalCents ?? invoice.preTaxTotalCents,
    i18n.language,
  );
  const taxAmount = formatCents(invoice.taxCents ?? 0, i18n.language);

  return (
    <section
      className="rounded-xl border bg-card shadow-xs"
      data-testid="card-guided-invoice"
      aria-busy={busy > 0 || undefined}
    >
      {/* Card Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold" data-testid="text-guided-invoice-header">
            {invoice.builtFromRecordedWork
              ? t("ticketInvoice.headerBuiltFromWork", { number: invoice.number })
              : t("ticketInvoice.headerPlain", { number: invoice.number })}
          </h2>
          {invoice.acceptedEstimate && (
            <p className="mt-0.5 text-xs text-muted-foreground" data-testid="text-accepted-estimate-note">
              {t("ticketInvoice.acceptedEstimateNote", { number: invoice.acceptedEstimate.number })}
            </p>
          )}
        </div>
        <Link
          href={`${invoiceEditorPath(invoice.id)}?fromTicket=${encodeURIComponent(ticketId)}`}
          className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          data-testid="link-open-in-invoice-center"
        >
          {t("ticketInvoice.openInInvoiceCenter")}
          <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>

      {/* Three-step progress bar */}
      <ol
        className="grid grid-cols-1 gap-2 border-b bg-muted/30 px-4 py-2.5 sm:grid-cols-3"
        data-testid="guided-invoice-steps"
      >
        {[
          { num: 1, label: t("ticketInvoice.step1"), done: step1Done, active: activeStep === 1 },
          { num: 2, label: t("ticketInvoice.step2"), done: step2Done, active: false },
          { num: 3, label: t("ticketInvoice.step3"), done: step3Done, active: issued && !sent },
        ].map((step) => (
          <li
            key={step.num}
            className="flex items-center gap-2 text-xs"
            data-testid={`guided-invoice-step-${step.num}`}
          >
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                step.done
                  ? "bg-emerald-600 text-white"
                  : step.active
                    ? "bg-primary text-primary-foreground"
                    : "border bg-background text-muted-foreground"
              }`}
            >
              {step.done ? <Check className="h-3 w-3" /> : step.num}
            </span>
            <span className={step.active || step.done ? "font-medium text-foreground" : "text-muted-foreground"}>
              {step.label}
            </span>
          </li>
        ))}
      </ol>

      <div className="space-y-4 p-4">
        {/* Step 1: Review the draft */}
        {editable && (
          <>
            {invoice.workChangedSinceDraft && (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50/70 px-3 py-2 text-xs dark:border-amber-800 dark:bg-amber-950/40"
                data-testid="banner-work-changed"
              >
                <span className="text-amber-900 dark:text-amber-200">
                  {t("ticketInvoice.workChangedNotice")}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy > 0}
                  onClick={() => void runRef.current("POST", `${base}/rebuild-from-work`, {})}
                  data-testid="button-rebuild-from-work"
                >
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                  {t("ticketInvoice.rebuildFromWork")}
                </Button>
              </div>
            )}

            <EstimateMismatchBanner
              invoice={invoice}
              editable={editable}
              busy={busy > 0}
              onAcknowledge={async (note) =>
                !!(await runRef.current("POST", `${base}/acknowledge-estimate-total`, { note }, { refetchOnError: true }))
              }
            />
            <PushErrorBanner invoice={invoice} />

            <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
              <div className="min-w-0 space-y-4">
                <InvoiceDetailsCard
                  invoice={invoice}
                  editable={editable}
                  companyId={companyId}
                  userId={userId}
                  onPatch={patch}
                />
                <InvoiceLineEditor
                  invoice={invoice}
                  editable={editable}
                  companyId={companyId}
                  base={base}
                  run={(method, url, body, opts) => runRef.current(method, url, body, opts)}
                />
                <InvoiceTotalsCard
                  invoice={invoice}
                  editable={editable}
                  onDiscount={(scope, input) =>
                    patch(
                      (scope === "fuel"
                        ? { fuelSurcharge: input }
                        : scope === "labor"
                          ? { laborDiscount: input }
                          : { totalDiscount: input }) as PatchInvoiceInput,
                    )
                  }
                />
              </div>
              <aside className="space-y-3">
                <ReadinessCard invoice={invoice} />
                {(availablePhotos.length > 0 || attachedPhotoCount > 0) && (
                  <div className="space-y-1.5 rounded-md border bg-muted/20 p-2.5 text-xs" data-testid="guided-invoice-photos-box">
                    {attachedPhotoCount > 0 && (
                      <p className="text-muted-foreground" data-testid="text-guided-photos-count">
                        {t("ticketInvoice.photosAttachedCount", { count: attachedPhotoCount })}
                      </p>
                    )}
                    {availablePhotos.length > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="w-full"
                        disabled={attachingPhotos}
                        onClick={() => setPhotoPickerOpen(true)}
                        data-testid="button-guided-add-job-photos"
                      >
                        <ImagePlus className="mr-1.5 h-3.5 w-3.5" />
                        {t("ticketInvoice.addPhotosFromJob", { count: availablePhotos.length })}
                      </Button>
                    )}
                  </div>
                )}
                <Button
                  className="w-full"
                  disabled={!canPush}
                  onClick={() => setPushOpen(true)}
                  data-testid="button-guided-push-qbo"
                >
                  <Upload className="mr-1.5 h-4 w-4" />
                  {t("ticketInvoice.looksRightPush")}
                </Button>
              </aside>
            </div>
          </>
        )}

        {/* Step 2 summary once issued */}
        {issued && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs"
            data-testid="banner-qbo-pushed"
          >
            <span>
              {invoice.qboState === "mismatch"
                ? t("ticketInvoice.qboTotalsMismatch", { crm: crmAmount, qbo: qboTotalAmount, tax: taxAmount })
                : t("ticketInvoice.qboTotalsMatch", { crm: crmAmount, qbo: qboTotalAmount, tax: taxAmount })}
            </span>
            {!invoice.pdfObjectKey && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy > 0}
                onClick={() => void runRef.current("POST", `${base}/pdf/issued`)}
                data-testid="button-guided-make-pdf"
              >
                <RefreshCw className="mr-1 h-3.5 w-3.5" />
                {t("invoiceCenter.issued.makePdf")}
              </Button>
            )}
          </div>
        )}

        {/* Step 3: Send to the customer (issued, not yet sent) */}
        {issued && !sent && (
          <div className="space-y-3 rounded-md border p-3" data-testid="section-guided-send">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">{t("ticketInvoice.recipientsLabel")}</Label>
              <div className="flex flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1.5">
                {effectiveRecipients.map((addr) => (
                  <span
                    key={addr}
                    className="inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-xs"
                    data-testid={`chip-recipient-${addr}`}
                  >
                    <span>{addr}</span>
                    <button
                      type="button"
                      onClick={() => removeRecipientChip(addr)}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={t("ticketInvoice.removeRecipient", { email: addr })}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
                <div className="flex min-w-[180px] flex-1 items-center gap-1">
                  <Input
                    value={draftEmail}
                    onChange={(e) => {
                      setDraftEmail(e.target.value);
                      setEmailError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addRecipientChip();
                      }
                    }}
                    placeholder={t("ticketInvoice.addRecipientPlaceholder")}
                    className="h-7 border-0 p-0 text-xs shadow-none focus-visible:ring-0"
                    data-testid="input-guided-recipient"
                  />
                  {draftEmail.trim() && (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-6 w-6"
                      onClick={addRecipientChip}
                      data-testid="button-add-recipient"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>
              {emailError && <p className="text-xs text-destructive">{emailError}</p>}
              {recipientsDirty && (
                <label className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                  <Checkbox
                    checked={saveToCustomer}
                    onCheckedChange={(v) => setSaveToCustomer(v === true)}
                    data-testid="checkbox-save-billing-emails"
                  />
                  <span>{t("ticketInvoice.saveToBillingEmails")}</span>
                </label>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={sendingEmail || !effectiveRecipients.length || !invoice.pdfObjectKey || !!previewQuery.data?.blocked}
                onClick={() => void handleSendInvoice()}
                data-testid="button-guided-send-invoice"
              >
                <Send className="mr-1.5 h-3.5 w-3.5" />
                {t("ticketInvoice.sendInvoice")}
              </Button>

              <Button
                size="sm"
                variant="outline"
                disabled={!invoice.pdfObjectKey || !previewQuery.data}
                onClick={() => setPreviewOpen(true)}
                data-testid="button-guided-preview-email"
              >
                <Eye className="mr-1.5 h-3.5 w-3.5" />
                {t("ticketInvoice.previewEmail")}
              </Button>

              <Popover open={testOpen} onOpenChange={setTestOpen}>
                <PopoverTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!invoice.pdfObjectKey}
                    data-testid="button-guided-send-test"
                  >
                    <Mail className="mr-1.5 h-3.5 w-3.5" />
                    {t("ticketInvoice.sendMeATest")}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-80 space-y-2 p-3" align="start">
                  <Label htmlFor="guided-test-to" className="text-xs">
                    {t("ticketInvoice.testRecipientsLabel")}
                  </Label>
                  <Input
                    id="guided-test-to"
                    value={testTo}
                    onChange={(e) => setTestTo(e.target.value)}
                    placeholder="you@example.com"
                    className="h-8 text-xs"
                    data-testid="input-guided-test-to"
                  />
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setTestOpen(false)}>
                      {t("common.cancel")}
                    </Button>
                    <Button
                      size="sm"
                      disabled={testing || !testTo.trim()}
                      onClick={() => void handleSendTest()}
                      data-testid="button-confirm-guided-send-test"
                    >
                      {t("ticketInvoice.sendTestAction")}
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>

              {canMarkSent && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setMarkSentOpen(true)}
                  data-testid="button-sent-another-way"
                >
                  {t("ticketInvoice.sentAnotherWay")}
                </Button>
              )}
            </div>
          </div>
        )}

        {/* After sending */}
        {sent && (
          <div className="space-y-1.5 rounded-md border bg-emerald-50/50 p-3 text-sm dark:bg-emerald-950/20" data-testid="section-guided-sent-summary">
            {invoice.lastSentAt ? (
              <p className="font-medium" data-testid="text-sent-email-summary">
                {t("ticketInvoice.sentSummary", {
                  date: formatDenver(invoice.lastSentAt, i18n.language, false),
                  to: (invoice.lastSentTo ?? []).join(", "),
                })}
              </p>
            ) : invoice.markedSent ? (
              <p className="font-medium" data-testid="text-marked-sent-summary">
                {t("ticketInvoice.markedSentSummary", {
                  method: t(`ticketInvoice.markSentMethods.${invoice.markedSent.method}`),
                  note: invoice.markedSent.note,
                })}
              </p>
            ) : (
              <p className="font-medium">{t("invoiceCenter.delivery.sent")}</p>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t("ticketInvoice.totalAmount", { amount: qboTotalAmount })}
              </span>
              {invoice.dueDate && (
                <span>
                  {t("ticketInvoice.dueDate", { date: invoice.dueDate })}
                </span>
              )}
              <span>
                {invoice.paymentState === "paid"
                  ? t("invoiceCenter.payment.paid")
                  : invoice.paymentState === "partial"
                    ? t("invoiceCenter.payment.partial")
                    : t("ticketInvoice.paymentShowsHere")}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Push dialog (reused from Invoice Center) */}
      {editable && (
        <>
          <InvoiceAvailablePhotosDialog
            open={photoPickerOpen}
            onOpenChange={setPhotoPickerOpen}
            available={availablePhotos}
            isStorm={false}
            attaching={attachingPhotos}
            onAttach={handleAttachJobPhotos}
          />
          <PushDialog
            canConfirm={pushReady && busy === 0}
            open={pushOpen}
            onOpenChange={setPushOpen}
            invoice={invoice}
            onPush={async (acknowledgeWarnings) =>
              !!(await runRef.current("POST", `${base}/push`, { acknowledgeWarnings }, { refetchOnError: true }))
            }
          />
        </>
      )}

      {/* Email preview sheet */}
      <Sheet open={previewOpen} onOpenChange={setPreviewOpen}>
        <SheetContent className="w-full sm:max-w-xl overflow-y-auto" data-testid="sheet-guided-email-preview">
          <SheetTitle>{t("ticketInvoice.previewEmail")}</SheetTitle>
          <SheetDescription>{previewQuery.data?.subject ?? invoice.number}</SheetDescription>
          {previewQuery.data && (
            <div className="mt-4 space-y-3 text-xs">
              <div className="space-y-1 rounded-md border bg-muted/30 p-3">
                <p><strong>From:</strong> {previewQuery.data.sender ?? "—"}</p>
                <p><strong>To:</strong> {effectiveRecipients.join(", ") || "—"}</p>
                <p><strong>Subject:</strong> {previewQuery.data.subject}</p>
                <p><strong>Attachment:</strong> {previewQuery.data.attachment.filename}</p>
              </div>
              <iframe
                title={t("ticketInvoice.previewEmail")}
                sandbox=""
                srcDoc={previewQuery.data.html}
                className="h-[460px] w-full rounded-md border bg-white"
              />
            </div>
          )}
        </SheetContent>
      </Sheet>

      {/* Sent another way dialog */}
      <Dialog open={markSentOpen} onOpenChange={setMarkSentOpen}>
        <DialogContent className="sm:max-w-md" data-testid="dialog-sent-another-way">
          <DialogHeader>
            <DialogTitle>{t("ticketInvoice.markSentTitle")}</DialogTitle>
            <DialogDescription>{t("ticketInvoice.markSentDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="mark-sent-method">{t("ticketInvoice.markSentMethodLabel")}</Label>
              <Select
                value={markSentMethod}
                onValueChange={(v) => setMarkSentMethod(v as InvoiceMarkSentMethod)}
              >
                <SelectTrigger id="mark-sent-method" data-testid="select-mark-sent-method">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INVOICE_MARK_SENT_METHODS.map((m) => (
                    <SelectItem key={m} value={m}>
                      {t(`ticketInvoice.markSentMethods.${m}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="mark-sent-note">{t("ticketInvoice.markSentNoteLabel")}</Label>
              <Textarea
                id="mark-sent-note"
                value={markSentNote}
                onChange={(e) => setMarkSentNote(e.target.value)}
                placeholder={t("ticketInvoice.markSentNotePlaceholder")}
                rows={3}
                data-testid="textarea-mark-sent-note"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMarkSentOpen(false)} disabled={markingSent}>
              {t("common.cancel")}
            </Button>
            <Button
              disabled={markingSent || !markSentNote.trim()}
              onClick={() => void handleMarkSent()}
              data-testid="button-confirm-mark-sent"
            >
              {t("ticketInvoice.markSentConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
