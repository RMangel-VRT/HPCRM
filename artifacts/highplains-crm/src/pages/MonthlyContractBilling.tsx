import { Fragment, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link, Redirect, useLocation, useSearch } from "wouter";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Info, RotateCw, Upload } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { useUnbilledContracts } from "@/hooks/use-unbilled-contracts";
import { queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { formatCents } from "@/lib/hardscapeCatalog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { IntegrityBanner } from "@/components/contracts/IntegrityPanel";
import { useContractIntegrity } from "@/components/contracts/contractIntegrity";
import { InvoicingLayout } from "@/components/invoices/InvoicingRail";
import { Pill } from "@/components/invoices/InvoiceStatusPill";
import { InvoiceTableSkeleton } from "@/components/invoices/InvoiceTable";
import { ReviewSend, SEND_CONCURRENCY } from "@/components/invoices/monthlySend/ReviewSend";
import { useBatchLeaveGuard } from "@/components/invoices/monthlySend/useBatchLeaveGuard";
import { runPool } from "@/components/invoices/monthlySend/sendModel";
import {
  INVOICES_API, INVOICING_BASE, INVOICING_MONTHLY_RUN_PATH, MONTHLY_RUN_API, QBO_CUSTOMERS_PATH, invoiceEditorPath, invoiceErrorMessage, invoiceGet, invoiceKeys, invoiceSend,
  monthlyRunKeys, nextMonthStart, pushErrorText, storeInvoiceDetail, useCompanyGuard, useInvoiceCenterFeature, type InvoiceDetailDto,
} from "@/lib/invoices";
import type { MonthlyCreateResult, MonthlyException, MonthlyRunDto, MonthlyRunGroup, UnbilledContractDto, UnbilledContractMonth } from "@shared/schema";

const PICKABLE = ["grounds_contract", "chemical_contract", "snow_contract"] as const;
type Pickable = typeof PICKABLE[number];
type Outcome = { state: "working" | "ok" | "error"; message?: string };

/** "2026-12-01" → "December 2026" (calendar month, never shifted by timezone). */
export function monthLabel(month: string, lang: string, style: "long" | "short" = "long"): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", { month: style, year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
}
function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}
const contractPath = (e: { agreementId: string; termId: string }) =>
  `/dashboard/contracts/${encodeURIComponent(e.agreementId)}#term-${encodeURIComponent(e.termId)}`;
/** `?month=YYYY-MM-01`, else null. */
const linkedMonth = (search: string) => {
  const value = new URLSearchParams(search).get("month");
  return value && /^\d{4}-(0[1-9]|1[0-2])-01$/.test(value) ? value : null;
};
const isOwner = (role: unknown) => role === "admin" || role === "office";

/** Optional frozen contract metadata the server attaches to monthly invoices. */
type MonthlyContext = { contractName?: string; contracts?: { seasonLabel: string; form: string; billingType: string }[]; recipientCount?: number; termsLabel?: string | null };
const ctxOf = (inv?: InvoiceDetailDto) => (inv as (InvoiceDetailDto & { monthlyContext?: MonthlyContext | null }) | undefined)?.monthlyContext ?? null;
/** "2026 · Full service · Monthly", one per distinct contract. */
export function contractLabel(items: { seasonLabel: string; form: string; billingType: string }[],
  t: (key: string, options: { defaultValue: string }) => string = (_key, options) => options.defaultValue): string {
  return [...new Set(items.map((c) => [c.seasonLabel,
    t(`rfpContracts.form.${c.form}`, { defaultValue: c.form }),
    t(`revenueV2.renewals.patterns.${c.billingType}`, { defaultValue: c.billingType })].filter(Boolean).join(" · ")))].join("; ");
}

type RunRow =
  | { kind: "group"; key: string; group: MonthlyRunGroup; invoice?: undefined }
  | { kind: "invoice"; key: string; invoice: InvoiceDetailDto; group?: MonthlyRunGroup };

/** Live invoices first; a ready group for the same customer/prefix folds into that draft (POST appends to it). */
export function buildRows(run: MonthlyRunDto): RunRow[] {
  const rows: RunRow[] = [];
  const used = new Set<string>();
  for (const inv of run.invoices) {
    const k = `${inv.customerId}:${inv.invoicePrefix}`;
    // A revision draft never takes new lines, so a ready group only folds into an ordinary draft.
    const g = inv.status === "draft" && !inv.supersedesInvoiceId ? run.groups.find((x) => `${x.customerId}:${x.prefix}` === k && !used.has(x.key)) : undefined;
    if (g) used.add(g.key);
    rows.push({ kind: "invoice", key: `i:${inv.id}`, invoice: inv, group: g });
  }
  for (const g of run.groups) if (!used.has(g.key)) rows.push({ kind: "group", key: `g:${g.key}`, group: g });
  return rows;
}

/** Known server codes get their plain wording; anything else shows the server's own message. */
function createErrorText(error: string, t: (k: string, o?: Record<string, unknown>) => string): string {
  const known = invoiceErrorMessage(new Error(`000: ${JSON.stringify({ error })}`), t);
  return known === t("invoiceCenter.errors.generic") ? error : known;
}

/** 1 review → 2 create drafts → 3 push → 4 send (every invoice issued). */
export function currentStep(run: MonthlyRunDto): 1 | 2 | 3 | 4 {
  const drafts = run.invoices.filter((i) => i.status === "draft").length;
  if (run.groups.length > 0 && run.invoices.length === 0) return 1;
  if (run.groups.length > 0) return 2;
  if (drafts > 0) return 3;
  return run.invoices.length ? 4 : 1;
}

export default function MonthlyContractBillingPage() {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const feature = useInvoiceCenterFeature(companyId, userId, !!user);
  if (!user) return null;
  if (!feature.enabled) {
    if (!feature.settled) return <div role="status" data-testid="invoicing-loading"><InvoiceTableSkeleton /></div>;
    return <Redirect to={INVOICING_BASE} replace />;
  }
  return (
    <InvoicingLayout key={`${companyId}:${userId}`} activeKey="monthly_run" companyId={companyId} userId={userId}>
      <MonthlyRun companyId={companyId} userId={userId} owner={isOwner(user.activeRole)} userEmail={(user as { email?: string | null }).email ?? ""} />
    </InvoicingLayout>
  );
}

function MonthlyRun({ companyId, userId, owner, userEmail }: { companyId: string; userId: string; owner: boolean; userEmail: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { toast } = useToast();
  const same = useCompanyGuard(companyId);
  const urlMonth = linkedMonth(useSearch());
  const [location, navigate] = useLocation();
  const [month, setMonth] = useState(() => urlMonth ?? nextMonthStart());
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [busy, setBusy] = useState<null | "create" | "push">(null);
  const [sendRunning, setSendRunning] = useState(false);
  const [sendDone, setSendDone] = useState(false);
  const leaveGuard = useBatchLeaveGuard(busy === "push" || sendRunning);
  const [notice, setNotice] = useState<string | null>(null);
  const [createErrors, setCreateErrors] = useState<MonthlyCreateResult["errors"]>([]);

  const key = monthlyRunKeys.run(companyId, userId, month);
  const run = useQuery<MonthlyRunDto>({
    queryKey: key,
    queryFn: ({ signal }) => invoiceGet(`${MONTHLY_RUN_API}?month=${month}`, companyId, signal),
    enabled: !!companyId,
    staleTime: 10_000,
    refetchOnMount: "always",
  });
  const data = run.data;
  // CI1: read-only schedule findings; a 403 or failure simply hides the banner.
  const integrity = useContractIntegrity(companyId, userId);
  const rows = useMemo(() => (data ? buildRows(data) : []), [data]);
  const unbilled = useUnbilledContracts(companyId, userId);
  const billingStart = unbilled.data?.billingStartMonth ?? data?.billingStartMonth ?? null;
  // The usual four months from the billing start on, plus the selected month and every month with missed bills.
  const months = useMemo(() => {
    const base = nextMonthStart();
    const usual = [-2, -1, 0, 1].map((n) => shiftMonth(base, n)).filter((m) => !billingStart || m >= billingStart);
    return [...new Set([...usual, month, ...(unbilled.data?.months.map((m) => m.month) ?? [])])].sort();
  }, [billingStart, month, unbilled.data]);

  const refresh = async () => {
    void queryClient.invalidateQueries({ queryKey: invoiceKeys.list(companyId, userId) });
    void queryClient.invalidateQueries({ queryKey: monthlyRunKeys.reminder(companyId, userId) });
    void queryClient.invalidateQueries({ queryKey: monthlyRunKeys.unbilled(companyId, userId) });
    await queryClient.invalidateQueries({ queryKey: key });
  };
  const setOutcome = (id: string, o: Outcome) => setOutcomes((p) => ({ ...p, [id]: o }));

  const showMonth = (next: string) => { setMonth(next); setOutcomes({}); setCreateErrors([]); setOpen({}); setNotice(null); };
  // A `?month=` link followed while the page is already open selects that month too.
  useEffect(() => { if (urlMonth && urlMonth !== month && !busy && !sendRunning) showMonth(urlMonth); }, [urlMonth]);
  const selectMonth = (next: string) => {
    showMonth(next);
    if (urlMonth) navigate(`${location}?month=${next}`, { replace: true });
  };

  async function createDrafts() {
    const captured = companyId;
    if (!same(captured)) return;
    setBusy("create"); setNotice(null); setCreateErrors([]);
    try {
      const r = await invoiceSend<MonthlyCreateResult>("POST", MONTHLY_RUN_API, captured, { month });
      if (!same(captured)) return;
      setNotice(t("invoiceCenter.monthly.createdNotice", { created: r.created, skipped: r.skipped, waiting: r.waiting })
        + (r.errors.length ? ` ${t("invoiceCenter.monthly.createErrors", { count: r.errors.length })}` : ""));
      setCreateErrors(r.errors);
    } catch (e) {
      if (same(captured)) toast({ title: t("invoiceCenter.monthly.createFailed"), description: invoiceErrorMessage(e, t), variant: "destructive" });
    } finally {
      if (same(captured)) { setBusy(null); await refresh(); }
    }
  }

  async function pushOne(inv: InvoiceDetailDto, captured: string): Promise<boolean> {
    if (!same(captured)) return false;
    setOutcome(inv.id, { state: "working" });
    try {
      const d = await invoiceSend<InvoiceDetailDto>("POST", `${INVOICES_API}/${encodeURIComponent(inv.id)}/push`, captured, { acknowledgeWarnings: false });
      if (!same(captured)) return false;
      if (d && typeof d === "object" && "id" in d && "status" in d) storeInvoiceDetail(captured, userId, d);
      setOutcome(inv.id, { state: "ok" });
    } catch (e) {
      if (!same(captured)) return false;
      setOutcome(inv.id, { state: "error", message: invoiceErrorMessage(e, t, inv.invoicePrefix) });
      setOpen((p) => ({ ...p, [`i:${inv.id}`]: true }));
    }
    void queryClient.invalidateQueries({ queryKey: invoiceKeys.detail(captured, userId, inv.id) });
    return true;
  }

  async function pushAll() {
    if (!data || !same(companyId)) return;
    const captured = companyId;
    const drafts = data.invoices.filter((i) => i.status === "draft");
    setBusy("push"); setNotice(null);
    // E: four in flight, each row updates as it lands, one refresh at the end.
    await runPool(drafts, SEND_CONCURRENCY, async (inv) => { await pushOne(inv, captured); }, () => same(captured));
    if (!same(captured)) return;
    setBusy(null);
    await refresh();
  }
  async function retry(inv: InvoiceDetailDto) {
    const captured = companyId;
    setBusy("push");
    await pushOne(inv, captured);
    if (!same(captured)) return;
    setBusy(null);
    await refresh();
  }

  const head = (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="max-w-2xl">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[hsl(var(--rail-active-icon))]">{t("invoiceCenter.rail.runs")}</p>
        <h1 className="mt-0.5 text-2xl font-semibold tracking-tight" data-testid="text-invoicing-title">{t("invoiceCenter.monthly.title")}</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">{t("invoiceCenter.monthly.sub")}</p>
      </div>
      <Select value={month} onValueChange={selectMonth} disabled={!!busy || sendRunning}>
        <SelectTrigger className="h-8 w-48 text-sm" aria-label={t("invoiceCenter.monthly.month")} data-testid="select-run-month"><SelectValue /></SelectTrigger>
        <SelectContent>{months.map((m) => <SelectItem key={m} value={m} data-testid={`option-month-${m}`}>{monthLabel(m, lang)}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );

  const missed = (
    <UnbilledPanel query={unbilled} lang={lang} owner={owner} disabled={!!busy || sendRunning}
      onOpenMonth={selectMonth} />
  );

  if (run.isLoading) return <div data-testid="page-monthly-run">{head}{missed}<div className="grid gap-3 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20" />)}</div><div className="mt-4"><InvoiceTableSkeleton /></div></div>;
  if (run.isError || !data) return (
    <div data-testid="page-monthly-run">{head}{missed}
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border bg-card px-4 py-6 text-sm" data-testid="monthly-error">
        <span className="text-destructive">{invoiceErrorMessage(run.error, t)}</span>
        <Button size="sm" variant="outline" onClick={() => void run.refetch()} data-testid="button-monthly-retry">{t("invoiceCenter.retry")}</Button>
      </div>
    </div>
  );

  const step = currentStep(data);
  // H is owned by the server projection; render its exceptions as given.
  const exceptions = data.exceptions;
  const anyIssued = data.invoices.some((i) => i.status === "issued");
  const draftCount = data.invoices.filter((i) => i.status === "draft").length;
  const attention = exceptions.filter((e) => e.reasons.some((r) => r === "customer_unlinked" || r === "needs_review" || r === "category_missing"));
  const info = exceptions.length - attention.length;
  const unsorted = exceptions.filter((e) => e.reasons.includes("category_missing"));
  const mon = monthLabel(month, lang);
  const steps = [t("invoiceCenter.monthly.steps.review"), t("invoiceCenter.monthly.steps.create"), t("invoiceCenter.monthly.steps.push"), t("invoiceCenter.monthly.steps.send")];
  const [yy, mm] = month.split("-").map(Number);
  const invoiceDate = new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(yy, mm - 1, 1)));

  return (
    <div data-testid="page-monthly-run">
      {head}
      {missed}
      {data.beforeBillingStart && data.billingStartMonth && (
        <p className="mb-3 flex items-center gap-2 rounded-md border bg-muted/50 px-4 py-2.5 text-sm" data-testid="banner-before-billing-start">
          <Info aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
          {t("invoiceCenter.monthly.beforeStart", { month: monthLabel(data.billingStartMonth, lang) })}
        </p>
      )}
      <ol className="grid gap-2 sm:grid-cols-4" aria-label={t("invoiceCenter.monthly.stepsLabel")} data-testid="list-run-steps">
        {steps.map((s, i) => {
          const n = i + 1; const done = n < step || (n === 4 && step === 4 && sendDone); const cur = n === step;
          return (
            <li key={s} aria-current={cur ? "step" : undefined} data-testid={`step-${n}`} data-state={done ? "done" : cur ? "current" : "todo"} data-current={cur ? "true" : undefined}
              className={cn("flex items-center gap-2 rounded-md border px-3 py-2 text-sm",
                done ? "border-[hsl(var(--success)/0.3)] bg-[hsl(var(--success)/0.06)]" : cur ? "border-[hsl(var(--rail-active-icon))] bg-[hsl(var(--rail-active-icon))]/10 font-semibold" : "bg-card text-muted-foreground")}>
              <span className="tabular-nums">{done ? <Check aria-hidden className="h-3.5 w-3.5 text-[hsl(var(--success))]" /> : `${n}.`}</span>{s}
            </li>
          );
        })}
      </ol>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { id: "invoices", label: t("invoiceCenter.monthly.tiles.invoices"), value: String(data.totals.invoiceCount), sub: `${data.totals.maCount} MA · ${data.totals.snCount} SN` },
          { id: "total", label: t("invoiceCenter.monthly.tiles.total", { month: monthLabel(month, lang, "long").split(" ")[0] }), value: formatCents(data.totals.amountCents, lang), sub: t("invoiceCenter.monthly.tiles.taxNote") },
          { id: "date", label: t("invoiceCenter.monthly.tiles.date"), value: invoiceDate, sub: t("invoiceCenter.monthly.tiles.dateNote") },
          { id: "attention", label: t("invoiceCenter.monthly.tiles.attention"), value: String(data.totals.needsAttention), sub: t("invoiceCenter.monthly.tiles.info", { count: info }) },
        ].map((tile) => (
          <div key={tile.id} className="rounded-md border bg-card px-4 py-3" data-testid={`tile-${tile.id}`}>
            <p className="text-xs text-muted-foreground">{tile.label}</p>
            <p className={cn("mt-0.5 text-xl font-semibold tabular-nums", tile.id === "attention" && data.totals.needsAttention > 0 && "text-[hsl(var(--est-warn))]")} data-testid={`text-tile-${tile.id}`}>{tile.value}</p>
            <p className="text-[11px] text-muted-foreground">{tile.sub}</p>
          </div>
        ))}
      </div>

      <IntegrityBanner data={integrity.data} isError={integrity.isError} retrying={integrity.isFetching} onRetry={() => void integrity.refetch()} />

      {(exceptions.length > 0 || data.snowTmCount > 0) && (
        <ExceptionsPanel exceptions={exceptions} unsorted={unsorted} snowTm={data.snowTmCount} owner={owner} companyId={companyId}
          lang={lang} onChanged={refresh} same={same} />
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3" data-testid="run-actions">
        {data.groups.length > 0 && !data.beforeBillingStart && (
          <Button size="sm" onClick={() => void createDrafts()} disabled={!!busy || sendRunning} data-testid="button-create-drafts">
            {busy === "create" ? t("invoiceCenter.monthly.creating") : t("invoiceCenter.monthly.create", { count: data.groups.length })}
          </Button>
        )}
        {draftCount > 0 && (
          <Button size="sm" variant={data.groups.length ? "outline" : "default"} onClick={() => void pushAll()} disabled={!!busy || sendRunning} data-testid="button-push-all">
            <Upload className="mr-1 h-3.5 w-3.5" />{busy === "push" ? t("invoiceCenter.monthly.pushing") : t("invoiceCenter.monthly.pushAll", { count: draftCount })}
          </Button>
        )}
        <span className="text-xs text-muted-foreground" data-testid="text-run-hint">
          {notice ?? (step === 2 ? t("invoiceCenter.monthly.pushHint") : step === 4 && sendDone ? t("invoiceCenter.monthly.allSent", { month: mon }) : "")}
        </span>
      </div>

      {createErrors.length > 0 && (
        <div role="alert" className="mt-3 rounded-md border border-destructive/30 bg-destructive/5 px-4 py-2 text-sm" data-testid="panel-create-errors">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-medium text-destructive"><AlertTriangle aria-hidden className="h-4 w-4" />{t("invoiceCenter.monthly.createErrors", { count: createErrors.length })}</span>
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void createDrafts()} data-testid="button-retry-create">
              <RotateCw className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.retry")}
            </Button>
          </div>
          <ul className="mt-1 space-y-0.5">
            {createErrors.map((e, i) => {
              const name = data.groups.find((g) => g.customerId === e.customerId)?.customerName
                ?? data.invoices.find((x) => x.customerId === e.customerId)?.customerName ?? e.customerId;
              return <li key={`${e.customerId}-${i}`} data-testid={`create-error-${e.customerId}`}><span className="font-medium">{name}</span> <span className="text-muted-foreground">— {createErrorText(e.error, t)}</span></li>;
            })}
          </ul>
        </div>
      )}

      {anyIssued && (
        <ReviewSend key={month} companyId={companyId} userId={userId} month={month} monthName={monthLabel(month, lang, "long").split(" ")[0]} lang={lang}
          userEmail={userEmail} same={same} onRefresh={refresh} externalBusy={!!busy} onRunningChange={setSendRunning} onDoneChange={setSendDone} />
      )}

      <div className="mt-3 overflow-x-auto rounded-md border bg-card">
        {rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground" data-testid="empty-monthly-run">{t("invoiceCenter.monthly.empty", { month: mon })}</p>
        ) : (
          <table className="w-full text-sm" data-testid="table-monthly-run">
            <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
              <tr>
                <th className="w-8 px-2 py-2"><span className="sr-only">{t("invoiceCenter.monthly.expand")}</span></th>
                <th className="px-3 py-2 font-medium">{t("invoiceCenter.monthly.col.billTo")}</th>
                <th className="px-3 py-2 font-medium">{t("invoiceCenter.monthly.col.contract")}</th>
                <th className="px-3 py-2 font-medium">{t("invoiceCenter.monthly.col.invoice")}</th>
                <th className="px-3 py-2 font-medium">{t("invoiceCenter.monthly.col.lines")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("invoiceCenter.monthly.col.amount")}</th>
                <th className="px-3 py-2 font-medium">{t("invoiceCenter.monthly.col.status")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <RunRowView key={r.key} row={r} open={!!open[r.key]} onToggle={() => setOpen((p) => ({ ...p, [r.key]: !p[r.key] }))}
                  outcome={r.invoice ? outcomes[r.invoice.id] : undefined} lang={lang} busy={!!busy || sendRunning} month={month}
                  onRetry={r.invoice ? () => void retry(r.invoice) : undefined} />
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t("invoiceCenter.monthly.safeNote")}</p>
      {leaveGuard}

    </div>
  );
}

function RunRowView({ row, open, onToggle, outcome, lang, busy, month, onRetry }: {
  row: RunRow; open: boolean; onToggle: () => void; outcome?: Outcome; lang: string; busy: boolean; month: string; onRetry?: () => void;
}) {
  const { t } = useTranslation();
  const inv = row.invoice; const g = row.group;
  const customer = inv?.customerName ?? g?.customerName ?? "";
  const prefix = inv?.invoicePrefix ?? g?.prefix ?? "MA";
  const failedMsg = outcome?.state === "error" ? outcome.message : inv?.status === "draft" && inv.lastPushError ? pushErrorText(inv.lastPushError, t) : undefined;
  const failed = !!failedMsg;
  const invLines = inv ? inv.lines.filter((l) => l.live !== false) : [];
  const components = inv ? invLines.map((l) => l.sourceLabel ? l.description.split(" — ")[0] : l.description) : g!.lines.map((l) => l.component);
  const branches = !inv && g ? new Set(g.lines.map((l) => l.component)).size : 0;
  const amount = inv ? inv.totalCents ?? inv.preTaxTotalCents : g!.amountCents;
  const ctx = ctxOf(inv);
  const contract = ctx?.contracts?.length ? contractLabel(ctx.contracts, t) : ctx?.contractName
    ?? (g ? contractLabel(g.lines, t) || g.contractName : inv?.sourceSummary ?? "");
  const status = outcome?.state === "working" ? <Pill tone="info" testId={`status-run-${row.key}`}>{t("invoiceCenter.monthly.status.working")}</Pill>
    : failed ? <span className="inline-flex items-center gap-1 rounded-full border border-destructive/40 bg-destructive/10 px-2 py-px text-[11px] font-medium text-destructive" data-testid={`status-run-${row.key}`}>{t(inv?.status === "issued" ? "invoiceCenter.monthly.status.sendFailed" : "invoiceCenter.monthly.status.failed")}</span>
    : !inv ? <Pill tone="muted" testId={`status-run-${row.key}`}>{t("invoiceCenter.monthly.status.ready")}</Pill>
    : inv.status === "draft" ? <Pill tone="warn" testId={`status-run-${row.key}`}>{t("invoiceCenter.monthly.status.draft")}</Pill>
    : inv.deliveryState === "sent" ? <Pill tone="info" testId={`status-run-${row.key}`}>{t("invoiceCenter.monthly.status.sent")}</Pill>
    : <Pill tone="ok" testId={`status-run-${row.key}`}>{t("invoiceCenter.monthly.status.inQuickBooks")}</Pill>;
  return (
    <Fragment>
      <tr className={cn("cursor-pointer border-t hover:bg-muted/40", failed && "bg-destructive/5")} onClick={onToggle} data-testid={`row-run-${row.key}`}>
        <td className="px-2 py-2">
          <button type="button" aria-expanded={open} aria-label={t("invoiceCenter.monthly.expandRow", { name: customer })} onClick={(e) => { e.stopPropagation(); onToggle(); }}
            className="rounded p-0.5 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid={`button-expand-${row.key}`}>
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        </td>
        <td className="px-3 py-2 font-medium">{customer}</td>
        <td className="px-3 py-2 text-muted-foreground">{contract}</td>
        <td className="px-3 py-2 tabular-nums">
          {inv ? <Link href={invoiceEditorPath(inv.id)} onClick={(e) => e.stopPropagation()} className="font-medium text-primary hover:underline" data-testid={`link-run-invoice-${inv.id}`}>{inv.number}</Link>
            : <span className="text-muted-foreground">{prefix}-····</span>}
        </td>
        <td className="px-3 py-2 text-muted-foreground">
          {branches > 3 ? t("invoiceCenter.monthly.branches", { count: branches }) : components.join(", ")}
          {inv && g && <span className="ml-1 text-[11px] text-[hsl(var(--est-warn))]" data-testid={`text-pending-lines-${row.key}`}>{t("invoiceCenter.monthly.pendingLines", { count: g.lines.length })}</span>}
        </td>
        <td className="px-3 py-2 text-right tabular-nums">{formatCents(amount, lang)}</td>
        <td className="px-3 py-2">{status}</td>
      </tr>
      {open && (
        <tr className="bg-muted/20" data-testid={`detail-run-${row.key}`}>
          <td />
          <td colSpan={6} className="px-3 pb-3 pt-1">
            {failed && (
              <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive" data-testid={`error-run-${row.key}`}>
                <AlertTriangle aria-hidden className="h-4 w-4" />{failedMsg}
                {onRetry && inv?.status === "draft" && (
                  <Button size="sm" variant="outline" className="ml-auto" disabled={busy} onClick={(e) => { e.stopPropagation(); onRetry(); }} data-testid={`button-retry-${row.key}`}>
                    <RotateCw className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.retry")}
                  </Button>
                )}
              </div>
            )}
            <table className="w-full text-xs">
              <tbody>
                {inv ? invLines.map((l) => (
                  <tr key={l.id} className="border-b last:border-b-0"><td className="py-1">{l.description}</td><td className="py-1 text-muted-foreground">{t(`invoiceCenter.category.${l.category}`)}</td>
                    <td className="py-1 text-right tabular-nums">{formatCents(l.amountCents, lang)}</td></tr>
                )) : null}
                {g?.lines.map((l) => (
                  <tr key={l.paymentId} className="border-b last:border-b-0" data-testid={`line-ready-${l.paymentId}`}>
                    <td className="py-1">{l.component} — {monthLabel(month, lang)}{l.isFee && <span className="ml-1 text-muted-foreground">({t("invoiceCenter.monthly.fee")})</span>}
                      {inv && <span className="ml-1 text-[hsl(var(--est-warn))]">· {t("invoiceCenter.monthly.notYetAdded")}</span>}</td>
                    <td className="py-1 text-muted-foreground">{t(`invoiceCenter.category.${l.category}`)}</td>
                    <td className="py-1 text-muted-foreground">{t("invoiceCenter.monthly.oneMonth")}</td>
                    <td className="py-1 text-right tabular-nums">{formatCents(l.amountCents, lang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted-foreground" data-testid={`text-run-meta-${row.key}`}>
              {[
                (inv?.poNumber ?? g?.poNumber) ? t("invoiceCenter.monthly.po", { po: inv?.poNumber ?? g?.poNumber }) : null,
                (inv?.termsLabel ?? ctx?.termsLabel ?? g?.termsLabel) || t("invoiceCenter.monthly.termsPending"),
                inv?.lastSentTo?.length ? t("invoiceCenter.monthly.sentTo", { to: inv.lastSentTo.join(", ") })
                  : (ctx?.recipientCount ?? g?.recipientCount) != null ? t("invoiceCenter.monthly.recipients", { count: ctx?.recipientCount ?? g?.recipientCount }) : null,
                (g?.memo ?? inv?.memo) || null,
              ].filter(Boolean).join(" · ")}
            </p>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function reasonText(e: MonthlyException, t: (k: string, o?: Record<string, unknown>) => string): string {
  return e.reasons.map((r) => r === "already_billed" ? t("invoiceCenter.monthly.reason.already_billed", { number: e.invoiceNumber ?? "" })
    : r === "needs_review" && e.reviewNote ? `${t("invoiceCenter.monthly.reason.needs_review")}: ${e.reviewNote}` : t(`invoiceCenter.monthly.reason.${r}`)).join(" · ");
}

/** Contract billing not on an invoice, month by month. A failed check is an error, never "nothing missed". */
function UnbilledPanel({ query, lang, owner, disabled, onOpenMonth }: {
  query: { data?: UnbilledContractDto; isError: boolean; isFetching: boolean; refetch: () => unknown };
  lang: string; owner: boolean; disabled: boolean; onOpenMonth: (month: string) => void;
}) {
  const { t } = useTranslation();
  if (query.isError) return (
    <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm" data-testid="unbilled-error">
      <span className="text-destructive">{t("invoiceCenter.monthly.unbilled.loadError")}</span>
      <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()} data-testid="button-unbilled-retry">
        {t("invoiceCenter.monthly.unbilled.retry")}
      </Button>
    </div>
  );
  const data = query.data;
  if (!data?.count) return null;
  const readyRow = (row: UnbilledContractMonth["ready"][number]) => (
    <li key={`${row.customerId}:${row.prefix}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm" data-testid={`unbilled-ready-${row.customerId}-${row.prefix}`}>
      <Info aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="font-medium">{row.customerName}</span>
      <span className="min-w-0 flex-1 text-muted-foreground">
        {row.components.join(", ")}
        {row.issuedInvoiceNumber && <span className="block text-xs">{t("invoiceCenter.monthly.unbilled.alreadySent", { number: row.issuedInvoiceNumber })}</span>}
      </span>
      <span className="tabular-nums">{formatCents(row.amountCents, lang)}</span>
    </li>
  );
  return (
    <section className="mb-4 rounded-md border border-[hsl(var(--est-warn)/0.35)] bg-[hsl(var(--est-warn-bg)/0.4)]" data-testid="panel-unbilled">
      <div className="border-b border-[hsl(var(--est-warn)/0.25)] px-4 py-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><AlertTriangle aria-hidden className="h-4 w-4 text-[hsl(var(--est-warn))]" />{t("invoiceCenter.monthly.unbilled.title")}</h2>
      </div>
      <div className="divide-y divide-[hsl(var(--est-warn)/0.25)]">
        {data.months.map((entry) => {
          const label = monthLabel(entry.month, lang);
          return (
            <div key={entry.month} data-testid={`unbilled-month-${entry.month}`}>
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-2">
                <h3 className="text-sm font-semibold">{label}</h3>
                <Button size="sm" variant="outline" disabled={disabled} onClick={() => onOpenMonth(entry.month)} data-testid={`button-open-month-${entry.month}`}>
                  {t("invoiceCenter.monthly.unbilled.openMonth", { month: label })}
                </Button>
              </div>
              <ul className="divide-y divide-[hsl(var(--est-warn)/0.15)]">
                {entry.notRun
                  ? <li className="px-4 py-2 text-sm" data-testid={`unbilled-not-run-${entry.month}`}>{t("invoiceCenter.monthly.unbilled.notRun", { month: label, count: entry.ready.length })}</li>
                  : entry.ready.map(readyRow)}
                {entry.blocked.map((e) => (
                  <li key={e.paymentId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm" data-testid={`unbilled-blocked-${e.paymentId}`}>
                    <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--est-warn))]" />
                    <span className="font-medium">{e.customerName}</span>
                    <span className="min-w-0 flex-1 text-muted-foreground">{e.component} · {e.seasonLabel} — {reasonText(e, t)}</span>
                    <span className="tabular-nums">{formatCents(e.amountCents, lang)}</span>
                    {(e.reasons.includes("renewal_draft") || e.reasons.includes("unsigned")) && owner && (
                      <Button asChild size="sm" variant="ghost"><Link href={contractPath(e)} data-testid={`link-unbilled-contract-${e.paymentId}`}>{t("invoiceCenter.monthly.openContract")}</Link></Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ExceptionsPanel({ exceptions, unsorted, snowTm, owner, companyId, lang, onChanged, same }: {
  exceptions: MonthlyException[]; unsorted: MonthlyException[]; snowTm: number; owner: boolean; companyId: string; lang: string;
  onChanged: () => Promise<void>; same: (c: string) => boolean;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [pending, setPending] = useState<string | null>(null);
  const unsortedNames = useMemo(() => [...new Set(unsorted.map((e) => e.component))], [unsorted]);

  async function setCategory(components: string[], category: Pickable, tag: string) {
    const captured = companyId;
    setPending(tag);
    try {
      await invoiceSend("PUT", `${MONTHLY_RUN_API}/categories`, captured, { components, category });
      if (!same(captured)) return;
      toast({ title: t("invoiceCenter.monthly.categorySaved"), description: t("invoiceCenter.monthly.categorySavedBody", { names: components.join(", "), category: t(`invoiceCenter.category.${category}`) }) });
      await onChanged();
    } catch (e) {
      if (same(captured)) toast({ title: t("invoiceCenter.monthly.actionFailed"), description: invoiceErrorMessage(e, t), variant: "destructive" });
    } finally { if (same(captured)) setPending(null); }
  }
  async function reviewed(e: MonthlyException) {
    const captured = companyId;
    setPending(`review-${e.paymentId}`);
    try {
      await invoiceSend("PATCH", `/api/contract-center/terms/${encodeURIComponent(e.termId)}`, captured, { needsReview: false });
      if (!same(captured)) return;
      toast({ title: t("invoiceCenter.monthly.reviewedToast"), description: e.customerName });
      await onChanged();
    } catch (err) {
      if (same(captured)) toast({ title: t("invoiceCenter.monthly.actionFailed"), description: invoiceErrorMessage(err, t), variant: "destructive" });
    } finally { if (same(captured)) setPending(null); }
  }

  return (
    <section className="mt-4 rounded-md border border-[hsl(var(--est-warn)/0.35)] bg-[hsl(var(--est-warn-bg)/0.4)]" data-testid="panel-run-exceptions">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[hsl(var(--est-warn)/0.25)] px-4 py-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><AlertTriangle aria-hidden className="h-4 w-4 text-[hsl(var(--est-warn))]" />{t("invoiceCenter.monthly.notInRun")}</h2>
        {unsortedNames.length > 1 && (
          <Button size="sm" variant="outline" disabled={!!pending} onClick={() => void setCategory(unsortedNames, "grounds_contract", "bulk")} data-testid="button-bulk-grounds">
            {t("invoiceCenter.monthly.useGroundsAll", { count: unsorted.length })}
          </Button>
        )}
      </div>
      <ul className="divide-y divide-[hsl(var(--est-warn)/0.15)]">
        {exceptions.map((e) => {
          const actionable = e.reasons.some((r) => r === "customer_unlinked" || r === "needs_review" || r === "category_missing");
          return (
            <li key={`${e.paymentId}`} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 text-sm" data-testid={`exception-${e.paymentId}`}>
              {actionable ? <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--est-warn))]" /> : <Info aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
              <span className="font-medium">{e.customerName}</span>
              <span className="min-w-0 flex-1 text-muted-foreground">
                {e.component} · {e.seasonLabel} — {reasonText(e, t)}
              </span>
              <span className="tabular-nums">{formatCents(e.amountCents, lang)}</span>
              {e.reasons.includes("customer_unlinked") && owner && (
                <Button asChild size="sm" variant="outline"><Link href={QBO_CUSTOMERS_PATH} data-testid={`link-customer-${e.paymentId}`}>{t("invoiceCenter.monthly.linkCustomer")}</Link></Button>
              )}
              {(e.reasons.includes("needs_review") || e.reasons.includes("unsigned") || e.reasons.includes("renewal_draft")) && owner && (
                <Button asChild size="sm" variant="ghost"><Link href={contractPath(e)} data-testid={`link-contract-${e.paymentId}`}>{t("invoiceCenter.monthly.openContract")}</Link></Button>
              )}
              {e.reasons.includes("needs_review") && (
                <Button size="sm" variant="outline" disabled={!!pending} onClick={() => void reviewed(e)} data-testid={`button-reviewed-${e.paymentId}`}>
                  {pending === `review-${e.paymentId}` ? t("invoiceCenter.saving") : t("invoiceCenter.monthly.reviewedBill")}
                </Button>
              )}
              {e.reasons.includes("category_missing") && (
                <Select disabled={!!pending} onValueChange={(v) => void setCategory([e.component], v as Pickable, `cat-${e.paymentId}`)}>
                  <SelectTrigger className="h-8 w-52 text-xs" aria-label={t("invoiceCenter.monthly.chooseCategoryFor", { name: e.component })} data-testid={`select-category-${e.paymentId}`}>
                    <SelectValue placeholder={t("invoiceCenter.monthly.chooseCategory")} />
                  </SelectTrigger>
                  <SelectContent>{PICKABLE.map((c) => <SelectItem key={c} value={c}>{t(`invoiceCenter.category.${c}`)}</SelectItem>)}</SelectContent>
                </Select>
              )}
            </li>
          );
        })}
      </ul>
      {snowTm > 0 && <p className="border-t border-[hsl(var(--est-warn)/0.15)] px-4 py-2 text-xs text-muted-foreground" data-testid="text-snow-tm">{t("invoiceCenter.monthly.snowTm", { count: snowTm })}</p>}
    </section>
  );
}

/** To invoice banners: missed contract bills, then the next-month reminder. One per month at most. */
export function MonthlyRunReminder({ companyId, userId }: { companyId: string; userId: string }) {
  const { t, i18n } = useTranslation();
  const q = useQuery<{ month: string; show: boolean }>({
    queryKey: monthlyRunKeys.reminder(companyId, userId),
    queryFn: ({ signal }) => invoiceGet(`${MONTHLY_RUN_API}/reminder`, companyId, signal),
    enabled: !!companyId,
    staleTime: 30_000,
    refetchOnMount: "always",
  });
  const unbilled = useUnbilledContracts(companyId, userId).data;
  const oldest = unbilled?.count ? unbilled.months[0] : undefined;
  const onlyNotRun = oldest?.notRun && unbilled!.months.length === 1;
  const reminder = q.data?.show && !(onlyNotRun && oldest.month === q.data.month) ? q.data : undefined;
  if (!oldest && !reminder) return null;
  return (
    <>
    {oldest && (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[hsl(var(--est-warn)/0.35)] bg-[hsl(var(--est-warn-bg)/0.4)] px-4 py-2.5 text-sm" data-testid="banner-unbilled">
        <span>{onlyNotRun ? t("invoiceCenter.monthly.reminder", { month: monthLabel(oldest.month, i18n.language) })
          : t("invoiceCenter.monthly.unbilled.banner", { count: unbilled!.count })}</span>
        <Link href={`${INVOICING_MONTHLY_RUN_PATH}?month=${oldest.month}`} className="font-semibold text-primary hover:underline" data-testid="link-unbilled">{t("invoiceCenter.monthly.openRun")}</Link>
      </div>
    )}
    {reminder && (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[hsl(var(--rail-active-icon))]/40 bg-[hsl(var(--rail-active-icon))]/5 px-4 py-2.5 text-sm" data-testid="banner-monthly-reminder">
      <span>{t("invoiceCenter.monthly.reminder", { month: monthLabel(reminder.month, i18n.language) })}</span>
      <Link href={INVOICING_MONTHLY_RUN_PATH} className="font-semibold text-primary hover:underline" data-testid="link-monthly-run">{t("invoiceCenter.monthly.openRun")}</Link>
    </div>
    )}
    </>
  );
}
