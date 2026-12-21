import type { CSSProperties } from "react";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowRight, Briefcase, FileText, Loader2, Map as MapIcon, Plus } from "lucide-react";
import type { CrewWorksheetWithDetails, ProjectListItemDto, ProposalWithDetails, VisualScopeSheet } from "@shared/schema";
import { formatCalendarDate } from "@/lib/estimateBuilder";
import { formatCents } from "@/lib/hardscapeCatalog";
import { parseInvoiceError } from "@/lib/invoices";
import { projectBillingPanelHref } from "@/lib/projectBilling";
import {
  FLOW_STEP, PROJECTS_PATH, flowStepOf, formatCompactCents, percentOf, sortProjects, tileSums, useCustomerProjects, type FlowStepKey,
} from "@/lib/projectCenter";
import { projectCenterNewRequestHref } from "@/lib/ticketListReturn";
import { cn } from "@/lib/utils";
import "@/pages/ProjectCenterPage.css";
import "./ProjectsPage.css";
import { queryClient } from "@/lib/queryClient";
import { useCustomerScope } from "@/lib/customerScope";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { Badge } from "@/components/ui/badge";
import { DisplayStatusBadge, PageEmptyState, TableSkeleton, displayStatus, useCustomerDates } from "@/components/customer/page";
import { LegacyProposalModal } from "@/components/proposals/LegacyProposalModal";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export type ProjectsView = "projects" | "worksheets" | "scopes" | "past-proposals";

/** The old proposals stay readable; the endpoint and query key keep their names. */
function useCustomerProposals(customerId: string) {
  const scope = useCustomerScope();
  return useQuery<ProposalWithDetails[]>({
    queryKey: ["/api/customers", customerId, "proposals", ...scope.scope], enabled: scope.enabled,
    queryFn: ({ signal }) => scope.getJson<ProposalWithDetails[]>(`/api/customers/${customerId}/proposals`, signal),
  });
}

function useCreate(fn: () => Promise<string>) {
  const [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); try { await fn(); } finally { setBusy(false); } };
  return { busy, run };
}

function Rows({ loading, empty, emptyIcon, children }: { loading: boolean; empty: string | null; emptyIcon: LucideIcon; children: React.ReactNode }) {
  if (loading) return <TableSkeleton rows={3} cols={3} testId="proposals-skeleton" />;
  if (empty) return <PageEmptyState icon={emptyIcon} message={empty} />;
  return <div className="rounded-[10px] border bg-card divide-y">{children}</div>;
}

function PastProposalsList({ customerId }: { customerId: string }) {
  const { t, i18n } = useTranslation();
  const dates = useCustomerDates();
  const scope = useCustomerScope();
  const [location, navigate] = useLocation();
  const search = useSearch();
  const { data: proposals = [], isLoading } = useCustomerProposals(customerId);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    return params.get("proposal");
  });

  useEffect(() => {
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    const paramId = params.get("proposal");
    if (paramId) setSelectedId(paramId);
  }, [search]);

  const selectedProposal = selectedId ? (proposals.find(p => p.id === selectedId) ?? null) : null;

  const openModal = (proposalId: string) => {
    setSelectedId(proposalId);
  };

  const closeModal = () => {
    setSelectedId(null);
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    if (params.has("proposal")) {
      params.delete("proposal");
      const qs = params.toString();
      navigate(qs ? `${location}?${qs}` : location, { replace: true });
    }
  };

  return (
    <div className="space-y-3" data-testid="past-proposals">
      <p className="text-sm text-muted-foreground" data-testid="text-proposals-retired">
        {t("customerPages.projects.retiredNote")}
      </p>
      {isLoading ? (
        <TableSkeleton rows={3} cols={5} testId="proposals-skeleton" />
      ) : proposals.length === 0 ? (
        <PageEmptyState icon={FileText} message={t("customerDetail.noProposals")} />
      ) : (
        <div className="rounded-[10px] border bg-card overflow-x-auto">
          <table className="w-full text-sm" data-testid="table-legacy-proposals">
            <thead>
              <tr className="border-b bg-muted/40 text-left text-xs font-medium text-muted-foreground">
                <th scope="col" className="px-3 py-2.5">{t("common.title")}</th>
                <th scope="col" className="px-3 py-2.5 whitespace-nowrap">{t("common.date")}</th>
                <th scope="col" className="px-3 py-2.5 whitespace-nowrap">{t("proposals.proposalNum")}</th>
                <th scope="col" className="px-3 py-2.5 whitespace-nowrap">{t("common.status")}</th>
                <th scope="col" className="px-3 py-2.5">{t("proposals.legacyModal.linkedTicket")}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {proposals.map(p => {
                const dateLabel = p.proposalDate
                  ? formatCalendarDate(p.proposalDate, i18n.language)
                  : dates.day(p.createdAt);
                const linkedTicketLabel = p.ticketTitle
                  || (p.estimateNumber ? `#${p.estimateNumber}` : p.ticketId ? t("proposals.linkedToTicket") : "—");
                return (
                  <tr
                    key={p.id}
                    tabIndex={0}
                    onClick={() => openModal(p.id)}
                    onKeyDown={e => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openModal(p.id);
                      }
                    }}
                    className="hover-elevate cursor-pointer transition-colors"
                    data-testid={`row-proposal-${p.id}`}
                  >
                    <td className="px-3 py-2.5 font-medium" data-testid={`text-proposal-title-${p.id}`}>
                      {p.title}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap" data-testid={`text-proposal-date-${p.id}`}>
                      {dateLabel}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-muted-foreground whitespace-nowrap" data-testid={`text-proposal-number-${p.id}`}>
                      {p.proposalNumber || "—"}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <DisplayStatusBadge status={displayStatus("proposal", p.status)} testId={`badge-proposal-status-${p.id}`} />
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground" data-testid={`text-proposal-ticket-${p.id}`}>
                      {linkedTicketLabel}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <LegacyProposalModal
        proposal={selectedProposal}
        companyId={scope.companyId ?? ""}
        onClose={closeModal}
      />
    </div>
  );
}

function WorksheetsList({ customerId }: { customerId: string }) {
  const { t } = useTranslation();
  const dates = useCustomerDates();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const scope = useCustomerScope();
  const { user } = useAuth();
  const canWrite = ["admin", "office", "field_manager", "crew_supervisor", "landscape_supervisor"].includes(user?.accessRole ?? "");
  const { data: worksheets = [], isLoading } = useQuery<CrewWorksheetWithDetails[]>({
    queryKey: ["/api/customers", customerId, "crew-worksheets", ...scope.scope], enabled: scope.enabled,
    queryFn: ({ signal }) => scope.getJson<CrewWorksheetWithDetails[]>(`/api/customers/${customerId}/crew-worksheets`, signal),
  });
  const create = useCreate(async () => {
    try {
      const started = scope.companyId;
      const res = await scope.request("POST", "/api/crew-worksheets", { customerId, title: t("crewWorksheets.title"), worksheetDate: new Date().toISOString().split("T")[0] });
      const w = await res.json();
      scope.assertSameCompany(started);
      queryClient.invalidateQueries({ queryKey: ["/api/customers", customerId, "crew-worksheets"] });
      navigate(`/dashboard/tools/crew-worksheets/${w.id}`);
      return w.id;
    } catch { toast({ title: t("common.error"), description: t("crewWorksheets.createFailed"), variant: "destructive" }); return ""; }
  });
  return (
    <div className="space-y-3">
      {canWrite && (
        <div className="flex justify-end">
          <Button size="sm" onClick={create.run} disabled={create.busy} data-testid="button-new-crew-worksheet-customer">
            {create.busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Plus className="w-4 h-4 mr-2" />}{t("customerPages.projects.newWorksheet")}
          </Button>
        </div>
      )}
      <Rows loading={isLoading} empty={worksheets.length ? null : t("crewWorksheets.noWorksheetsForCustomer")} emptyIcon={FileText}>
        {worksheets.map(w => (
          <div key={w.id} role="link" tabIndex={0} onClick={() => navigate(`/dashboard/tools/crew-worksheets/${w.id}`)}
            onKeyDown={e => { if (e.key === "Enter") navigate(`/dashboard/tools/crew-worksheets/${w.id}`); }}
            className="flex items-center gap-2 px-3 py-2.5 hover-elevate cursor-pointer" data-testid={`row-crew-worksheet-${w.id}`}>
            <span className="text-xs font-mono text-muted-foreground">{w.worksheetNumber}</span>
            <span className="font-medium text-sm flex-1 min-w-0 truncate">{w.title}</span>
            <DisplayStatusBadge status={displayStatus("proposal", w.status === "finalized" ? "finalized" : "draft")} />
            <span className="text-xs text-muted-foreground">{dates.day(w.worksheetDate)}</span>
          </div>
        ))}
      </Rows>
    </div>
  );
}

function ScopesList({ customerId }: { customerId: string }) {
  const { t } = useTranslation();
  const dates = useCustomerDates();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const scope = useCustomerScope();
  const { data: sheets = [], isLoading } = useQuery<VisualScopeSheet[]>({
    queryKey: ["/api/customers", customerId, "visual-scope-sheets", ...scope.scope], enabled: scope.enabled,
    queryFn: ({ signal }) => scope.getJson<VisualScopeSheet[]>(`/api/customers/${customerId}/visual-scope-sheets`, signal),
  });
  const create = useCreate(async () => {
    try {
      const started = scope.companyId;
      const res = await scope.request("POST", "/api/visual-scope-sheets", { customerId, title: t("customerPages.projects.scopeTitle"), scopeDate: new Date().toISOString().split("T")[0] });
      const s = await res.json();
      scope.assertSameCompany(started);
      queryClient.invalidateQueries({ queryKey: ["/api/customers", customerId, "visual-scope-sheets"] });
      navigate(`/dashboard/tools/visual-scope/${s.id}`);
      return s.id;
    } catch { toast({ title: t("common.error"), description: t("customerPages.projects.createFailed"), variant: "destructive" }); return ""; }
  });
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button size="sm" onClick={create.run} disabled={create.busy} data-testid="button-new-visual-scope-customer">
          {create.busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Plus className="w-4 h-4 mr-2" />}{t("customerPages.projects.newScope")}
        </Button>
      </div>
      <Rows loading={isLoading} empty={sheets.length ? null : t("customerDetail.noVisualScopes")} emptyIcon={MapIcon}>
        {sheets.map(s => (
          <div key={s.id} role="link" tabIndex={0} onClick={() => navigate(`/dashboard/tools/visual-scope/${s.id}`)}
            onKeyDown={e => { if (e.key === "Enter") navigate(`/dashboard/tools/visual-scope/${s.id}`); }}
            className="flex items-center gap-2 px-3 py-2.5 hover-elevate cursor-pointer" data-testid={`row-visual-scope-${s.id}`}>
            <span className="font-medium text-sm flex-1 min-w-0 truncate">{s.title}</span>
            <Badge variant="secondary" className="text-xs">{t(`statuses.${s.status}`, { defaultValue: t("cp4.status.pending") })}</Badge>
            {s.baseImagePath && <Badge variant="outline" className="text-xs">{t("customerDetail.baseImageCaptured")}</Badge>}
            <span className="text-xs text-muted-foreground">{dates.day(s.scopeDate)}</span>
          </div>
        ))}
      </Rows>
    </div>
  );
}

const scStyle = (step: FlowStepKey) => ({ "--sc": FLOW_STEP[step].color }) as CSSProperties;
const STEP_SUB_LABEL: Record<string, string> = {
  ready_to_schedule: "projectCenter.subs.readyToSchedule",
  scheduled: "projectCenter.subs.scheduled",
  in_progress: "projectCenter.subs.inProgress",
};

function ProjectsList({ customerId }: { customerId: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { user } = useAuth();
  const list = useCustomerProjects(user?.activeCompanyId ?? "", user?.id ?? "", customerId);
  const items = list.data?.items ?? [];
  const rows = sortProjects(items);
  const sums = tileSums(items.filter(p => p.step !== "closed"));
  const money = (c: number) => formatCompactCents(c, lang);

  const link = (
    <div className="flex flex-wrap items-center justify-end gap-3">
      <Button size="sm" variant="outline" asChild data-testid="button-customer-new-request">
        <Link href={projectCenterNewRequestHref({ customerId })}>
          <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {t("cp3.add.estimateRequest")}
        </Link>
      </Button>
      <Link href={PROJECTS_PATH} className="inline-flex items-center gap-1 text-sm text-primary underline underline-offset-2" data-testid="link-open-project-center">
        {t("customerPages.projects.openInProjectCenter")}<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
      </Link>
    </div>
  );

  if (parseInvoiceError(list.error).code === "INVOICE_CENTER_DISABLED") {
    return <p className="pc-notice" data-testid="text-customer-projects-disabled">{t("projectCenter.states.disabled")}</p>;
  }
  if (list.isError) {
    return (
      <div className="pc-notice" role="alert" data-testid="text-customer-projects-error">
        {t("projectCenter.states.error")}{" "}
        <button type="button" className="underline" onClick={() => void list.refetch()} data-testid="button-customer-projects-retry">
          {t("projectCenter.states.retry")}
        </button>
      </div>
    );
  }
  if (list.isLoading) return <TableSkeleton rows={3} cols={6} testId="customer-projects-skeleton" />;
  if (!items.length) {
    return <div className="space-y-3">{link}<PageEmptyState icon={Briefcase} message={t("customerPages.projects.empty")} /></div>;
  }

  const tiles: { key: string; label: string; value: string; hot?: boolean }[] = [
    { key: "active", label: t("customerPages.projects.tiles.active"), value: String(sums.count) },
    { key: "needs_billing", label: t("projectCenter.tiles.needsBilling"), value: money(sums.needsBillingCents), hot: sums.needsBillingCents > 0 },
    { key: "left", label: t("projectCenter.tiles.left"), value: money(sums.leftToBillCents) },
  ];
  return (
    <div className="space-y-3">
      <div className="pc-tiles customer-projects__tiles" data-testid="customer-projects-tiles">
        {tiles.map(tile => (
          <div key={tile.key} className="pc-tile" data-hot={tile.hot || undefined} data-testid={`tile-${tile.key}`} style={tile.hot ? scStyle("billing") : undefined}>
            <small>{tile.label}</small>
            <b data-testid={`tile-value-${tile.key}`}>{tile.value}</b>
          </div>
        ))}
      </div>
      <section className="pc-card">
        <table className="pc-table customer-projects__table" data-testid="table-customer-projects">
          <colgroup>
            <col style={{ width: "34%" }} /><col style={{ width: "10%" }} /><col style={{ width: "14%" }} />
            <col style={{ width: "14%" }} /><col style={{ width: "13%" }} /><col style={{ width: "15%" }} />
          </colgroup>
          <thead>
            <tr className="pc-col-row">
              <th scope="col">{t("projectCenter.table.project")}</th>
              <th scope="col">{t("projectCenter.table.value")}</th>
              <th scope="col" className="pc-gw">{t("projectCenter.table.work")}</th>
              <th scope="col" className="pc-gm pc-gm1">{t("projectCenter.table.billed")}</th>
              <th scope="col" className="pc-gm pc-gm3">{t("projectCenter.table.needsBilling")}</th>
              <th scope="col">{t("customerPages.projects.step")}</th>
            </tr>
          </thead>
          <tbody>{rows.map(p => <ProjectRow key={p.estimateId} p={p} lang={lang} />)}</tbody>
        </table>
      </section>
      {link}
    </div>
  );
}

function ProjectRow({ p, lang }: { p: ProjectListItemDto; lang: string }) {
  const { t } = useTranslation();
  const [, navigate] = useLocation();
  const step = flowStepOf(p.step);
  const href = projectBillingPanelHref(p.ticketId, p.estimateId);
  const workPct = percentOf(p.workCompleteCents, p.valueCents);
  const billedPct = percentOf(p.billedCents, p.valueCents);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <tr className={cn("pc-row", p.step === "closed" && "customer-projects__closed")} style={scStyle(step)} onClick={() => navigate(href)}
      data-testid={`row-customer-project-${p.estimateId}`} data-step={p.step}>
      <td className="pc-row__project">
        <Link href={href} onClick={stop} className="pc-row__title" data-testid={`link-customer-project-${p.estimateId}`}>{p.ticketTitle ?? p.estimateTitle}</Link>
        <small>{`${p.estimateNumber} v${p.versionNumber}`}</small>
      </td>
      <td className="pc-num" data-testid={`text-value-${p.estimateId}`}>{formatCompactCents(p.valueCents, lang)}</td>
      <td className="pc-gw">
        <span className="pc-meter">
          <span data-testid={`text-work-pct-${p.estimateId}`}>{workPct}%</span>
          <span className="pc-meter__track"><i className="pc-meter__work" style={{ width: `${Math.min(100, workPct)}%` }} /></span>
        </span>
      </td>
      <td className="pc-gm pc-gm1">
        <span className="pc-meter">
          <span data-testid={`text-billed-pct-${p.estimateId}`}>{billedPct}%</span>
          <span className="pc-meter__track"><i className="pc-meter__billed" style={{ width: `${Math.min(100, billedPct)}%` }} /></span>
        </span>
      </td>
      <td className="pc-gm pc-gm3">
        {p.needsBillingCents > 0 ? (
          <>
            <span className="pc-needs" data-testid={`text-needs-${p.estimateId}`}>{formatCents(p.needsBillingCents, lang)}</span>
            <Link href={projectBillingPanelHref(p.ticketId, p.estimateId, true)} onClick={stop} className="pc-bill-btn"
              data-testid={`button-create-invoice-${p.estimateId}`}>
              {t("projectCenter.row.createInvoice")}
            </Link>
          </>
        ) : <span className="pc-muted" data-testid={`text-needs-${p.estimateId}`}>—</span>}
      </td>
      <td>
        <span className="pc-stepchip" data-testid={`chip-step-${p.estimateId}`}>
          <b>{FLOW_STEP[step].number}</b>
          {STEP_SUB_LABEL[p.step] ? t(STEP_SUB_LABEL[p.step]) : t(`projectCenter.steps.${step}`)}
        </span>
      </td>
    </tr>
  );
}

export default function ProjectsPage({ customerId, view, onViewChange }: { customerId: string; view: ProjectsView; onViewChange: (v: ProjectsView) => void }) {
  const { t } = useTranslation();
  const proposals = useCustomerProposals(customerId);
  const hasProposals = (proposals.data?.length ?? 0) > 0;
  // Past proposals exists only for customers that have at least one; an old link falls back to Projects.
  const active: ProjectsView = view === "past-proposals" && !proposals.isLoading && !hasProposals ? "projects" : view;
  const views: ProjectsView[] = ["projects", "worksheets", "scopes", ...(hasProposals ? ["past-proposals" as const] : [])];
  return (
    <div className="project-center customer-projects space-y-4" data-testid="projects-page">
      <div role="tablist" aria-label={t("customerPages.pages.projects")} className="inline-flex rounded-md border bg-muted/40 p-0.5">
        {views.map(v => (
          <button key={v} type="button" role="tab" aria-selected={active === v} onClick={() => onViewChange(v)}
            className={`px-3 h-8 text-sm rounded ${active === v ? "bg-background shadow-sm font-medium" : "text-muted-foreground hover:text-foreground"}`}
            data-testid={`view-projects-${v}`}>
            {t(`customerPages.projects.views.${v}`)}
          </button>
        ))}
      </div>
      {active === "projects" && <ProjectsList customerId={customerId} />}
      {active === "worksheets" && <WorksheetsList customerId={customerId} />}
      {active === "scopes" && <ScopesList customerId={customerId} />}
      {active === "past-proposals" && <PastProposalsList customerId={customerId} />}
    </div>
  );
}
