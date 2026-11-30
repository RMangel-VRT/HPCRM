import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRound, Plus, Pencil } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { SnowSeasonPicker } from "@/components/snow/SnowSeasonPicker";
import { TeamCell } from "@/components/snow/teamBits";
import {
  PERSON_ROLES, SNOW_QUERY_OPTIONS, apiErrorText, canEditSnow, invalidateSnowRoster, snowJson, snowPeopleKey, teamMembersKey, useSnowSeason,
  type PersonRole, type SnowPerson, type TeamMember,
} from "@/lib/snow";

const NONE = "__none__";
type Scope = { companyId: string };
interface Draft { name: string; phone: string; roles: PersonRole[]; userId: string; isActive: boolean }
const emptyDraft = (): Draft => ({ name: "", phone: "", roles: ["shoveler"], userId: "", isActive: true });

export default function SnowPeople() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const canEdit = canEditSnow(user);
  const { data: seasonData, companyId } = useSnowSeason();
  const season = seasonData?.season ?? null;
  const seasonId = season?.id ?? null;
  const currentCompany = useRef<string | null>(null);
  currentCompany.current = companyId;

  const peopleQ = useQuery<SnowPerson[]>({
    queryKey: snowPeopleKey(companyId, seasonId),
    queryFn: () => snowJson("GET", seasonId ? `/api/snow/people?season=${encodeURIComponent(seasonId)}` : "/api/snow/people", companyId),
    enabled: !!companyId,
    ...SNOW_QUERY_OPTIONS,
  });
  const usersQ = useQuery<TeamMember[]>({
    queryKey: teamMembersKey(companyId),
    queryFn: () => snowJson("GET", "/api/team-members", companyId),
    enabled: !!companyId && canEdit,
    ...SNOW_QUERY_OPTIONS,
  });

  const [dlg, setDlg] = useState<{ row: SnowPerson | null; scope: Scope } | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  useEffect(() => { setDlg(null); setConfirmDel(false); }, [companyId]);
  const upd = (p: Partial<Draft>) => setDraft(d => ({ ...d, ...p }));
  const openDlg = (row: SnowPerson | null) => {
    if (!companyId) return;
    setDraft(row ? { name: row.name, phone: row.phone ?? "", roles: [...row.roles], userId: row.userId ?? "", isActive: row.isActive } : emptyDraft());
    setErr(null); setConfirmDel(false);
    setDlg({ row, scope: { companyId } });
  };
  const done = (scope: Scope, msg: string) => {
    invalidateSnowRoster(qc, scope.companyId);
    if (scope.companyId !== currentCompany.current) return;
    setDlg(null); setConfirmDel(false);
    toast({ title: msg });
  };
  const saveMut = useMutation({
    mutationFn: (v: { scope: Scope; id: string | null; body: unknown }) => v.id
      ? snowJson("PATCH", `/api/snow/people/${encodeURIComponent(v.id)}`, v.scope.companyId, v.body)
      : snowJson("POST", "/api/snow/people", v.scope.companyId, v.body),
    onSuccess: (_r, v) => done(v.scope, v.id ? t("snow.people.saved") : t("snow.people.added")),
    onError: (e: Error) => { setErr(apiErrorText(e)); toast({ title: t("snow.equip.saveFailed"), description: apiErrorText(e), variant: "destructive" }); },
  });
  const delMut = useMutation({
    mutationFn: (v: { scope: Scope; id: string }) => snowJson("DELETE", `/api/snow/people/${encodeURIComponent(v.id)}`, v.scope.companyId),
    onSuccess: (_r, v) => done(v.scope, t("snow.people.removed")),
    onError: (e: Error) => { setConfirmDel(false); setErr(apiErrorText(e)); toast({ title: t("snow.people.removeFailed"), description: apiErrorText(e), variant: "destructive" }); },
  });
  const submit = () => {
    if (!dlg) return;
    if (!draft.name.trim()) return setErr(t("snow.people.nameRequired"));
    setErr(null);
    saveMut.mutate({
      scope: dlg.scope, id: dlg.row?.id ?? null,
      body: { name: draft.name.trim(), phone: draft.phone.trim() || null, roles: PERSON_ROLES.filter(r => draft.roles.includes(r)), userId: draft.userId || null, isActive: draft.isActive },
    });
  };
  const toggleRole = (r: PersonRole, on: boolean) => upd({ roles: on ? [...draft.roles, r] : draft.roles.filter(x => x !== r) });

  const people = peopleQ.data ?? [];
  const pool = people.filter(p => p.isActive && !p.team).length;
  const takenUsers = new Set(people.filter(p => p.userId && p.id !== dlg?.row?.id).map(p => p.userId));

  return (
    <div className="space-y-6" data-testid="snow-people-page">
      <div>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-2">
            <UserRound className="h-6 w-6 text-primary" />
            <h1 className="text-2xl font-bold tracking-tight" data-testid="text-page-title">{t("snow.people.title")}</h1>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <SnowSeasonPicker />
            {canEdit && <Button onClick={() => openDlg(null)} data-testid="button-add-person"><Plus className="w-4 h-4 mr-2" />{t("snow.people.add")}</Button>}
          </div>
        </div>
        <p className="text-sm text-muted-foreground mt-2">
          {t("snow.people.intro")}{" "}
          {canEdit ? <Link href="/dashboard/settings/subcontractors" className="text-primary hover:underline">{t("snow.people.introLink")}</Link> : t("snow.people.introLink")}.
        </p>
      </div>

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        {PERSON_ROLES.map(r => (
          <Card key={r}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">{t(`snow.people.rolesPlural.${r}`)}</CardTitle>
            </CardHeader>
            <CardContent>
              {peopleQ.isLoading ? <Skeleton className="h-8 w-10" /> : <div className="text-2xl font-bold tabular-nums" data-testid={`stat-${r}`}>{people.filter(p => p.roles.includes(r)).length}</div>}
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
          <CardTitle className="text-xl">{season ? t("snow.people.seasonTitle", { season: season.name }) : t("snow.people.rosterTitle")}</CardTitle>
          {seasonId && !peopleQ.isLoading && <span className="text-sm text-muted-foreground" data-testid="text-pool-count">{t("snow.people.poolCount", { count: pool })}</span>}
        </CardHeader>
        <CardContent>
          {peopleQ.isLoading ? (
            <div className="space-y-2">{[0, 1, 2].map(i => <Skeleton key={i} className="h-10" />)}</div>
          ) : peopleQ.isError ? (
            <div className="flex items-center gap-3 text-sm">
              <span className="text-destructive">{t("snow.people.loadFailed")}</span>
              <Button size="sm" variant="outline" onClick={() => peopleQ.refetch()}>{t("snow.shell.retry")}</Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("snow.people.name")}</TableHead>
                    <TableHead>{t("snow.people.roles")}</TableHead>
                    <TableHead>{t("snow.people.login")}</TableHead>
                    <TableHead>{t("snow.people.team")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {people.length === 0 ? (
                    <TableRow><TableCell colSpan={5} className="text-muted-foreground" data-testid="text-no-people">{t("snow.people.empty")}</TableCell></TableRow>
                  ) : people.map(p => (
                    <TableRow key={p.id} data-testid={`row-person-${p.id}`} className={p.isActive ? undefined : "opacity-60"}>
                      <TableCell className="font-semibold">
                        {p.name}
                        {!p.isActive && <span className="ml-2 text-xs font-normal text-muted-foreground">{t("snow.people.inactive")}</span>}
                        {p.phone && <div className="text-xs font-normal text-muted-foreground">{p.phone}</div>}
                      </TableCell>
                      <TableCell><div className="flex flex-wrap gap-1">{p.roles.map(r => <Badge key={r} variant="outline" className="text-[11px]">{t(`snow.people.roleNames.${r}`)}</Badge>)}</div></TableCell>
                      <TableCell>{p.userId ? <Badge variant="secondary">{t("snow.people.linked")}</Badge> : <span className="text-sm text-muted-foreground">{t("snow.people.noLogin")}</span>}</TableCell>
                      <TableCell>
                        {!seasonId ? <span className="text-sm text-muted-foreground">{t("snow.people.pickSeason")}</span> : (
                          <>
                            <TeamCell team={p.team} testId={`team-person-${p.id}`} />
                            {p.team?.leaderPersonId === p.id && <span className="text-xs text-muted-foreground"> {t("snow.people.leader")}</span>}
                          </>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {canEdit && (
                          <Button variant="ghost" size="icon" aria-label={t("snow.equip.edit")} onClick={() => openDlg(p)} data-testid={`button-edit-person-${p.id}`}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!dlg} onOpenChange={o => { if (!o) setDlg(null); }}>
        <DialogContent className="max-w-lg" data-testid="dialog-person">
          <DialogHeader>
            <DialogTitle>{dlg?.row ? t("snow.people.dlgEdit") : t("snow.people.dlgAdd")}</DialogTitle>
            <DialogDescription>{t("snow.people.dlgDesc")}</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); submit(); }}>
            <div className="space-y-1.5">
              <Label htmlFor="sp-name">{t("snow.people.name")}</Label>
              <Input id="sp-name" value={draft.name} onChange={e => upd({ name: e.target.value })} data-testid="input-person-name" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sp-phone">{t("snow.people.phone")}</Label>
              <Input id="sp-phone" inputMode="tel" value={draft.phone} onChange={e => upd({ phone: e.target.value })} data-testid="input-person-phone" />
            </div>
            <div className="space-y-1.5">
              <Label>{t("snow.people.roles")}</Label>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {PERSON_ROLES.map(r => (
                  <label key={r} className="flex items-center gap-1.5 text-sm">
                    <Checkbox checked={draft.roles.includes(r)} onCheckedChange={v => toggleRole(r, v === true)} data-testid={`check-person-role-${r}`} />
                    {t(`snow.people.roleNames.${r}`)}
                  </label>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>{t("snow.people.crmUser")}</Label>
              <Select value={draft.userId || NONE} onValueChange={v => upd({ userId: v === NONE ? "" : v })}>
                <SelectTrigger data-testid="select-person-user"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{t("snow.people.noLoginOption")}</SelectItem>
                  {(usersQ.data ?? []).map(u => (
                    <SelectItem key={u.id} value={u.id} disabled={takenUsers.has(u.id)}>
                      {u.name}{takenUsers.has(u.id) ? ` · ${t("snow.people.userTaken")}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {usersQ.isError && <p className="text-xs text-destructive">{t("snow.people.usersFailed")}</p>}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={draft.isActive} onCheckedChange={v => upd({ isActive: v === true })} data-testid="check-person-active" />
              {t("snow.people.active")}
            </label>
            {err && <p className="text-sm text-destructive" data-testid="text-person-error">{err}</p>}
            <DialogFooter className="flex-row justify-between sm:justify-between gap-2 pt-2">
              {dlg?.row ? (
                <Button type="button" variant="outline" className="text-destructive" onClick={() => setConfirmDel(true)} data-testid="button-remove-person">{t("snow.equip.remove")}</Button>
              ) : <span />}
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setDlg(null)}>{t("snow.equip.cancel")}</Button>
                <Button type="submit" disabled={saveMut.isPending} data-testid="button-save-person">{t("snow.equip.save")}</Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDel && !!dlg?.row} onOpenChange={setConfirmDel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("snow.people.removeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("snow.people.removeBody", { name: dlg?.row?.name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("snow.equip.cancel")}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground" disabled={delMut.isPending}
              onClick={e => { e.preventDefault(); if (dlg?.row) delMut.mutate({ scope: dlg.scope, id: dlg.row.id }); }} data-testid="button-confirm-remove-person">
              {t("snow.equip.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
