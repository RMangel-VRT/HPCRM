import { useQuery } from "@tanstack/react-query";
import type { ProjectListDto, ProjectListItemDto, ProjectRailCountsDto, ProjectStep } from "@shared/schema";
import { invoiceGet } from "@/lib/invoices";

export const PROJECTS_PATH = "/dashboard/projects";
export const PROJECTS_API = "/api/projects";
export const PROJECT_COUNTS_API = "/api/projects/counts";
export const SCHEDULING_PATH = "/dashboard/scheduling";

/** The five numbered steps of the project flow (PC0 tokens; never hex). */
export type FlowStepKey = "requests" | "estimates" | "work" | "billing" | "closed";
export const FLOW_STEP_KEYS: readonly FlowStepKey[] = ["requests", "estimates", "work", "billing", "closed"];
export const FLOW_STEP: Record<FlowStepKey, { number: number; color: string; href: string }> = {
  requests: { number: 1, color: "var(--stage-requests)", href: "/dashboard/estimates?stage=requests" },
  estimates: { number: 2, color: "var(--stage-estimates)", href: "/dashboard/estimates?stage=estimates" },
  work: { number: 3, color: "var(--stage-work)", href: `${PROJECTS_PATH}?view=work` },
  billing: { number: 4, color: "var(--stage-billing)", href: `${PROJECTS_PATH}?view=needs_billing` },
  closed: { number: 5, color: "var(--stage-closed)", href: `${PROJECTS_PATH}?view=closed` },
};

export const PROJECT_VIEWS = ["all", "work", "ready_to_schedule", "scheduled", "in_progress", "needs_billing", "closed"] as const;
export type ProjectView = typeof PROJECT_VIEWS[number];
export const WORK_STEPS: readonly ProjectStep[] = ["ready_to_schedule", "scheduled", "in_progress"];

export function parseProjectView(search: string): ProjectView {
  const v = new URLSearchParams(search).get("view");
  return (PROJECT_VIEWS as readonly string[]).includes(v ?? "") ? v as ProjectView : "all";
}
export const projectViewHref = (view: ProjectView) => view === "all" ? PROJECTS_PATH : `${PROJECTS_PATH}?view=${view}`;

/** The flow step a project or a view belongs to. */
export function flowStepOf(step: ProjectStep): FlowStepKey {
  return step === "needs_billing" ? "billing" : step === "closed" ? "closed" : "work";
}
export function viewFlowStep(view: ProjectView): FlowStepKey | undefined {
  if (view === "all") return undefined;
  if (view === "needs_billing") return "billing";
  if (view === "closed") return "closed";
  return "work";
}

export function inView(item: Pick<ProjectListItemDto, "step">, view: ProjectView): boolean {
  if (view === "all") return true;
  if (view === "work") return WORK_STEPS.includes(item.step);
  return item.step === view;
}

/** Needs Billing projects first, then the Work steps, then Closed; inside each group needs billing, then left to bill. */
export function sortProjects(items: ProjectListItemDto[]): ProjectListItemDto[] {
  const group = (s: ProjectStep) => s === "needs_billing" ? 0 : s === "closed" ? 2 : 1;
  return [...items].sort((a, b) =>
    group(a.step) - group(b.step)
    || b.needsBillingCents - a.needsBillingCents
    || b.leftToBillCents - a.leftToBillCents
    || a.estimateNumber.localeCompare(b.estimateNumber)
    || a.estimateId.localeCompare(b.estimateId));
}

/** What to say under Work complete when nobody has recorded progress. */
export function unrecordedProgressKey(workCompleteCents: number, valueCents: number): "noProgress" | "workComplete" | "fromInvoices" {
  if (workCompleteCents <= 0) return "noProgress";
  return workCompleteCents >= valueCents ? "workComplete" : "fromInvoices";
}

export type SizeFilter = "all" | "10k" | "50k";
export interface ProjectFilters { search: string; size: SizeFilter; manager: string }
export function applyProjectFilters(items: ProjectListItemDto[], f: ProjectFilters): ProjectListItemDto[] {
  const q = f.search.trim().toLowerCase();
  const min = f.size === "50k" ? 5_000_000 : f.size === "10k" ? 1_000_000 : 0;
  return items.filter(p =>
    p.valueCents >= min
    && (!f.manager || p.managerName === f.manager)
    && (!q || [p.ticketTitle, p.estimateTitle, p.customerName, p.estimateNumber].some(s => (s ?? "").toLowerCase().includes(q))));
}

export interface ProjectTileSums {
  count: number; valueCents: number; workCompleteCents: number; billedCents: number; paidCents: number;
  needsBillingCents: number; toBill: number; leftToBillCents: number;
}
export function tileSums(items: ProjectListItemDto[]): ProjectTileSums {
  const s: ProjectTileSums = { count: 0, valueCents: 0, workCompleteCents: 0, billedCents: 0, paidCents: 0, needsBillingCents: 0, toBill: 0, leftToBillCents: 0 };
  for (const p of items) {
    s.count += 1;
    s.valueCents += p.valueCents;
    s.workCompleteCents += p.workCompleteCents;
    s.billedCents += p.billedCents;
    s.paidCents += p.paidCents;
    s.needsBillingCents += p.needsBillingCents;
    s.leftToBillCents += p.leftToBillCents;
    if (p.needsBillingCents > 0) s.toBill += 1;
  }
  return s;
}

const locale = (lang: string) => lang.startsWith("es") ? "es-US" : "en-US";
/** Compact money for tiles, the pipeline and the Value column only, e.g. $84.6K. */
export function formatCompactCents(cents: number, lang: string): string {
  return new Intl.NumberFormat(locale(lang), { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }).format(cents / 100);
}
export const percentOf = (part: number, whole: number) => whole > 0 ? Math.round((part / whole) * 100) : 0;
/** YYYY-MM-DD or ISO instants as a Colorado calendar date, never the host's zone. */
export function formatShortDate(value: string, lang: string, weekday = false): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const d = new Date(dateOnly ? `${value}T12:00:00Z` : value);
  return d.toLocaleDateString(locale(lang), {
    ...(weekday ? { weekday: "short" as const } : {}), month: "short", day: "numeric",
    timeZone: dateOnly ? "UTC" : "America/Denver",
  });
}

export const projectKeys = {
  list: (companyId: string, userId: string) => [PROJECTS_API, companyId, userId, "list"] as const,
  counts: (companyId: string, userId: string) => [PROJECT_COUNTS_API, companyId, userId] as const,
  /** PC5: one customer's projects; keeps the PROJECTS_API prefix so project invalidations refresh it. */
  customer: (companyId: string, userId: string, customerId: string) => [PROJECTS_API, companyId, userId, "customer", customerId] as const,
};

/** PC5: the customer Projects page, its badge and the dashboard read the same query. */
export function useCustomerProjects(companyId: string, userId: string, customerId: string | undefined, enabled = true) {
  return useQuery<ProjectListDto>({
    queryKey: projectKeys.customer(companyId, userId, customerId ?? ""),
    queryFn: ({ signal }) => invoiceGet<ProjectListDto>(`${PROJECTS_API}?customerId=${encodeURIComponent(customerId!)}`, companyId, signal),
    enabled: enabled && !!companyId && !!userId && !!customerId,
    retry: false,
    staleTime: 15_000,
  });
}

/** PC5: projects with completed work waiting to be invoiced. */
export const moneyWaitingCount = (items: readonly Pick<ProjectListItemDto, "needsBillingCents">[] | undefined) =>
  (items ?? []).filter(p => p.needsBillingCents > 0).length;

export function useProjectList(companyId: string, userId: string) {
  return useQuery<ProjectListDto>({
    queryKey: projectKeys.list(companyId, userId),
    queryFn: ({ signal }) => invoiceGet<ProjectListDto>(PROJECTS_API, companyId, signal),
    enabled: !!companyId && !!userId,
    retry: false,
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

export function useProjectRailCounts(companyId: string, userId: string) {
  return useQuery<ProjectRailCountsDto>({
    queryKey: projectKeys.counts(companyId, userId),
    queryFn: ({ signal }) => invoiceGet<ProjectRailCountsDto>(PROJECT_COUNTS_API, companyId, signal),
    enabled: !!companyId && !!userId,
    retry: false,
    staleTime: 30_000,
  });
}

/** Pipeline counts per flow step; Work sums its three sub-steps. */
export function pipelineCounts(c: ProjectRailCountsDto): Record<FlowStepKey, number> {
  return {
    requests: c.requests,
    estimates: c.estimates,
    work: c.readyToSchedule + c.scheduled + c.inProgress,
    billing: c.needsBilling,
    closed: c.closed,
  };
}
