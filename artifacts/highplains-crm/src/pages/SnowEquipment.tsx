import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Truck, Plus, Pencil } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import {
  SNOW_QUERY_OPTIONS, SNOW_ROLES, canEditSnow, invalidateEquipmentProjections, endsBeforeSeason, isSnowRole, seasonEquipmentKey, seasonEquipmentPayload, shortDate, snowEquipmentKey, snowJson,
  useSnowSeason, type SeasonEquipmentDraft, type SnowEquipmentItem, type SnowRole, type SnowSeasonEquipmentRow,
} from "@/lib/snow";

const NONE = "__none__";
const WARN = "border-transparent bg-[hsl(var(--est-warn-bg))] text-[hsl(var(--est-warn))] hover:bg-[hsl(var(--est-warn-bg))]";

type Scope = { companyId: string; seasonId: string; seasonName: string };
const scopeId = (s: { companyId?: string | null; seasonId?: string | null } | null) => `${s?.companyId ?? ""}|${s?.seasonId ?? ""}`;

const emptyDraft = (): SeasonEquipmentDraft => ({
  name: "", makeModel: "", snowRole: "", ownership: "rental", rentalVendor: "", rentalRate: "", rentalFrom: "", rentalTo: "",
});
const draftFrom = (r: SnowSeasonEquipmentRow): SeasonEquipmentDraft => ({
  name: r.name, makeModel: r.makeModel ?? "", snowRole: r.snowRole, ownership: r.ownership,
  rentalVendor: r.rentalVendor ?? "", rentalRate: r.rentalRate ?? "", rentalFrom: r.rentalFrom?.slice(0, 10) ?? "", rentalTo: r.rentalTo?.slice(0, 10) ?? "",
});

export default function SnowEquipment() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const canEdit = canEditSnow(user);
  const { data: seasonData, companyId } = useSnowSeason();
  const season = seasonData?.season ?? null;
  const seasonId = season?.id ?? null;
  const currentScope = useRef("");
  currentScope.current = scopeId({ companyId, seasonId });

  const eqQ = useQuery<SnowEquipmentItem[]>({
    queryKey: snowEquipmentKey(companyId),
    queryFn: () => snowJson("GET", "/api/snow/equipment", companyId),
    enabled: !!companyId,
    ...SNOW_QUERY_OPTIONS,
  });
  const seQ = useQuery<SnowSeasonEquipmentRow[]>({
    queryKey: seasonEquipmentKey(companyId, seasonId),
    queryFn: () => snowJson("GET", `/api/snow/season-equipment?season=${encodeURIComponent(seasonId!)}`, companyId),
    enabled: !!companyId && !!seasonId,
    ...SNOW_QUERY_OPTIONS,
  });

  const roleLabel = (r: string | null | undefined) => (r && isSnowRole(r) ? t(`snow.roles.${r}`) : "");

  /* ---- Our equipment: snow role saves on the equipment row ---- */
  const [pickItem, setPickItem] = useState("");
  const [pickRole, setPickRole] = useState("");
  useEffect(() => { setPickItem(""); setPickRole(""); }, [companyId]);
  const roleMut = useMutation({
    mutationFn: (v: { companyId: string; id: string; snowRole: SnowRole | null }) =>
      snowJson("PATCH", `/api/equipment/${encodeURIComponent(v.id)}`, v.companyId, { snowRole: v.snowRole }),
    onSuccess: (_r, v) => {
      invalidateEquipmentProjections(qc); // Equipment list + detail (prefix) and the Snow projection
      if (v.companyId !== companyId) return;
      setPickItem(""); setPickRole("");
      toast({ title: t("snow.equip.roleSaved") });
    },
    onError: (e: Error) => toast({ title: t("snow.equip.saveFailed"), description: e.message, variant: "destructive" }),
  });
  const setRole = (id: string, role: SnowRole | null) => { if (companyId) roleMut.mutate({ companyId, id, snowRole: role }); };

  /* ---- Season equipment dialog, bound to the company + season it opened for ---- */
  const [dlg, setDlg] = useState<{ row: SnowSeasonEquipmentRow | null; scope: Scope } | null>(null);
  const [draft, setDraft] = useState<SeasonEquipmentDraft>(emptyDraft());
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  useEffect(() => { setDlg(null); setConfirmDel(false); setErr(null); }, [companyId, seasonId]);
  const openDlg = (row: SnowSeasonEquipmentRow | null) => {
    if (!companyId || !season) return;
    setDraft(row ? draftFrom(row) : emptyDraft()); setErr(null); setConfirmDel(false);
    setDlg({ row, scope: { companyId, seasonId: season.id, seasonName: season.name } });
  };
  const done = (scope: Scope, msg: string) => {
    void qc.invalidateQueries({ queryKey: seasonEquipmentKey(scope.companyId, scope.seasonId) });
    if (scopeId(scope) !== currentScope.current) return;
    setDlg(null); setConfirmDel(false);
    toast({ title: msg });
  };
  const saveMut = useMutation({
    mutationFn: (v: { scope: Scope; id: string | null; body: unknown }) => {
      const q = `?season=${encodeURIComponent(v.scope.seasonId)}`;
      return v.id
        ? snowJson("PATCH", `/api/snow/season-equipment/${encodeURIComponent(v.id)}${q}`, v.scope.companyId, v.body)
        : snowJson("POST", `/api/snow/season-equipment${q}`, v.scope.companyId, v.body);
    },
    onSuccess: (_r, v) => done(v.scope, v.id ? t("snow.equip.saved") : t("snow.equip.added")),
    onError: (e: Error) => toast({ title: t("snow.equip.saveFailed"), description: e.message, variant: "destructive" }),
  });
  const delMut = useMutation({
    mutationFn: (v: { scope: Scope; id: string }) =>
      snowJson("DELETE", `/api/snow/season-equipment/${encodeURIComponent(v.id)}?season=${encodeURIComponent(v.scope.seasonId)}`, v.scope.companyId),
    onSuccess: (_r, v) => done(v.scope, t("snow.equip.removed")),
    onError: (e: Error) => toast({ title: t("snow.equip.saveFailed"), description: e.message, variant: "destructive" }),
  });
  const submit = () => {
    if (!dlg) return;
    if (!draft.name.trim()) return setErr(t("snow.equip.nameRequired"));
    if (!draft.snowRole) return setErr(t("snow.equip.roleRequired"));
    if (draft.ownership === "rental" && draft.rentalFrom && draft.rentalTo && draft.rentalTo < draft.rentalFrom) return setErr(t("snow.equip.datesOrder"));
    setErr(null);
    saveMut.mutate({ scope: dlg.scope, id: dlg.row?.id ?? null, body: seasonEquipmentPayload(draft) });
  };
  const upd = (p: Partial<SeasonEquipmentDraft>) => setDraft(d => ({ ...d, ...p }));

  const all = eqQ.data ?? [];
  const ours = all.filter(e => !!e.snowRole);
  const notSnow = all.filter(e => !e.snowRole);
  const rows = seQ.data ?? [];
  const typeLabel = (k: string) => t(`equipment.types.${k}`, { defaultValue: k });
  const statusBadge = (s: string) =>
    s === "active" ? <Badge>{t("snow.equip.statusOther.active")}</Badge>
      : s === "in_repair" ? <Badge className={WARN}>{t("snow.equip.statusOther.in_repair")}</Badge>
        : <Badge variant="secondary">{t(`snow.equip.statusOther.${s}`, { defaultValue: s })}</Badge>;

  return (
    <div className="space-y-6" data-testid="snow-equipment-page">
      <div>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-2">
            <Truck className="h-6 w-6 text-primary" />
            <h1 className="text-2xl font-bold tracking-tight" data-testid="text-page-title">{t("snow.equip.title")}</h1>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <SnowSeasonPicker />
            {canEdit && (
              <Button onClick={() => openDlg(null)} disabled={!season} data-testid="button-add-season-equipment">
                <Plus className="w-4 h-4 mr-2" />{t("snow.equip.addSeason")}
              </Button>
            )}
          </div>
        </div>
        {season && <p className="text-sm text-muted-foreground mt-2">{t("snow.equip.intro", { season: season.name })}</p>}
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-4 space-y-0">
          <div>
            <CardTitle className="text-xl">{t("snow.equip.ours")}</CardTitle>
            <p className="text-sm text-muted-foreground mt-1.5">
              {t("snow.equip.oursFrom")}{" "}
              {canEdit ? <Link href="/dashboard/equipment" className="text-primary hover:underline">{t("snow.equip.oursList")}</Link> : t("snow.equip.oursList")}{" "}
              {t("snow.equip.oursRest")}
            </p>
          </div>
          {canEdit && (
            <div className="flex items-center gap-2 flex-wrap">
              <Select value={pickItem} onValueChange={v => { setPickItem(v); setPickRole(""); }}>
                <SelectTrigger className="w-[240px]" data-testid="select-use-another">
                  <SelectValue placeholder={t("snow.equip.useAnother")} />
                </SelectTrigger>
                <SelectContent>
                  {notSnow.map(e => <SelectItem key={e.id} value={e.id}>{e.name} · {typeLabel(e.equipmentType)}</SelectItem>)}
                </SelectContent>
              </Select>
              {pickItem && (
                <>
                  <Select value={pickRole} onValueChange={setPickRole}>
                    <SelectTrigger className="w-[190px]" data-testid="select-use-another-role">
                      <SelectValue placeholder={t("snow.equip.pickRole")} />
                    </SelectTrigger>
                    <SelectContent>
                      {SNOW_ROLES.map(r => <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button size="sm" disabled={!isSnowRole(pickRole) || roleMut.isPending}
                    onClick={() => isSnowRole(pickRole) && setRole(pickItem, pickRole)} data-testid="button-give-role">
                    {t("snow.equip.giveRole")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => { setPickItem(""); setPickRole(""); }}>{t("snow.equip.cancel")}</Button>
                </>
              )}
            </div>
          )}
        </CardHeader>
        <CardContent>
          {eqQ.isLoading ? (
            <div className="space-y-2">{[0, 1, 2].map(i => <Skeleton key={i} className="h-10" />)}</div>
          ) : eqQ.isError ? (
            <div className="flex items-center gap-3 text-sm">
              <span className="text-destructive">{t("snow.equip.loadFailed")}</span>
              <Button size="sm" variant="outline" onClick={() => eqQ.refetch()}>{t("snow.shell.retry")}</Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("snow.equip.name")}</TableHead>
                    <TableHead>{t("snow.equip.role")}</TableHead>
                    <TableHead>{t("snow.equip.makeModel")}</TableHead>
                    <TableHead>{t("snow.equip.status")}</TableHead>
                    <TableHead>{t("snow.equip.team")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ours.length === 0 ? (
                    <TableRow><TableCell colSpan={6} className="text-muted-foreground">{t("snow.equip.noOurs")}</TableCell></TableRow>
                  ) : ours.map(e => (
                    <TableRow key={e.id} data-testid={`row-our-${e.id}`}>
                      <TableCell className="font-semibold">{e.name}</TableCell>
                      <TableCell>
                        {canEdit ? (
                          <Select value={e.snowRole ?? NONE} onValueChange={v => setRole(e.id, v === NONE ? null : (v as SnowRole))}>
                            <SelectTrigger className="h-8 w-[170px] text-[13px]" data-testid={`select-our-role-${e.id}`}><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {SNOW_ROLES.map(r => <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>)}
                              <SelectItem value={NONE}>{t("snow.equip.notUsed")}</SelectItem>
                            </SelectContent>
                          </Select>
                        ) : <span className="text-sm">{roleLabel(e.snowRole)}</span>}
                      </TableCell>
                      <TableCell className="text-sm">{[e.make, e.model].filter(Boolean).join(" ")}</TableCell>
                      <TableCell data-testid={`status-our-${e.id}`}>{statusBadge(e.status)}</TableCell>
                      <TableCell className="text-sm" />
                      <TableCell className="text-right">
                        {canEdit && (
                          <Button asChild variant="outline" size="sm" className="h-6 px-2 text-xs">
                            <Link href={`/dashboard/equipment/${e.id}`} data-testid={`link-open-${e.id}`}>{t("snow.equip.open")}</Link>
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          <p className="text-xs text-muted-foreground mt-2.5">{t("snow.equip.oursNote")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-4 space-y-0">
          <div>
            <CardTitle className="text-xl">{t("snow.equip.season")}</CardTitle>
            <p className="text-sm text-muted-foreground mt-1.5">{t("snow.equip.seasonDesc")}</p>
          </div>
          {canEdit && (
            <Button variant="outline" onClick={() => openDlg(null)} disabled={!season} data-testid="button-add-season-row">
              <Plus className="w-4 h-4 mr-2" />{t("snow.equip.add")}
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {!seasonId ? (
            <p className="text-sm text-muted-foreground" data-testid="text-pick-season">{t("snow.equip.pickSeasonFirst")}</p>
          ) : seQ.isLoading ? (
            <div className="space-y-2">{[0, 1].map(i => <Skeleton key={i} className="h-10" />)}</div>
          ) : seQ.isError ? (
            <div className="flex items-center gap-3 text-sm">
              <span className="text-destructive">{t("snow.equip.loadFailed")}</span>
              <Button size="sm" variant="outline" onClick={() => seQ.refetch()}>{t("snow.shell.retry")}</Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("snow.equip.name")}</TableHead>
                    <TableHead>{t("snow.equip.role")}</TableHead>
                    <TableHead>{t("snow.equip.whose")}</TableHead>
                    <TableHead>{t("snow.equip.details")}</TableHead>
                    <TableHead>{t("snow.equip.dates")}</TableHead>
                    <TableHead>{t("snow.equip.team")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 ? (
                    <TableRow><TableCell colSpan={7} className="text-muted-foreground" data-testid="text-no-season-rows">{t("snow.equip.noSeasonRows")}</TableCell></TableRow>
                  ) : rows.map(r => {
                    const rental = r.ownership === "rental";
                    return (
                      <TableRow key={r.id} data-testid={`row-season-${r.id}`}>
                        <TableCell className="font-semibold">{r.name}{r.makeModel && <div className="text-xs font-normal text-muted-foreground">{r.makeModel}</div>}</TableCell>
                        <TableCell className="text-sm">{roleLabel(r.snowRole)}</TableCell>
                        <TableCell>{rental ? <Badge className={WARN}>{t("snow.equip.rental")}</Badge> : <Badge variant="outline">{t("snow.equip.subcontractor")}</Badge>}</TableCell>
                        <TableCell className="text-sm">
                          {rental ? <>{r.rentalVendor}{r.rentalRate && <div className="text-xs text-muted-foreground">{r.rentalRate}</div>}</>
                            : <span className="text-muted-foreground">{t("snow.equip.subcontractor")}</span>}
                        </TableCell>
                        <TableCell className="text-sm tabular-nums">
                          {rental ? (
                            <>
                              {(r.rentalFrom || r.rentalTo) && `${shortDate(r.rentalFrom)} – ${shortDate(r.rentalTo)}`}
                              {endsBeforeSeason(r, season) && <div className="text-xs text-destructive" data-testid={`text-ends-early-${r.id}`}>{t("snow.equip.endsEarly")}</div>}
                            </>
                          ) : <span className="text-muted-foreground">{t("snow.equip.allSeason")}</span>}
                        </TableCell>
                        <TableCell className="text-sm" />
                        <TableCell className="text-right">
                          {canEdit && (
                            <Button variant="ghost" size="icon" aria-label={t("snow.equip.edit")} onClick={() => openDlg(r)} data-testid={`button-edit-season-${r.id}`}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          <p className="text-xs text-muted-foreground mt-2.5">{t("snow.equip.seasonNote")}</p>
        </CardContent>
      </Card>

      <Dialog open={!!dlg} onOpenChange={o => { if (!o) setDlg(null); }}>
        <DialogContent className="max-w-lg" data-testid="dialog-season-equipment">
          <DialogHeader>
            <DialogTitle>{dlg?.row ? t("snow.equip.dlgEdit") : t("snow.equip.dlgAdd")}</DialogTitle>
            <DialogDescription>{t("snow.equip.dlgDesc", { season: dlg?.scope.seasonName ?? "" })}</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); submit(); }}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t("snow.equip.whose")}</Label>
                <Select value={draft.ownership} onValueChange={v => upd({ ownership: v as SeasonEquipmentDraft["ownership"] })}>
                  <SelectTrigger data-testid="select-ownership"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="rental">{t("snow.equip.rental")}</SelectItem>
                    <SelectItem value="subcontractor">{t("snow.equip.subcontractorsOwn")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>{t("snow.equip.role")}</Label>
                <Select value={draft.snowRole} onValueChange={v => upd({ snowRole: v as SnowRole })}>
                  <SelectTrigger data-testid="select-season-role"><SelectValue placeholder={t("snow.equip.pickRole")} /></SelectTrigger>
                  <SelectContent>{SNOW_ROLES.map(r => <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="se-name">{t("snow.equip.name")}</Label>
                <Input id="se-name" value={draft.name} onChange={e => upd({ name: e.target.value })} placeholder={t("snow.equip.namePh")} data-testid="input-season-name" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="se-make">{t("snow.equip.makeModel")}</Label>
                <Input id="se-make" value={draft.makeModel} onChange={e => upd({ makeModel: e.target.value })} data-testid="input-season-make" />
              </div>
            </div>
            {draft.ownership === "rental" ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="se-vendor">{t("snow.equip.rentedFrom")}</Label>
                  <Input id="se-vendor" value={draft.rentalVendor} onChange={e => upd({ rentalVendor: e.target.value })} placeholder={t("snow.equip.rentedFromPh")} data-testid="input-rental-vendor" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="se-rate">{t("snow.equip.rate")}</Label>
                  <Input id="se-rate" value={draft.rentalRate} onChange={e => upd({ rentalRate: e.target.value })} placeholder={t("snow.equip.ratePh")} data-testid="input-rental-rate" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="se-from">{t("snow.equip.from")}</Label>
                  <Input id="se-from" type="date" value={draft.rentalFrom} onChange={e => upd({ rentalFrom: e.target.value })} data-testid="input-rental-from" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="se-to">{t("snow.equip.until")}</Label>
                  <Input id="se-to" type="date" value={draft.rentalTo} onChange={e => upd({ rentalTo: e.target.value })} data-testid="input-rental-to" />
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label>{t("snow.equip.subcontractor")}</Label>
                <Select disabled value="">
                  <SelectTrigger data-testid="select-subcontractor"><SelectValue placeholder={t("snow.equip.subcontractor")} /></SelectTrigger>
                  <SelectContent />
                </Select>
                <p className="text-xs text-muted-foreground">{t("snow.equip.subHint")}</p>
              </div>
            )}
            {err && <p className="text-sm text-destructive" data-testid="text-season-error">{err}</p>}
            <DialogFooter className="flex-row justify-between sm:justify-between gap-2 pt-2">
              {dlg?.row ? (
                <Button type="button" variant="outline" className="text-destructive" onClick={() => setConfirmDel(true)} data-testid="button-remove-season">
                  {t("snow.equip.remove")}
                </Button>
              ) : <span />}
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setDlg(null)}>{t("snow.equip.cancel")}</Button>
                <Button type="submit" disabled={saveMut.isPending} data-testid="button-save-season">{t("snow.equip.save")}</Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDel && !!dlg?.row} onOpenChange={setConfirmDel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("snow.equip.removeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("snow.equip.removeBody", { name: dlg?.row?.name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("snow.equip.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground"
              disabled={delMut.isPending}
              onClick={() => dlg?.row && delMut.mutate({ scope: dlg.scope, id: dlg.row.id })}
              data-testid="button-confirm-remove"
            >
              {t("snow.equip.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
