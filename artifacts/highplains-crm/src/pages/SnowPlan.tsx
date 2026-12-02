import { equipmentDescription } from "@/lib/equipmentPresentation";
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Copy, Route as RouteIcon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { SnowSeasonPicker } from "@/components/snow/SnowSeasonPicker";
import { teamColor } from "@/components/snow/teamBits";
import { SnowMapButtons } from "@/components/snow/SnowMapButtons";
import { PlanDrawer, planWritesBlocked, usePlanWritesBlocked, type PlanScope } from "@/components/snow/PlanDrawer";
import { METHOD_COLORS, SNOW_QUERY_OPTIONS, TEAM_METHODS, apiErrorText, canEditSnow, isConflict, shortDate, snowJson, useSnowSeason, withSeason, type TeamMethod } from "@/lib/snow";
import {
  cardMethods, wholeCardMethods, moveStop, needsTeam, orderedStopIds, passesIssue, sameOrder, snowPlanKey, sortNeeds, triggerLabel, wholeCardPayload,
  type PlanTile, type SnowPlanIssueCode, type SnowPlanProperty, type SnowPlanResponse, type SnowPlanTeam,
} from "@/lib/snowPlan";

type Filter = "all" | TeamMethod;
type Drag = { customerId: string; from: string; needIds: string[]; whole: boolean; needId?: string };
const scopeId = (s: { companyId?: string | null; seasonId?: string | null }) => `${s.companyId ?? ""}|${s.seasonId ?? ""}`;

/* ---------- Small pieces ---------- */
function Chip({ method, extra, miss, drag, testId }: { method: TeamMethod; extra?: string; miss?: boolean; drag?: { onDragStart: (e: DragEvent) => void } | null; testId?: string }) {
  const { t } = useTranslation();
  const c = miss ? "hsl(var(--destructive))" : METHOD_COLORS[method];
  return (
    <span draggable={!!drag} onDragStart={drag?.onDragStart} data-testid={testId}
      className={`inline-flex items-center gap-1 rounded-[5px] px-1.5 py-px text-[11px] font-semibold whitespace-nowrap ${drag ? "cursor-grab" : ""}`}
      style={{ color: c, background: `color-mix(in srgb, ${c} 11%, hsl(var(--background)))`, border: `1px ${miss ? "dashed" : "solid"} color-mix(in srgb, ${c} 30%, transparent)` }}>
      {t(`snow.methods.short.${method}`)}{extra ? <span className="font-medium opacity-85">{extra}</span> : null}
    </span>
  );
}
function PriorityTag({ tag }: { tag: SnowPlanProperty["settings"]["priorityTag"] }) {
  const { t } = useTranslation();
  if (!tag) return null;
  return (
    <span className={`text-[10.5px] font-bold rounded px-[5px] whitespace-nowrap ${tag === "open_by_7am" ? "bg-[hsl(0_70%_94%)] text-[hsl(0_65%_38%)] dark:bg-[hsl(0_40%_20%)] dark:text-[hsl(0_80%_80%)]" : "bg-[hsl(var(--est-warn-bg))] text-[hsl(var(--est-warn))]"}`}>
      {t(`snow.plan.tag.${tag}`)}
    </span>
  );
}
const Dot = ({ color }: { color: string }) => <span className="inline-block h-2 w-2 rounded-full shrink-0" style={{ background: color }} />;

export default function SnowPlan() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const canEdit = canEditSnow(user);
  const currentViewer = useRef(user?.id);
  currentViewer.current = user?.id;
  const { data: seasonData, companyId, param, isLoading: seasonLoading } = useSnowSeason();
  const season = seasonData?.season ?? null;
  const seasonId = season?.id ?? null;
  const currentScope = useRef("");
  currentScope.current = scopeId({ companyId, seasonId });

  const planQ = useQuery<SnowPlanResponse>({
    queryKey: snowPlanKey(companyId, seasonId),
    queryFn: () => snowJson("GET", `/api/snow/plan?season=${encodeURIComponent(seasonId!)}`, companyId),
    enabled: !!companyId && !!seasonId, ...SNOW_QUERY_OPTIONS,
  });
  const plan = planQ.data;

  const [lens, setLens] = useState<"board" | "props">("board");
  const [filter, setFilter] = useState<Filter>("all");
  const [tile, setTile] = useState<PlanTile | null>(null);
  const [open, setOpen] = useState<{ scope: PlanScope; customerId: string } | null>(null);
  const [copyFrom, setCopyFrom] = useState("");
  const [over, setOver] = useState<{ lane: string; before: string | null } | null>(null);
  const drag = useRef<Drag | null>(null);
  useEffect(() => { setOpen(null); setTile(null); setCopyFrom(""); drag.current = null; setOver(null); }, [companyId, seasonId, user?.id]);

  const words = { any: t("snow.plan.any"), unknown: "?" };
  const props = plan?.properties ?? [];
  const teams = useMemo(() => [...(plan?.teams ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [plan?.teams]);
  const byId = useMemo(() => new Map(props.map(p => [p.id, p])), [props]);
  const teamById = useMemo(() => new Map(teams.map(tm => [tm.id, tm])), [teams]);
  const rd = plan?.readiness;
  const pass = (p: SnowPlanProperty) => passesIssue(p, tile);
  const inFilter = (m: TeamMethod) => filter === "all" || filter === m;

  /* ---------- Mutations: bound to the scope they started in ---------- */
  const settle = async (scope: PlanScope) => {
    // Keep the mutation pending through the read-after-write refresh. On a failed
    // refresh, planQ.isError remains a write barrier until a later successful GET.
    await Promise.all([
      qc.invalidateQueries({ queryKey: snowPlanKey(scope.companyId, scope.seasonId) }),
      qc.invalidateQueries({ queryKey: ["/api/snow/teams", scope.companyId] }),
    ]);
  };
  const fail = (scope: PlanScope, e: unknown) => {
    if (scopeId(scope) !== currentScope.current) return;
    toast({ title: isConflict(e) ? t("snow.plan.teamRejected") : t("snow.plan.saveFailed"), description: apiErrorText(e), variant: "destructive" });
  };
  const chipMut = useMutation({
    mutationFn: (v: { scope: PlanScope; needId: string; teamId: string }) =>
      snowJson("PATCH", `/api/snow/plan/needs/${encodeURIComponent(v.needId)}/team?season=${encodeURIComponent(v.scope.seasonId)}`, v.scope.companyId, { teamId: v.teamId }),
    onError: (e, v) => fail(v.scope, e), onSettled: (_r, _e, v) => settle(v.scope),
  });
  const cardMut = useMutation({
    mutationFn: (v: { scope: PlanScope; customerId: string; body: unknown }) =>
      snowJson("PUT", `/api/snow/plan/needs/${encodeURIComponent(v.customerId)}?season=${encodeURIComponent(v.scope.seasonId)}`, v.scope.companyId, v.body),
    onError: (e, v) => fail(v.scope, e), onSettled: (_r, _e, v) => settle(v.scope),
  });
  const stopsMut = useMutation({
    mutationFn: (v: { scope: PlanScope; teamId: string; customerIds: string[] }) =>
      snowJson("PUT", `/api/snow/teams/${encodeURIComponent(v.teamId)}/stops?season=${encodeURIComponent(v.scope.seasonId)}`, v.scope.companyId, { customerIds: v.customerIds }),
    onError: (e, v) => fail(v.scope, e), onSettled: (_r, _e, v) => settle(v.scope),
  });
  const copyMut = useMutation({
    mutationFn: (v: { scope: PlanScope; from: string }) =>
      snowJson("POST", `/api/snow/plan/copy-from?season=${encodeURIComponent(v.scope.seasonId)}&from=${encodeURIComponent(v.from)}`, v.scope.companyId),
    onSuccess: (_r, v) => { if (scopeId(v.scope) === currentScope.current) toast({ title: t("snow.plan.copied") }); },
    onError: (e, v) => fail(v.scope, e), onSettled: (_r, _e, v) => settle(v.scope),
  });
  const boardMutationPending = chipMut.isPending || cardMut.isPending || stopsMut.isPending || copyMut.isPending;
  const queuePrefix = `${user?.id}|${scopeId({ companyId, seasonId })}|`;
  const drawerPending = usePlanWritesBlocked(queuePrefix, planQ.dataUpdatedAt);
  const boardProjectionPending = planQ.isFetching || planQ.isError;
  const busy = boardMutationPending || drawerPending || boardProjectionPending;

  /* ---------- Drag and drop (native, like the mockup) ---------- */
  const canDrag = canEdit && !busy;
  const startChip = (p: SnowPlanProperty, needId: string, from: string) => (e: DragEvent) => {
    if (!canDrag || planWritesBlocked(queuePrefix, planQ.dataUpdatedAt)) { e.preventDefault(); return; }
    const n = p.needs.find(x => x.id === needId);
    if (!n) return;
    e.stopPropagation();
    drag.current = { customerId: p.id, from, needIds: [n.id], whole: false, needId: n.id };
    e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", p.id);
  };
  const startCard = (p: SnowPlanProperty, from: string) => (e: DragEvent) => {
    if (!canDrag || planWritesBlocked(queuePrefix, planQ.dataUpdatedAt)) { e.preventDefault(); return; }
    drag.current = { customerId: p.id, from, needIds: cardMethods(p, from), whole: true };
    e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", p.id);
  };
  const dragOver = (lane: string, before: string | null) => (e: DragEvent) => {
    if (!drag.current) return;
    e.preventDefault(); e.stopPropagation();
    if (over?.lane !== lane || over?.before !== before) setOver({ lane, before });
  };
  const endDrag = () => { drag.current = null; setOver(null); };

  const reorderAfterAssign = async (scope: PlanScope, teamId: string, customerId: string, before: string | null) => {
    if (!before) return;
    const fresh = await qc.fetchQuery<SnowPlanResponse>({
      queryKey: snowPlanKey(scope.companyId, scope.seasonId), staleTime: 0,
      queryFn: () => snowJson("GET", `/api/snow/plan?season=${encodeURIComponent(scope.seasonId)}`, scope.companyId),
    });
    if (scopeId(scope) !== currentScope.current) return;
    const tm = fresh.teams.find(x => x.id === teamId);
    if (!tm) return;
    const ids = orderedStopIds(tm);
    const next = moveStop(ids, customerId, before);
    if (!sameOrder(ids, next)) stopsMut.mutate({ scope, teamId, customerIds: next });
  };

  const drop = (lane: string, before: string | null) => (e: DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    const d = drag.current; endDrag();
    if (!d || !canEdit || !companyId || !seasonId || busy || planWritesBlocked(queuePrefix, planQ.dataUpdatedAt)) return;
    const scope = { companyId, seasonId };
    const p = byId.get(d.customerId); const tm = teamById.get(lane);
    if (!p || !tm) return;
    if (d.from === lane) {
      if (!d.whole) return;
      // Reorder: send the team's exact full stop set, even when the board is filtered.
      const ids = orderedStopIds(tm);
      const next = moveStop(ids, p.id, before);
      if (!sameOrder(ids, next)) stopsMut.mutate({ scope, teamId: lane, customerIds: next });
      return;
    }
    if (!d.whole && d.needId) {
      chipMut.mutate({ scope, needId: d.needId, teamId: lane }, { onSuccess: () => void reorderAfterAssign(scope, lane, p.id, before) });
      return;
    }
    const needIds = wholeCardMethods(p, tm, d.from).filter(id => d.needIds.includes(id));
    if (!needIds.length) return;
    cardMut.mutate({ scope, customerId: p.id, body: wholeCardPayload(p, needIds, lane) }, { onSuccess: () => void reorderAfterAssign(scope, lane, p.id, before) });
  };

  /* ---------- Derived board data ---------- */
  const lanes = teams.filter(tm => filter === "all" || tm.methods.includes(filter));
  const queue = props.filter(p => p.needs.some(n => needsTeam(n) && inFilter(n.method)));
  const totalNeeds = rd?.totalNeeds ?? props.reduce((s, p) => s + p.needs.length, 0);
  const otherSeasons = (seasonData?.seasons ?? []).filter(s => s.id !== seasonId);
  const showCopy = canEdit && !!plan && totalNeeds === 0 && otherSeasons.length > 0;

  const issueText = (p: SnowPlanProperty, code: SnowPlanIssueCode, reason: string | null) => {
    if (code === "map") return p.settings.mapRequestedOn ? t("snow.plan.issue.mapRequested", { date: shortDate(p.settings.mapRequestedOn) }) : t("snow.plan.issue.map");
    if (reason === "missing_wording" || reason === "missing_depth") return t(`snow.plan.issue.${reason}`);
    return reason || t(`snow.plan.issue.${code}`);
  };
  const warnText = (code: string, name?: string) => t(`snow.plan.warn.${code}`, { name: name ?? "", defaultValue: code });

  const tiles: { k: PlanTile; v: string; l: string; tone: "ok" | "bad" | "warn" | "" }[] = rd ? [
    { k: "all", v: `${rd.assignedNeeds} / ${rd.totalNeeds}`, l: t("snow.plan.tiles.assigned"), tone: rd.assignedNeeds === rd.totalNeeds ? "ok" : "" },
    { k: "team", v: String(rd.missingTeam), l: t("snow.plan.tiles.missingTeam"), tone: rd.missingTeam ? "bad" : "ok" },
    { k: "trig", v: String(rd.triggers), l: t("snow.plan.tiles.triggers"), tone: rd.triggers ? "warn" : "ok" },
    { k: "map", v: String(rd.map), l: t("snow.plan.tiles.map"), tone: rd.map ? "warn" : "ok" },
    { k: "equip", v: String(rd.equipment), l: t("snow.plan.tiles.equipment"), tone: rd.equipment ? "bad" : "ok" },
  ] : [];
  const clickTile = (k: PlanTile) => {
    if (k === "equip") { navigate(withSeason("/dashboard/snow/teams", param)); return; }
    setTile(cur => (k === "all" || cur === k ? null : k));
  };
  const openProp = (id: string) => { if (!boardMutationPending && !boardProjectionPending && companyId && seasonId) setOpen({ scope: { companyId, seasonId }, customerId: id }); };
  const openProperty = open && scopeId(open.scope) === currentScope.current ? byId.get(open.customerId) : undefined;

  const seg = "flex flex-wrap gap-1 rounded-md bg-muted/60 p-1 text-[13px]";
  const segBtn = (on: boolean) => `rounded px-2.5 py-1 flex items-center gap-1.5 ${on ? "bg-card text-foreground font-medium shadow-sm" : "text-muted-foreground hover:text-foreground"}`;

  /* ---------- Render ---------- */
  const header = (
    <div className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="flex items-center gap-2 text-xl font-semibold m-0" data-testid="text-page-title"><RouteIcon className="h-5 w-5 text-primary" />{t("snow.plan.title")}</h1>
        <div className={seg} role="tablist" aria-label={t("snow.plan.view")}>
          {(["board", "props"] as const).map(k => (
            <button key={k} type="button" aria-pressed={lens === k} className={segBtn(lens === k)} onClick={() => setLens(k)} data-testid={`button-lens-${k}`}>
              {k === "board" ? t("snow.plan.byTeam") : t("snow.plan.byProperty")}
            </button>
          ))}
        </div>
        <div className={seg} role="group" aria-label={t("snow.plan.service")}>
          {(["all", ...TEAM_METHODS] as Filter[]).map(k => (
            <button key={k} type="button" aria-pressed={filter === k} className={segBtn(filter === k)} onClick={() => setFilter(k)} data-testid={`button-filter-${k}`}>
              {k !== "all" && <Dot color={METHOD_COLORS[k]} />}{k === "all" ? t("snow.plan.allServices") : t(`snow.methods.short.${k}`)}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <SnowSeasonPicker />
        {plan && <span className="rounded-full border px-2.5 py-0.5 text-xs" data-testid="text-plan-count">{t("snow.plan.fromContracts", { count: props.length })}</span>}
      </div>
      {rd && (
        <div className="grid gap-2 grid-cols-2 sm:grid-cols-3 lg:grid-cols-5" data-testid="readiness-tiles">
          {tiles.map(x => {
            const pressed = tile === x.k || (!tile && x.k === "all");
            return (
              <button key={x.k} type="button" aria-pressed={pressed} onClick={() => clickTile(x.k)} data-testid={`tile-${x.k}`}
                className={`rounded-lg border bg-card px-3 py-2 text-left hover:bg-muted/50 ${pressed ? "shadow-[inset_0_0_0_2px_hsl(var(--primary))]" : ""}`}>
                <div className={`text-xl font-bold tabular-nums ${x.tone === "bad" ? "text-destructive" : x.tone === "warn" ? "text-[hsl(var(--est-warn))]" : x.tone === "ok" ? "text-[hsl(130_45%_35%)]" : ""}`}>{x.v}</div>
                <div className="text-xs text-muted-foreground">{x.l}</div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  let body: ReactNode;
  if (seasonLoading) body = <Skeleton className="h-64 rounded-xl" />;
  else if (!seasonId) body = <p className="text-sm text-muted-foreground" data-testid="text-pick-season">{t("snow.plan.pickSeason")}</p>;
  else if (planQ.isLoading) body = (
    <div className="grid gap-3 md:grid-cols-[300px_minmax(0,1fr)]">
      <Skeleton className="h-80 rounded-lg" />
      <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(230px,1fr))]">{[0, 1, 2].map(i => <Skeleton key={i} className="h-80 rounded-lg" />)}</div>
    </div>
  );
  else if (planQ.isError || !plan) body = (
    <div className="flex items-center gap-3 text-sm">
      <span className="text-destructive" data-testid="text-plan-error">{t("snow.plan.loadFailed")}{planQ.error ? ` ${apiErrorText(planQ.error)}` : ""}</span>
      <Button size="sm" variant="outline" onClick={() => planQ.refetch()} data-testid="button-plan-retry">{t("snow.shell.retry")}</Button>
    </div>
  );
  else if (props.length === 0) body = (
    <Card><CardContent className="flex flex-col items-center text-center py-12 gap-2">
      <RouteIcon className="h-10 w-10 text-muted-foreground/50" />
      <p className="font-medium" data-testid="text-plan-empty">{t("snow.plan.noProperties")}</p>
      <p className="text-sm text-muted-foreground max-w-md">{t("snow.plan.noPropertiesBody")}</p>
    </CardContent></Card>
  );
  else if (lens === "props") body = (
    <Card>
      <div className="overflow-x-auto">
        <Table data-testid="table-plan-properties">
          <TableHeader><TableRow>
            <TableHead>{t("snow.plan.property")}</TableHead>
            {TEAM_METHODS.filter(inFilter).map(m => <TableHead key={m}>{t(`snow.methods.long.${m}`)}</TableHead>)}
            <TableHead>{t("snow.plan.snowMaps")}</TableHead>
            <TableHead>{t("snow.plan.needsAttention")}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {props.filter(pass).map(p => (
              <TableRow key={p.id} data-testid={`row-plan-${p.id}`}>
                <TableCell className="font-semibold">
                  <button type="button" className="text-primary hover:underline text-left" onClick={() => openProp(p.id)} data-testid={`link-open-property-${p.id}`}>{p.name}</button>{" "}
                  <PriorityTag tag={p.settings.priorityTag} />
                </TableCell>
                {TEAM_METHODS.filter(inFilter).map(m => {
                  const rows = p.needs.filter(x => x.method === m);
                  const n = rows[0];
                  if (!n) return <TableCell key={m} className="text-muted-foreground">{"\u2014"}</TableCell>;
                  return (
                    <TableCell key={m} className="align-top">
                      {rows.map(row => {
                        const tm = row.teamId ? teamById.get(row.teamId) : undefined;
                        return <div key={row.id}>
                          {!needsTeam(row) && tm ? <span className="text-xs inline-flex items-center gap-1.5"><Dot color={teamColor(tm.color)} />{tm.name}</span>
                            : <span className="text-xs font-semibold text-destructive">{t("snow.plan.needsTeam")}</span>}
                          {row.scopeNote && <div className="text-xs text-muted-foreground">{row.scopeNote}</div>}
                        </div>;
                      })}
                      <div className="text-xs text-muted-foreground">
                        {m === "ice_melt" ? "" : n.effectiveTrigger == null ? <span className="text-destructive">{t("snow.plan.noTrigger")}</span> : t("snow.plan.at", { depth: triggerLabel(n.effectiveTrigger, words) })}
                      </div>
                    </TableCell>
                  );
                })}
                <TableCell className="text-xs" data-testid={`cell-snow-maps-${p.id}`}>
                  <SnowMapButtons property={p} canEdit={canEdit} />
                </TableCell>
                <TableCell>
                  {p.issues.length ? p.issues.map((i, k) => (
                    <div key={k} className={`text-xs ${i.code === "missing_team" ? "text-destructive" : "text-[hsl(var(--est-warn))]"}`}>{issueText(p, i.code, i.reason)}</div>
                  )) : <Badge variant="outline">{t("snow.plan.ready")}</Badge>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
  else body = (
    <div className={`grid md:grid-cols-[300px_minmax(0,1fr)] rounded-lg border overflow-hidden min-h-[60dvh] ${busy ? "opacity-80" : ""}`} data-testid="plan-board">
      <aside className="bg-muted/55 md:border-r border-b md:border-b-0 p-3 max-h-[40vh] md:max-h-none overflow-y-auto">
        <h3 className="m-0 mb-1.5 flex justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"><span>{t("snow.plan.needsATeam")}</span><span className="tabular-nums">{queue.length}</span></h3>
        <p className="text-xs text-muted-foreground mb-2">{canEdit ? t("snow.plan.queueHelp") : t("snow.plan.queueHelpRead")}</p>
        {queue.filter(pass).map(p => (
          <div key={p.id} draggable={canDrag} onDragStart={startCard(p, "queue")} onDragEnd={endDrag} onClick={() => openProp(p.id)}
            className={`relative mb-1.5 rounded-md border border-l-[3px] border-l-input bg-card px-2 py-1.5 text-[13px] ${canDrag ? "cursor-grab" : "cursor-pointer"}`} data-testid={`card-queue-${p.id}`}>
            <div className="flex items-start justify-between gap-1.5"><div className="font-semibold min-w-0">{p.name}</div><SnowMapButtons property={p} canEdit={canEdit} /></div>
            <div className="flex flex-wrap gap-1 mt-1">
              {sortNeeds(p.needs).filter(n => needsTeam(n) && inFilter(n.method)).map(n => (
                <Chip key={n.id} method={n.method} miss extra={n.method === "ice_melt" ? undefined : triggerLabel(n.effectiveTrigger, words)}
                  drag={canDrag ? { onDragStart: startChip(p, n.id, "queue") } : null} testId={`chip-queue-${p.id}-${n.method}`} />
              ))}
            </div>
            {sortNeeds(p.needs).filter(n => needsTeam(n) && n.scopeNote).map(n => (
              <div key={n.id} className="text-[11.5px] text-muted-foreground">{t(`snow.methods.short.${n.method}`)}: {n.scopeNote}</div>
            ))}
          </div>
        ))}
        {queue.filter(pass).length === 0 && <p className="rounded-md border border-dashed p-3 text-center text-xs text-muted-foreground" data-testid="text-queue-empty">{t("snow.plan.everyNeedHasTeam")}</p>}
        {plan.unassignedPeople.length > 0 && (
          <>
            <h3 className="m-0 mt-4 mb-1.5 flex justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"><span>{t("snow.plan.peopleNotOnTeam")}</span><span>{plan.unassignedPeople.length}</span></h3>
            <div className="flex flex-wrap gap-1" data-testid="pool-people">{plan.unassignedPeople.map(x => <span key={x.id} className="rounded-full border px-2 py-px text-xs bg-background">{x.name}</span>)}</div>
          </>
        )}
      </aside>
      <div className="overflow-x-auto p-3 md:px-4 md:pb-6 bg-background">
        {lanes.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground" data-testid="text-no-lanes">
            {teams.length === 0 ? t("snow.plan.noTeams") : t("snow.plan.noTeamsForMethod")}{" "}
            <Link href={withSeason("/dashboard/snow/teams", param)} className="text-primary hover:underline">{t("snow.plan.openTeams")}</Link>
          </p>
        ) : (
          <div className="grid gap-3 md:grid-flow-col md:auto-cols-[minmax(230px,1fr)] items-start">
            {lanes.map(tm => renderLane(tm))}
          </div>
        )}
      </div>
    </div>
  );

  // Render as a helper, not a component defined inside SnowPlan: hover state must
  // not remount native drag sources or drop targets while a drag is in progress.
  function renderLane(tm: SnowPlanTeam) {
    const col = teamColor(tm.color);
    const leader = tm.members.find(m => m.id === tm.leaderPersonId);
    const names = tm.kind === "crew" ? [leader, ...tm.members.filter(m => m.id !== tm.leaderPersonId)].filter(Boolean).map(m => m!.name) : tm.subcontractor ? [tm.subcontractor.name] : [];
    const stops = orderedStopIds(tm);
    const laneOver = over?.lane === tm.id;
    let shown = 0;
    return (
      <section key={tm.id} onDragOver={dragOver(tm.id, null)} onDrop={drop(tm.id, null)} data-testid={`lane-${tm.id}`}
        className="rounded-[10px] border p-2.5 min-h-[200px]"
        style={{ borderColor: `color-mix(in srgb, ${col} 35%, hsl(var(--border)))`, background: `color-mix(in srgb, ${col} 5%, hsl(var(--background)))`, boxShadow: laneOver ? `inset 0 0 0 2px ${col}` : undefined }}>
        <div className="flex flex-col gap-1.5 pb-2 mb-2 border-b" style={{ borderColor: `color-mix(in srgb, ${col} 25%, hsl(var(--border)))` }}>
          <div className="flex items-center gap-1.5 font-semibold"><Dot color={col} /><span data-testid={`text-lane-name-${tm.id}`}>{tm.name}</span><span className="flex-1" />
            {canEdit && <Link href={withSeason("/dashboard/snow/teams", param)} className="text-xs font-normal text-primary hover:underline">{t("snow.equip.edit")}</Link>}
          </div>
          <div className="text-xs text-muted-foreground">
            {tm.kind === "crew" ? t("snow.teams.kindCrew") : tm.subcontractor?.hasAppLogin ? t("snow.teams.kindSubApp") : t("snow.teams.kindSubPaper")}{names.length ? ` \u00b7 ${names.join(", ")}` : ""}
          </div>
          <div className="flex flex-wrap gap-1">{tm.methods.map(m => <Chip key={m} method={m} />)}</div>
          {tm.equipment.length > 0 && (
            <div className="text-[11.5px] text-muted-foreground">
              {tm.equipment.map(e => (
                <div key={e.id}>{e.ownership === "owned" && e.status !== "active"
                  ? <span className="text-destructive font-semibold">{e.name} ({t(`snow.equip.statusOther.${e.status}`, { defaultValue: e.status })})</span> : e.name}
                  {e.ownership === "owned" && equipmentDescription(e) && <div className="text-xs text-muted-foreground">{equipmentDescription(e)}</div>}
                </div>
              ))}
            </div>
          )}
          {tm.warnings.filter(w => w.code !== "equipment_in_repair" && w.code !== "equipment_out_of_service").map((w, i) => (
            <div key={`${w.code}-${i}`} className="text-xs text-destructive">{warnText(w.code, w.name)}</div>
          ))}
        </div>
        {stops.map(id => {
          const p = byId.get(id);
          if (!p) return null;
          const mine = sortNeeds(p.needs).filter(n => n.teamId === tm.id && inFilter(n.method));
          if (!mine.length) return null;
          shown++;
          const num = stops.filter(x => byId.has(x)).indexOf(id) + 1;
          const dropHere = over?.lane === tm.id && over.before === id;
          return (
            <div key={id} draggable={canDrag} onDragStart={startCard(p, tm.id)} onDragEnd={endDrag} onDragOver={dragOver(tm.id, id)} onDrop={drop(tm.id, id)}
              onClick={() => openProp(id)} data-testid={`card-stop-${tm.id}-${id}`}
              className={`relative mb-1.5 grid grid-cols-[18px_minmax(0,1fr)] gap-1.5 items-start rounded-md border border-l-[3px] bg-card px-2 py-1.5 text-[13px] ${canDrag ? "cursor-grab" : "cursor-pointer"} ${pass(p) ? "" : "opacity-35"}`}
              style={{ borderLeftColor: col, boxShadow: dropHere ? `0 -2px 0 ${col}` : undefined }}>
              <span className="text-[11px] text-muted-foreground text-right pt-px tabular-nums">{num}</span>
              <div className="min-w-0">
                <div className="flex items-start justify-between gap-1.5"><div className="font-semibold min-w-0">{p.name}</div><SnowMapButtons property={p} canEdit={canEdit} /></div>
                <div className="flex flex-wrap gap-1 mt-1">
                  {mine.map(n => (
                    <Chip key={n.id} method={n.method} miss={!n.validTeam} extra={n.method === "ice_melt" ? undefined : triggerLabel(n.effectiveTrigger, words)}
                      drag={canDrag ? { onDragStart: startChip(p, n.id, tm.id) } : null} testId={`chip-stop-${tm.id}-${id}-${n.method}`} />
                  ))}
                  <PriorityTag tag={p.settings.priorityTag} />
                </div>
                {mine.filter(n => n.scopeNote).map(n => <div key={n.id} className="text-[11.5px] text-muted-foreground">{t(`snow.methods.short.${n.method}`)}: {n.scopeNote}</div>)}
                {p.issues.filter(i => i.code !== "missing_team").slice(0, 2).map((i, k) => (
                  <div key={k} className="text-[11px] text-[hsl(var(--est-warn))] mt-0.5 flex gap-1 items-center"><AlertTriangle className="h-3 w-3 shrink-0" />{issueText(p, i.code, i.reason)}</div>
                ))}
              </div>
            </div>
          );
        })}
        {shown === 0 && <div className="rounded-md border border-dashed p-3 text-center text-xs text-muted-foreground">{canEdit ? t("snow.plan.dragHere") : t("snow.plan.noStops")}</div>}
      </section>
    );
  }

  return (
    <div className="space-y-4" data-testid="snow-plan-page">
      {header}
      {showCopy && (
        <Card data-testid="card-copy-plan">
          <CardContent className="py-3 flex items-center gap-3 flex-wrap">
            <Copy className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm flex-1 min-w-[220px]">{t("snow.plan.copyIntro")}</span>
            <Select value={copyFrom} onValueChange={setCopyFrom}>
              <SelectTrigger className="w-[200px]" data-testid="select-copy-from"><SelectValue placeholder={t("snow.plan.copyPick")} /></SelectTrigger>
              <SelectContent>{otherSeasons.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
            </Select>
            <Button variant="outline" disabled={!copyFrom || busy} data-testid="button-copy-plan"
              onClick={() => !busy && !planWritesBlocked(queuePrefix, planQ.dataUpdatedAt) && companyId && seasonId && copyMut.mutate({ scope: { companyId, seasonId }, from: copyFrom })}>{t("snow.plan.copy")}</Button>
          </CardContent>
        </Card>
      )}
      {!canEdit && plan && <p className="text-xs text-muted-foreground" data-testid="text-read-only">{t("snow.plan.readOnlyBody")}</p>}
      {canEdit && (drawerPending || boardProjectionPending) && <p className="text-xs text-muted-foreground" data-testid="text-plan-saving">{t("snow.plan.drawer.boardWaiting")}</p>}
      {body}
      {open && openProperty && plan && (
        <PlanDrawer key={`${user?.id}|${scopeId(open.scope)}|${open.customerId}`} scope={open.scope} property={openProperty} teams={teams} today={plan.today ?? null}
          canEdit={canEdit} isCurrent={() => user?.id === currentViewer.current && scopeId(open.scope) === currentScope.current} dataUpdatedAt={planQ.dataUpdatedAt} stashKey={`${user?.id}|${scopeId(open.scope)}|${open.customerId}`} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}
