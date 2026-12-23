import type { CSSProperties, JSX } from "react";
import { useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useTranslation } from "react-i18next";
import { CalendarDays, Check, Search } from "lucide-react";
import type { ProjectListItemDto } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { SectionRailLayout } from "@/components/nav/SectionRail";
import { ProjectCenterRail } from "@/components/nav/projectCenterRail";
import { StepBand, StepPipeline, StepTracker } from "@/components/nav/StepBand";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCents } from "@/lib/hardscapeCatalog";
import { parseInvoiceError } from "@/lib/invoices";
import { projectBillingPanelHref } from "@/lib/projectBilling";
import {
  FLOW_STEP, PROJECTS_PATH, SCHEDULING_PATH, WORK_STEPS, applyProjectFilters, flowStepOf, formatCompactCents, formatShortDate,
  inView, parseProjectView, percentOf, pipelineCounts, projectViewHref, sortProjects, tileSums, unrecordedProgressKey, useProjectList, useProjectRailCounts, viewFlowStep,
  type FlowStepKey, type ProjectFilters, type ProjectView, type SizeFilter,
} from "@/lib/projectCenter";
import { saveTicketOrigin } from "@/lib/ticketListReturn";
import { ProjectCenterNewButton } from "@/components/projectCenter/ProjectCenterNewButton";
import { cn } from "@/lib/utils";
import "./ProjectCenterPage.css";

const scStyle = (step: FlowStepKey) => ({ "--sc": FLOW_STEP[step].color }) as CSSProperties;
const SECTION_ORDER: FlowStepKey[] = ["billing", "work", "closed"];
const SUB_LABEL: Partial<Record<ProjectView, string>> = {
  ready_to_schedule: "projectCenter.subs.readyToSchedule",
  scheduled: "projectCenter.subs.scheduled",
  in_progress: "projectCenter.subs.inProgress",
};
const STEP_SUB_LABEL: Record<string, string> = {
  ready_to_schedule: "projectCenter.subs.readyToSchedule",
  scheduled: "projectCenter.subs.scheduled",
  in_progress: "projectCenter.subs.inProgress",
};

export default function ProjectCenterPage(): JSX.Element {
  const { user } = useAuth();
  const view = parseProjectView(useSearch());
  return (
    <SectionRailLayout rail={<ProjectCenterRail activeKey={view} />}>
      <ProjectCenterContent
        key={`${user?.activeCompanyId ?? ""}:${user?.id ?? ""}`}
        companyId={user?.activeCompanyId ?? ""}
        userId={user?.id ?? ""}
        view={view}
      />
    </SectionRailLayout>
  );
}

export function ProjectCenterContent({ companyId, userId, view }: { companyId: string; userId: string; view: ProjectView }): JSX.Element {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const list = useProjectList(companyId, userId);
  const counts = useProjectRailCounts(companyId, userId);
  const [filters, setFilters] = useState<ProjectFilters>({ search: "", size: "all", manager: "" });

  const items = list.data?.items ?? [];
  const managers = useMemo(
    () => [...new Set(items.map(p => p.managerName).filter((n): n is string => !!n))].sort((a, b) => a.localeCompare(b)),
    [items],
  );
  const rows = useMemo(
    () => sortProjects(applyProjectFilters(items.filter(p => inView(p, view)), filters)),
    [items, view, filters],
  );
  const sums = tileSums(view === "all" ? rows.filter(p => p.step !== "closed") : rows);

  const step = viewFlowStep(view);
  const subKey = SUB_LABEL[view];
  const title = view === "all" ? t("projectCenter.allProjects") : subKey ? t(subKey) : t(`projectCenter.steps.${step}`);
  const crumb = (
    <>
      <Link href={PROJECTS_PATH} data-testid="link-crumb-project-center">{t("projectCenter.title")}</Link>
      {step && subKey && <> › <Link href={FLOW_STEP.work.href}>{t("projectCenter.steps.work")}</Link></>}
      {" › "}{title}
    </>
  );

  const disabled = parseInvoiceError(list.error).code === "INVOICE_CENTER_DISABLED";
  const currentUrl = projectViewHref(view);

  return (
    <div className="project-center" data-testid="page-project-center" data-view={view}>
      <StepBand
        step={step}
        crumb={crumb}
        title={title}
        description={t(`projectCenter.desc.${step ?? "all"}`)}
        extraEyebrow={subKey ? t(subKey) : undefined}
        actions={<ProjectCenterNewButton returnUrl={currentUrl} assigneeName={filters.manager || null} />}
        trailing={step ? <StepTracker step={step} /> : counts.data ? <StepPipeline counts={pipelineCounts(counts.data)} /> : undefined}
      />

      {disabled ? (
        <p className="pc-notice" data-testid="text-project-center-disabled">{t("projectCenter.states.disabled")}</p>
      ) : list.isError ? (
        <div className="pc-notice" role="alert" data-testid="text-project-center-error">
          {t("projectCenter.states.error")}{" "}
          <button type="button" className="underline" onClick={() => void list.refetch()} data-testid="button-project-center-retry">
            {t("projectCenter.states.retry")}
          </button>
        </div>
      ) : (
        <>
          <Tiles view={view} sums={sums} lang={lang} loading={list.isLoading} />
          <Controls filters={filters} onChange={setFilters} managers={managers} view={view} />
          <ProjectTable view={view} rows={rows} loading={list.isLoading} lang={lang} returnUrl={currentUrl} />
        </>
      )}
    </div>
  );
}

function Tiles({ view, sums, lang, loading }: { view: ProjectView; sums: ReturnType<typeof tileSums>; lang: string; loading: boolean }) {
  const { t } = useTranslation();
  const money = (c: number) => formatCompactCents(c, lang);
  const tiles: { key: string; label: string; value: string; sub: string; hot?: boolean }[] = [
    { key: "projects", label: t("projectCenter.tiles.projects"), value: String(sums.count),
      sub: view === "all" ? t("projectCenter.tiles.notClosed") : t("projectCenter.tiles.inView") },
    { key: "value", label: t("projectCenter.tiles.value"), value: money(sums.valueCents), sub: t("projectCenter.tiles.valueSub") },
    { key: "work", label: t("projectCenter.tiles.work"), value: money(sums.workCompleteCents),
      sub: t("projectCenter.tiles.workSub", { pct: percentOf(sums.workCompleteCents, sums.valueCents) }) },
    { key: "billed", label: t("projectCenter.tiles.billed"), value: money(sums.billedCents),
      sub: t("projectCenter.tiles.billedSub", { pct: percentOf(sums.billedCents, sums.valueCents), paid: money(sums.paidCents) }) },
    { key: "needs_billing", label: t("projectCenter.tiles.needsBilling"), value: money(sums.needsBillingCents),
      sub: t("projectCenter.tiles.needsBillingSub", { count: sums.toBill }), hot: sums.needsBillingCents > 0 },
    { key: "left", label: t("projectCenter.tiles.left"), value: money(sums.leftToBillCents), sub: t("projectCenter.tiles.leftSub") },
  ];
  return (
    <div className="pc-tiles" data-testid="project-center-tiles">
      {tiles.map(tile => (
        <div key={tile.key} className="pc-tile" data-hot={tile.hot || undefined} data-testid={`tile-${tile.key}`} style={tile.hot ? scStyle("billing") : undefined}>
          <small>{tile.label}</small>
          {loading ? <Skeleton className="mt-1 h-6 w-16" /> : <b data-testid={`tile-value-${tile.key}`}>{tile.value}</b>}
          <span>{loading ? "" : tile.sub}</span>
        </div>
      ))}
    </div>
  );
}

function Controls({ filters, onChange, managers, view }: {
  filters: ProjectFilters; onChange: (f: ProjectFilters) => void; managers: string[]; view: ProjectView;
}) {
  const { t } = useTranslation();
  const sizes: { key: SizeFilter; label: string }[] = [
    { key: "all", label: t("projectCenter.controls.sizeAll") },
    { key: "10k", label: t("projectCenter.controls.size10k") },
    { key: "50k", label: t("projectCenter.controls.size50k") },
  ];
  return (
    <div className="pc-controls">
      <div className="relative w-full sm:w-[280px]">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          type="search"
          value={filters.search}
          onChange={e => onChange({ ...filters, search: e.target.value })}
          placeholder={t("projectCenter.controls.searchPlaceholder")}
          aria-label={t("projectCenter.controls.searchPlaceholder")}
          className="h-9 pl-8"
          data-testid="input-project-search"
        />
      </div>
      <div className="pc-seg" role="group" aria-label={t("projectCenter.controls.sizeLabel")}>
        {sizes.map(s => (
          <button
            key={s.key}
            type="button"
            aria-pressed={filters.size === s.key}
            onClick={() => onChange({ ...filters, size: s.key })}
            data-testid={`button-size-${s.key}`}
          >
            {s.label}
          </button>
        ))}
      </div>
      <select
        className="pc-select"
        value={filters.manager}
        onChange={e => onChange({ ...filters, manager: e.target.value })}
        aria-label={t("projectCenter.controls.managerLabel")}
        data-testid="select-project-manager"
      >
        <option value="">{t("projectCenter.controls.anyManager")}</option>
        {managers.map(m => <option key={m} value={m}>{m}</option>)}
      </select>
      <span className="pc-sort-note" data-testid="text-sort-note">
        {t("projectCenter.controls.sortNote")}{view === "all" ? ` · ${t("projectCenter.controls.closedLast")}` : ""}
      </span>
    </div>
  );
}

function ProjectTable({ view, rows, loading, lang, returnUrl }: { view: ProjectView; rows: ProjectListItemDto[]; loading: boolean; lang: string; returnUrl: string }) {
  const { t } = useTranslation();
  const body = () => {
    if (loading) {
      return Array.from({ length: 4 }, (_, i) => (
        <tr key={i} className="pc-skeleton" data-testid="row-project-skeleton">
          {Array.from({ length: 7 }, (__, j) => <td key={j}><Skeleton className={cn("h-4", j === 0 ? "w-3/4" : "w-full")} /></td>)}
        </tr>
      ));
    }
    if (!rows.length) {
      return <tr><td colSpan={7} className="pc-empty" data-testid="text-projects-empty">{t("projectCenter.states.empty")}</td></tr>;
    }
    if (view !== "all") return rows.map(p => <ProjectRow key={p.estimateId} p={p} showChip lang={lang} returnUrl={returnUrl} />);
    return SECTION_ORDER.flatMap(step => {
      const group = rows.filter(p => flowStepOf(p.step) === step);
      if (!group.length) return [];
      const value = group.reduce((a, p) => a + p.valueCents, 0);
      const need = group.reduce((a, p) => a + p.needsBillingCents, 0);
      return [
        <tr key={`section-${step}`} className="pc-section" style={scStyle(step)} data-testid={`section-${step}`}>
          <td colSpan={7}>
            <span className="pc-section__in">
              <b className="pc-section__n">{FLOW_STEP[step].number}</b>
              <b>{t(`projectCenter.steps.${step}`)}</b>
              <span>
                {t("projectCenter.section.projects", { count: group.length })} · {formatCents(value, lang)}
                {need > 0 && <> · <em data-testid={`text-section-needs-${step}`}>{t("projectCenter.section.needsBilling", { amount: formatCents(need, lang) })}</em></>}
              </span>
            </span>
          </td>
        </tr>,
        ...group.map(p => <ProjectRow key={p.estimateId} p={p} showChip={false} lang={lang} returnUrl={returnUrl} />),
      ];
    });
  };
  return (
    <section className="pc-card">
      <table className="pc-table" data-testid="table-projects">
        <colgroup>
          <col style={{ width: "31%" }} /><col style={{ width: "8%" }} /><col style={{ width: "13%" }} />
          <col style={{ width: "12%" }} /><col style={{ width: "14%" }} /><col style={{ width: "10%" }} /><col style={{ width: "12%" }} />
        </colgroup>
        <thead>
          <tr className="pc-group-row">
            <th aria-hidden="true" />
            <th aria-hidden="true" />
            <th className="pc-g-work" scope="colgroup">{t("projectCenter.table.groupProgress")}</th>
            <th className="pc-g-money" colSpan={3} scope="colgroup">{t("projectCenter.table.groupMoney")}</th>
            <th aria-hidden="true" />
          </tr>
          <tr className="pc-col-row">
            <th scope="col">{t("projectCenter.table.project")}</th>
            <th scope="col">{t("projectCenter.table.value")}</th>
            <th scope="col" className="pc-gw">{t("projectCenter.table.work")}</th>
            <th scope="col" className="pc-gm pc-gm1">{t("projectCenter.table.billed")}</th>
            <th scope="col" className="pc-gm">{t("projectCenter.table.needsBilling")}</th>
            <th scope="col" className="pc-gm pc-gm3">{t("projectCenter.table.left")}</th>
            <th scope="col">{t("projectCenter.table.last")}</th>
          </tr>
        </thead>
        <tbody>{body()}</tbody>
      </table>
    </section>
  );
}

function ProjectRow({ p, showChip, lang, returnUrl }: { p: ProjectListItemDto; showChip: boolean; lang: string; returnUrl: string }) {
  const { t } = useTranslation();
  const [, navigate] = useLocation();
  const step = flowStepOf(p.step);
  const href = projectBillingPanelHref(p.ticketId, p.estimateId, false, { projectCenter: true, returnUrl });
  const billHref = projectBillingPanelHref(p.ticketId, p.estimateId, true, { projectCenter: true, returnUrl });
  const rememberOrigin = () => { if (p.ticketId) saveTicketOrigin(p.ticketId); };
  const title = p.ticketTitle ?? p.estimateTitle;
  const meta = [p.customerName, `${p.estimateNumber} v${p.versionNumber}`, p.managerName].filter(Boolean).join(" · ");
  const workPct = percentOf(p.workCompleteCents, p.valueCents);
  const billedPct = percentOf(p.billedCents, p.valueCents);
  const paidOfBilled = p.billedCents > 0 ? Math.min(100, (p.paidCents / p.billedCents) * 100) : 0;
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

  return (
    <tr className="pc-row" style={scStyle(step)} onClick={() => { rememberOrigin(); navigate(href); }} data-testid={`row-project-${p.estimateId}`} data-step={p.step}>
      <td className="pc-row__project">
        <Link href={href} onClick={(e) => { stop(e); rememberOrigin(); }} className="pc-row__title" data-testid={`link-project-${p.estimateId}`}>{title}</Link>
        <small>{meta}</small>
        <div className="pc-row__pills">
          {showChip && (
            <span className="pc-stepchip" data-testid={`chip-step-${p.estimateId}`}>
              <b>{FLOW_STEP[step].number}</b>
              {t(`projectCenter.steps.${step}`)}{STEP_SUB_LABEL[p.step] ? ` · ${t(STEP_SUB_LABEL[p.step])}` : ""}
            </span>
          )}
          <HintPills p={p} lang={lang} />
        </div>
        <VisitLine p={p} lang={lang} onClick={stop} />
      </td>
      <td className="pc-num" data-testid={`text-value-${p.estimateId}`}>{formatCompactCents(p.valueCents, lang)}</td>
      <td className="pc-gw">
        <span className="pc-meter">
          <span>{workPct}%</span>
          <span className="pc-meter__track"><i className="pc-meter__work" style={{ width: `${Math.min(100, workPct)}%` }} /></span>
        </span>
        <small>
          {p.lastUpdate
            ? [t("projectCenter.row.updated", { date: formatShortDate(p.lastUpdate.at, lang) }), p.lastUpdate.byName?.split(/\s+/)[0]].filter(Boolean).join(" · ")
            : t(`projectCenter.row.${unrecordedProgressKey(p.workCompleteCents, p.valueCents)}`)}
        </small>
      </td>
      <td className="pc-gm pc-gm1">
        <span className="pc-meter">
          <span>{billedPct}%</span>
          <span className="pc-meter__track">
            <i className="pc-meter__billed" style={{ width: `${Math.min(100, billedPct)}%` }}>
              <i className="pc-meter__paid" style={{ width: `${paidOfBilled}%` }} />
            </i>
          </span>
        </span>
        <small>{t("projectCenter.row.paidPct", { pct: percentOf(p.paidCents, p.valueCents) })}</small>
      </td>
      <td className="pc-gm">
        {p.needsBillingCents > 0 ? (
          <>
            <span className="pc-needs" data-testid={`text-needs-${p.estimateId}`}>{formatCents(p.needsBillingCents, lang)}</span>
            <Link
              href={billHref}
              onClick={(e) => { stop(e); rememberOrigin(); }}
              className="pc-bill-btn"
              data-testid={`button-create-invoice-${p.estimateId}`}
            >
              {t("projectCenter.row.createInvoice")}
            </Link>
          </>
        ) : <span className="pc-muted">—</span>}
      </td>
      <td className="pc-gm pc-gm3">
        {p.leftToBillCents > 0
          ? formatCents(p.leftToBillCents, lang)
          : <span className="pc-done"><Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" /> {formatCents(0, lang)}</span>}
      </td>
      <td className="pc-last">
        {p.lastInvoice ? (
          <>
            {p.lastInvoice.number}
            <small>
              {[p.lastInvoice.invoiceDate ? formatShortDate(p.lastInvoice.invoiceDate, lang) : null,
                p.lastInvoice.status === "draft" ? t("projectCenter.row.draft")
                  : p.lastInvoice.paymentState === "paid" ? t("projectCenter.row.paid") : t("projectCenter.row.unpaid")].filter(Boolean).join(" · ")}
            </small>
          </>
        ) : <span className="pc-muted">{t("projectCenter.row.none")}</span>}
      </td>
    </tr>
  );
}

function HintPills({ p, lang }: { p: ProjectListItemDto; lang: string }) {
  const { t } = useTranslation();
  const pills: { key: string; cls: string; text: string }[] = [];
  if (p.draft) pills.push({ key: "draft", cls: "pc-pill--draft", text: t("projectCenter.hints.draft", { number: p.draft.number }) });
  if (p.deposit === "unpaid") pills.push({ key: "deposit-unpaid", cls: "pc-pill--blue", text: t("projectCenter.hints.depositUnpaid") });
  if (p.deposit === "none" && (p.step === "ready_to_schedule" || p.step === "scheduled")) {
    pills.push({ key: "no-deposit", cls: "pc-pill--grey", text: t("projectCenter.hints.noDeposit") });
  }
  if (p.billedAheadCents > 0 && p.step !== "closed") {
    pills.push({ key: "billed-ahead", cls: "pc-pill--ahead", text: t("projectCenter.hints.billedAhead", { amount: formatCents(p.billedAheadCents, lang) }) });
  }
  return <>{pills.map(h => <span key={h.key} className={cn("pc-pill", h.cls)} data-testid={`hint-${h.key}-${p.estimateId}`}>{h.text}</span>)}</>;
}

function VisitLine({ p, lang, onClick }: { p: ProjectListItemDto; lang: string; onClick: (e: { stopPropagation: () => void }) => void }) {
  const { t } = useTranslation();
  if (p.step === "closed") return null;
  if (p.nextVisit) {
    const parts = [formatShortDate(p.nextVisit.date, lang, true), p.nextVisit.crewName].filter(Boolean).join(" · ");
    return (
      <Link
        href={`${SCHEDULING_PATH}?week=${encodeURIComponent(p.nextVisit.weekStart)}`}
        onClick={onClick}
        className="pc-visit"
        data-testid={`link-visit-${p.estimateId}`}
      >
        <CalendarDays className="h-3 w-3" aria-hidden="true" /> {parts} · <u>{t("projectCenter.visit.scheduling")}</u>
      </Link>
    );
  }
  if (!WORK_STEPS.includes(p.step)) return null;
  return (
    <Link href={SCHEDULING_PATH} onClick={onClick} className="pc-visit pc-visit--unscheduled" data-testid={`link-visit-${p.estimateId}`}>
      {t("projectCenter.visit.notScheduled")} · <u>{t("projectCenter.visit.scheduleIt")}</u>
    </Link>
  );
}
