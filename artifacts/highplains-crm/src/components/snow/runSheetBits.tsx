import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Plus, Route as RouteIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { MethodChip, teamColor } from "@/components/snow/teamBits";
import { TEAM_METHODS, apiErrorText, snowJson, withSeason, type SnowTeamWarning, type TeamMethod } from "@/lib/snow";
import {
  LIVE_QUERY, OUR_CREW_TEAM_ID, customerSearchKey, invalidateStorm, nextStop, teamAvailableMethods, stormLogKey, teamKindKey, teamTriggeredMethods, isPaperTeam,
  type RunSheetsEnvelope, type RunTeam, type StormLogEntry,
} from "@/lib/snowRun";
import type { Customer } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { canViewBilling } from "@/lib/billing";
import { snowPlanKey, type SnowPlanResponse } from "@/lib/snowPlan";
import { SNOW_QUERY_OPTIONS } from "@/lib/snow";

export function PriorityTag({ tag }: { tag: string | null | undefined }) {
  const { t } = useTranslation();
  if (tag === "open_by_7am") return <span className="rounded px-1 text-[10.5px] font-bold whitespace-nowrap bg-[hsl(0_70%_94%)] text-[hsl(0_65%_38%)]">{t("snow.run.tags.open_by_7am")}</span>;
  if (tag === "daytime_traffic") return <span className="rounded px-1 text-[10.5px] font-bold whitespace-nowrap bg-[hsl(var(--est-warn-bg))] text-[hsl(var(--est-warn))]">{t("snow.run.tags.daytime_traffic")}</span>;
  return null;
}

/** Same wording as the Teams page (SN2 warnings). The run-sheet envelope carries no equipment dates. */
export function useWarningText() {
  const { t } = useTranslation();
  return (w: SnowTeamWarning) => {
    const name = w.name ?? "";
    switch (w.code) {
      case "missing_plow_truck": return t("snow.teams.warn.missingPlow");
      case "missing_skid_loader": return t("snow.teams.warn.missingSkid");
      case "missing_atv": return t("snow.teams.warn.missingAtv");
      case "equipment_in_repair": return t("snow.teams.warn.inRepair", { name });
      case "equipment_out_of_service": return t("snow.teams.warn.outOfService", { name });
      case "rental_ends_early": return t("snow.teams.warn.rentalEndsNoDate", { name });
      case "insurance_missing": return t("snow.teams.warn.insuranceMissing");
      case "insurance_expired": return t("snow.teams.warn.insuranceExpired");
      case "insurance_expiring": return t("snow.run.insuranceExpiringSoon");
      default: return w.code;
    }
  };
}

export const inchesText = (v: number | null | undefined) => (v == null ? "" : String(v));

function RunCard({ team, eventId, inches, season }: { team: RunTeam; eventId: string; inches: number | null; season: string | null }) {
  const { t } = useTranslation();
  const warnText = useWarningText();
  const k = team.progress, n = nextStop(team), methods = teamTriggeredMethods(team), paper = isPaperTeam(team);
  const crew = teamColor(team.color);
  return (
    <Link
      href={withSeason(`/dashboard/snow/${eventId}/teams/${team.id}`, season)}
      className="flex flex-col gap-1.5 rounded-lg border border-l-4 bg-background p-3 text-left hover:bg-muted/40"
      style={{ borderLeftColor: crew, opacity: k.total ? 1 : 0.55 }}
      data-testid={`card-run-sheet-${team.id}`}
    >
      <div className="flex items-center gap-2">
        <span className="font-semibold">{team.name}</span><span className="flex-1" />
        <span className="text-xs text-muted-foreground">{t(teamKindKey(team))}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {methods.length ? methods.map(m => <MethodChip key={m} method={m} />) : <span className="text-xs text-muted-foreground">{t("snow.run.nothingTriggered")}</span>}
      </div>
      {k.total ? (
        <>
          <div className="h-1.5 rounded-full bg-muted overflow-hidden"><i className="block h-full" style={{ width: `${(k.done / k.total) * 100}%`, background: crew }} /></div>
          <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
            <span>{t("snow.run.stopsProgress", { done: k.done, total: k.total })}</span>
            <span>{paper ? t("snow.run.officeEnters") : k.onSite ? t("snow.run.onSite") : k.done === k.total ? t("snow.run.done") : t("snow.run.notStarted")}</span>
          </div>
          <div className="text-xs">
            {n ? <>{t("snow.run.next")} <b>{n.customerName}</b> <PriorityTag tag={n.priorityTag} /></> : <span className="text-muted-foreground">{t("snow.run.finished")}</span>}
          </div>
        </>
      ) : <div className="text-xs text-muted-foreground">{t("snow.run.staysHomeAt", { inches: inchesText(inches) })}</div>}
      {team.warnings.map((w, i) => (
        <div key={`${w.code}-${i}`} className="flex items-center gap-1 text-xs text-destructive"><AlertTriangle className="h-4 w-4 shrink-0" />{warnText(w)}</div>
      ))}
    </Link>
  );
}

export function RunSheetsCard({ eventId, sheets, isLoading, isError, onRetry, inches, season, canEdit, onUpdateInches, onAddOneOff }: {
  eventId: string; sheets: RunSheetsEnvelope | undefined; isLoading: boolean; isError: boolean; onRetry: () => void;
  inches: number | null; season: string | null; canEdit: boolean; onUpdateInches: () => void; onAddOneOff: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Card data-testid="card-run-sheets">
      <CardHeader>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <CardTitle className="flex items-center gap-2 text-xl"><RouteIcon className="h-5 w-5" />{t("snow.run.runSheets")}</CardTitle>
          {canEdit && (
            <div className="flex items-center gap-2 flex-wrap">
              <Button variant="outline" size="sm" onClick={onUpdateInches} data-testid="button-update-inches">{t("snow.run.updateInches")}</Button>
              <Button variant="outline" size="sm" onClick={onAddOneOff} disabled={!sheets?.teams.length} data-testid="button-add-one-off">
                <Plus className="h-4 w-4 mr-1" />{t("snow.run.addOneOff")}
              </Button>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <p className="text-xs text-muted-foreground -mt-3 mb-3">
          {inches == null ? t("snow.run.runSheetsHelpNoDepth") : t("snow.run.runSheetsHelp", { inches: inchesText(inches) })}
        </p>
        {isLoading ? (
          <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(250px,1fr))]">{[1, 2, 3].map(i => <Skeleton key={i} className="h-32" />)}</div>
        ) : isError ? (
          <div className="flex items-center gap-2 text-sm text-destructive">{t("snow.run.sheetsFailed")}<Button variant="outline" size="sm" onClick={onRetry}>{t("snow.shell.retry")}</Button></div>
        ) : !sheets?.teams.length ? (
          <div className="rounded-md border border-dashed p-3 text-center text-xs text-muted-foreground">{t("snow.run.noTeams")}</div>
        ) : (
          <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(250px,1fr))]">
            {sheets.teams.map(tm => <RunCard key={tm.id} team={tm} eventId={eventId} inches={inches} season={season} />)}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function StormLogCard({ eventId, companyId }: { eventId: string; companyId: string | null }) {
  const { t } = useTranslation();
  const q = useQuery<StormLogEntry[]>({
    queryKey: stormLogKey(companyId, eventId),
    queryFn: () => snowJson<StormLogEntry[]>("GET", `/api/snow-events/${eventId}/log`, companyId),
    enabled: !!eventId && !!companyId,
    ...LIVE_QUERY,
  });
  const rows = useMemo(() => [...(q.data ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), [q.data]);
  return (
    <Card data-testid="card-storm-log">
      <CardHeader><CardTitle className="text-xl">{t("snow.run.stormLog")}</CardTitle></CardHeader>
      <CardContent>
        {q.isLoading ? <div className="space-y-2">{[1, 2, 3].map(i => <Skeleton key={i} className="h-5" />)}</div>
          : q.isError ? <div className="flex items-center gap-2 text-sm text-destructive">{t("snow.run.logFailed")}<Button variant="outline" size="sm" onClick={() => q.refetch()}>{t("snow.shell.retry")}</Button></div>
          : !rows.length ? <p className="text-sm text-muted-foreground">{t("snow.run.logEmpty")}</p>
          : (
            <ul className="text-[13px]">
              {rows.map(l => (
                <li key={l.id} className="py-1.5 border-b border-dashed last:border-0" data-testid={`log-${l.id}`}>
                  <span className="tabular-nums">{new Date(l.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span> &middot; {l.text}
                </li>
              ))}
            </ul>
          )}
      </CardContent>
    </Card>
  );
}

/** One-off stop: this storm only. In log mode, allows "Our crew" (null team) and optional reason. */
type ServiceEntry = { people?: string; hours?: string; lbs?: string };
type ServiceDraft = { ticks?: TeamMethod[]; iceUnticked?: boolean; entries: Partial<Record<TeamMethod, ServiceEntry>> };
const EMPTY_DRAFT: ServiceDraft = { entries: {} };
/** Blank stays unset; anything outside the limits is NaN and holds the Add button. */
function optionalNumber(raw: string | undefined, min: number, max: number, integer = false) {
  if (!raw?.trim()) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max && (!integer || Number.isInteger(n)) ? n : NaN;
}

export function OneOffDialog({ open, onOpenChange, eventId, companyId, seasonId, teams, defaultTeamId, logMode = false, onAdded }: {
  open: boolean; onOpenChange: (o: boolean) => void; eventId: string; companyId: string | null;
  seasonId: string | null | undefined; teams: RunTeam[]; defaultTeamId?: string; logMode?: boolean; onAdded?: (teamId: string | null) => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const seasonTeams = useMemo(() => teams.filter(x => x.id !== OUR_CREW_TEAM_ID), [teams]);
  const initialTeam = defaultTeamId ?? (logMode ? OUR_CREW_TEAM_ID : "");
  const [customerId, setCustomerId] = useState("");
  const [teamId, setTeamId] = useState(initialTeam);
  // Keyed by property and team, so hand-made ticks are never overwritten by the plan.
  const [drafts, setDrafts] = useState<Record<string, ServiceDraft>>({});
  const { user } = useAuth();
  const canBill = canViewBilling(user);
  const [reason, setReason] = useState("");
  // Any active property of this company; the server validates ownership. No snow-coverage gate for one-offs.
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Pick<Customer, "id" | "name" | "city"> | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => { const h = setTimeout(() => setQ(search.trim()), 250); return () => clearTimeout(h); }, [search]);
  const results = useQuery<Customer[]>({
    queryKey: customerSearchKey(companyId, q),
    queryFn: () => snowJson<Customer[]>("GET", `/api/customers/search?q=${encodeURIComponent(q)}`, companyId),
    enabled: open && !!companyId && q.length >= 2,
    staleTime: 30_000,
  });
  const customers = (results.data ?? []).filter(c => c.active === "true").slice(0, 30);
  const isOurCrew = logMode && teamId === OUR_CREW_TEAM_ID;
  const team = seasonTeams.find(x => x.id === teamId);
  const methods: TeamMethod[] = isOurCrew
    ? [...TEAM_METHODS]
    : team ? TEAM_METHODS.filter(m => m === "ice_melt" || teamAvailableMethods(team).includes(m)) : [];

  const planQ = useQuery<SnowPlanResponse>({
    queryKey: snowPlanKey(companyId, seasonId),
    queryFn: () => snowJson<SnowPlanResponse>("GET", `/api/snow/plan?season=${encodeURIComponent(seasonId!)}`, companyId),
    enabled: open && !!companyId && !!seasonId, ...SNOW_QUERY_OPTIONS,
  });
  const needs = planQ.data?.properties?.find(p => p.id === customerId)?.needs ?? [];
  const planNeeds = new Set<TeamMethod>(needs.map(n => n.method));
  const ready = Boolean(customerId && (team || isOurCrew));
  const draftKey = `${customerId}|${teamId}`;
  const draft = drafts[draftKey] ?? EMPTY_DRAFT;
  const selected = ready ? methods.filter(m => (draft.ticks ?? [...planNeeds]).includes(m)) : [];
  const editDraft = (change: Partial<ServiceDraft>) =>
    setDrafts(all => ({ ...all, [draftKey]: { ...(all[draftKey] ?? EMPTY_DRAFT), ...change } }));
  const toggle = (m: TeamMethod, on: boolean) => {
    const ticks = new Set(selected);
    if (on) ticks.add(m); else ticks.delete(m);
    // Shovel brings ice melt, unless the plan says this property gets none.
    const planSkipsIce = planNeeds.size > 0 && !planNeeds.has("ice_melt");
    if (m === "hand" && on && !planSkipsIce && !draft.iceUnticked) ticks.add("ice_melt");
    editDraft({ ticks: [...ticks], ...(m === "ice_melt" ? { iceUnticked: !on } : {}) });
  };
  const entry = (m: TeamMethod) => draft.entries[m] ?? {};
  const setEntry = (m: TeamMethod, change: ServiceEntry) => editDraft({ entries: { ...draft.entries, [m]: { ...entry(m), ...change } } });
  const values = selected.map(method => ({
    method,
    people: logMode && method === "hand" ? optionalNumber(entry(method).people, 1, 99, true) : undefined,
    hours: logMode ? optionalNumber(entry(method).hours, 0, 99) : undefined,
  }));
  const lbs = logMode && selected.includes("ice_melt") ? optionalNumber(entry("ice_melt").lbs, 0, 100000) : undefined;
  const numbersOk = ![lbs, ...values.flatMap(v => [v.people, v.hours])].some(n => Number.isNaN(n));

  // A blank ice melt row lists both lines; once either number is typed, only what it bills.
  const iceHours = values.find(v => v.method === "ice_melt")?.hours;
  const iceBlank = !iceHours && !lbs;
  const billingLines = selected.flatMap(m => m !== "ice_melt" ? [t(`snow.methods.long.${m}`)] : [
    ...(iceBlank || iceHours ? [t("snow.services.iceApplication")] : []),
    ...(iceBlank || lbs ? [t("snow.services.icePounds")] : []),
  ]);

  const reset = () => { setCustomerId(""); setPicked(null); setSearch(""); setQ(""); setTeamId(initialTeam); setDrafts({}); setReason(""); };
  const add = useMutation({
    mutationFn: () => snowJson("POST", `/api/snow-events/${eventId}/run-stops`, companyId, {
      customerId,
      teamId: isOurCrew ? null : teamId,
      services: values,
      ...(lbs !== undefined ? { iceMeltLbs: lbs } : {}),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    }),
    onSuccess: () => {
      invalidateStorm(queryClient);
      toast({ title: t("snow.run.stopAdded") });
      const tid = isOurCrew ? null : teamId; reset(); onOpenChange(false); onAdded?.(tid);
    },
    onError: (e: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(e), variant: "destructive" }),
  });
  const ok = Boolean(ready && selected.length && numbersOk && (logMode || reason.trim()));
  const numberField = (m: TeamMethod, field: keyof ServiceEntry, label: string, step: number) => (
    <div>
      <Label className="text-[11px] text-muted-foreground" htmlFor={`one-off-${field}-${m}`}>{label}</Label>
      <Input id={`one-off-${field}-${m}`} type="number" min={field === "people" ? 1 : 0} step={step}
        max={field === "lbs" ? 100000 : 99} placeholder={field === "people" ? "1" : ""} className="h-8 text-sm tabular-nums"
        value={entry(m)[field] ?? ""} onChange={e => setEntry(m, { [field]: e.target.value })}
        data-testid={`input-one-off-${field}-${m}`} />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={o => { if (o) setTeamId(defaultTeamId ?? (logMode ? OUR_CREW_TEAM_ID : teamId)); onOpenChange(o); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{logMode ? t("snow.steps.addServicedProperty") : t("snow.run.oneOffTitle")}</DialogTitle>
          <DialogDescription>{logMode ? t("snow.steps.addServicedDesc") : t("snow.run.oneOffDesc")}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (ok) add.mutate(); }}>
          <div>
            <Label>{t("snow.run.property")}</Label>
            {picked ? (
              <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm" data-testid="text-one-off-picked">
                <span><b>{picked.name}</b>{picked.city ? <span className="text-muted-foreground"> &middot; {picked.city}</span> : null}</span>
                <Button type="button" variant="ghost" size="sm" onClick={() => { setPicked(null); setCustomerId(""); }}>{t("snow.run.change")}</Button>
              </div>
            ) : (
              <>
                <Input value={search} onChange={e => setSearch(e.target.value)} placeholder={t("snow.run.searchProperty")} data-testid="input-one-off-search" />
                <div className="mt-1 max-h-48 overflow-y-auto rounded-md border empty:hidden">
                  {q.length < 2 ? null
                    : results.isLoading ? <div className="p-2 space-y-1">{[1, 2].map(i => <Skeleton key={i} className="h-6" />)}</div>
                    : results.isError ? (
                      <div className="flex items-center gap-2 p-2 text-sm text-destructive">{t("snow.run.searchFailed")}
                        <Button type="button" variant="outline" size="sm" onClick={() => results.refetch()}>{t("snow.shell.retry")}</Button></div>
                    ) : !customers.length ? <div className="p-2 text-sm text-muted-foreground">{t("snow.noMatchingProperties")}</div>
                    : customers.map(c => (
                      <button type="button" key={c.id} className="block w-full px-3 py-1.5 text-left text-sm hover:bg-muted"
                        onClick={() => { setPicked(c); setCustomerId(c.id); }} data-testid={`option-one-off-${c.id}`}>
                        {c.name}{c.city ? <span className="text-muted-foreground"> &middot; {c.city}</span> : null}
                      </button>
                    ))}
                </div>
              </>
            )}
          </div>
          <div>
            <Label>{logMode ? t("snow.steps.doneBy") : t("snow.run.team")}</Label>
            <Select value={teamId} onValueChange={setTeamId}>
              <SelectTrigger data-testid="select-one-off-team"><SelectValue placeholder={t("snow.run.pickTeam")} /></SelectTrigger>
              <SelectContent>
                {logMode && <SelectItem value={OUR_CREW_TEAM_ID}>{t("snow.steps.ourCrew")}</SelectItem>}
                {seasonTeams.map(x => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <fieldset data-testid="one-off-services">
            <legend className="text-sm font-medium">{t("snow.services.label")}</legend>
            {!ready ? <p className="text-xs text-muted-foreground mt-1">{t("snow.services.pickFirst")}</p> : (
              <>
                <div className="flex flex-wrap gap-x-4 gap-y-2 mt-1.5">
                  {methods.map(m => (
                    <label key={m} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input type="checkbox" checked={selected.includes(m)} onChange={e => toggle(m, e.target.checked)}
                        data-testid={`checkbox-one-off-${m}`} />
                      {t(`snow.methods.long.${m}`)}
                    </label>
                  ))}
                </div>
                {logMode && selected.map(m => (
                  <div key={m} className="mt-2 grid grid-cols-3 gap-2 items-end" data-testid={`row-one-off-${m}`}>
                    <div className="pb-1.5"><MethodChip method={m} /></div>
                    {m === "hand" && numberField(m, "people", t("snow.steps.people"), 1)}
                    {numberField(m, "hours", t(m === "ice_melt" ? "snow.services.appHours" : "snow.steps.hoursOnSite"), 0.25)}
                    {m === "ice_melt" && numberField(m, "lbs", t("snow.services.pounds"), 10)}
                  </div>
                ))}
                {logMode && canBill && billingLines.length > 0 && (
                  <p className="text-xs text-muted-foreground mt-2" data-testid="text-one-off-billing-lines">
                    {t("snow.services.willCreate", { count: billingLines.length, names: billingLines.join(", ") })}
                  </p>
                )}
              </>
            )}
          </fieldset>
          <div>
            <Label>{logMode ? t("snow.steps.reasonOptional") : t("snow.run.reason")}</Label>
            <Input
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder={logMode ? t("snow.steps.reasonOptionalPlaceholder") : t("snow.run.reasonPlaceholder")}
              data-testid="input-one-off-reason"
            />
          </div>
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!ok || add.isPending} data-testid="button-confirm-one-off">{add.isPending ? t("common.saving") : t("snow.run.addStop")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
