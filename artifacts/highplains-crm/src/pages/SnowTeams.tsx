import { equipmentDescription } from "@/lib/equipmentPresentation";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Users, Plus, Pencil, AlertTriangle, Copy } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { SnowSeasonPicker } from "@/components/snow/SnowSeasonPicker";
import { SeasonEquipmentFields } from "@/components/snow/SeasonEquipmentFields";
import { MethodChip, teamColor } from "@/components/snow/teamBits";
import {
  SNOW_QUERY_OPTIONS, TEAM_COLORS, TEAM_METHODS, apiErrorText, canEditSnow, emptySeasonEquipmentDraft, invalidateSnowRoster, isSnowRole,
  seasonEquipmentPayload, seasonEquipmentProblem, shortDate, snowEquipmentKey, snowJson, snowPeopleKey, snowTeamsKey, seasonEquipmentKey,
  subcontractorsKey, teamAssignments, teamEquipmentChoices, teamPayload, displacedLeaderTeams, replacementCandidates, leaderReplacementsPayload, useSnowSeason, withSeason,
  type SeasonEquipmentDraft, type SnowEquipmentItem, type SnowPerson, type SnowSeasonEquipmentRow, type SnowTeam, type SnowTeamWarning,
  type SubcontractorRow, type TeamDraft, type TeamMethod,
} from "@/lib/snow";

type Scope = { companyId: string; seasonId: string; seasonName: string };
const scopeId = (s: { companyId?: string | null; seasonId?: string | null } | null) => `${s?.companyId ?? ""}|${s?.seasonId ?? ""}`;

const emptyTeam = (n: number): TeamDraft => ({
  name: "", color: TEAM_COLORS[n % TEAM_COLORS.length], kind: "crew", leaderPersonId: "", subcontractorId: "", methods: ["hand"],
  personIds: [], equipmentIds: [], seasonEquipmentIds: [],
});
const draftFrom = (tm: SnowTeam): TeamDraft => ({
  name: tm.name, color: tm.color ?? TEAM_COLORS[0], kind: tm.kind, leaderPersonId: tm.leaderPersonId ?? "", subcontractorId: tm.subcontractorId ?? "",
  methods: [...tm.methods], personIds: tm.members.map(m => m.id),
  equipmentIds: tm.equipment.flatMap(e => (e.equipmentId ? [e.equipmentId] : [])),
  seasonEquipmentIds: tm.equipment.flatMap(e => (e.seasonEquipmentId ? [e.seasonEquipmentId] : [])),
});

export default function SnowTeams() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const canEdit = canEditSnow(user);
  const { data: seasonData, companyId, param } = useSnowSeason();
  const season = seasonData?.season ?? null;
  const seasonId = season?.id ?? null;
  const currentScope = useRef("");
  currentScope.current = scopeId({ companyId, seasonId });

  const teamsQ = useQuery<SnowTeam[]>({
    queryKey: snowTeamsKey(companyId, seasonId),
    queryFn: () => snowJson("GET", `/api/snow/teams?season=${encodeURIComponent(seasonId!)}`, companyId),
    enabled: !!companyId && !!seasonId, ...SNOW_QUERY_OPTIONS,
  });
  const peopleQ = useQuery<SnowPerson[]>({
    queryKey: snowPeopleKey(companyId, seasonId),
    queryFn: () => snowJson("GET", `/api/snow/people?season=${encodeURIComponent(seasonId!)}`, companyId),
    enabled: !!companyId && !!seasonId, ...SNOW_QUERY_OPTIONS,
  });
  const eqQ = useQuery<SnowEquipmentItem[]>({
    queryKey: snowEquipmentKey(companyId),
    queryFn: () => snowJson("GET", "/api/snow/equipment", companyId),
    enabled: !!companyId, ...SNOW_QUERY_OPTIONS,
  });
  const seQ = useQuery<SnowSeasonEquipmentRow[]>({
    queryKey: seasonEquipmentKey(companyId, seasonId),
    queryFn: () => snowJson("GET", `/api/snow/season-equipment?season=${encodeURIComponent(seasonId!)}`, companyId),
    enabled: !!companyId && !!seasonId, ...SNOW_QUERY_OPTIONS,
  });
  // Admin/office directory only; field managers never call it.
  const subsQ = useQuery<SubcontractorRow[]>({
    queryKey: subcontractorsKey(companyId),
    queryFn: () => snowJson("GET", "/api/subcontractors", companyId),
    enabled: !!companyId && canEdit, ...SNOW_QUERY_OPTIONS,
  });

  const teams = teamsQ.data ?? [];
  const people = peopleQ.data ?? [];
  const ours = (eqQ.data ?? []).filter(e => !!e.snowRole);
  const extras = seQ.data ?? [];
  const subs = subsQ.data ?? [];
  const assigned = teamAssignments(teamsQ.data);
  const roleLabel = (r: string | null | undefined) => (r && isSnowRole(r) ? t(`snow.roles.${r}`) : "");
  const subName = (id: string | null) => (id ? subs.find(s => s.id === id)?.name ?? teams.find(x => x.subcontractor?.id === id)?.subcontractor?.name ?? null : null);
  const kindLabel = (tm: SnowTeam) => tm.kind === "crew" ? t("snow.teams.kindCrew") : tm.subcontractor?.hasAppLogin ? t("snow.teams.kindSubApp") : t("snow.teams.kindSubPaper");

  const warningText = (tm: SnowTeam, w: SnowTeamWarning) => {
    const name = w.name ?? "";
    switch (w.code) {
      case "missing_plow_truck": return t("snow.teams.warn.missingPlow");
      case "missing_skid_loader": return t("snow.teams.warn.missingSkid");
      case "missing_atv": return t("snow.teams.warn.missingAtv");
      case "equipment_in_repair": return t("snow.teams.warn.inRepair", { name });
      case "equipment_out_of_service": return t("snow.teams.warn.outOfService", { name });
      case "rental_ends_early": {
        const to = tm.equipment.find(e => e.name === w.name && e.ownership === "rental")?.rentalTo;
        return to ? t("snow.teams.warn.rentalEnds", { name, date: shortDate(to) }) : t("snow.teams.warn.rentalEndsNoDate", { name });
      }
      case "insurance_missing": return t("snow.teams.warn.insuranceMissing");
      case "insurance_expired": return t("snow.teams.warn.insuranceExpired");
      case "insurance_expiring": return t("snow.teams.warn.insuranceExpiring", { date: shortDate(tm.subcontractor?.coiExpiresOn) });
      default: return w.code;
    }
  };

  /* ---- Team dialog, bound to the company + season it opened for ---- */
  const [dlg, setDlg] = useState<{ team: SnowTeam | null; scope: Scope } | null>(null);
  const [draft, setDraft] = useState<TeamDraft>(emptyTeam(0));
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quick, setQuick] = useState<SeasonEquipmentDraft>(emptySeasonEquipmentDraft());
  const [quickErr, setQuickErr] = useState<string | null>(null);
  const [picks, setPicks] = useState<Record<string, string>>({});
  useEffect(() => { setDlg(null); setPicks({}); setConfirmDel(false); setErr(null); setQuickOpen(false); }, [companyId, seasonId]);
  const upd = (p: Partial<TeamDraft>) => setDraft(d => ({ ...d, ...p }));
  const openDlg = (team: SnowTeam | null) => {
    if (!companyId || !season) return;
    setDraft(team ? draftFrom(team) : emptyTeam(teams.length)); setPicks({}); setErr(null); setConfirmDel(false);
    setQuickOpen(false); setQuick(emptySeasonEquipmentDraft()); setQuickErr(null);
    setDlg({ team, scope: { companyId, seasonId: season.id, seasonName: season.name } });
  };
  const done = (scope: Scope, msg: string) => {
    invalidateSnowRoster(qc, scope.companyId);
    if (scopeId(scope) !== currentScope.current) return;
    setDlg(null); setConfirmDel(false);
    toast({ title: msg });
  };
  const saveMut = useMutation({
    mutationFn: (v: { scope: Scope; id: string | null; body: unknown }) => {
      const q = `?season=${encodeURIComponent(v.scope.seasonId)}`;
      return v.id
        ? snowJson("PATCH", `/api/snow/teams/${encodeURIComponent(v.id)}${q}`, v.scope.companyId, v.body)
        : snowJson("POST", `/api/snow/teams${q}`, v.scope.companyId, v.body);
    },
    onSuccess: (_r, v) => done(v.scope, t("snow.teams.saved")),
    // A 409 (e.g. taking another crew's leader) is surfaced as-is; nothing is detached silently.
    onError: (e: Error, v) => {
      invalidateSnowRoster(qc, v.scope.companyId);
      setErr(apiErrorText(e));
      toast({ title: t("snow.equip.saveFailed"), description: apiErrorText(e), variant: "destructive" });
    },
  });
  const delMut = useMutation({
    mutationFn: (v: { scope: Scope; id: string }) =>
      snowJson("DELETE", `/api/snow/teams/${encodeURIComponent(v.id)}?season=${encodeURIComponent(v.scope.seasonId)}`, v.scope.companyId),
    onSuccess: (_r, v) => done(v.scope, t("snow.teams.removed")),
    onError: (e: Error) => { setConfirmDel(false); setErr(apiErrorText(e)); toast({ title: t("snow.teams.removeFailed"), description: apiErrorText(e), variant: "destructive" }); },
  });
  const copyMut = useMutation({
    mutationFn: (v: { scope: Pick<Scope, "companyId" | "seasonId"> }) =>
      snowJson<SnowTeam[]>("POST", `/api/snow/teams/copy-forward?season=${encodeURIComponent(v.scope.seasonId)}`, v.scope.companyId),
    onSuccess: (rows, v) => {
      invalidateSnowRoster(qc, v.scope.companyId);
      if (scopeId(v.scope) !== currentScope.current) return;
      toast({ title: rows?.length ? t("snow.teams.copied", { count: rows.length }) : t("snow.teams.copiedNone") });
    },
    onError: (e: Error) => toast({ title: t("snow.teams.copyFailed"), description: apiErrorText(e), variant: "destructive" }),
  });
  const quickMut = useMutation({
    mutationFn: (v: { scope: Scope; body: unknown }) =>
      snowJson<SnowSeasonEquipmentRow>("POST", `/api/snow/season-equipment?season=${encodeURIComponent(v.scope.seasonId)}`, v.scope.companyId, v.body),
    onSuccess: (row, v) => {
      invalidateSnowRoster(qc, v.scope.companyId);
      if (scopeId(v.scope) !== currentScope.current) return;
      if (row?.id) setDraft(d => ({ ...d, seasonEquipmentIds: d.seasonEquipmentIds.includes(row.id) ? d.seasonEquipmentIds : [...d.seasonEquipmentIds, row.id] }));
      setQuick(emptySeasonEquipmentDraft()); setQuickOpen(false); setQuickErr(null);
      toast({ title: t("snow.equip.added") });
    },
    onError: (e: Error) => setQuickErr(apiErrorText(e)),
  });
  const addQuick = () => {
    if (!dlg) return;
    const problem = seasonEquipmentProblem(quick);
    if (problem) return setQuickErr(t(problem));
    setQuickErr(null);
    quickMut.mutate({ scope: dlg.scope, body: seasonEquipmentPayload(quick) });
  };
  const submit = () => {
    if (!dlg) return;
    if (!draft.name.trim()) return setErr(t("snow.teams.nameRequired"));
    if (draft.kind === "crew" && !draft.leaderPersonId) return setErr(t("snow.teams.leaderRequired"));
    if (draft.kind === "subcontractor" && !draft.subcontractorId) return setErr(t("snow.teams.subRequired"));
    const editing = dlg.team?.id ?? null;
    const leaderReplacements = leaderReplacementsPayload(draft, editing, people, picks);
    if (leaderReplacements.length < displacedLeaderTeams(draft, editing, people).length) return setErr(t("snow.teams.replaceRequired"));
    setErr(null);
    saveMut.mutate({ scope: dlg.scope, id: editing, body: { ...teamPayload(draft), leaderReplacements } });
  };
  const toggle = (k: "methods" | "personIds" | "equipmentIds" | "seasonEquipmentIds", v: string, on: boolean) =>
    setDraft(d => ({ ...d, [k]: on ? [...(d[k] as string[]), v] : (d[k] as string[]).filter(x => x !== v) }));

  const editingId = dlg?.team?.id ?? null;
  const onOther = (tm: { id: string; name: string } | undefined | null) => (tm && tm.id !== editingId ? t("snow.teams.onTeam", { name: tm.name }) : "");
  const pickablePeople = people.filter(p => p.isActive || draft.personIds.includes(p.id) || draft.leaderPersonId === p.id);
  const pickableSubs = subs.filter(s => s.isActive || s.id === draft.subcontractorId);
  const pickableOurs = teamEquipmentChoices(eqQ.data ?? [],
    dlg?.team?.equipment.flatMap(item => item.equipmentId ? [item.equipmentId] : []) ?? []);

  /* ---- Pools ---- */
  const poolPeople = people.filter(p => p.isActive && !p.team);
  const poolOurs = ours.filter(e => !assigned.byEquipment.has(e.id));
  const poolExtras = extras.filter(e => !assigned.bySeasonEquipment.has(e.id));
  const loading = teamsQ.isLoading || (canEdit && (peopleQ.isLoading || eqQ.isLoading || seQ.isLoading));
  const showCopy = canEdit && !!seasonId && teamsQ.isSuccess && teams.length === 0;

  const ownTag = (ownership: "owned" | "rental" | "subcontractor", rentalTo: string | null, subId: string | null) =>
    ownership === "rental" ? <Badge className="border-transparent bg-[hsl(var(--est-warn-bg))] text-[hsl(var(--est-warn))] hover:bg-[hsl(var(--est-warn-bg))] text-[10.5px] px-1.5 py-0">{rentalTo ? t("snow.teams.rentalUntil", { date: shortDate(rentalTo) }) : t("snow.equip.rental")}</Badge>
      : ownership === "subcontractor" ? <Badge variant="outline" className="text-[10.5px] px-1.5 py-0">{subName(subId) ? t("snow.equip.subsOwn", { name: subName(subId) }) : t("snow.equip.subcontractorsOwn")}</Badge>
        : null;

  return (
    <div className="space-y-6" data-testid="snow-teams-page">
      <div>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-2">
            <Users className="h-6 w-6 text-primary" />
            <h1 className="text-2xl font-bold tracking-tight" data-testid="text-page-title">{t("snow.teams.title")}</h1>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <SnowSeasonPicker />
            {canEdit && <Button onClick={() => openDlg(null)} disabled={!season} data-testid="button-new-team"><Plus className="w-4 h-4 mr-2" />{t("snow.teams.newTeam")}</Button>}
          </div>
        </div>
        <p className="text-sm text-muted-foreground mt-2">
          {t("snow.teams.intro1")} <Link href={withSeason("/dashboard/snow/people", param)} className="text-primary hover:underline">{t("snow.teams.introPeople")}</Link>{" "}
          {t("snow.teams.intro2")}{" "}
          {canEdit ? <Link href="/dashboard/settings/subcontractors" className="text-primary hover:underline">{t("snow.teams.introSubs")}</Link> : t("snow.teams.introSubs")}{" "}
          {t("snow.teams.intro3")} <Link href={withSeason("/dashboard/snow/equipment", param)} className="text-primary hover:underline">{t("snow.teams.introEquip")}</Link>{" "}
          {t("snow.teams.intro4")}
        </p>
      </div>

      {!seasonId ? (
        <p className="text-sm text-muted-foreground" data-testid="text-pick-season">{t("snow.teams.pickSeasonFirst")}</p>
      ) : loading ? (
        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(300px,1fr))]">{[0, 1, 2].map(i => <Skeleton key={i} className="h-56 rounded-xl" />)}</div>
      ) : teamsQ.isError ? (
        <div className="flex items-center gap-3 text-sm">
          <span className="text-destructive">{t("snow.teams.loadFailed")}</span>
          <Button size="sm" variant="outline" onClick={() => teamsQ.refetch()}>{t("snow.shell.retry")}</Button>
        </div>
      ) : teams.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center text-center py-12 gap-2">
            <Users className="h-10 w-10 text-muted-foreground/50" />
            <p className="font-medium" data-testid="text-teams-empty">{t("snow.shell.teamsEmpty")}</p>
            <p className="text-sm text-muted-foreground max-w-md">{canEdit ? t("snow.teams.emptyBody") : t("snow.shell.teamsEmptyBody")}</p>
            {showCopy && (
              <div className="flex gap-2 mt-2 flex-wrap justify-center">
                <Button variant="outline" disabled={copyMut.isPending} onClick={() => companyId && copyMut.mutate({ scope: { companyId, seasonId } })} data-testid="button-copy-forward">
                  <Copy className="w-4 h-4 mr-2" />{t("snow.teams.copyForward")}
                </Button>
                <Button onClick={() => openDlg(null)} data-testid="button-new-team-empty"><Plus className="w-4 h-4 mr-2" />{t("snow.teams.newTeam")}</Button>
              </div>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(300px,1fr))]">
          {teams.map(tm => {
            const col = teamColor(tm.color);
            const leader = tm.members.find(m => m.id === tm.leaderPersonId);
            const rest = tm.members.filter(m => m.id !== tm.leaderPersonId);
            return (
              <Card key={tm.id} className="border-l-4" style={{ borderLeftColor: col }} data-testid={`card-team-${tm.id}`}>
                <CardHeader className="pb-3 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-base" data-testid={`text-team-name-${tm.id}`}>{tm.name}</span>
                    <span className="flex-1" />
                    <Badge variant="outline">{kindLabel(tm)}</Badge>
                  </div>
                  <div className="flex flex-wrap gap-1">{tm.methods.map(m => <MethodChip key={m} method={m} />)}</div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <div className="text-xs text-muted-foreground mb-1">{tm.kind === "crew" ? t("snow.teams.people") : t("snow.teams.contact")}</div>
                    <div className="flex flex-wrap gap-1">
                      {tm.kind === "crew" ? (
                        <>
                          {leader && <span className="rounded-full border px-2 py-px text-xs font-semibold bg-background" style={{ borderColor: col }}>{leader.name}</span>}
                          {rest.map(m => <span key={m.id} className="rounded-full border px-2 py-px text-xs bg-background">{m.name}</span>)}
                        </>
                      ) : tm.subcontractor ? (
                        <span className="rounded-full border px-2 py-px text-xs font-semibold bg-background" style={{ borderColor: col }}>{tm.subcontractor.name}</span>
                      ) : null}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground mb-1">{t("snow.teams.equipment")}</div>
                    {tm.equipment.length === 0 ? <div className="text-sm text-muted-foreground">{t("snow.teams.none")}</div> : tm.equipment.map(e => {
                      const bad = e.ownership === "owned" && e.status !== "active";
                      return (
                        <div key={e.id} className="flex justify-between gap-2 text-[13px] py-1 border-b border-dashed last:border-0">
                          <div>
                            <span className="flex items-center gap-1.5 flex-wrap">{e.name} {ownTag(e.ownership, e.rentalTo, extras.find(x => x.id === e.seasonEquipmentId)?.subcontractorId ?? tm.subcontractorId)}</span>
                            {e.ownership === "owned" && equipmentDescription(e) && <div className="text-xs text-muted-foreground">{equipmentDescription(e)}</div>}
                          </div>
                          <span className={`text-xs ${bad ? "text-destructive font-semibold" : "text-muted-foreground"}`}>
                            {roleLabel(e.snowRole)}{bad ? ` · ${t(`snow.equip.statusOther.${e.status}`, { defaultValue: e.status })}` : ""}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {tm.warnings.map((w, i) => (
                    <div key={`${w.code}-${i}`} className="flex items-center gap-1 text-xs text-destructive" data-testid={`warning-${tm.id}-${w.code}`}>
                      <AlertTriangle className="h-4 w-4 shrink-0" />{warningText(tm, w)}
                    </div>
                  ))}
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">{t("snow.teams.properties", { count: tm.propertyCount ?? 0 })}</span>
                    {canEdit && <Button variant="outline" size="sm" onClick={() => openDlg(tm)} data-testid={`button-edit-team-${tm.id}`}><Pencil className="h-4 w-4 mr-1.5" />{t("snow.equip.edit")}</Button>}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {seasonId && !teamsQ.isError && (
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
          <Card>
            <CardHeader><CardTitle className="text-lg">{t("snow.teams.notOnTeam")}</CardTitle></CardHeader>
            <CardContent>
              {peopleQ.isLoading || teamsQ.isLoading ? <Skeleton className="h-8" /> : peopleQ.isError ? (
                <div className="flex items-center gap-3 text-sm"><span className="text-destructive">{t("snow.people.loadFailed")}</span><Button size="sm" variant="outline" onClick={() => peopleQ.refetch()}>{t("snow.shell.retry")}</Button></div>
              ) : poolPeople.length === 0 ? <p className="text-sm text-muted-foreground">{t("snow.teams.everyoneAssigned")}</p> : (
                <div className="flex flex-wrap gap-1" data-testid="pool-people">{poolPeople.map(p => <span key={p.id} className="rounded-full border px-2 py-px text-xs bg-background">{p.name}</span>)}</div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="text-lg">{t("snow.teams.equipNotOnTeam")}</CardTitle></CardHeader>
            <CardContent>
              {eqQ.isLoading || seQ.isLoading || teamsQ.isLoading ? <Skeleton className="h-8" /> : eqQ.isError || seQ.isError ? (
                <div className="flex items-center gap-3 text-sm"><span className="text-destructive">{t("snow.equip.loadFailed")}</span><Button size="sm" variant="outline" onClick={() => { void eqQ.refetch(); void seQ.refetch(); }}>{t("snow.shell.retry")}</Button></div>
              ) : poolOurs.length + poolExtras.length === 0 ? <p className="text-sm text-muted-foreground">{t("snow.teams.everyVehicle")}</p> : (
                <div data-testid="pool-equipment">
                  {poolOurs.map(e => <div key={e.id} className="flex justify-between text-[13px] py-1 border-b border-dashed last:border-0"><div>{e.name}{equipmentDescription(e) && <div className="text-xs text-muted-foreground">{equipmentDescription(e)}</div>}</div><span className="text-xs text-muted-foreground">{roleLabel(e.snowRole)}</span></div>)}
                  {poolExtras.map(e => <div key={e.id} className="flex justify-between text-[13px] py-1 border-b border-dashed last:border-0"><span>{e.name}</span><span className="text-xs text-muted-foreground">{roleLabel(e.snowRole)}</span></div>)}
                </div>
              )}
              <p className="text-xs text-muted-foreground mt-2.5">{t("snow.teams.manageOn")} <Link href={withSeason("/dashboard/snow/equipment", param)} className="text-primary hover:underline">{t("snow.teams.manageLink")}</Link>.</p>
            </CardContent>
          </Card>
        </div>
      )}

      <Dialog open={!!dlg} onOpenChange={o => { if (!o) setDlg(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="dialog-team">
          <DialogHeader>
            <DialogTitle>{dlg?.team ? t("snow.teams.dlgEdit") : t("snow.teams.dlgNew")}</DialogTitle>
            <DialogDescription>{t("snow.teams.dlgDesc", { season: dlg?.scope.seasonName ?? "" })}</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); submit(); }}>
            <div className="grid grid-cols-[1fr_auto] gap-3 items-end">
              <div className="space-y-1.5">
                <Label htmlFor="tm-name">{t("snow.teams.teamName")}</Label>
                <Input id="tm-name" value={draft.name} onChange={e => upd({ name: e.target.value })} data-testid="input-team-name" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tm-color">{t("snow.teams.color")}</Label>
                <Input id="tm-color" type="color" className="w-14 p-1 h-9" value={draft.color} onChange={e => upd({ color: e.target.value })} data-testid="input-team-color" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>{t("snow.teams.who")}</Label>
              <Select value={draft.kind} onValueChange={v => upd({ kind: v as TeamDraft["kind"] })}>
                <SelectTrigger data-testid="select-team-kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="crew">{t("snow.teams.ourCrew")}</SelectItem>
                  <SelectItem value="subcontractor">{t("snow.equip.subcontractor")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {draft.kind === "crew" ? (
              <>
                <div className="space-y-1.5">
                  <Label>{t("snow.teams.leader")}</Label>
                  <Select value={draft.leaderPersonId} onValueChange={v => upd({ leaderPersonId: v })}>
                    <SelectTrigger data-testid="select-team-leader"><SelectValue placeholder={t("snow.teams.pickLeader")} /></SelectTrigger>
                    <SelectContent>
                      {pickablePeople.map(p => <SelectItem key={p.id} value={p.id}>{p.name}{onOther(p.team) ? ` · ${onOther(p.team)}` : ""}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>{t("snow.teams.peopleFrom")}</Label>
                  {pickablePeople.length === 0 ? <p className="text-sm text-muted-foreground">{t("snow.teams.noPeople")}</p> : (
                    <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                      {pickablePeople.map(p => {
                        const isLeader = draft.leaderPersonId === p.id;
                        const leadsOther = !!p.team && p.team.id !== editingId && p.team.leaderPersonId === p.id;
                        return (
                          <label key={p.id} className="flex items-center gap-1.5 text-sm">
                            <Checkbox checked={isLeader || draft.personIds.includes(p.id)} disabled={isLeader} onCheckedChange={v => toggle("personIds", p.id, v === true)} data-testid={`check-team-person-${p.id}`} />
                            {p.name}
                            <span className="text-xs text-muted-foreground">
                              {p.roles[0] ? t(`snow.people.roleNames.${p.roles[0]}`) : ""}{onOther(p.team) ? ` · ${onOther(p.team)}` : ""}{leadsOther ? ` (${t("snow.teams.leaderShort")})` : ""}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="space-y-1.5">
                <Label>{t("snow.teams.subFrom")}</Label>
                <Select value={draft.subcontractorId} onValueChange={v => upd({ subcontractorId: v })} disabled={!subsQ.data}>
                  <SelectTrigger data-testid="select-team-sub"><SelectValue placeholder={t("snow.equip.pickSub")} /></SelectTrigger>
                  <SelectContent>
                    {pickableSubs.map(s => <SelectItem key={s.id} value={s.id}>{s.name} · {s.hasAppLogin ? t("snow.teams.hasLogin") : t("snow.teams.noLogin")}</SelectItem>)}
                  </SelectContent>
                </Select>
                {subsQ.isSuccess && pickableSubs.length === 0 && <p className="text-xs text-muted-foreground">{t("snow.equip.noSubs")}</p>}
              </div>
            )}
            <div className="space-y-1.5">
              <Label>{t("snow.teams.services")}</Label>
              <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                {TEAM_METHODS.map(m => (
                  <label key={m} className="flex items-center gap-1.5 text-sm">
                    <Checkbox checked={draft.methods.includes(m)} onCheckedChange={v => toggle("methods", m, v === true)} data-testid={`check-team-method-${m}`} />
                    {t(`snow.methods.long.${m}`)}
                  </label>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>{t("snow.teams.equipFrom")}</Label>
              {pickableOurs.length + extras.length === 0 ? <p className="text-sm text-muted-foreground">{t("snow.teams.noEquipment")}</p> : (
                <div>
                  {pickableOurs.map(e => {
                    return (
                      <label key={e.id} className="flex items-center gap-1.5 text-sm py-0.5 flex-wrap">
                        <Checkbox checked={draft.equipmentIds.includes(e.id)} disabled={!e.snowRole && !draft.equipmentIds.includes(e.id)}
                          onCheckedChange={v => toggle("equipmentIds", e.id, v === true)} data-testid={`check-team-equipment-${e.id}`} />
                        <span>{e.name}{equipmentDescription(e) && <span className="block text-xs text-muted-foreground">{equipmentDescription(e)}</span>}</span>
                        <span className="text-xs text-muted-foreground">
                          {roleLabel(e.snowRole)}{e.status !== "active" ? ` · ${t(`snow.equip.statusOther.${e.status}`, { defaultValue: e.status })}` : ""}{onOther(assigned.byEquipment.get(e.id)) ? ` · ${onOther(assigned.byEquipment.get(e.id))}` : ""}
                        </span>
                        {!e.snowRole && <span className="text-xs text-destructive">{t("snow.teams.roleRemoved")}</span>}
                      </label>
                    );
                  })}
                  {extras.map(e => (
                    <label key={e.id} className="flex items-center gap-1.5 text-sm py-0.5 flex-wrap">
                      <Checkbox checked={draft.seasonEquipmentIds.includes(e.id)} onCheckedChange={v => toggle("seasonEquipmentIds", e.id, v === true)} data-testid={`check-team-season-equipment-${e.id}`} />
                      {e.name} {ownTag(e.ownership, e.rentalTo, e.subcontractorId)}
                      <span className="text-xs text-muted-foreground">
                        {roleLabel(e.snowRole)}{onOther(assigned.bySeasonEquipment.get(e.id)) ? ` · ${onOther(assigned.bySeasonEquipment.get(e.id))}` : ""}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setQuickOpen(o => !o)} data-testid="button-quick-equipment">
                <Plus className="w-4 h-4 mr-1.5" />{t("snow.teams.quickAdd")}
              </Button>
              {quickOpen && (
                <div className="rounded-xl border bg-background p-3 mt-2 space-y-2" data-testid="panel-quick-equipment">
                  <SeasonEquipmentFields idPrefix="qe" draft={quick} onChange={p => setQuick(d => ({ ...d, ...p }))} subs={subs.filter(s => s.isActive || s.id === quick.subcontractorId)} subsEnabled={!!subsQ.data} />
                  {quickErr && <p className="text-sm text-destructive" data-testid="text-quick-error">{quickErr}</p>}
                  <div className="flex justify-end">
                    <Button type="button" size="sm" disabled={quickMut.isPending} onClick={addQuick} data-testid="button-quick-add">{t("snow.teams.quickAddSubmit")}</Button>
                  </div>
                </div>
              )}
            </div>
            {draft.kind === "crew" && displacedLeaderTeams(draft, editingId, people).map(tm => {
              const cands = replacementCandidates(tm.id, draft, editingId, people, picks);
              const pick = cands.some(p => p.id === picks[tm.id]) ? picks[tm.id] : "";
              return (
                <div key={tm.id} className="space-y-1.5 rounded-xl border border-[hsl(var(--est-warn))] bg-[hsl(var(--est-warn-bg))] p-3" data-testid={`replace-leader-${tm.id}`}>
                  <Label className="flex items-center gap-1.5"><AlertTriangle className="h-4 w-4 shrink-0" />{t("snow.teams.replaceTitle", { team: tm.name })}</Label>
                  <p className="text-xs text-muted-foreground">{t("snow.teams.replaceReason", { team: tm.name, name: people.find(p => p.id === tm.leaderPersonId)?.name ?? "" })}</p>
                  <Select value={pick} onValueChange={v => setPicks(x => ({ ...x, [tm.id]: v }))}>
                    <SelectTrigger data-testid={`select-replace-leader-${tm.id}`}><SelectValue placeholder={t("snow.teams.replacePick")} /></SelectTrigger>
                    <SelectContent>
                      {cands.map(p => <SelectItem key={p.id} value={p.id}>{p.name} · {p.team ? t("snow.teams.onTeam", { name: p.team.name }) : t("snow.teams.notOnTeam")}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {cands.length === 0 && <p className="text-xs text-destructive">{t("snow.teams.replaceNone")}</p>}
                </div>
              );
            })}
            <p className="text-xs text-muted-foreground">{t("snow.teams.movesNote")}</p>
            {err && <p className="text-sm text-destructive" data-testid="text-team-error">{err}</p>}
            <DialogFooter className="flex-row justify-between sm:justify-between gap-2 pt-2">
              {dlg?.team ? (
                <Button type="button" variant="outline" className="text-destructive" onClick={() => setConfirmDel(true)} data-testid="button-remove-team">{t("snow.equip.remove")}</Button>
              ) : <span />}
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setDlg(null)}>{t("snow.equip.cancel")}</Button>
                <Button type="submit" disabled={saveMut.isPending} data-testid="button-save-team">{t("snow.equip.save")}</Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDel && !!dlg?.team} onOpenChange={setConfirmDel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("snow.teams.removeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("snow.teams.removeBody", { name: dlg?.team?.name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("snow.equip.cancel")}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground" disabled={delMut.isPending}
              onClick={e => { e.preventDefault(); if (dlg?.team) delMut.mutate({ scope: dlg.scope, id: dlg.team.id }); }} data-testid="button-confirm-remove-team">
              {t("snow.equip.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
