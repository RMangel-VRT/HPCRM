import { PROJECT_VIEWS, type FlowStepKey } from "@/lib/projectCenter";

const ORIGIN_KEY = "ticketsList_ticketOrigin";
export const RETURN_MARKER = "fromTicketsList";

interface TicketOrigin {
  ticketId: string;
  url: string;
  scrollTop: number;
  savedAt: number;
}

export function saveTicketOrigin(ticketId: string) {
  const container = document.querySelector("main");
  const scrollTop = container instanceof HTMLElement ? container.scrollTop : window.scrollY;
  sessionStorage.setItem(ORIGIN_KEY, JSON.stringify({
    ticketId,
    url: window.location.pathname + window.location.search,
    scrollTop,
    savedAt: Date.now(),
  } satisfies TicketOrigin));
}

export function ticketDetailHref(ticketId: string) {
  return `/dashboard/tickets/${ticketId}?${RETURN_MARKER}=1`;
}

const LIST_KEYS = [
  "q", "priority", "type", "workType", "status", "assignedTo",
  "actionType", "needsScheduling", "view", "completedPage",
  "openCollapsed", "completedCollapsed", "equipmentCollapsed",
];

const ESTIMATE_STAGES = ["requests", "estimates"] as const;
const ESTIMATE_STATUSES = ["open", "sent", "accepted", "declined", "void"] as const;
const ESTIMATE_TABS = ["urgent", "action", "waiting", "won", "all"] as const;

function hasValidProjectCenterPathAndQuery(url: URL): boolean {
  const keys = [...url.searchParams.keys()];
  if (url.pathname === "/dashboard/projects") {
    if (keys.length === 0) return true;
    const view = url.searchParams.get("view");
    return keys.length === 1
      && url.searchParams.getAll("view").length === 1
      && view !== null
      && (PROJECT_VIEWS as readonly string[]).includes(view);
  }
  if (url.pathname === "/dashboard/estimates" || url.pathname === "/dashboard/estimates/builder") {
    const allowTab = url.pathname === "/dashboard/estimates";
    const allowedKeys = new Set(allowTab ? ["stage", "status", "tab"] : ["stage", "status"]);
    if (keys.some(k => !allowedKeys.has(k))) return false;
    const stages = url.searchParams.getAll("stage");
    const statuses = url.searchParams.getAll("status");
    const tabs = url.searchParams.getAll("tab");
    if (stages.length > 1 || statuses.length > 1 || tabs.length > 1) return false;
    if (stages.length === 1 && !(ESTIMATE_STAGES as readonly string[]).includes(stages[0])) return false;
    if (statuses.length === 1 && !(ESTIMATE_STATUSES as readonly string[]).includes(statuses[0])) return false;
    if (tabs.length === 1 && !(ESTIMATE_TABS as readonly string[]).includes(tabs[0])) return false;
    return true;
  }
  return false;
}

/** True when `url` is a strictly allowlisted Project Center or Estimates list origin on `siteOrigin`. */
export function isProjectCenterOriginUrl(url: URL, siteOrigin: string): boolean {
  if (url.origin !== siteOrigin) return false;
  return hasValidProjectCenterPathAndQuery(url);
}

/** Allowed origins: main Tickets list (known query fields), Billing, My Tickets ?tab=invoice|other, and Project Center / Estimates views. */
export function isSafeOriginUrl(url: URL, siteOrigin: string): boolean {
  if (url.origin !== siteOrigin) return false;
  if (hasValidProjectCenterPathAndQuery(url)) return true;
  const keys = [...url.searchParams.keys()];
  if (url.pathname === "/dashboard/billing" || url.pathname === "/dashboard/invoicing") return keys.length === 0;
  if (url.pathname === "/dashboard/tickets/my") {
    const tab = url.searchParams.get("tab");
    return keys.length === 1 && url.searchParams.getAll("tab").length === 1 && (tab === "invoice" || tab === "other");
  }
  if (url.pathname !== "/dashboard/tickets") return false;
  const view = url.searchParams.get("view");
  const page = url.searchParams.get("completedPage");
  return !((view !== null && !["list", "kanban-type", "kanban-user"].includes(view)) ||
    (page !== null && (!/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page)))) ||
    keys.some(key => !LIST_KEYS.includes(key)));
}

/**
 * Validates a `?return=` query parameter for Project Center navigation.
 * Rejects foreign origins, protocol-relative URLs, backslashes, and non-allowlisted routes/params.
 */
export function validateProjectCenterReturnUrl(
  raw: string | null | undefined,
  siteOrigin: string = typeof window !== "undefined" ? window.location.origin : "https://crm.local",
): string | null {
  if (!raw || typeof raw !== "string" || raw.length > 4000) return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return null;
  try {
    const url = new URL(raw, siteOrigin);
    if (!isProjectCenterOriginUrl(url, siteOrigin)) return null;
    return url.pathname + url.search;
  } catch {
    return null;
  }
}

export type ProjectCenterTicketKind = "request" | "job";

export function projectCenterTicketHref(
  ticketId: string,
  kind: ProjectCenterTicketKind,
  returnUrl?: string | null,
  opts?: { billWork?: boolean; hash?: string },
): string {
  const segment = kind === "request" ? "requests" : "jobs";
  const params = new URLSearchParams();
  if (opts?.billWork) params.set("bill", "work");
  const safeReturn = validateProjectCenterReturnUrl(returnUrl);
  if (safeReturn) params.set("return", safeReturn);
  const qs = params.toString();
  const hash = opts?.hash ? (opts.hash.startsWith("#") ? opts.hash : `#${opts.hash}`) : "";
  return `/dashboard/projects/${segment}/${encodeURIComponent(ticketId)}${qs ? `?${qs}` : ""}${hash}`;
}

export function projectCenterRequestHref(ticketId: string, returnUrl?: string | null): string {
  return projectCenterTicketHref(ticketId, "request", returnUrl);
}

export function projectCenterJobHref(
  ticketId: string,
  returnUrl?: string | null,
  opts?: { billWork?: boolean; hash?: string },
): string {
  return projectCenterTicketHref(ticketId, "job", returnUrl, opts);
}

export function projectCenterEstimateHref(
  estimateId: string,
  returnUrl?: string | null,
  versionNumber?: number,
): string {
  const params = new URLSearchParams();
  if (versionNumber != null) params.set("version", String(versionNumber));
  const safeReturn = validateProjectCenterReturnUrl(returnUrl);
  if (safeReturn) params.set("return", safeReturn);
  const qs = params.toString();
  return `/dashboard/estimates/builder/${encodeURIComponent(estimateId)}${qs ? `?${qs}` : ""}`;
}

export function projectCenterNewRequestHref(opts?: {
  returnUrl?: string | null;
  assigneeId?: string | null;
  assigneeName?: string | null;
  customerId?: string | null;
}): string {
  const params = new URLSearchParams();
  const safeReturn = validateProjectCenterReturnUrl(opts?.returnUrl);
  if (safeReturn) params.set("return", safeReturn);
  if (opts?.assigneeId) params.set("assigneeId", opts.assigneeId);
  if (opts?.assigneeName) params.set("assigneeName", opts.assigneeName);
  if (opts?.customerId) params.set("customerId", opts.customerId);
  const qs = params.toString();
  return `/dashboard/projects/requests/new${qs ? `?${qs}` : ""}`;
}

export interface ProjectCenterOriginMeta {
  href: string;
  labelKey: string;
  railKey: string;
  step: FlowStepKey | undefined;
}

const BUILDER_STATUS_META: Record<string, { labelKey: string; railKey: string }> = {
  open: { labelKey: "projectCenter.subs.estDrafts", railKey: "est_drafts" },
  sent: { labelKey: "projectCenter.subs.estSent", railKey: "est_sent" },
  accepted: { labelKey: "projectCenter.subs.estAccepted", railKey: "est_accepted" },
  declined: { labelKey: "projectCenter.subs.estDeclined", railKey: "est_declined" },
  void: { labelKey: "estimateBuilder.filter.void", railKey: "estimates" },
};

const PROJECT_VIEW_META: Record<string, { labelKey: string; railKey: string; step: FlowStepKey | undefined }> = {
  all: { labelKey: "projectCenter.allProjects", railKey: "all", step: undefined },
  work: { labelKey: "projectCenter.steps.work", railKey: "work", step: "work" },
  ready_to_schedule: { labelKey: "projectCenter.subs.readyToSchedule", railKey: "ready_to_schedule", step: "work" },
  scheduled: { labelKey: "projectCenter.subs.scheduled", railKey: "scheduled", step: "work" },
  in_progress: { labelKey: "projectCenter.subs.inProgress", railKey: "in_progress", step: "work" },
  needs_billing: { labelKey: "projectCenter.steps.billing", railKey: "needs_billing", step: "billing" },
  closed: { labelKey: "projectCenter.steps.closed", railKey: "closed", step: "closed" },
};

/** Resolves a validated Project Center origin URL to its step label key, rail active key, and flow step. */
export function projectCenterOriginMeta(originUrl: string | null | undefined): ProjectCenterOriginMeta {
  const safe = validateProjectCenterReturnUrl(originUrl);
  if (!safe) {
    return { href: "/dashboard/projects", labelKey: "projectCenter.allProjects", railKey: "all", step: undefined };
  }
  const url = new URL(safe, "https://crm.local");
  if (url.pathname === "/dashboard/estimates") {
    const stage = url.searchParams.get("stage");
    if (stage === "requests") {
      return { href: safe, labelKey: "projectCenter.steps.requests", railKey: "requests", step: "requests" };
    }
    return { href: safe, labelKey: "projectCenter.steps.estimates", railKey: "estimates", step: "estimates" };
  }
  if (url.pathname === "/dashboard/estimates/builder") {
    const status = url.searchParams.get("status");
    const sub = status ? BUILDER_STATUS_META[status] : undefined;
    if (sub) {
      return { href: safe, labelKey: sub.labelKey, railKey: sub.railKey, step: "estimates" };
    }
    return { href: safe, labelKey: "projectCenter.steps.estimates", railKey: "estimates", step: "estimates" };
  }
  const view = url.searchParams.get("view") ?? "all";
  const meta = PROJECT_VIEW_META[view] ?? PROJECT_VIEW_META.all;
  return { href: safe, ...meta };
}

// Never use an untrusted stored URL as a navigation target. Operational,
// billing, and Project Center origins each have a narrowly validated path and query allowlist.
export function consumeTicketOrigin(ticketId: string): TicketOrigin | null {
  const raw = sessionStorage.getItem(ORIGIN_KEY);
  sessionStorage.removeItem(ORIGIN_KEY);
  if (!raw) return null;
  try {
    const origin: TicketOrigin = JSON.parse(raw);
    if (origin.ticketId !== ticketId || !Number.isFinite(origin.scrollTop) ||
        origin.scrollTop < 0 || origin.scrollTop > 10000000 ||
        !Number.isFinite(origin.savedAt) || Date.now() - origin.savedAt > 5 * 60 * 1000 ||
        origin.savedAt > Date.now() ||
        typeof origin.url !== "string" || origin.url.length > 4000) return null;
    const url = new URL(origin.url, window.location.origin);
    if (!isSafeOriginUrl(url, window.location.origin)) return null;
    return { ...origin, url: url.pathname + url.search };
  } catch {
    return null;
  }
}

export const RETURN_SCROLL_KEY = "ticketsList_returnScroll";
