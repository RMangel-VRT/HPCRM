import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, Redirect, useLocation } from "wouter";
import { FilePlus2, Plus, Search } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import BillingPage from "@/pages/BillingPage";
import QboCustomerReview from "@/pages/QboCustomerReview";
import BillingView from "@/components/BillingView";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InvoicingLayout, type InvoicingRailKey } from "@/components/invoices/InvoicingRail";
import { RebuildIssuedPdfsCard } from "@/components/invoices/RebuildIssuedPdfsCard";
import { InvoiceEmpty, InvoiceTable, InvoiceTableSkeleton } from "@/components/invoices/InvoiceTable";
import { NewInvoiceDialog } from "@/components/invoices/NewInvoiceDialog";
import { MonthlyRunReminder } from "@/pages/MonthlyContractBilling";
import { PaymentCheck } from "@/components/invoices/InvoicePayments";
import { cn } from "@/lib/utils";
import {
  INVOICES_API, INVOICING_BASE, invoiceEditorPath, invoiceErrorMessage, invoiceSend, isFeatureDisabledError, storeInvoiceDetail, useCompanyGuard,
  useInvoiceCenterFeature, useInvoiceList, type InvoiceDetailDto, type InvoiceListItemDto,
} from "@/lib/invoices";
import { invalidateInvoiceSources, useWaitingInvoiceJobs } from "@/lib/invoiceSources";
import type { InvoicePrefix } from "@shared/schema";
import { ChangeOrdersSection } from "@/components/invoices/InvoiceChangeOrders";

type HubView = "to_invoice" | "drafts" | "in_quickbooks" | "paid" | "quickbooks_review";

/** Flag-off (or flag unknown) renders today's pages exactly; App keeps the usual main padding. */
function Legacy({ view }: { view: HubView }) {
  if (view === "to_invoice") return <BillingPage />;
  if (view === "quickbooks_review") return <QboCustomerReview />;
  return <Redirect to={INVOICING_BASE} replace />;
}

function Section({ title, action, children, testId }: { title: ReactNode; action?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="rounded-md border bg-card" data-testid={testId}>
      <div className="flex min-h-[46px] flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function PageHead({ title, sub, onNew }: { title: string; sub?: string; onNew?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight" data-testid="text-invoicing-title">{title}</h1>
        {sub && <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p>}
      </div>
      {onNew && <Button size="sm" onClick={onNew} data-testid="button-new-invoice"><Plus className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.newInvoice")}</Button>}
    </div>
  );
}

function ListBody({ query, rows, empty, emptyTestId, compact, qbo, send }: {
  query: ReturnType<typeof useInvoiceList>; rows: InvoiceListItemDto[]; empty: string; emptyTestId: string; compact?: boolean; qbo?: boolean;
  send?: { companyId: string; userId: string };
}) {
  const { t } = useTranslation();
  if (query.isLoading) return <InvoiceTableSkeleton />;
  if (query.isError) return (
    <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-6 text-sm" data-testid="invoices-error">
      <span className="text-destructive">{invoiceErrorMessage(query.error, t)}</span>
      <Button size="sm" variant="outline" onClick={() => void query.refetch()} data-testid="button-invoices-retry">{t("invoiceCenter.retry")}</Button>
    </div>
  );
  if (!rows.length) return <InvoiceEmpty text={empty} testId={emptyTestId} />;
  return <InvoiceTable rows={rows} compact={compact} qbo={qbo} send={send} />;
}

/** Jobs at Ready to invoice with no draft and no Invoice ticket: an automatic draft failed or predates the switch. */
function WaitingJobsSection({ companyId, userId }: { companyId: string; userId: string }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const sameCompany = useCompanyGuard(companyId);
  const q = useWaitingInvoiceJobs(companyId, userId);
  const [creating, setCreating] = useState<string | null>(null);
  const rows = q.data ?? [];
  async function create(ticketId: string) {
    const captured = companyId;
    setCreating(ticketId);
    try {
      const detail = await invoiceSend<InvoiceDetailDto>("POST", `${INVOICES_API}/jobs/${encodeURIComponent(ticketId)}/draft`, captured, {});
      if (!sameCompany(captured)) return;
      storeInvoiceDetail(captured, userId, detail);
      invalidateInvoiceSources(captured, userId);
      navigate(invoiceEditorPath(detail.id));
    } catch (err) {
      if (!sameCompany(captured)) return;
      if (!isFeatureDisabledError(err)) toast({ title: invoiceErrorMessage(err, t), variant: "destructive" });
      invalidateInvoiceSources(captured, userId);
    } finally { if (sameCompany(captured)) setCreating(null); }
  }
  if (q.isSuccess && rows.length === 0) return null;
  return (
    <Section title={<>{t("invoiceCenter.ic8.waitingTitle")} <span className="font-normal text-muted-foreground">· {rows.length}</span></>} testId="section-waiting-for-draft">
      {q.isLoading ? <InvoiceTableSkeleton /> : q.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-6 text-sm" data-testid="waiting-jobs-error">
          <span className="text-destructive">{invoiceErrorMessage(q.error, t)}</span>
          <Button size="sm" variant="outline" onClick={() => void q.refetch()} data-testid="button-waiting-jobs-retry">{t("invoiceCenter.retry")}</Button>
        </div>
      ) : (
        <ul className="divide-y text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2" data-testid={`row-waiting-job-${r.id}`}>
              <div className="min-w-0 flex-1">
                <Link href={`/dashboard/tickets/${encodeURIComponent(r.id)}`} className="font-medium hover:underline" data-testid={`link-waiting-job-${r.id}`}>{r.title}</Link>
                <div className="text-xs text-muted-foreground">{r.customerName} · {r.typeName}</div>
              </div>
              <span className="rounded-sm bg-[hsl(var(--est-warn-bg))] px-1.5 py-px text-[11px] font-medium text-[hsl(var(--est-warn))]" data-testid={`status-waiting-job-${r.id}`}>{t("invoiceCenter.ic8.waitingForDraft")}</span>
              <Button size="sm" variant="outline" disabled={creating !== null} onClick={() => void create(r.id)} data-testid={`button-create-draft-${r.id}`}>
                <FilePlus2 className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.ic8.createDraft")}</Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const newestFirst = (a: InvoiceListItemDto, b: InvoiceListItemDto) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);

function HubContent({ view, companyId, userId }: { view: Exclude<HubView, "quickbooks_review">; companyId: string; userId: string }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const list = useInvoiceList(companyId, userId);
  const [newOpen, setNewOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [prefix, setPrefix] = useState<InvoicePrefix | "all">("all");
  const all = useMemo(() => [...(list.data ?? [])].sort(newestFirst), [list.data]);
  const drafts = useMemo(() => all.filter((i) => i.status === "draft"), [all]);
  const filteredDrafts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return drafts.filter((i) => (prefix === "all" || i.invoicePrefix === prefix)
      && (!q || `${i.number} ${i.customerName} ${i.title} ${i.sourceSummary}`.toLowerCase().includes(q)));
  }, [drafts, search, prefix]);

  if (!user) return null;
  const dialog = <NewInvoiceDialog open={newOpen} onOpenChange={setNewOpen} companyId={companyId} userId={userId} />;

  if (view === "to_invoice") return (
    <div className="space-y-5" data-testid="page-invoicing-to-invoice">
      <PageHead title={t("invoiceCenter.rail.toInvoice")} sub={t("invoiceCenter.toInvoiceSub")} onNew={() => setNewOpen(true)} />
      <MonthlyRunReminder companyId={companyId} userId={userId} />
      <Section title={<>{t("invoiceCenter.draftsToFinish")} <span className="font-normal text-muted-foreground">· {drafts.length}</span></>} testId="section-drafts-to-finish">
        <ListBody query={list} rows={drafts} empty={t("invoiceCenter.empty.draftsToFinish")} emptyTestId="empty-drafts-to-finish" compact />
      </Section>
      <WaitingJobsSection companyId={companyId} userId={userId} />
      <ChangeOrdersSection companyId={companyId} userId={userId} />
      <BillingView key={`${companyId}:${userId}`} scope="all" showAssignee legacyInvoicesOnly role={user.activeRole} activeTags={user.activeTags}
        userId={user.id} companyId={user.activeCompanyId} users={new Map()} />
      {dialog}
    </div>
  );

  if (view === "drafts") return (
    <div data-testid="page-invoicing-drafts">
      <PageHead title={t("invoiceCenter.rail.drafts")} sub={t("invoiceCenter.draftsSub")} onNew={() => setNewOpen(true)} />
      <Section title={<>{t("invoiceCenter.rail.drafts")} <span className="font-normal text-muted-foreground">· {filteredDrafts.length}</span></>}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search aria-hidden className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label={t("invoiceCenter.search")}
                placeholder={t("invoiceCenter.search")} className="h-8 w-56 pl-7 text-sm" data-testid="input-invoice-search" />
            </div>
            <div role="group" aria-label={t("invoiceCenter.prefixFilter")} className="inline-flex rounded-md border bg-muted/50 p-0.5">
              {(["all", "MA", "SN", "PR"] as const).map((p) => (
                <button key={p} type="button" aria-pressed={prefix === p} onClick={() => setPrefix(p)}
                  className={cn("rounded px-2 py-0.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    prefix === p ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
                  data-testid={`filter-prefix-${p}`}>{p === "all" ? t("invoiceCenter.all") : p}</button>
              ))}
            </div>
          </div>
        }>
        <ListBody query={list} rows={filteredDrafts}
          empty={drafts.length ? t("invoiceCenter.empty.noMatch") : t("invoiceCenter.empty.drafts")} emptyTestId="empty-drafts" />
      </Section>
      {dialog}
    </div>
  );

  const inQbo = view === "in_quickbooks";
  const rows = all.filter((i) => i.status === "issued" && (inQbo ? i.paymentState !== "paid" : i.paymentState === "paid"));
  if (!inQbo) rows.sort((a, b) => (b.paidAt ?? "").localeCompare(a.paidAt ?? "") || a.id.localeCompare(b.id));
  return (
    <div data-testid={inQbo ? "page-invoicing-in-quickbooks" : "page-invoicing-paid"}>
      <PageHead title={t(inQbo ? "invoiceCenter.rail.inQuickBooks" : "invoiceCenter.rail.paid")} />
      <PaymentCheck companyId={companyId} userId={userId} />
      <Section title={<>{t(inQbo ? "invoiceCenter.rail.inQuickBooks" : "invoiceCenter.rail.paid")} <span className="font-normal text-muted-foreground">· {rows.length}</span></>}>
        <ListBody query={list} rows={rows} empty={t(inQbo ? "invoiceCenter.empty.inQuickBooks" : "invoiceCenter.empty.paid")}
          emptyTestId={inQbo ? "empty-in-quickbooks" : "empty-paid"} qbo send={inQbo ? { companyId, userId } : undefined} />
      </Section>
    </div>
  );
}

export function InvoicingHub({ view }: { view: HubView }) {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const feature = useInvoiceCenterFeature(companyId, userId, !!user);
  if (!user) return null;
  if (!feature.enabled) {
    // New-only routes wait for the flag instead of bouncing a deep link during load.
    if (!feature.settled && view !== "to_invoice" && view !== "quickbooks_review") {
      return <div role="status" data-testid="invoicing-loading"><InvoiceTableSkeleton /></div>;
    }
    return <Legacy view={view} />;
  }
  const key: InvoicingRailKey = view;
  const isAdmin = (user.activeRole ?? user.role) === "admin";
  return (
    <InvoicingLayout key={`${companyId}:${userId}`} activeKey={key} companyId={companyId} userId={userId}>
      {view === "quickbooks_review" ? (
        <div className="space-y-6">
          {isAdmin && <RebuildIssuedPdfsCard companyId={companyId} userId={userId} />}
          <QboCustomerReview />
        </div>
      ) : (
        <HubContent view={view} companyId={companyId} userId={userId} />
      )}
    </InvoicingLayout>
  );
}

export default function InvoicingToInvoicePage() { return <InvoicingHub view="to_invoice" />; }
export function InvoicingDraftsPage() { return <InvoicingHub view="drafts" />; }
export function InvoicingInQuickBooksPage() { return <InvoicingHub view="in_quickbooks" />; }
export function InvoicingPaidPage() { return <InvoicingHub view="paid" />; }
export function InvoicingQboReviewPage() { return <InvoicingHub view="quickbooks_review" />; }
