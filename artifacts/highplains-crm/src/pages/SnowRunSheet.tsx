import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useRoute } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronUp, Copy, Plus, Printer } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { queryClient } from "@/lib/queryClient";
import { apiErrorText, canEditSnow, snowJson, useSnowSeasonParam, withSeason } from "@/lib/snow";
import {
  LIVE_QUERY, canMoveTo, clockTime, stormEventKey, invalidateStorm, isPaperTeam, runSheetText, runSheetsKey, stopHours, teamKindKey, toLocalInput,
  type RunSheetsEnvelope, type RunStop, type RunStopAction, type RunStopBase,
} from "@/lib/snowRun";
import { MethodChip, teamColor } from "@/components/snow/teamBits";
import { OneOffDialog, PriorityTag, inchesText } from "@/components/snow/runSheetBits";
import type { SnowEvent } from "@shared/schema";

const STATUS_DOT: Record<RunStop["status"], string> = { done: "#4f8524", on_site: "#2f5fd0", waiting: "hsl(var(--input))", skipped: "hsl(var(--destructive))" };
const SKIP_REASONS = ["gate", "cars", "cancelled", "belowTrigger"] as const;

type Dlg =
  | { kind: "skip"; stop: RunStop } | { kind: "times"; stop: RunStop } | { kind: "ice"; stop: RunStop }
  | { kind: "anyway"; stop: RunStopBase } | { kind: "oneOff" } | null;

export default function SnowRunSheet() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { user } = useAuth();
  const [, params] = useRoute("/dashboard/snow/:eventId/teams/:teamId");
  const [, navigate] = useLocation();
  const season = useSnowSeasonParam();
  const eventId = params?.eventId ?? "";
  const teamId = params?.teamId ?? "";
  const companyId = user?.activeCompanyId ?? null;
  const [printView, setPrintView] = useState(false);
  const [dlg, setDlg] = useState<Dlg>(null);
  const [skipChoice, setSkipChoice] = useState<string>("gate");
  const [text, setText] = useState("");
  const [arr, setArr] = useState("");
  const [left, setLeft] = useState("");

  const { data: event } = useQuery<SnowEvent>({
    queryKey: stormEventKey(companyId, eventId),
    queryFn: () => snowJson<SnowEvent>("GET", `/api/snow-events/${eventId}`, companyId),
    enabled: !!eventId && !!companyId,
    ...LIVE_QUERY,
  });
  const q = useQuery<RunSheetsEnvelope>({
    queryKey: runSheetsKey(companyId, eventId),
    queryFn: () => snowJson<RunSheetsEnvelope>("GET", `/api/snow-events/${eventId}/run-sheets`, companyId),
    enabled: !!eventId && !!companyId,
    ...LIVE_QUERY,
  });

  const act = useMutation({
    mutationFn: ({ id, body }: { id: string; body: RunStopAction }) => snowJson("PATCH", `/api/snow/run-stops/${id}`, companyId, body),
    onSuccess: () => { invalidateStorm(queryClient); setDlg(null); },
    onError: (e: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(e), variant: "destructive" }),
  });
  const anyway = useMutation({
    mutationFn: (body: { customerId: string; teamId: string; addAnyway: true; reason: string }) =>
      snowJson("POST", `/api/snow-events/${eventId}/run-stops`, companyId, body),
    onSuccess: () => { invalidateStorm(queryClient); setDlg(null); toast({ title: t("snow.run.stopAdded") }); },
    onError: (e: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(e), variant: "destructive" }),
  });

  const sheets = q.data;
  const team = sheets?.teams.find(x => x.id === teamId);
  const eventName = sheets?.event.eventName || event?.eventName || t("snow.untitledStorm");
  const locked = (sheets?.event.status ?? event?.status) === "locked";
  const canEdit = canEditSnow(user) && !locked;
  const busy = act.isPending || anyway.isPending;
  const inches = sheets?.event.triggerInches ?? null;
  const timingLabel = sheets ? t(`snow.run.timings.${sheets.event.timing}`) : "";
  const backHref = withSeason(`/dashboard/snow/${eventId}`, season);

  if (q.isLoading || (!companyId && !q.isError)) {
    return <div className="space-y-6"><Skeleton className="h-8 w-64" /><Skeleton className="h-12" /><Skeleton className="h-72" /></div>;
  }
  if (q.isError || !sheets) {
    return (
      <div className="text-center py-12 text-muted-foreground space-y-3">
        <p>{t("snow.run.sheetsFailed")}</p>
        <div className="flex justify-center gap-2">
          <Button variant="outline" onClick={() => q.refetch()}>{t("snow.shell.retry")}</Button>
          <Link href={backHref}><Button variant="ghost">{t("snow.run.backToStorm")}</Button></Link>
        </div>
      </div>
    );
  }
  if (!team) {
    return (
      <div className="text-center py-12 text-muted-foreground space-y-3">
        <p>{t("snow.run.sheetNotFound")}</p>
        <Link href={backHref}><Button variant="outline">{t("snow.run.backToStorm")}</Button></Link>
      </div>
    );
  }

  const paper = isPaperTeam(team);
  const others = sheets.teams.filter(x => x.id !== team.id);
  const crew = teamColor(team.color);
  const run = (stop: RunStop, body: RunStopAction) => act.mutate({ id: stop.id, body });
  const teamName = (id: string | null) => sheets.teams.find(x => x.id === id)?.name ?? "";
  const methodShort = (m: string) => t(`snow.methods.short.${m}`);

  const copyText = () => {
    const txt = runSheetText(team, eventName, sheets.companyPhone, m => methodShort(m), phone => t("snow.run.textBack", { phone }));
    if (!navigator.clipboard) { toast({ title: t("snow.run.copyFailed") }); return; }
    navigator.clipboard.writeText(txt).then(() => toast({ title: t("snow.run.copied") }), () => toast({ title: t("snow.run.copyFailed") }));
  };

  const openTimes = (s: RunStop) => {
    setArr(toLocalInput(s.arrivedAt ?? sheets.event.eventStartDateTime));
    setLeft(toLocalInput(s.leftAt ?? s.arrivedAt ?? sheets.event.eventStartDateTime));
    setDlg({ kind: "times", stop: s });
  };
  const timesOk = arr && left && Date.parse(left) >= Date.parse(arr);
  const iceVal = Number(text);
  const iceOk = text.trim() !== "" && Number.isFinite(iceVal) && iceVal >= 0;

  const printed = (testId: string) => (
    <div className="rounded-lg border bg-[#fff] px-6 py-5 text-[#111] print:border-0" data-testid={testId}>
      <div className="text-base font-semibold">{team.name} &middot; {eventName}</div>
      <div className="mt-0.5 mb-3 text-[13px] text-[#555]">
        {event?.snowRange ? `${event.snowRange} \u00b7 ` : ""}{t("snow.run.orderLine", { timing: timingLabel })}
        {sheets.companyPhone ? t("snow.run.printTextBack", { phone: sheets.companyPhone }) : ""}
      </div>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-[#ccc] text-left">
            {["num", "property", "do", "arrive", "leave", "iceLbs"].map(c => <th key={c} className="py-2 pr-3 font-semibold">{t(`snow.run.cols.${c}`)}</th>)}
          </tr>
        </thead>
        <tbody>
          {team.stops.map((s, i) => (
            <tr key={s.id} className="border-b border-[#ccc]">
              <td className="py-2 pr-3">{i + 1}</td>
              <td className="py-2 pr-3">{s.customerName}{s.siteNotes ? <div className="text-xs text-[#555]">{s.siteNotes}</div> : null}</td>
              <td className="py-2 pr-3">{s.methods.map(m => methodShort(m) + (s.scopeNotes[m] ? ` (${s.scopeNotes[m]})` : "")).join(", ")}</td>
              {[0, 1, 2].map(k => <td key={k} className="py-2 pr-3"><span className="inline-block h-3.5 w-[70px] border-b border-[#999]" /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="space-y-6" data-testid="snow-run-sheet-page">
      <div>
        <div className="flex items-center gap-2 flex-wrap print:hidden">
          <Link href={backHref}><Button variant="ghost" size="icon" aria-label={t("snow.run.backToStorm")} data-testid="button-back"><ArrowLeft className="h-4 w-4" /></Button></Link>
          <div className="flex items-center gap-2 flex-wrap w-full min-w-0 2xl:w-auto 2xl:flex-1">
            <span className="h-3 w-3 rounded-full shrink-0" style={{ background: crew }} />
            <h1 className="text-2xl font-bold tracking-tight break-words max-w-full min-w-0" data-testid="text-team-name">{team.name}</h1>
            <Badge variant="outline" className="shrink-0">{t(teamKindKey(team))}</Badge>
          </div>
          <Select value={team.id} onValueChange={v => { setPrintView(false); navigate(withSeason(`/dashboard/snow/${eventId}/teams/${v}`, season)); }}>
            <SelectTrigger className="w-[220px] max-w-full shrink-0 [&>span]:truncate" aria-label={t("snow.run.team")} data-testid="select-team-switcher"><SelectValue /></SelectTrigger>
            <SelectContent>{sheets.teams.map(x => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}</SelectContent>
          </Select>
          {paper && (
            <>
              <Button variant="outline" size="sm" onClick={copyText} data-testid="button-copy-text"><Copy className="h-4 w-4 mr-1" />{t("snow.run.copyText")}</Button>
              <Button variant="outline" size="sm" onClick={() => setPrintView(v => !v)} data-testid="button-printable">
                <Printer className="h-4 w-4 mr-1" />{printView ? t("snow.run.backToSheet") : t("snow.run.printable")}
              </Button>
            </>
          )}
          {!paper && (
            <Button variant="outline" size="sm" onClick={() => window.print()} data-testid="button-print-header"><Printer className="h-4 w-4 mr-1" />{t("snow.run.print")}</Button>
          )}
          {canEdit && (
            <Button variant="outline" size="sm" onClick={() => setDlg({ kind: "oneOff" })} data-testid="button-add-one-off"><Plus className="h-4 w-4 mr-1" />{t("snow.run.addOneOff")}</Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground mt-2 print:hidden">{t("snow.run.changesApply", { event: eventName })}</p>
      </div>

      {locked && <div className="rounded-lg border px-4 py-3 text-sm print:hidden">{t("snow.run.locked")}</div>}
      {!locked && !canEditSnow(user) && <div className="rounded-lg border px-4 py-3 text-sm print:hidden">{t("snow.run.readOnly")}</div>}

      {paper ? (
        <Card className="px-4 py-3 bg-[hsl(var(--est-warn-bg))] border-transparent print:hidden" data-testid="note-paper">
          <span className="text-sm">{t("snow.run.paperNote", { team: team.name })}</span>
        </Card>
      ) : team.hasAppLogin || team.subcontractor?.hasAppLogin ? (
        <Card className="px-4 py-3 print:hidden" data-testid="note-app"><span className="text-sm">{t("snow.run.appNote", { team: team.name })}</span></Card>
      ) : null}

      {paper && printView ? (
        <div className="space-y-3">
          <div className="flex justify-end print:hidden"><Button variant="outline" size="sm" onClick={() => window.print()} data-testid="button-print"><Printer className="h-4 w-4 mr-1" />{t("snow.run.print")}</Button></div>
          <div className="print:hidden">{printed("printable-sheet")}</div>
        </div>
      ) : (
        <>
          <Card>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("snow.run.cols.num")}</TableHead>
                    <TableHead>{t("snow.run.cols.property")}</TableHead>
                    <TableHead>{t("snow.run.cols.status")}</TableHead>
                    <TableHead>{t("snow.run.cols.onSite")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {team.stops.length === 0 ? (
                    <TableRow><TableCell colSpan={5} className="text-muted-foreground">{t("snow.run.nothingForTeam")}</TableCell></TableRow>
                  ) : team.stops.map((s, i) => {
                    const h = stopHours(s);
                    const movable = others.filter(o => canMoveTo(s.methods, o));
                    const open = s.status === "waiting" || s.status === "on_site";
                    return (
                      <TableRow key={s.id} data-testid={`row-stop-${s.id}`}>
                        <TableCell className="w-10 text-muted-foreground tabular-nums">{i + 1}</TableCell>
                        <TableCell>
                          <div className="font-semibold">{s.customerName} <PriorityTag tag={s.priorityTag} /></div>
                          {(s.street || s.city) && <div className="text-xs text-muted-foreground">{[s.street, s.city].filter(Boolean).join(", ")}</div>}
                          <div className="flex flex-wrap gap-1 mt-1">
                            {s.methods.map(m => (
                              <span key={m} className="inline-flex items-center gap-1">
                                <MethodChip method={m} />
                                {s.scopeNotes[m] && <span className="text-[11px] text-muted-foreground">&middot; {s.scopeNotes[m]}</span>}
                              </span>
                            ))}
                          </div>
                          {s.siteNotes && <div className="text-xs text-muted-foreground mt-0.5">{s.siteNotes}</div>}
                          {s.unclearTrigger && <div className="text-xs text-destructive">{t("snow.run.unclear")}</div>}
                          {s.movedFromTeamId && <div className="text-xs text-[hsl(var(--est-warn))]">{t("snow.run.movedFrom", { team: teamName(s.movedFromTeamId) })}</div>}
                          {s.oneOff && <div className="text-xs text-[hsl(var(--est-warn))]">{t("snow.run.oneOffFlag")}{s.oneOffReason ? ` \u00b7 ${s.oneOffReason}` : ""}</div>}
                          {s.status === "skipped" && s.skipReason && <div className="text-xs text-destructive">{t("snow.run.skippedReason", { reason: s.skipReason })}</div>}
                        </TableCell>
                        <TableCell>
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap" data-testid={`status-stop-${s.id}`}>
                            <span className="h-2 w-2 rounded-full" style={{ background: STATUS_DOT[s.status] }} />{t(`snow.run.status.${s.status}`)}
                          </span>
                          {s.enteredByOffice && <div className="text-xs text-muted-foreground">{t("snow.run.enteredByOffice")}</div>}
                          {s.iceMeltLbs != null && <div className="text-xs text-muted-foreground">{t("snow.run.iceLbsShown", { lbs: Number(s.iceMeltLbs) })}</div>}
                        </TableCell>
                        <TableCell className="text-sm tabular-nums whitespace-nowrap">
                          {s.arrivedAt ? `${clockTime(s.arrivedAt)} \u2013 ${s.leftAt ? clockTime(s.leftAt) : t("snow.run.now")}` : <span className="text-muted-foreground">&mdash;</span>}
                          {h != null && <div className="text-xs text-muted-foreground">{t("snow.run.hoursShort", { hours: h.toFixed(2) })}</div>}
                        </TableCell>
                        <TableCell>
                          {canEdit && (
                            <div className="flex items-center justify-end gap-1 flex-wrap">
                              {s.status === "waiting" && i > 0 && (
                                <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("snow.run.moveUp")} disabled={busy} onClick={() => run(s, { action: "up" })} data-testid={`button-up-${s.id}`}>
                                  <ChevronUp className="h-4 w-4" />
                                </Button>
                              )}
                              {open && (paper
                                ? <Button variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={busy} onClick={() => openTimes(s)} data-testid={`button-times-${s.id}`}>{t("snow.run.enterTimes")}</Button>
                                : s.status === "on_site"
                                  ? <Button variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={busy} onClick={() => run(s, { action: "leave" })} data-testid={`button-leave-${s.id}`}>{t("snow.run.markDone")}</Button>
                                  : <Button variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={busy} onClick={() => run(s, { action: "arrive" })} data-testid={`button-arrive-${s.id}`}>{t("snow.run.arrived")}</Button>)}
                              {!paper && s.status === "done" && (
                                <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={busy} onClick={() => openTimes(s)} data-testid={`button-edit-times-${s.id}`}>{t("snow.run.enterTimes")}</Button>
                              )}
                              {s.methods.includes("ice_melt") && s.status !== "skipped" && (
                                <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={busy}
                                  onClick={() => { setText(s.iceMeltLbs != null ? String(Number(s.iceMeltLbs)) : ""); setDlg({ kind: "ice", stop: s }); }} data-testid={`button-ice-${s.id}`}>
                                  {t("snow.run.ice")}
                                </Button>
                              )}
                              {s.status === "waiting" && (
                                <>
                                  <Select value="" onValueChange={v => run(s, { action: "move", toTeamId: v })} disabled={busy || !movable.length}>
                                    <SelectTrigger className="h-6 w-[110px] px-1.5 text-xs" aria-label={t("snow.run.moveToAria")} data-testid={`select-move-${s.id}`}>
                                      <SelectValue placeholder={t("snow.run.moveTo")} />
                                    </SelectTrigger>
                                    <SelectContent>{movable.map(o => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
                                  </Select>
                                  <Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-destructive" disabled={busy}
                                    onClick={() => { setSkipChoice("gate"); setText(""); setDlg({ kind: "skip", stop: s }); }} data-testid={`button-skip-${s.id}`}>
                                    {t("snow.run.skip")}
                                  </Button>
                                </>
                              )}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </Card>

          {team.belowTrigger.length > 0 && (
            <details className="rounded-xl border bg-card px-4 py-3" data-testid="details-below-trigger">
              <summary className="text-sm cursor-pointer">{t("snow.run.belowTrigger", { count: team.belowTrigger.length, inches: inchesText(inches) })}</summary>
              <ul className="mt-2 text-[13px]">
                {team.belowTrigger.map(b => (
                  <li key={b.customerId} className="flex items-center justify-between gap-2 py-1.5 border-b border-dashed last:border-0">
                    <span>{b.customerName}</span>
                    <span className="text-xs text-muted-foreground flex-1 text-right">{b.methods.map(methodShort).join(", ")}</span>
                    {canEdit && (
                      <Button variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={busy}
                        onClick={() => { setText(""); setDlg({ kind: "anyway", stop: b }); }} data-testid={`button-add-anyway-${b.customerId}`}>
                        {t("snow.run.addAnyway")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {/* Print target: always mounted under <body>, shown only by @media print (index.css hides the app shell). */}
      {typeof document !== "undefined" && createPortal(<div data-print-sheet="" className="hidden print:block">{printed("print-sheet")}</div>, document.body)}

      {/* Skip */}
      <Dialog open={dlg?.kind === "skip"} onOpenChange={o => !o && setDlg(null)}>
        <DialogContent className="max-w-lg">
          {dlg?.kind === "skip" && (
            <form onSubmit={e => {
              e.preventDefault();
              const reason = skipChoice === "other" ? text.trim() : t(`snow.run.skipReasons.${skipChoice}`);
              if (reason) run(dlg.stop, { action: "skip", reason });
            }}>
              <DialogHeader>
                <DialogTitle>{t("snow.run.skipTitle", { name: dlg.stop.customerName })}</DialogTitle>
                <DialogDescription>{t("snow.run.skipDesc")}</DialogDescription>
              </DialogHeader>
              <div className="space-y-3 mt-4">
                <Label>{t("snow.run.reason")}</Label>
                <Select value={skipChoice} onValueChange={setSkipChoice}>
                  <SelectTrigger data-testid="select-skip-reason"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SKIP_REASONS.map(r => <SelectItem key={r} value={r}>{t(`snow.run.skipReasons.${r}`)}</SelectItem>)}
                    <SelectItem value="other">{t("snow.run.skipReasons.other")}</SelectItem>
                  </SelectContent>
                </Select>
                {skipChoice === "other" && <Input value={text} onChange={e => setText(e.target.value)} autoFocus data-testid="input-skip-other" />}
              </div>
              <DialogFooter className="pt-5">
                <Button type="button" variant="outline" onClick={() => setDlg(null)}>{t("common.cancel")}</Button>
                <Button type="submit" disabled={busy || (skipChoice === "other" && !text.trim())} data-testid="button-confirm-skip">{t("snow.run.skipStop")}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Enter times */}
      <Dialog open={dlg?.kind === "times"} onOpenChange={o => !o && setDlg(null)}>
        <DialogContent className="max-w-lg">
          {dlg?.kind === "times" && (
            <form onSubmit={e => { e.preventDefault(); if (timesOk) run(dlg.stop, { action: "times", arrivedAt: new Date(arr).toISOString(), leftAt: new Date(left).toISOString() }); }}>
              <DialogHeader>
                <DialogTitle>{t("snow.run.timesTitle", { name: dlg.stop.customerName })}</DialogTitle>
                <DialogDescription>{t("snow.run.timesDesc", { team: team.name })}</DialogDescription>
              </DialogHeader>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
                <div><Label>{t("snow.run.arrivedLabel")}</Label><Input type="datetime-local" value={arr} onChange={e => setArr(e.target.value)} data-testid="input-arrived" /></div>
                <div><Label>{t("snow.run.leftLabel")}</Label><Input type="datetime-local" value={left} onChange={e => setLeft(e.target.value)} data-testid="input-left" /></div>
              </div>
              {arr && left && !timesOk && <p className="text-xs text-destructive mt-2">{t("snow.run.timesOrder")}</p>}
              <DialogFooter className="pt-5">
                <Button type="button" variant="outline" onClick={() => setDlg(null)}>{t("common.cancel")}</Button>
                <Button type="submit" disabled={busy || !timesOk} data-testid="button-save-times">{t("snow.run.save")}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Ice melt */}
      <Dialog open={dlg?.kind === "ice"} onOpenChange={o => !o && setDlg(null)}>
        <DialogContent className="max-w-sm">
          {dlg?.kind === "ice" && (
            <form onSubmit={e => { e.preventDefault(); if (iceOk) run(dlg.stop, { action: "ice", lbs: iceVal }); }}>
              <DialogHeader>
                <DialogTitle>{t("snow.run.iceTitle", { name: dlg.stop.customerName })}</DialogTitle>
                <DialogDescription>{t("snow.run.iceDesc")}</DialogDescription>
              </DialogHeader>
              <div className="mt-4"><Label>{t("snow.run.lbs")}</Label><Input inputMode="decimal" value={text} onChange={e => setText(e.target.value)} autoFocus data-testid="input-ice-lbs" /></div>
              <DialogFooter className="pt-5">
                <Button type="button" variant="outline" onClick={() => setDlg(null)}>{t("common.cancel")}</Button>
                <Button type="submit" disabled={busy || !iceOk} data-testid="button-save-ice">{t("snow.run.save")}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Add anyway */}
      <Dialog open={dlg?.kind === "anyway"} onOpenChange={o => !o && setDlg(null)}>
        <DialogContent className="max-w-lg">
          {dlg?.kind === "anyway" && (
            <form onSubmit={e => { e.preventDefault(); if (text.trim()) anyway.mutate({ customerId: dlg.stop.customerId, teamId: team.id, addAnyway: true, reason: text.trim() }); }}>
              <DialogHeader>
                <DialogTitle>{t("snow.run.anywayTitle", { name: dlg.stop.customerName })}</DialogTitle>
                <DialogDescription>{t("snow.run.anywayDesc")}</DialogDescription>
              </DialogHeader>
              <div className="mt-4"><Label>{t("snow.run.reason")}</Label><Input value={text} onChange={e => setText(e.target.value)} placeholder={t("snow.run.reasonPlaceholder")} autoFocus data-testid="input-anyway-reason" /></div>
              <DialogFooter className="pt-5">
                <Button type="button" variant="outline" onClick={() => setDlg(null)}>{t("common.cancel")}</Button>
                <Button type="submit" disabled={busy || !text.trim()} data-testid="button-confirm-anyway">{t("snow.run.addAnyway")}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <OneOffDialog
        open={dlg?.kind === "oneOff"} onOpenChange={o => setDlg(o ? { kind: "oneOff" } : null)}
        eventId={eventId} companyId={companyId} seasonId={sheets.event.seasonId} teams={sheets.teams} defaultTeamId={team.id}
        onAdded={tid => { if (tid !== team.id) navigate(withSeason(`/dashboard/snow/${eventId}/teams/${tid}`, season)); }}
      />
    </div>
  );
}
