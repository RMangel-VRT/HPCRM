import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Redirect, useLocation, useParams } from "wouter";
import { AlertTriangle, ArrowLeft, Check, CircleSlash, FileText, Lock, Mail, Plus, RotateCw, Send } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { formatCents } from "@/lib/hardscapeCatalog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InvoicingLayout } from "@/components/invoices/InvoicingRail";
import { Pill } from "@/components/invoices/InvoiceStatusPill";
import { InvoiceTableSkeleton } from "@/components/invoices/InvoiceTable";
import { PdfPixelPreview } from "@/components/companyDocuments/DocumentPreview";
import { INVOICING_BASE, formatDenver, useCompanyGuard, useInvoiceCenterFeature } from "@/lib/invoices";
import {
  INVOICING_STATEMENTS_PATH, canSendStatement, lastMonthStart, statementApi, statementErrorMessage, statementMonthLabel,
  statementPath, statementKeys, statementRequests, statementState, storeStatement, unknownBalance, useStatement, useStatementCustomers, useStatementList,
  type StatementDetail, type StatementEmailPreview, type StatementInvoice, type StatementState,
} from "@/lib/statements";

const money = (c: number | null, lang: string) => (c == null ? "—" : formatCents(c, lang));
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function useGate() {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const feature = useInvoiceCenterFeature(companyId, userId, !!user);
  return { user, companyId, userId, feature };
}

export default function StatementsListPage() {
  const { user, companyId, userId, feature } = useGate();
  if (!user) return null;
  if (!feature.enabled) {
    if (!feature.settled) return <div role="status" data-testid="statements-loading"><InvoiceTableSkeleton /></div>;
    return <Redirect to={INVOICING_BASE} replace />;
  }
  return (
    <InvoicingLayout key={`${companyId}:${userId}`} activeKey="statements" companyId={companyId} userId={userId}>
      <StatementsList companyId={companyId} userId={userId} />
    </InvoicingLayout>
  );
}

export function StatementDetailPage() {
  const { user, companyId, userId, feature } = useGate();
  const params = useParams<{ id: string }>();
  if (!user) return null;
  if (!feature.enabled) {
    if (!feature.settled) return <div role="status" data-testid="statements-loading"><InvoiceTableSkeleton /></div>;
    return <Redirect to={INVOICING_BASE} replace />;
  }
  return (
    <InvoicingLayout key={`${companyId}:${userId}`} activeKey="statements" companyId={companyId} userId={userId}>
      <StatementView key={params.id} id={params.id ?? ""} companyId={companyId} userId={userId} />
    </InvoicingLayout>
  );
}

export function StatusPill({ state, testId }: { state: StatementState; testId?: string }) {
  const { t } = useTranslation();
  if (state === "needs_check") return <Pill tone="warn" testId={testId}>{t("statements.status.needs_check")}</Pill>;
  if (state === "ready") return <Pill tone="muted" testId={testId}>{t("statements.status.ready")}</Pill>;
  if (state === "sent") return <Pill tone="info" testId={testId}>{t("statements.status.sent")}</Pill>;
  return <Pill tone="ok" testId={testId}>{t("statements.status.paid")}</Pill>;
}

function Eyebrow({ children }: { children: React.ReactNode }) {
  return <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[hsl(var(--rail-active-icon))]">{children}</p>;
}

/* ───────────────────────────── List + new ───────────────────────────── */

function StatementsList({ companyId, userId }: { companyId: string; userId: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const list = useStatementList(companyId, userId);
  const [creating, setCreating] = useState(false);
  const rows = useMemo(() => [...(list.data ?? [])].sort((a, b) => b.periodMonth.localeCompare(a.periodMonth) || a.customerName.localeCompare(b.customerName)), [list.data]);

  return (
    <div data-testid="page-statements">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-2xl">
          <Eyebrow>{t("invoiceCenter.rail.runs")}</Eyebrow>
          <h1 className="mt-0.5 text-2xl font-semibold tracking-tight" data-testid="text-statements-title">{t("statements.title")}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">{t("statements.sub")}</p>
        </div>
        {!creating && (
          <Button size="sm" onClick={() => setCreating(true)} data-testid="button-new-statement"><Plus className="mr-1 h-3.5 w-3.5" />{t("statements.new")}</Button>
        )}
      </div>

      {creating && <NewStatementPanel companyId={companyId} userId={userId} onCancel={() => setCreating(false)} />}

      <div className="mt-3 overflow-x-auto rounded-md border bg-card">
        {list.isLoading ? <div className="p-3"><InvoiceTableSkeleton /></div>
          : list.isError ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-6 text-sm" data-testid="statements-error">
              <span className="text-destructive">{statementErrorMessage(list.error, t)}</span>
              <Button size="sm" variant="outline" onClick={() => void list.refetch()} data-testid="button-statements-retry">{t("statements.retry")}</Button>
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-12 text-center" data-testid="empty-statements">
              <FileText aria-hidden className="h-8 w-8 text-muted-foreground/60" />
              <p className="text-sm font-medium">{t("statements.emptyTitle")}</p>
              <p className="max-w-md text-xs text-muted-foreground">{t("statements.emptyBody")}</p>
            </div>
          ) : (
            <table className="w-full text-sm" data-testid="table-statements">
              <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("statements.col.number")}</th>
                  <th className="px-3 py-2 font-medium">{t("statements.col.customer")}</th>
                  <th className="px-3 py-2 font-medium">{t("statements.col.month")}</th>
                  <th className="px-3 py-2 font-medium">{t("statements.col.invoices")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("statements.col.amountDue")}</th>
                  <th className="px-3 py-2 font-medium">{t("statements.col.status")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => {
                  const included = s.invoices.filter((i) => i.included).length;
                  return (
                    <tr key={s.id} className="border-t hover:bg-muted/40" data-testid={`row-statement-${s.id}`}>
                      <td className="px-3 py-2 tabular-nums">
                        <Link href={statementPath(s.id)} className="font-medium text-primary hover:underline" data-testid={`link-statement-${s.id}`}>{s.number}</Link>
                      </td>
                      <td className="px-3 py-2 font-medium">{s.customerName}</td>
                      <td className="px-3 py-2 text-muted-foreground">{statementMonthLabel(s.periodMonth, lang)}</td>
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">
                        {t("statements.includedOf", { included, total: s.invoices.length })}
                        <span className="block text-xs">{t("statements.counts", { crm: s.crmCount, external: s.externalCount })}</span>
                        {s.checks.missingCount > 0 && <span className="ml-1 text-[hsl(var(--est-warn))]">· {t("statements.missingShort", { count: s.checks.missingCount })}</span>}
                      </td>
                      <td className="px-3 py-2 text-right font-medium tabular-nums">{unknownBalance(s) ? "—" : money(s.amountDueCents, lang)}</td>
                      <td className="px-3 py-2"><StatusPill state={statementState(s)} testId={`status-statement-${s.id}`} />
                        {s.sentAt && <span className="mt-1 block text-xs text-muted-foreground">{t("statements.sentOn", { when: formatDenver(s.sentAt, lang) })}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t("statements.listNote")}</p>
    </div>
  );
}

function NewStatementPanel({ companyId, userId, onCancel }: { companyId: string; userId: string; onCancel: () => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const same = useCompanyGuard(companyId);
  const customers = useStatementCustomers(companyId, userId);
  const base = useMemo(() => lastMonthStart(), []);
  const [customerId, setCustomerId] = useState("");
  const [month, setMonth] = useState(base);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function build() {
    const captured = companyId;
    setBusy(true); setError(null);
    try {
      const s = await statementRequests.create(captured, { customerId, month: month.slice(0, 7) });
      if (!same(captured)) return;
      storeStatement(captured, userId, s);
      toast({ title: t("statements.built", { number: s.number }) });
      navigate(statementPath(s.id));
    } catch (e) {
      if (same(captured)) setError(statementErrorMessage(e, t));
    } finally {
      if (same(captured)) setBusy(false);
    }
  }

  const options = customers.data ?? [];
  return (
    <section className="rounded-md border border-[hsl(var(--rail-active-icon))]/40 bg-[hsl(var(--rail-active-icon))]/5 p-4" data-testid="panel-new-statement" aria-labelledby="new-statement-h">
      <h2 id="new-statement-h" className="text-sm font-semibold">{t("statements.newTitle")}</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">{t("statements.newSub")}</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs text-muted-foreground">
          {t("statements.customer")}
          {customers.isLoading ? <Skeleton className="h-8 w-64" /> : (
            <Select value={customerId} onValueChange={setCustomerId} disabled={busy || options.length === 0}>
              <SelectTrigger className="h-8 w-64 bg-card text-sm text-foreground" aria-label={t("statements.customer")} data-testid="select-statement-customer">
                <SelectValue placeholder={t("statements.pickCustomer")} />
              </SelectTrigger>
              <SelectContent>{options.map((c) => <SelectItem key={c.id} value={c.id} data-testid={`option-customer-${c.id}`}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
          )}
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          {t("statements.month")}
          <Input type="month" value={month.slice(0, 7)} onChange={event => setMonth(event.target.value ? `${event.target.value}-01` : "")}
            min="0001-01" max="9999-12" disabled={busy} className="h-8 w-48 bg-card text-sm text-foreground"
            aria-label={t("statements.month")} data-testid="select-statement-month" />
        </label>
        <Button size="sm" disabled={!customerId || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])-01$/.test(month) || busy} onClick={() => void build()} data-testid="button-build-statement">
          {busy ? t("statements.building") : t("statements.build")}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel} data-testid="button-cancel-new-statement">{t("statements.cancel")}</Button>
      </div>
      {customers.isError && (
        <p role="alert" className="mt-2 flex items-center gap-2 text-xs text-destructive" data-testid="error-statement-customers">
          {statementErrorMessage(customers.error, t)}
          <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => void customers.refetch()}>{t("statements.retry")}</Button>
        </p>
      )}
      {customers.isSuccess && options.length === 0 && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="text-no-optin">{t("statements.noOptIn")}</p>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-destructive" data-testid="error-build-statement">{error}</p>}
    </section>
  );
}

/* ───────────────────────────── Detail ───────────────────────────── */

function StatementView({ id, companyId, userId }: { id: string; companyId: string; userId: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { toast } = useToast();
  const same = useCompanyGuard(companyId);
  const q = useStatement(companyId, userId, id);
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ itemId: string; message: string } | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [rev, setRev] = useState(0);

  const back = (
    <Link href={INVOICING_STATEMENTS_PATH} className="mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" data-testid="link-back-statements">
      <ArrowLeft aria-hidden className="h-3.5 w-3.5" />{t("statements.back")}
    </Link>
  );
  if (q.isLoading) return (
    <div data-testid="page-statement">{back}<Skeleton className="h-10 w-80" />
      <div className="mt-4 grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16" />)}</div>
      <div className="mt-4"><InvoiceTableSkeleton /></div></div>
  );
  if (q.isError || !q.data) return (
    <div data-testid="page-statement">{back}
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border bg-card px-4 py-6 text-sm" data-testid="statement-error">
        <span className="text-destructive">{statementErrorMessage(q.error, t)}</span>
        <Button size="sm" variant="outline" onClick={() => void q.refetch()} data-testid="button-statement-retry">{t("statements.retry")}</Button>
      </div>
    </div>
  );
  const s = q.data;
  const state = statementState(s);
  const locked = s.locked;
  const anyPending = Object.values(pending).some(Boolean);
  const sendable = canSendStatement(s);
  const missing = s.invoices.filter((i) => i.missing);
  const unknown = unknownBalance(s);

  async function toggle(item: StatementInvoice, included: boolean) {
    const captured = companyId;
    setPending((p) => ({ ...p, [item.id]: true })); setRowError(null);
    try {
      const d = await statementRequests.select(captured, s.id, item.id, included);
      if (!same(captured)) return;
      storeStatement(captured, userId, d); setRev((r) => r + 1);
    } catch (e) {
      if (same(captured)) setRowError({ itemId: item.id, message: statementErrorMessage(e, t) });
    } finally {
      if (same(captured)) setPending((p) => ({ ...p, [item.id]: false }));
    }
  }
  async function refresh() {
    const captured = companyId;
    setRefreshing(true); setRefreshError(null);
    try {
      const d = await statementRequests.refresh(captured, s.id);
      if (!same(captured)) return;
      storeStatement(captured, userId, d); setRev((r) => r + 1);
      toast({ title: t("statements.refreshed") });
    } catch (e) {
      if (same(captured)) setRefreshError(statementErrorMessage(e, t));
    } finally {
      if (same(captured)) setRefreshing(false);
    }
  }

  const sendBlockReason = locked ? t("statements.lockedNote") : s.status === "sent" ? null
    : unknown ? t("statements.unknownBlock") : !s.invoices.some((i) => i.included) ? t("statements.noneIncluded") : null;

  return (
    <div data-testid="page-statement">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Eyebrow>{t("statements.title")} · {statementMonthLabel(s.periodMonth, lang)}</Eyebrow>
          <h1 className="mt-0.5 flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
            <span data-testid="text-statement-customer">{s.customerName}</span>
            <span className="font-normal tabular-nums text-muted-foreground" data-testid="text-statement-number">{s.number}</span>
            <StatusPill state={state} testId="status-statement" />
            {locked && <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground" data-testid="text-locked"><Lock aria-hidden className="h-3 w-3" />{t("statements.locked")}</span>}
          </h1>
          {s.customerAddress && <p className="mt-0.5 text-sm text-muted-foreground">{s.customerAddress}</p>}
          <p className="mt-0.5 text-xs text-muted-foreground" data-testid="text-statement-branches">
            {t("statements.branches", { count: s.branches.filter(branch => branch.code !== "unassigned").length })}
            {s.poNumber ? ` · ${t("statements.payment.po", { po: s.poNumber })}` : ""}
          </p>
          {s.sentAt && <p className="mt-0.5 text-xs text-muted-foreground" data-testid="text-sent-at">{t("statements.sentOn", { when: formatDenver(s.sentAt, lang) })}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" aria-controls="st-preview-h" data-testid="button-preview-statement" onClick={() => {
            const preview = document.getElementById("st-preview-h");
            preview?.scrollIntoView?.({ behavior: "smooth", block: "start" }); preview?.focus();
          }}><FileText className="mr-1 h-3.5 w-3.5" />{t("statements.preview")}</Button>
          <Button size="sm" variant="outline" disabled={locked || refreshing || anyPending} onClick={() => void refresh()} data-testid="button-refresh-statement">
            <RotateCw className={cn("mr-1 h-3.5 w-3.5", refreshing && "animate-spin")} />{refreshing ? t("statements.refreshing") : t("statements.refresh")}
          </Button>
          {s.status !== "sent" && (
            <Button size="sm" disabled={!sendable || refreshing || anyPending} onClick={() => setSendOpen(true)} data-testid="button-open-send">
              <Send className="mr-1 h-3.5 w-3.5" />{t("statements.send")}
            </Button>
          )}
        </div>
      </div>
      {sendBlockReason && s.status !== "sent" && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-[hsl(var(--est-warn))]" data-testid="text-send-blocked"><CircleSlash aria-hidden className="h-3.5 w-3.5" />{sendBlockReason}</p>
      )}

      {refreshError && (
        <p role="alert" className="mt-2 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive" data-testid="error-refresh-statement">
          <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" /><span className="font-medium">{t("statements.refreshFailed")}:</span> {refreshError}
        </p>
      )}
      <ChecksStrip s={s} />

      {missing.length > 0 && (
        <div role="alert" className="mt-3 rounded-md border border-[hsl(var(--est-warn)/0.35)] bg-[hsl(var(--est-warn-bg))] px-4 py-2 text-sm text-[hsl(var(--est-warn))]" data-testid="panel-missing">
          <p className="flex items-center gap-2 font-medium"><AlertTriangle aria-hidden className="h-4 w-4" />{t("statements.missingTitle", { count: missing.length })}</p>
          <ul className="mt-1 list-disc pl-6 text-xs">
            {missing.map((m) => <li key={m.id} data-testid={`missing-${m.id}`}><span className="font-semibold tabular-nums">{m.number}</span>{m.description ? ` — ${m.description}` : ""}</li>)}
          </ul>
          <p className="mt-1 text-xs">{t("statements.missingBody")}</p>
        </div>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <section className="overflow-x-auto rounded-md border bg-card" aria-labelledby="st-invoices-h">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-3 py-2">
              <h2 id="st-invoices-h" className="text-sm font-semibold">{t("statements.invoicesTitle")}</h2>
              <p className="text-[11px] text-muted-foreground"><span>{t("statements.sources")}: </span><span data-testid="text-statement-sources">{t("statements.source.quickbooks")}</span></p>
            </div>
            {s.invoices.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="empty-statement-invoices">{t("statements.noInvoices")}</p>
            ) : (
              <table className="w-full text-sm" data-testid="table-statement-invoices">
                <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="w-10 px-3 py-2"><span className="sr-only">{t("statements.col.include")}</span></th>
                    <th className="px-2 py-2 font-medium">{t("statements.col.invoice")}</th>
                    <th className="px-2 py-2 font-medium">{t("statements.col.date")}</th>
                    <th className="px-2 py-2 font-medium">{t("statements.col.description")}</th>
                    <th className="px-2 py-2 text-right font-medium">{t("statements.col.amount")}</th>
                    <th className="px-3 py-2 text-right font-medium">{t("statements.col.balance")}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...s.invoices].sort((a, b) => a.sortOrder - b.sortOrder).map((i) => (
                    <InvoiceRow key={i.id} item={i} lang={lang} disabled={locked || refreshing || !!pending[i.id]}
                      error={rowError?.itemId === i.id ? rowError.message : null} onToggle={(v) => void toggle(i, v)} />
                  ))}
                </tbody>
              </table>
            )}
            <p className="border-t px-3 py-1.5 text-[11px] text-muted-foreground tabular-nums" data-testid="text-statement-counts">
              {t("statements.counts", { crm: s.crmCount, external: s.externalCount })}
            </p>
          </section>

          <BranchTable s={s} lang={lang} />
          <PaymentPanel s={s} lang={lang} />
        </div>

        <section className="min-w-0 xl:sticky xl:top-4 xl:self-start" aria-labelledby="st-preview-h">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 id="st-preview-h" tabIndex={-1} className="text-sm font-semibold">{s.status === "sent" ? t("statements.sentPdf") : t("statements.livePreview")}</h2>
            <span className="text-[11px] text-muted-foreground">{s.status === "sent" ? t("statements.frozenNote") : t("statements.liveNote")}</span>
          </div>
          <PdfPixelPreview companyId={companyId} label={t("statements.pdfLabel", { number: s.number })}
            url={statementApi(s.id, s.status === "sent" ? "/pdf" : "/preview")} reloadKey={`${s.status}:${rev}`} testId="preview-statement-pdf" />
        </section>
      </div>

      {sendOpen && <SendDialog s={s} companyId={companyId} userId={userId} onClose={() => setSendOpen(false)} onSent={() => setRev((r) => r + 1)} />}
    </div>
  );
}

function ChecksStrip({ s }: { s: StatementDetail }) {
  const { t } = useTranslation();
  const tiles = [
    { id: "contract", ok: s.checks.contractInvoicesInQuickBooks, label: t("statements.checks.contract"),
      value: s.checks.contractInvoicesInQuickBooks ? t("statements.checks.yes") : t("statements.checks.no") },
    { id: "external", ok: true, label: t("statements.checks.external"), value: String(s.checks.externalFound) },
    { id: "missing", ok: s.checks.missingCount === 0, label: t("statements.checks.missing"), value: String(s.checks.missingCount) },
    { id: "unassigned", ok: s.unassignedCount === 0, label: t("statements.checks.unassigned"),
      value: s.unassignedCount === 0 ? t("statements.checks.matched") : t("statements.unassigned", { count: s.unassignedCount }) },
  ];
  return (
    <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label={t("statements.checks.label")} data-testid="list-statement-checks">
      {tiles.map((c) => (
        <li key={c.id} className={cn("flex items-center gap-3 rounded-md border px-3 py-2",
          c.ok ? "border-[hsl(var(--success)/0.3)] bg-[hsl(var(--success)/0.06)]" : "border-[hsl(var(--est-warn)/0.35)] bg-[hsl(var(--est-warn-bg))]")} data-testid={`check-${c.id}`} data-ok={c.ok}>
          {c.ok ? <Check aria-hidden className="h-4 w-4 shrink-0 text-[hsl(var(--success))]" /> : <AlertTriangle aria-hidden className="h-4 w-4 shrink-0 text-[hsl(var(--est-warn))]" />}
          <div className="min-w-0">
            <p className="text-[11px] text-muted-foreground">{c.label}</p>
            <p className="text-sm font-semibold tabular-nums" data-testid={`text-check-${c.id}`}>{c.value}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function InvoiceRow({ item: i, lang, disabled, error, onToggle }: {
  item: StatementInvoice; lang: string; disabled: boolean; error: string | null; onToggle: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  const prHint = i.prefix === "PR" && !i.included;
  return (
    <>
      <tr className={cn("border-t align-top", !i.included && "text-muted-foreground", i.missing && "bg-[hsl(var(--est-warn-bg))]/50")} data-testid={`row-item-${i.id}`} data-included={i.included}>
        <td className="px-3 py-2">
          <Checkbox checked={i.included} disabled={disabled} onCheckedChange={(v) => onToggle(v === true)}
            aria-label={t("statements.includeInvoice", { number: i.number })} data-testid={`checkbox-item-${i.id}`} />
        </td>
        <td className="px-2 py-2">
          <span className={cn("font-medium tabular-nums", i.included && "text-foreground")}>{i.number}</span>
          <span className="mt-0.5 block text-[10px] uppercase tracking-wide text-muted-foreground" data-testid={`text-item-source-${i.id}`}>
            {i.source === "quickbooks" ? t("statements.source.quickbooks") : t("statements.source.crm")}
          </span>
        </td>
        <td className="whitespace-nowrap px-2 py-2 tabular-nums">{i.date ? formatDenver(`${i.date.slice(0, 10)}T12:00:00Z`, lang, false) : "—"}</td>
        <td className="px-2 py-2">
          {i.description}
          {!i.missing && !i.pdfReady && i.included && <span className="ml-1 text-xs font-medium text-[hsl(var(--est-warn))]" data-testid={`text-item-nopdf-${i.id}`}>· {t("statements.pdfNotReady")}</span>}
          {i.missing && <span className="ml-1 text-xs font-medium text-[hsl(var(--est-warn))]" data-testid={`text-item-missing-${i.id}`}>· {t("statements.notFound")}</span>}
          {prHint && <span className="mt-0.5 block text-xs italic text-muted-foreground" data-testid={`hint-pr-${i.id}`}>{t("statements.prHint")}</span>}
        </td>
        <td className="px-2 py-2 text-right tabular-nums" data-testid={`text-item-amount-${i.id}`}>{money(i.amountCents, lang)}</td>
        <td className={cn("px-3 py-2 text-right tabular-nums", i.included && "font-medium text-foreground")} data-testid={`text-item-balance-${i.id}`}>
          {i.balanceCents == null ? <span className="text-[hsl(var(--est-warn))]">{t("statements.unknown")}</span> : money(i.balanceCents, lang)}
        </td>
      </tr>
      {error && (
        <tr><td colSpan={6} className="px-3 pb-2">
          <p role="alert" className="text-xs text-destructive" data-testid={`error-item-${i.id}`}>{error}</p>
        </td></tr>
      )}
    </>
  );
}

function BranchTable({ s, lang }: { s: StatementDetail; lang: string }) {
  const { t } = useTranslation();
  if (s.branches.length === 0 && s.unassignedCount === 0) return null;
  const sum = (k: "maintenanceCents" | "irrigationCents" | "projectsCents" | "totalCents") => s.branches.reduce((a, b) => a + b[k], 0);
  return (
    <section className="overflow-x-auto rounded-md border bg-card" aria-labelledby="st-branch-h" data-testid="section-branches">
      <h2 id="st-branch-h" className="border-b px-3 py-2 text-sm font-semibold">{t("statements.branchTitle")}</h2>
      <table className="w-full text-sm" data-testid="table-branches">
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">{t("statements.branch.name")}</th>
            <th className="px-2 py-2 text-right font-medium">{t("statements.branch.maintenance")}</th>
            <th className="px-2 py-2 text-right font-medium">{t("statements.branch.irrigation")}</th>
            <th className="px-2 py-2 text-right font-medium">{t("statements.branch.projects")}</th>
            <th className="px-3 py-2 text-right font-medium">{t("statements.branch.total")}</th>
          </tr>
        </thead>
        <tbody>
          {s.branches.map((b) => (
            <tr key={b.code} className="border-t" data-testid={`row-branch-${b.code}`}>
              <td className="px-3 py-1.5"><span className="font-medium">{b.code === "unassigned" ? t("statements.branch.unassigned") : b.name}</span> <span className="text-xs text-muted-foreground">{b.code === "unassigned" ? "" : b.code}</span></td>
              <td className="px-2 py-1.5 text-right tabular-nums">{money(b.maintenanceCents, lang)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{money(b.irrigationCents, lang)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{money(b.projectsCents, lang)}</td>
              <td className="px-3 py-1.5 text-right font-medium tabular-nums">{money(b.totalCents, lang)}</td>
            </tr>
          ))}
        </tbody>
        {s.branches.length > 1 && (
          <tfoot className="border-t bg-muted/30 font-semibold">
            <tr>
              <td className="px-3 py-1.5">{t("statements.branch.all")}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{money(sum("maintenanceCents"), lang)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{money(sum("irrigationCents"), lang)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{money(sum("projectsCents"), lang)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums" data-testid="text-branch-total">{money(sum("totalCents"), lang)}</td>
            </tr>
          </tfoot>
        )}
      </table>
      {s.unassignedCount > 0 && (
        <p className="border-t px-3 py-1.5 text-xs text-[hsl(var(--est-warn))]" data-testid="text-unassigned">{t("statements.unassigned", { count: s.unassignedCount })}</p>
      )}
    </section>
  );
}

function PaymentPanel({ s, lang }: { s: StatementDetail; lang: string }) {
  const { t } = useTranslation();
  const unknown = unknownBalance(s);
  const included = s.invoices.filter((i) => i.included);
  const billed = included.reduce((a, i) => a + (i.amountCents ?? 0), 0);
  return (
    <section className="flex flex-wrap items-end justify-between gap-4 rounded-md border-2 border-[hsl(var(--rail-active-icon))]/30 bg-card px-4 py-3" aria-labelledby="st-pay-h" data-testid="section-payment">
      <div>
        <h2 id="st-pay-h" className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">{t("statements.payment.title")}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t("statements.payment.invoices", { count: included.length })} · {t("statements.payment.billed", { amount: money(billed, lang) })}</p>
        {s.poNumber && <p className="text-xs text-muted-foreground" data-testid="text-statement-po">{t("statements.payment.po", { po: s.poNumber })}</p>}
      </div>
      <div className="text-right">
        <p className="text-[11px] text-muted-foreground">{t("statements.payment.amountDue")}</p>
        {unknown ? (
          <p className="text-lg font-semibold text-[hsl(var(--est-warn))]" data-testid="text-amount-due">{t("statements.payment.unknown")}</p>
        ) : (
          <p className="text-3xl font-semibold tabular-nums tracking-tight" data-testid="text-amount-due">{money(s.amountDueCents, lang)}</p>
        )}
        {!unknown && s.amountDueCents === 0 && <p className="text-xs text-[hsl(var(--success))]">{t("statements.payment.zero")}</p>}
      </div>
    </section>
  );
}

/* ───────────────────────────── Send ───────────────────────────── */

function SendDialog({ s, companyId, userId, onClose, onSent }: {
  s: StatementDetail; companyId: string; userId: string; onClose: () => void; onSent: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { toast } = useToast();
  const same = useCompanyGuard(companyId);
  const [preview, setPreview] = useState<StatementEmailPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  async function load(body: { subject?: string; note?: string }, initial: boolean) {
    const captured = companyId;
    setLoading(true); setPreviewError(null);
    try {
      const p = await statementRequests.emailPreview(captured, s.id, body);
      if (!same(captured)) return;
      setPreview(p);
      if (initial) { setTo(p.defaultTo.join(", ")); setSubject(p.subject); }
    } catch (e) {
      if (same(captured)) setPreviewError(statementErrorMessage(e, t));
    } finally {
      if (same(captured)) setLoading(false);
    }
  }
  // Load once on open; the dialog is mounted per open.
  useEffect(() => { void load({}, true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const recipients = to.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  const badRecipient = recipients.find((r) => !EMAIL.test(r));
  const subjectBad = /[\r\n]/.test(subject) || subject.trim().length > 255;
  const body = () => ({ ...(subject.trim() ? { subject: subject.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) });
  const canSend = !!preview?.sender && !preview.blocked && !previewError && !loading && !sending && recipients.length > 0 && recipients.length <= 25 && !badRecipient && !subjectBad && canSendStatement(s);

  async function send() {
    const captured = companyId;
    setSending(true); setSendError(null);
    try {
      const d = await statementRequests.send(captured, s.id, { to: recipients, ...body() });
      if (!same(captured)) return;
      storeStatement(captured, userId, d);
      toast({ title: t("statements.sentToast", { number: d.number, count: recipients.length }) });
      onSent(); onClose();
    } catch (e) {
      if (same(captured)) {
        setSendError(statementErrorMessage(e, t));
        void queryClient.invalidateQueries({ queryKey: statementKeys.detail(captured, userId, s.id) });
      }
    } finally {
      if (same(captured)) setSending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !sending) onClose(); }}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto" data-testid="dialog-send-statement">
        <DialogHeader>
          <DialogTitle>{t("statements.sendTitle", { number: s.number })}</DialogTitle>
          <DialogDescription>{t("statements.sendBody", { customer: s.customerName, month: statementMonthLabel(s.periodMonth, lang), amount: money(s.amountDueCents, lang) })}</DialogDescription>
        </DialogHeader>
        {loading && !preview ? <div className="space-y-2" data-testid="send-preview-loading"><Skeleton className="h-8" /><Skeleton className="h-8" /><Skeleton className="h-24" /></div> : (
          <div className="space-y-3 text-sm">
            {previewError && (
              <p role="alert" className="flex items-center gap-2 text-destructive" data-testid="error-email-preview">
                {previewError}
                <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => void load(body(), !preview)}>{t("statements.retry")}</Button>
              </p>
            )}
            {preview?.blocked && (
              <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-destructive" data-testid="text-send-preview-blocked">{statementErrorMessage(new Error(`409: ${JSON.stringify({ error: preview.blocked })}`), t)}</p>
            )}
            {preview && (
              <>
                {preview.sender && <p className="text-xs text-muted-foreground" data-testid="text-send-sender">{t("statements.from", { sender: preview.sender })}</p>}
                <label className="grid gap-1 text-xs font-medium">
                  {t("statements.to")}
                  <Input value={to} onChange={(e) => setTo(e.target.value)} disabled={sending} data-testid="input-send-to" aria-invalid={!!badRecipient} />
                  {badRecipient ? <span className="font-normal text-destructive" data-testid="error-send-to">{t("statements.badEmail", { email: badRecipient })}</span>
                    : recipients.length === 0 ? <span className="font-normal text-[hsl(var(--est-warn))]" data-testid="error-send-to">{t("statements.noRecipients")}</span>
                    : recipients.length > 25 ? <span className="font-normal text-destructive">{t("statements.tooMany")}</span> : null}
                </label>
                <label className="grid gap-1 text-xs font-medium">
                  {t("statements.subject")}
                  <Input value={subject} maxLength={255} onChange={(e) => setSubject(e.target.value)} disabled={sending} data-testid="input-send-subject" />
                </label>
                <label className="grid gap-1 text-xs font-medium">
                  {t("statements.note")}
                  <Textarea value={note} maxLength={5000} rows={3} onChange={(e) => setNote(e.target.value)} disabled={sending} placeholder={t("statements.notePlaceholder")} data-testid="input-send-note" />
                </label>
                <div className="flex justify-end">
                  <Button size="sm" variant="outline" disabled={loading || sending || subjectBad} onClick={() => void load(body(), false)} data-testid="button-update-email-preview">
                    <RotateCw className={cn("mr-1 h-3.5 w-3.5", loading && "animate-spin")} />{t("statements.updatePreview")}
                  </Button>
                </div>
                <div className="rounded-md border bg-muted/30" data-testid="panel-email-preview">
                  <p className="border-b px-3 py-1.5 text-xs font-medium"><Mail aria-hidden className="mr-1 inline h-3.5 w-3.5" />{preview.subject}</p>
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap px-3 py-2 font-sans text-xs text-muted-foreground" data-testid="text-email-preview">{preview.text}</pre>
                </div>
                <div>
                  <p className="text-xs font-medium">{t("statements.attachments", { count: preview.attachments.length })}</p>
                  <ul className="mt-1 flex flex-wrap gap-1.5">
                    {preview.attachments.map((a) => (
                      <li key={a.filename} className="inline-flex items-center gap-1 rounded border bg-card px-2 py-0.5 text-[11px]" data-testid={`attachment-${a.filename}`}>
                        <FileText aria-hidden className="h-3 w-3" />{a.filename}<span className="text-muted-foreground">· {t(`statements.attachSource.${a.source}`)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </>
            )}
            {sendError && <p role="alert" className="text-destructive" data-testid="error-send-statement">{sendError}</p>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={sending} onClick={onClose} data-testid="button-cancel-send-statement">{t("statements.cancel")}</Button>
          <Button disabled={!canSend} onClick={() => void send()} data-testid="button-confirm-send-statement">
            <Send className="mr-1 h-3.5 w-3.5" />{sending ? t("statements.sending") : t("statements.confirmSend", { count: recipients.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
