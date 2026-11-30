import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Pencil, FileText, Upload } from "lucide-react";
import { SettingsRailLayout } from "@/components/nav/SettingsRailLayout";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { useSetBreadcrumbs } from "@/hooks/use-breadcrumbs";
import { apiRequest } from "@/lib/queryClient";
import {
  SNOW_QUERY_OPTIONS, SUB_HANDLES, apiErrorText, invalidateSnowRoster, shortDate, shortDateYear, snowJson, subcontractorsKey, teamMembersKey,
  type SubcontractorRow, type TeamMember,
} from "@/lib/snow";

const NONE = "__none__";
const WARN = "border-transparent bg-[hsl(var(--est-warn-bg))] text-[hsl(var(--est-warn))] hover:bg-[hsl(var(--est-warn-bg))]";
type Scope = { companyId: string };
interface Draft {
  name: string; contactName: string; phone: string; email: string; handles: string[]; hasAppLogin: boolean; userId: string;
  coiExpiresOn: string; isActive: boolean; notes: string;
}
const emptyDraft = (): Draft => ({ name: "", contactName: "", phone: "", email: "", handles: [], hasAppLogin: false, userId: "", coiExpiresOn: "", isActive: true, notes: "" });
const draftFrom = (r: SubcontractorRow): Draft => ({
  name: r.name, contactName: r.contactName ?? "", phone: r.phone ?? "", email: r.email ?? "", handles: [...r.handles], hasAppLogin: r.hasAppLogin,
  userId: r.userId ?? "", coiExpiresOn: r.coiExpiresOn?.slice(0, 10) ?? "", isActive: r.isActive, notes: r.notes ?? "",
});
const blank = (v: string) => (v.trim() ? v.trim() : null);

/** Private COI upload: signed URL, PUT bytes, then finalize with the token. */
async function uploadCoi(companyId: string, id: string, file: File) {
  const base = `/api/subcontractors/${encodeURIComponent(id)}/insurance`;
  const { uploadURL, uploadToken } = await snowJson<{ uploadURL: string; uploadToken: string }>("POST", `${base}/upload-url`, companyId,
    { fileName: file.name, fileSize: file.size, contentType: file.type || "application/octet-stream" });
  const put = await fetch(uploadURL, { method: "PUT", body: file, headers: { "Content-Type": file.type || "application/octet-stream" } });
  if (!put.ok) throw new Error(`${put.status}: ${put.statusText}`);
  await snowJson("POST", base, companyId, { uploadToken });
}

export function InsuranceBadge({ row }: { row: Pick<SubcontractorRow, "insuranceStatus" | "coiExpiresOn" | "id"> }) {
  const { t } = useTranslation();
  const d = row.coiExpiresOn?.slice(0, 10) ?? null;
  const testId = `status-coi-${row.id}`;
  switch (row.insuranceStatus) {
    case "expired": return <Badge variant="destructive" data-testid={testId}>{t("subcontractors.coi.expired")}</Badge>;
    case "expiring": return <Badge className={WARN} data-testid={testId}>{t("subcontractors.coi.expires", { date: shortDate(d) })}</Badge>;
    case "valid": return <Badge variant="outline" data-testid={testId}>{t("subcontractors.coi.through", { date: shortDateYear(d) })}</Badge>;
    default: return <Badge variant="destructive" data-testid={testId}>{t("subcontractors.coi.missing")}</Badge>;
  }
}

export default function SubcontractorsPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  useSetBreadcrumbs([{ label: t("settings.title"), href: "/dashboard/settings" }, { label: t("subcontractors.title") }], []);
  const companyId = user?.activeCompanyId ?? null;
  const currentCompany = useRef<string | null>(null);
  currentCompany.current = companyId;

  const subsQ = useQuery<SubcontractorRow[]>({
    queryKey: subcontractorsKey(companyId),
    queryFn: () => snowJson("GET", "/api/subcontractors", companyId),
    enabled: !!companyId, ...SNOW_QUERY_OPTIONS,
  });
  const usersQ = useQuery<TeamMember[]>({
    queryKey: teamMembersKey(companyId),
    queryFn: () => snowJson("GET", "/api/team-members", companyId),
    enabled: !!companyId, ...SNOW_QUERY_OPTIONS,
  });

  const [dlg, setDlg] = useState<{ row: SubcontractorRow | null; scope: Scope } | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [file, setFile] = useState<File | null>(null);
  const [customHandle, setCustomHandle] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setDlg(null); setConfirmDel(false); }, [companyId]);
  const upd = (p: Partial<Draft>) => setDraft(d => ({ ...d, ...p }));
  const openDlg = (row: SubcontractorRow | null) => {
    if (!companyId) return;
    setDraft(row ? draftFrom(row) : emptyDraft()); setFile(null); setErr(null); setConfirmDel(false); setCustomHandle("");
    setDlg({ row, scope: { companyId } });
  };

  const saveMut = useMutation({
    mutationFn: async (v: { scope: Scope; id: string | null; body: unknown; file: File | null }) => {
      const saved = v.id
        ? await snowJson<SubcontractorRow>("PATCH", `/api/subcontractors/${encodeURIComponent(v.id)}`, v.scope.companyId, v.body)
        : await snowJson<SubcontractorRow>("POST", "/api/subcontractors", v.scope.companyId, v.body);
      const id = v.id ?? saved?.id;
      if (v.file && id) {
        try { await uploadCoi(v.scope.companyId, id, v.file); }
        catch (e) { return { saved, id, uploadError: apiErrorText(e) }; }
      }
      return { saved, id, uploadError: null as string | null };
    },
    onSuccess: (r, v) => {
      invalidateSnowRoster(qc, v.scope.companyId);
      if (v.scope.companyId !== currentCompany.current) return;
      if (r.uploadError) {
        // The row exists now; keep the dialog open on it so the upload can be retried.
        const row = r.saved && r.id ? { ...(r.saved as SubcontractorRow), id: r.id } : dlg?.row ?? null;
        setDlg(d => (d ? { ...d, row } : d));
        setErr(t("subcontractors.uploadFailed", { error: r.uploadError }));
        return;
      }
      setDlg(null);
      toast({ title: v.id ? t("subcontractors.saved") : t("subcontractors.added") });
    },
    onError: (e: Error) => { setErr(apiErrorText(e)); toast({ title: t("snow.equip.saveFailed"), description: apiErrorText(e), variant: "destructive" }); },
  });
  const delMut = useMutation({
    mutationFn: (v: { scope: Scope; id: string }) => snowJson("DELETE", `/api/subcontractors/${encodeURIComponent(v.id)}`, v.scope.companyId),
    onSuccess: (_r, v) => {
      invalidateSnowRoster(qc, v.scope.companyId);
      if (v.scope.companyId !== currentCompany.current) return;
      setDlg(null); setConfirmDel(false);
      toast({ title: t("subcontractors.removed") });
    },
    onError: (e: Error) => { setConfirmDel(false); setErr(apiErrorText(e)); toast({ title: t("subcontractors.removeFailed"), description: apiErrorText(e), variant: "destructive" }); },
  });
  const openCoi = async (id: string) => {
    if (!companyId) return;
    const w = window.open("", "_blank");
    try {
      const res = await apiRequest("GET", `/api/subcontractors/${encodeURIComponent(id)}/insurance`, undefined, { headers: { "X-Company-Id": companyId } });
      const url = URL.createObjectURL(await res.blob());
      if (w) w.location.href = url; else window.location.assign(url);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      w?.close();
      toast({ title: t("subcontractors.openFailed"), description: apiErrorText(e), variant: "destructive" });
    }
  };
  const submit = () => {
    if (!dlg) return;
    if (!draft.name.trim()) return setErr(t("subcontractors.nameRequired"));
    setErr(null);
    saveMut.mutate({
      scope: dlg.scope, id: dlg.row?.id ?? null, file,
      body: {
        name: draft.name.trim(), contactName: blank(draft.contactName), phone: blank(draft.phone), email: blank(draft.email),
        handles: draft.handles, hasAppLogin: draft.hasAppLogin, userId: draft.hasAppLogin ? draft.userId || null : null,
        coiExpiresOn: draft.coiExpiresOn || null, isActive: draft.isActive, notes: blank(draft.notes),
      },
    });
  };
  const toggleHandle = (h: string, on: boolean) => upd({ handles: on ? [...draft.handles, h] : draft.handles.filter(x => x !== h) });
  const rows = subsQ.data ?? [];
  const extraHandles = draft.handles.filter(h => !(SUB_HANDLES as readonly string[]).includes(h));
  const handleLabel = (value: string) => {
    const index = (SUB_HANDLES as readonly string[]).indexOf(value);
    return index >= 0 ? t(`subcontractors.handleLabels.${index}`) : value;
  };
  const addHandle = () => {
    const value = customHandle.trim();
    if (value && !draft.handles.includes(value)) upd({ handles: [...draft.handles, value] });
    setCustomHandle("");
  };

  return (
    <SettingsRailLayout activeKey="subcontractors">
      <div className="space-y-6" data-testid="subcontractors-page">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold tracking-tight" data-testid="text-page-title">{t("subcontractors.title")}</h1>
            <p className="text-muted-foreground mt-1">{t("subcontractors.subtitle")}</p>
          </div>
          <Button onClick={() => openDlg(null)} disabled={!companyId} data-testid="button-add-subcontractor"><Plus className="w-4 h-4 mr-2" />{t("subcontractors.add")}</Button>
        </div>
        <Card>
          <CardContent className="pt-6">
            {subsQ.isLoading ? (
              <div className="space-y-2">{[0, 1, 2].map(i => <Skeleton key={i} className="h-10" />)}</div>
            ) : subsQ.isError ? (
              <div className="flex items-center gap-3 text-sm">
                <span className="text-destructive">{t("subcontractors.loadFailed")}</span>
                <Button size="sm" variant="outline" onClick={() => subsQ.refetch()}>{t("snow.shell.retry")}</Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("subcontractors.cols.name")}</TableHead>
                      <TableHead>{t("subcontractors.cols.contact")}</TableHead>
                      <TableHead>{t("subcontractors.cols.handles")}</TableHead>
                      <TableHead>{t("subcontractors.cols.login")}</TableHead>
                      <TableHead>{t("subcontractors.cols.coi")}</TableHead>
                      <TableHead>{t("subcontractors.cols.equipment")}</TableHead>
                      <TableHead>{t("subcontractors.cols.usedBy")}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.length === 0 ? (
                      <TableRow><TableCell colSpan={8} className="text-muted-foreground" data-testid="text-no-subcontractors">{t("subcontractors.empty")}</TableCell></TableRow>
                    ) : rows.map(x => (
                      <TableRow key={x.id} data-testid={`row-sub-${x.id}`} className={x.isActive ? undefined : "opacity-60"}>
                        <TableCell className="font-semibold">
                          {x.name}
                          {!x.isActive && <span className="ml-2 text-xs font-normal text-muted-foreground">{t("subcontractors.inactive")}</span>}
                        </TableCell>
                        <TableCell className="text-sm">{x.contactName}{(x.phone || x.email) && <div className="text-xs text-muted-foreground">{[x.phone, x.email].filter(Boolean).join(" · ")}</div>}</TableCell>
                        <TableCell><div className="flex flex-wrap gap-1">{x.handles.map(h => <Badge key={h} variant="outline" className="text-[11px]">{handleLabel(h)}</Badge>)}</div></TableCell>
                        <TableCell className="text-sm">{x.hasAppLogin ? t("subcontractors.loginYes") : <span className="text-muted-foreground">{t("subcontractors.loginNo")}</span>}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1.5">
                            <InsuranceBadge row={x} />
                            {x.coiFilePath && (
                              <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("subcontractors.viewCoi")} onClick={() => openCoi(x.id)} data-testid={`button-view-coi-${x.id}`}>
                                <FileText className="h-4 w-4" />
                              </Button>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm">{x.equipment.length ? x.equipment.map(e => <div key={e.id}>{e.name}</div>) : <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-sm">{x.teams.length ? x.teams.map(tm => <div key={tm.id}>{t("subcontractors.snowTeam", { name: tm.name })}</div>) : <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">
                          <Button variant="ghost" size="icon" aria-label={t("snow.equip.edit")} onClick={() => openDlg(x)} data-testid={`button-edit-sub-${x.id}`}><Pencil className="h-4 w-4" /></Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="text-xs text-muted-foreground mt-3">{t("subcontractors.note")}</p>
          </CardContent>
        </Card>
      </div>

      <Dialog open={!!dlg} onOpenChange={o => { if (!o) setDlg(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="dialog-subcontractor">
          <DialogHeader>
            <DialogTitle>{dlg?.row ? t("subcontractors.dlgEdit") : t("subcontractors.dlgAdd")}</DialogTitle>
            <DialogDescription>{t("subcontractors.dlgDesc")}</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); submit(); }}>
            <div className="space-y-1.5">
              <Label htmlFor="sub-name">{t("subcontractors.cols.name")}</Label>
              <Input id="sub-name" value={draft.name} onChange={e => upd({ name: e.target.value })} data-testid="input-sub-name" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="sub-contact">{t("subcontractors.cols.contact")}</Label>
                <Input id="sub-contact" value={draft.contactName} onChange={e => upd({ contactName: e.target.value })} data-testid="input-sub-contact" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sub-phone">{t("subcontractors.phone")}</Label>
                <Input id="sub-phone" inputMode="tel" value={draft.phone} onChange={e => upd({ phone: e.target.value })} data-testid="input-sub-phone" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sub-email">{t("subcontractors.email")}</Label>
              <Input id="sub-email" type="email" value={draft.email} onChange={e => upd({ email: e.target.value })} data-testid="input-sub-email" />
            </div>
            <div className="space-y-1.5">
              <Label>{t("subcontractors.cols.handles")}</Label>
              <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                {[...SUB_HANDLES, ...extraHandles].map(h => (
                  <label key={h} className="flex items-center gap-1.5 text-sm">
                    <Checkbox checked={draft.handles.includes(h)} onCheckedChange={v => toggleHandle(h, v === true)} data-testid={`check-handle-${h}`} />{handleLabel(h)}
                  </label>
                ))}
              </div>
              <div className="flex gap-2">
                <Input value={customHandle} maxLength={100} aria-label={t("subcontractors.customHandle")} placeholder={t("subcontractors.customHandle")}
                  onChange={e => setCustomHandle(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addHandle(); } }} />
                <Button type="button" variant="outline" disabled={!customHandle.trim()} onClick={addHandle}>{t("snow.equip.add")}</Button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t("subcontractors.cols.login")}</Label>
                <Select value={draft.hasAppLogin ? "1" : "0"} onValueChange={v => upd({ hasAppLogin: v === "1" })}>
                  <SelectTrigger data-testid="select-sub-login"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">{t("subcontractors.no")}</SelectItem>
                    <SelectItem value="1">{t("subcontractors.yes")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sub-coi">{t("subcontractors.coiExpires")}</Label>
                <Input id="sub-coi" type="date" value={draft.coiExpiresOn} onChange={e => upd({ coiExpiresOn: e.target.value })} data-testid="input-sub-coi-date" />
              </div>
            </div>
            {draft.hasAppLogin && (
              <div className="space-y-1.5">
                <Label>{t("subcontractors.user")}</Label>
                <Select value={draft.userId || NONE} onValueChange={v => upd({ userId: v === NONE ? "" : v })}>
                  <SelectTrigger data-testid="select-sub-user"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t("subcontractors.noUser")}</SelectItem>
                    {(usersQ.data ?? []).map(u => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label>{t("subcontractors.coiFile")}</Label>
              <div className="flex items-center gap-2 flex-wrap">
                <input ref={fileRef} type="file" accept="application/pdf,image/*" className="hidden" onChange={e => setFile(e.target.files?.[0] ?? null)} data-testid="input-sub-coi-file" />
                <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()} data-testid="button-pick-coi"><Upload className="h-4 w-4 mr-1.5" />{t("subcontractors.chooseFile")}</Button>
                <span className="text-sm text-muted-foreground truncate max-w-[220px]">{file ? file.name : dlg?.row?.coiFilePath ? t("subcontractors.onFile") : t("subcontractors.noFile")}</span>
                {dlg?.row?.coiFilePath && !file && (
                  <Button type="button" variant="ghost" size="sm" className="px-1 text-primary" onClick={() => dlg.row && openCoi(dlg.row.id)} data-testid="button-dialog-view-coi">{t("subcontractors.viewCoi")}</Button>
                )}
              </div>
              {!dlg?.row && <p className="text-xs text-muted-foreground">{t("subcontractors.uploadAfterSave")}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sub-notes">{t("subcontractors.notes")}</Label>
              <Textarea id="sub-notes" rows={2} value={draft.notes} onChange={e => upd({ notes: e.target.value })} data-testid="input-sub-notes" />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={draft.isActive} onCheckedChange={v => upd({ isActive: v === true })} data-testid="check-sub-active" />{t("subcontractors.active")}
            </label>
            {err && <p className="text-sm text-destructive" data-testid="text-sub-error">{err}</p>}
            <DialogFooter className="flex-row justify-between sm:justify-between gap-2 pt-2">
              {dlg?.row ? (
                <Button type="button" variant="outline" className="text-destructive" onClick={() => setConfirmDel(true)} data-testid="button-remove-sub">{t("snow.equip.remove")}</Button>
              ) : <span />}
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setDlg(null)}>{t("snow.equip.cancel")}</Button>
                <Button type="submit" disabled={saveMut.isPending} data-testid="button-save-sub">{saveMut.isPending && file ? t("subcontractors.uploading") : t("snow.equip.save")}</Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDel && !!dlg?.row} onOpenChange={setConfirmDel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("subcontractors.removeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("subcontractors.removeBody", { name: dlg?.row?.name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("snow.equip.cancel")}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground" disabled={delMut.isPending}
              onClick={e => { e.preventDefault(); if (dlg?.row) delMut.mutate({ scope: dlg.scope, id: dlg.row.id }); }} data-testid="button-confirm-remove-sub">
              {t("snow.equip.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsRailLayout>
  );
}
