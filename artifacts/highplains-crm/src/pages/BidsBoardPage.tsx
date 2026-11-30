import { useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { ClipboardCheck, FilePen, Inbox, PhoneCall, Plus, Search, Telescope } from "lucide-react";
import type { RfpActionTicket } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { companyHeaders } from "@/lib/hardscapeCatalog";
import { denverToday } from "@/lib/estimateBuilder";
import {
  formatDollars,
  RFP_ACTION_BUCKETS, RFP_SCOPES, compareRfpRows, flattenRfpBoard, hasPricedContract, inRfpScope, isRfpAction, linkedContractCents,
  loadRfpListState, matchesRfpFilters, rfpAssigneesOf, saveRfpListState, sentContractCents, rfpAnswerKey,
  type RfpBoardResponse, type RfpCardBucket, type RfpScope,
} from "@/lib/rfpActionList";
import { RfpActionRow, type RfpMember } from "@/components/rfps/RfpActionRow";
import { FollowUpDialog } from "@/components/estimates/FollowUpDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export const RFP_BOARD_URL = "/api/bids/board";
const BUCKET_ICON: Record<RfpCardBucket, ComponentType<{ className?: string }>> = {
  start: Inbox, review: Telescope, draft: FilePen, follow_up: PhoneCall, onboard: ClipboardCheck,
};
const RED_DOT = "h-2 w-2 rounded-full bg-[hsl(var(--est-danger))]";

interface CompanyUserRow { companyUser?: { userId?: string; status?: string; isActive?: boolean | string | null } | null; user?: { id?: string; name?: string | null; email?: string | null } | null }

export default function BidsBoardPage() {
  const { user } = useAuth();
  const { t } = useTranslation();
  useEffect(() => {
    document.title = `${t("bids.title")} | High Plains Property Maintenance`;
    return () => { document.title = "High Plains Property Maintenance"; };
  }, [t]);
  if (!user || !["admin", "office"].includes(user.accessRole ?? "") || !user.activeCompanyId) return null;
  return <RfpActionList key={`${user.activeCompanyId}|${user.id}|${user.activeRole}`} />;
}

function RfpActionList() {
  const { user } = useAuth();
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const companyId = user!.activeCompanyId!;
  const scopeId = `${companyId}|${user!.id}|${user!.activeRole}`;
  const lang = i18n.language;
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollContainer = () => contentRef.current?.closest("main") ?? null;
  const scrollPosition = () => scrollContainer()?.scrollTop ?? window.scrollY;

  const mounted = useRef(true);
  const sessionRef = useRef(scopeId); sessionRef.current = scopeId;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const guard = (captured: string) => () => mounted.current && sessionRef.current === captured;
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);

  const board = useQuery<RfpBoardResponse>({
    queryKey: [RFP_BOARD_URL, companyId, user!.id, user!.activeRole],
    queryFn: async ({ signal }) => (await apiRequest("GET", RFP_BOARD_URL, undefined, { headers: companyHeaders(companyId), signal })).json(),
    staleTime: 30_000, refetchInterval: 60_000, refetchOnWindowFocus: true,
  });
  const team = useQuery<CompanyUserRow[]>({
    queryKey: ["/api/companies/users", companyId, user!.id, user!.activeRole],
    queryFn: async ({ signal }) => (await apiRequest("GET", "/api/companies/users", undefined, { headers: companyHeaders(companyId), signal })).json(),
    staleTime: 5 * 60_000,
  });
  const members: RfpMember[] = useMemo(() => {
    const seen = new Set<string>();
    return (Array.isArray(team.data) ? team.data : []).flatMap((row) => {
      const active = row.companyUser?.isActive;
      if (active === false || active === "false" || (row.companyUser?.status && row.companyUser.status !== "active")) return [];
      const id = row.user?.id ?? row.companyUser?.userId;
      if (!id || seen.has(id)) return [];
      seen.add(id);
      return [{ id, name: row.user?.name || row.user?.email || id }];
    }).sort((a, b) => a.name.localeCompare(b.name));
  }, [team.data]);

  // Restore (bounded to this company/user/role and 30 minutes). Open ids wait for the board.
  const [restored] = useState(() => loadRfpListState(scopeId));
  const [scope, setScope] = useState<RfpScope>(restored?.scope ?? "action");
  const [bucket, setBucket] = useState<RfpCardBucket | null>(restored?.bucket ?? null);
  const [search, setSearch] = useState(restored?.search ?? "");
  const [assignee, setAssignee] = useState(restored?.assignee ?? "everyone");
  const [open, setOpen] = useState<string[]>([]);
  const pendingRestore = useRef(restored);
  const [followUp, setFollowUp] = useState<RfpActionTicket | null>(null);
  const [error, setError] = useState<string | null>(null);

  const today = denverToday();
  const all = useMemo(() => flattenRfpBoard(board.data), [board.data]);
  const people = useMemo(() => rfpAssigneesOf(all), [all]);

  useEffect(() => {
    const p = pendingRestore.current;
    if (!p || !board.data) return;
    pendingRestore.current = null;
    const ids = new Set(all.map(r => r.id));
    setOpen(p.open.filter(id => ids.has(id)));
    // An assignee that has vanished from the board is dropped silently too.
    if (p.assignee !== "everyone" && p.assignee !== "unassigned" && !all.some(r => r.assignee?.id === p.assignee)) setAssignee("everyone");
    if (p.scrollY > 0) {
      // The app scrolls <main>, not window. Wait for restored panels to lay out.
      let stopped = false;
      const restore = () => {
        if (stopped || !mounted.current) return;
        const container = scrollContainer();
        if (container) container.scrollTop = p.scrollY;
        else window.scrollTo(0, p.scrollY);
      };
      const frame = requestAnimationFrame(restore);
      const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);
      if (contentRef.current) observer?.observe(contentRef.current);
      const stop = () => { stopped = true; observer?.disconnect(); };
      const container = scrollContainer() ?? window;
      container.addEventListener("wheel", stop, { once: true });
      container.addEventListener("touchstart", stop, { once: true });
      const timer = window.setTimeout(stop, 3000);
      return () => {
        stop(); cancelAnimationFrame(frame); clearTimeout(timer);
        container.removeEventListener("wheel", stop); container.removeEventListener("touchstart", stop);
      };
    }
    return undefined;
  }, [board.data, all]);

  useEffect(() => {
    if (!board.data) return;
    const currentIds = new Set(all.map(r => r.id));
    setOpen(previous => previous.every(id => currentIds.has(id)) ? previous : previous.filter(id => currentIds.has(id)));
  }, [board.data, all]);
  const stateRef = useRef({ scope, bucket, search, assignee, open });
  stateRef.current = { scope, bucket, search, assignee, open };
  const saveNow = () => saveRfpListState(scopeId, { ...stateRef.current, scrollY: scrollPosition() });
  useEffect(() => {
    if (pendingRestore.current) return; // never overwrite saved state before it is applied
    saveNow();
  }, [scope, bucket, search, assignee, open, scopeId]);
  useEffect(() => {
    const container = scrollContainer() ?? window;
    // Capture the actual scroller: React clears the content ref before unmount cleanup.
    const save = () => {
      if (!pendingRestore.current) saveRfpListState(scopeId, { ...stateRef.current,
        scrollY: container === window ? window.scrollY : (container as HTMLElement).scrollTop });
    };
    container.addEventListener("scroll", save, { passive: true });
    return () => { container.removeEventListener("scroll", save); save(); };
  }, [scopeId]);

  const filtered = useMemo(() => all.filter((r) => matchesRfpFilters(r, { search, assignee,
    serviceLabel: r.answers.service_request_type ? t(rfpAnswerKey("service", r.answers.service_request_type), { defaultValue: r.answers.service_request_type }) : "",
  })).sort(compareRfpRows), [all, search, assignee, t]);
  const scoped = filtered.filter((r) => inRfpScope(r, scope));
  const visible = bucket ? scoped.filter((r) => r.nextAction.bucket === bucket) : scoped;
  const needs = filtered.filter((r) => isRfpAction(r.nextAction.bucket));
  const urgentCount = needs.filter((r) => r.nextAction.urgency === "red").length;
  const outCents = filtered.reduce((s, r) => s + sentContractCents(r), 0);

  async function withLock(fn: (isActive: () => boolean) => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    const isActive = guard(sessionRef.current);
    try { await fn(isActive); } finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  const refreshBoard = () => qc.invalidateQueries({ queryKey: [RFP_BOARD_URL] });

  function assign(r: RfpActionTicket, m: RfpMember) {
    void withLock(async (isActive) => {
      try {
        await apiRequest("PATCH", `/api/tickets/${encodeURIComponent(r.id)}`, { assignedToId: m.id }, { headers: companyHeaders(companyId) });
        if (!isActive()) return;
        toast({ title: t("rfpActions.toast.assigned", { name: m.name }) });
        void refreshBoard();
        void qc.invalidateQueries({ queryKey: ["/api/tickets"] });
        void qc.invalidateQueries({ queryKey: ["/api/dashboard/sections"] });
      } catch {
        if (isActive()) toast({ title: t("rfpActions.toast.assignFailed"), variant: "destructive" });
      }
    });
  }
  function openFollowUp(r: RfpActionTicket) { if (lock.current) return; setError(null); setFollowUp(r); }
  function closeFollowUp() { if (!lock.current) { setFollowUp(null); setError(null); } }
  function saveFollowUp(body: { followUpDate: string; followUpNote: string }) {
    const target = followUp;
    if (!target) return;
    void withLock(async (isActive) => {
      try {
        await apiRequest("PATCH", `/api/tickets/${encodeURIComponent(target.id)}`, body, { headers: companyHeaders(companyId) });
        if (!isActive()) return;
        setFollowUp(null); setError(null);
        toast({ title: t("rfpActions.toast.followUpSaved") });
        void refreshBoard();
        void qc.invalidateQueries({ queryKey: ["/api/tickets"] });
        void qc.invalidateQueries({ queryKey: ["/api/dashboard/sections"] });
      } catch {
        if (isActive()) setError(t("rfpActions.toast.followUpFailed"));
      }
    });
  }
  const toggle = (id: string) => setOpen(o => o.includes(id) ? o.filter(x => x !== id) : [...o, id]);
  const scopeCount = (s: RfpScope) => filtered.filter((r) => inRfpScope(r, s)).length;

  return (
    <TooltipProvider delayDuration={150}>
      <div ref={contentRef} className="mx-auto max-w-[1180px] space-y-5 p-4 pb-10 md:p-6" data-testid="rfps-action-list">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-muted-foreground">{t("rfpActions.eyebrow")}</p>
            <h1 className="text-2xl font-semibold">{t("rfpActions.title")}</h1>
            <p className="mt-0.5 text-sm text-muted-foreground" data-testid="text-summary">
              {board.isLoading ? t("rfpActions.loading") : [
                t("rfpActions.summary.need", { count: needs.length }),
                t("rfpActions.summary.urgent", { count: urgentCount }),
                t("rfpActions.summary.out", { amount: formatDollars(outCents, lang) }),
              ].join(" · ")}
            </p>
          </div>
          <Button asChild>
            <Link href="/dashboard/tickets/new?workType=rfp_request" data-testid="button-new-rfp-request"><Plus className="mr-1.5 h-4 w-4" />{t("rfpActions.newRequest")}</Link>
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="group" aria-label={t("rfpActions.filterByAction")}>
          {RFP_ACTION_BUCKETS.map((b) => {
            const rows = scoped.filter((r) => r.nextAction.bucket === b);
            const red = rows.some((r) => r.nextAction.urgency === "red");
            const cents = rows.reduce((s, r) => s + linkedContractCents(r), 0);
            const on = bucket === b;
            const Icon = BUCKET_ICON[b];
            return (
              <button key={b} type="button" aria-pressed={on} onClick={() => setBucket(on ? null : b)} data-testid={`card-bucket-${b}`}
                className={cn("rounded-lg border bg-card p-3 text-left transition-colors hover:bg-rail-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  on && "border-[hsl(var(--rail-active-icon))] ring-2 ring-[hsl(var(--rail-active-icon))]/30", !rows.length && "opacity-60")}>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[13px] font-semibold"><Icon className="h-3.5 w-3.5 text-muted-foreground" />{t(`rfpActions.bucket.${b}.label`)}</span>
                  {red && <span className={RED_DOT} role="img" aria-label={t("rfpActions.hasUrgent")} data-testid={`dot-bucket-${b}`} />}
                </div>
                <div className="mt-1 text-2xl font-semibold tabular-nums" data-testid={`count-bucket-${b}`}>{board.isLoading ? "–" : rows.length}</div>
                <div className="text-[11px] text-muted-foreground" data-testid={`hint-bucket-${b}`}>{rows.some(hasPricedContract) ? `${formatDollars(cents, lang)} · ` : ""}{t(`rfpActions.bucket.${b}.hint`)}</div>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2" role="toolbar" aria-label={t("rfpActions.toolbar")}>
          <div className="inline-flex flex-wrap rounded-md border bg-background p-0.5" role="group" aria-label={t("rfpActions.show")}>
            {RFP_SCOPES.map((s) => (
              <button key={s} type="button" aria-pressed={scope === s} onClick={() => { setScope(s); setBucket(null); }} data-testid={`scope-${s}`}
                className={cn("inline-flex h-8 items-center gap-1.5 rounded px-3 text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  scope === s ? "bg-rail-active text-rail-active-foreground" : "text-muted-foreground hover:bg-rail-hover")}>
                {s === "urgent" && <span className={RED_DOT} aria-hidden />}
                {t(`rfpActions.scope.${s}`)}
                <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground" data-testid={`count-scope-${s}`}>{scopeCount(s)}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input type="search" aria-label={t("rfpActions.search")} placeholder={t("rfpActions.searchPlaceholder")} value={search}
                onChange={(e) => setSearch(e.target.value)} className="h-9 w-[240px] bg-background pl-8 text-sm" data-testid="input-search-rfps" />
            </div>
            <label className="sr-only" htmlFor="rfp-assignee">{t("rfpActions.assignee")}</label>
            <select id="rfp-assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)} data-testid="select-assignee"
              className="h-9 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <option value="everyone">{t("rfpActions.everyone")}</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              {assignee !== "everyone" && assignee !== "unassigned" && !people.some(p => p.id === assignee) && <option value={assignee}>{assignee}</option>}
              <option value="unassigned">{t("rfpActions.unassigned")}</option>
            </select>
          </div>
        </div>
        {bucket && (
          <p className="-mt-2 text-xs text-muted-foreground" data-testid="text-bucket-filter">
            {t("rfpActions.showingOnly", { bucket: t(`rfpActions.bucket.${bucket}.label`) })} ·{" "}
            <button type="button" className="underline" onClick={() => setBucket(null)} data-testid="button-clear-bucket">{t("rfpActions.clear")}</button>
          </p>
        )}
        {team.isError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span>{t("rfpActions.teamError")}</span>
          <Button variant="outline" size="sm" onClick={() => void team.refetch()}>{t("rfpActions.retry")}</Button>
        </div>}

        {board.isError ? (
          <div role="alert" className="flex flex-col items-start gap-3 rounded-lg border bg-card p-6" data-testid="rfps-error">
            <p className="text-sm text-muted-foreground">{t("rfpActions.error")}</p>
            <Button variant="outline" onClick={() => void board.refetch()} data-testid="button-rfps-retry">{t("rfpActions.retry")}</Button>
          </div>
        ) : board.isLoading ? (
          <div role="status" aria-label={t("rfpActions.loading")} className="space-y-2 rounded-lg border bg-card p-3">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full" />)}
          </div>
        ) : (
          <ul className="overflow-hidden rounded-lg border" aria-label={t("rfpActions.listLabel")} data-testid="list-rfps" aria-busy={board.isFetching}>
            {visible.length ? visible.map((r) => (
              <RfpActionRow key={r.id} ticket={r} busy={busy} members={members} meId={user!.id} today={today} open={open.includes(r.id)}
                onToggle={toggle} onFollowUp={openFollowUp} onAssign={assign} onBeforeNavigate={saveNow} />
            )) : (
              <li className="bg-card px-4 py-10 text-center text-sm text-muted-foreground" data-testid="empty-rfps">
                {scope === "urgent" && !bucket && !search.trim() && assignee === "everyone" ? <>
                  {t("rfpActions.emptyUrgent")}{" "}
                  <button type="button" className="font-medium text-foreground underline" onClick={() => setScope("action")} data-testid="button-see-needs-action">{t("rfpActions.emptyUrgentLink")}</button>
                </> : t("rfpActions.empty")}
              </li>
            )}
          </ul>
        )}
        <FollowUpDialog ticket={followUp} busy={busy} error={error} onClose={closeFollowUp} onSave={saveFollowUp} />
      </div>
    </TooltipProvider>
  );
}
