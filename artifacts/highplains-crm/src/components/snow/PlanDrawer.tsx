import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { Map as MapIcon } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { contractTermHref } from "@/components/customer/CustomerContractPanels";
import { METHOD_COLORS, TEAM_METHODS, apiErrorText, isConflict, shortDate, snowJson, type TeamMethod } from "@/lib/snow";
import {
  blankTeamDraft, teamDraftKey, contractDepthFor, draftProblem, draftsFromProperty, needsPayload, overrideOf, snowPlanKey, triggerLabel,
  type NeedDraft, type NeedDrafts, type SnowPlanProperty, type SnowPlanTeam, type SnowPriorityTag,
} from "@/lib/snowPlan";

export type PlanScope = { companyId: string; seasonId: string };
const NONE = "__none__";


/* ---------- Shared per-property save queue ---------- */
type Job = { json: string; drafts: NeedDrafts; send: () => Promise<unknown>; onError: (e: unknown) => void; done: () => void };
export interface SaveQueue {
  inFlight: boolean; sending: string; pending: Job | null; lastSent: string; drafts: NeedDrafts; failed: boolean;
  settledAt: number; revertRev: number; subs: Set<() => void>;
  revision: number; hasUnsaved: boolean;
  retainedNotes: Map<string, string>;
  savedDrafts: NeedDrafts;
}
/** Keyed by user|company|season|customer, so scopes never share a queue. */
export const planSaveQueues = new Map<string, SaveQueue>();
const boardSubscribers = new Set<() => void>();
let boardRevision = 0;
const notify = (q: SaveQueue) => {
  q.subs.forEach(f => f());
  boardRevision++;
  boardSubscribers.forEach(f => f());
};
const busy = (q: SaveQueue) => q.inFlight || !!q.pending;
/** Board writes must not overtake a queued whole-set save, or use its stale projection. */
export function planWritesBlocked(prefix: string, dataUpdatedAt: number) {
  return [...planSaveQueues].some(([key, q]) => key.startsWith(prefix)
    && (busy(q) || q.hasUnsaved || q.settledAt > dataUpdatedAt));
}
export function usePlanWritesBlocked(prefix: string, dataUpdatedAt: number) {
  useSyncExternalStore(
    fn => { boardSubscribers.add(fn); return () => { boardSubscribers.delete(fn); }; },
    () => boardRevision,
  );
  return planWritesBlocked(prefix, dataUpdatedAt);
}
function pump(q: SaveQueue) {
  if (q.inFlight || !q.pending) { notify(q); return; }
  const job = q.pending;
  q.pending = null; q.inFlight = true; q.sending = job.json; notify(q);
  job.send()
    .then(() => { q.lastSent = job.json; q.savedDrafts = job.drafts; q.failed = false; })
    .catch((e: unknown) => { q.failed = true; job.onError(e); })
    .finally(() => { q.inFlight = false; q.settledAt = Date.now(); job.done(); pump(q); });
}
function openQueue(key: string, property: SnowPlanProperty, dataUpdatedAt: number): SaveQueue {
  const existing = planSaveQueues.get(key);
  if (existing) {
    const dirty = existing.failed || !!draftProblem(existing.drafts, property.contract)
      || JSON.stringify(needsPayload(existing.drafts, property.contract)) !== existing.lastSent;
    // Keep our own copy while saving, unsaved, or until the plan has refetched after the last save.
    if (busy(existing) || dirty || dataUpdatedAt <= existing.settledAt) return existing;
  }
  const drafts = draftsFromProperty(property);
  const q: SaveQueue = existing ?? { inFlight: false, sending: "", pending: null, lastSent: "", drafts, failed: false, settledAt: 0, revertRev: 0, subs: new Set(), revision: 0, hasUnsaved: false, retainedNotes: new Map(), savedDrafts: drafts };
  q.retainedNotes.clear();
  q.drafts = drafts; q.savedDrafts = drafts; q.lastSent = JSON.stringify(needsPayload(drafts, property.contract)); q.failed = false;
  q.hasUnsaved = false;
  planSaveQueues.set(key, q);
  return q;
}

export function PlanDrawer({ scope, property, teams, today, canEdit, isCurrent, stashKey, dataUpdatedAt, onClose }: {
  scope: PlanScope; property: SnowPlanProperty; teams: SnowPlanTeam[]; today: string | null; canEdit: boolean; isCurrent: () => boolean;
  stashKey: string; dataUpdatedAt: number; onClose: () => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const contract = property.contract;

  // One serialized save queue per company|season|customer, outliving this panel: a fast close and reopen
  // continues the same queue, so an older whole-set PUT can never land after a newer one.
  const q = useRef<SaveQueue>(null as unknown as SaveQueue);
  if (!q.current) q.current = openQueue(stashKey, property, dataUpdatedAt);
  const [drafts, setDrafts] = useState<NeedDrafts>(() => q.current.drafts);
  const [problem, setProblem] = useState<{ method: TeamMethod; key: string } | null>(() => draftProblem(q.current.drafts, contract) as { method: TeamMethod; key: string } | null);
  const [, rerender] = useState(0);
  const [notes, setNotes] = useState(property.settings.notes ?? "");
  const latest = useRef(drafts);
  latest.current = drafts;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const queue = q.current;
    let seenRevert = queue.revertRev;
    const sub = () => {
      if (queue.revertRev !== seenRevert) { seenRevert = queue.revertRev; latest.current = queue.drafts; setDrafts(queue.drafts); }
      rerender(n => n + 1);
    };
    queue.subs.add(sub);
    return () => { queue.subs.delete(sub); };
  }, []);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: snowPlanKey(scope.companyId, scope.seasonId) });
    void qc.invalidateQueries({ queryKey: ["/api/snow/teams", scope.companyId] });
  };

  const commit = (next: NeedDrafts) => {
    const queue = q.current;
    queue.drafts = next;
    const prob = draftProblem(next, contract);
    setProblem(prob as { method: TeamMethod; key: string } | null);
    if (prob) { notify(queue); return; }
    const body = needsPayload(next, contract);
    const json = JSON.stringify(body);
    queue.hasUnsaved = json !== queue.lastSent;
    if (json === (queue.pending?.json ?? (queue.inFlight ? queue.sending : queue.lastSent)) && !(queue.failed && !queue.pending && !queue.inFlight)) { notify(queue); return; }
    const revision = queue.revision;
    const url = `/api/snow/plan/needs/${encodeURIComponent(property.id)}?season=${encodeURIComponent(scope.seasonId)}`;
    queue.pending = {
      json, drafts: next,
      send: () => snowJson("PUT", url, scope.companyId, body),
      onError: (e: unknown) => {
        if (isCurrent()) toast({ title: isConflict(e) ? t("snow.plan.teamRejected") : t("snow.plan.saveFailed"), description: apiErrorText(e), variant: "destructive" });
        if (!isConflict(e)) return; // keep the draft; status stays "Not saved" and the next change retries
        // A rejected older request does not own a newer correction or its pending payload.
        if (queue.revision !== revision) return;
        // Nothing changed server-side: put rejected team picks back to what was saved, keep typed text.
        const reverted = { ...queue.drafts } as NeedDrafts;
        for (const m of TEAM_METHODS) {
          const saved = queue.savedDrafts[m];
          const rows = saved.needed ? saved.teams : [];
          const restored = rows.map(sv => {
            const key = teamDraftKey(m, sv);
            const typed = reverted[m].teams.find(row => teamDraftKey(m, row) === key);
            return { ...sv, note: queue.retainedNotes.get(key) ?? typed?.note ?? sv.note };
          });
          reverted[m] = { ...reverted[m], teams: restored.length ? restored : [blankTeamDraft()], needed: saved.needed };
        }
        queue.drafts = reverted;
        queue.failed = JSON.stringify(needsPayload(reverted, contract)) !== queue.lastSent;
        queue.revertRev++;
      },
      done: () => {
        queue.hasUnsaved = !!draftProblem(queue.drafts, contract)
          || JSON.stringify(needsPayload(queue.drafts, contract)) !== queue.lastSent;
        invalidate();
      },
    };
    pump(queue);
  };

  const flush = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } commit(latest.current); };
  // Pending typing is saved (to its own company/season) when the panel closes or the scope changes.
  useEffect(() => () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; commit(latest.current); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (m: TeamMethod, patch: Partial<NeedDraft>, mode: "now" | "later") => {
    const next = { ...latest.current, [m]: { ...latest.current[m], ...patch } };
    // Removed saved rows can return after a rejected write; retain their typed
    // notes independently of the currently visible list.
    for (const row of [...latest.current[m].teams, ...next[m].teams])
      q.current.retainedNotes.set(teamDraftKey(m, row), row.note);
    q.current.revision++;
    q.current.hasUnsaved = true;
    q.current.drafts = next;
    notify(q.current);
    latest.current = next;
    setDrafts(next);
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (mode === "now") commit(next);
    else timer.current = setTimeout(() => { timer.current = null; commit(latest.current); }, 900);
  };

  const close = () => {
    flush();
    if (draftProblem(latest.current, contract) || q.current.failed) toast({ title: t("snow.plan.drawer.notSaved"), description: t("snow.plan.drawer.notSavedBody"), variant: "destructive" });
    onClose();
  };

  const sitePatch = (body: Record<string, unknown>, ok: string) =>
    snowJson("PATCH", `/api/snow/sites/${encodeURIComponent(property.id)}`, scope.companyId, body)
      .then(() => { if (isCurrent()) toast({ title: ok }); })
      .catch((e: unknown) => isCurrent() && toast({ title: t("snow.plan.saveFailed"), description: apiErrorText(e), variant: "destructive" }))
      .finally(invalidate);

  const words = { any: t("snow.plan.any"), unknown: "?" };
  const tag = property.settings.priorityTag;
  const requested = property.settings.mapRequestedOn;

  return (
    <Sheet open onOpenChange={o => { if (!o) close(); }}>
      <SheetContent side="right" className="w-full sm:max-w-[460px] p-0 flex flex-col gap-0" data-testid="drawer-plan-property">
        <SheetHeader className="px-6 pt-5 pb-3 border-b text-left space-y-1">
          <SheetTitle className="text-lg" data-testid="text-drawer-name">{property.name}</SheetTitle>
          <SheetDescription className="text-sm">
            {contract.label}
            {canEdit && <> · <Link href={contractTermHref(contract as unknown as Parameters<typeof contractTermHref>[0])} className="text-primary hover:underline" data-testid="link-open-contract">{t("snow.plan.drawer.openContract")}</Link></>}
          </SheetDescription>
          <div className="text-sm">
            <span className="text-muted-foreground">{t("snow.plan.drawer.triggers")} </span>
            {contract.snowTriggers ? <span data-testid="text-contract-triggers">{contract.snowTriggers}</span> : <span className="text-[hsl(var(--est-warn))]">{t("snow.plan.drawer.notStated")}</span>}
          </div>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          <p className="text-xs text-muted-foreground mb-2.5">{t("snow.plan.drawer.intro")}</p>
          {TEAM_METHODS.map(m => {
            const d = drafts[m];
            const c = METHOD_COLORS[m];
            const depth = contractDepthFor(m, contract);
            const ov = d.needed ? overrideOf(d, contract) : null;
            const capable = teams.filter(tm => tm.methods.includes(m));
            const err = problem?.method === m ? t(problem.key) : null;
            return (
              <div key={m} className={`rounded-lg border border-l-4 px-3 py-2.5 mb-2.5 ${d.needed ? "" : "opacity-70"}`} style={{ borderLeftColor: d.needed ? c : undefined }} data-testid={`row-need-${m}`}>
                <label className="flex items-center gap-2 text-sm font-semibold">
                  <Checkbox checked={d.needed} disabled={!canEdit} onCheckedChange={v => update(m, { needed: v === true, teams: [blankTeamDraft()] }, "now")} data-testid={`check-need-${m}`} />
                  {t(`snow.methods.long.${m}`)}
                  {ov != null && ov !== undefined && <Badge className="border-transparent bg-[hsl(var(--est-warn-bg))] text-[hsl(var(--est-warn))] hover:bg-[hsl(var(--est-warn-bg))] text-[10.5px] px-1.5 py-0">{t("snow.plan.drawer.differs")}</Badge>}
                </label>
                {d.needed && (
                  <div className="grid grid-cols-[90px_minmax(0,1fr)] gap-2 mt-2 items-center">
                    {m !== "ice_melt" && (
                      <>
                        <Label className="text-xs text-muted-foreground font-normal" htmlFor={`trig-${m}`}>{t("snow.plan.drawer.trigger")}</Label>
                        <div className="flex items-center gap-2">
                          <Input id={`trig-${m}`} className="w-[90px] h-8 text-[13px]" inputMode="decimal" value={d.trigger} disabled={!canEdit}
                            placeholder={depth == null ? "?" : String(depth)} onChange={e => update(m, { trigger: e.target.value }, "later")} onBlur={flush} data-testid={`input-trigger-${m}`} />
                          <span className="text-xs text-muted-foreground">
                            {t("snow.plan.drawer.inchesContract")} {depth == null ? <span className="text-destructive">{t("snow.plan.drawer.notStatedShort")}</span> : triggerLabel(depth, words)}
                          </span>
                        </div>
                        {ov != null && (
                          <>
                            <Label className="text-xs text-muted-foreground font-normal" htmlFor={`reason-${m}`}>{t("snow.plan.drawer.reason")}</Label>
                            <Input id={`reason-${m}`} className="h-8 text-[13px]" value={d.reason} disabled={!canEdit} placeholder={t("snow.plan.drawer.reasonPh")}
                              onChange={e => update(m, { reason: e.target.value }, "later")} onBlur={flush} data-testid={`input-reason-${m}`} />
                          </>
                        )}
                      </>
                    )}
                    {d.teams.map((row, index) => {
                      const suffix = index ? `${m}-${index}` : m;
                      const strayTeam = row.teamId && !capable.some(tm => tm.id === row.teamId) ? teams.find(tm => tm.id === row.teamId) : undefined;
                      const patchRow = (patch: Partial<typeof row>, mode: "now" | "later") =>
                        update(m, { teams: d.teams.map((value, i) => i === index ? { ...value, ...patch } : value) }, mode);
                      return (
                        <div key={teamDraftKey(m, row)} className="col-span-2 grid grid-cols-[90px_minmax(0,1fr)] gap-2 items-center" data-testid={`team-row-${m}-${index}`}>
                          <Label className="text-xs text-muted-foreground font-normal">{t("snow.plan.drawer.team")}</Label>
                          <div className="flex gap-1">
                            <Select value={row.teamId || NONE} disabled={!canEdit} onValueChange={v => patchRow({ teamId: v === NONE ? "" : v }, "now")}>
                              <SelectTrigger className="h-8 text-[13px]" data-testid={`select-team-${suffix}`}><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value={NONE}>{t("snow.plan.needsTeam")}</SelectItem>
                                {strayTeam && <SelectItem value={strayTeam.id} disabled>{t("snow.plan.drawer.doesntRun", { name: strayTeam.name })}</SelectItem>}
                                {capable.map(tm => <SelectItem key={tm.id} value={tm.id}>{tm.name}</SelectItem>)}
                              </SelectContent>
                            </Select>
                            {index > 0 && <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={!canEdit}
                              aria-label={t("snow.plan.drawer.removeTeam")} data-testid={`remove-team-${m}-${index}`}
                              onClick={() => update(m, { teams: d.teams.filter((_, i) => i !== index) }, "now")}>×</Button>}
                          </div>
                          <Label className="text-xs text-muted-foreground font-normal" htmlFor={`note-${suffix}`}>{t("snow.plan.drawer.scopeNote")}</Label>
                          <Input id={`note-${suffix}`} className="h-8 text-[13px]" value={row.note} disabled={!canEdit} placeholder={t("snow.plan.drawer.scopeNotePh")}
                            onChange={e => patchRow({ note: e.target.value }, "later")} onBlur={flush} data-testid={`input-note-${suffix}`} />
                        </div>
                      );
                    })}
                    {canEdit && capable.some(tm => !d.teams.some(row => row.teamId === tm.id)) &&
                      <Button type="button" variant="ghost" size="sm" className="col-span-2 justify-self-start" data-testid={`add-team-${m}`}
                        onClick={() => update(m, { teams: [...d.teams, blankTeamDraft()] }, "now")}>{t("snow.plan.drawer.addTeam")}</Button>}
                    {err && <p className="col-span-2 text-xs text-destructive" data-testid={`error-need-${m}`}>{err}</p>}
                  </div>
                )}
              </div>
            );
          })}

          <div className="rounded-lg border px-3 py-2.5 mb-2.5" data-testid="section-snow-map">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">{t("snow.plan.drawer.snowMap")}</span>
              {property.hasSnowMap ? <Badge variant="outline">{t("snow.plan.drawer.onFile")}</Badge>
                : <Badge className="border-transparent bg-[hsl(var(--est-warn-bg))] text-[hsl(var(--est-warn))] hover:bg-[hsl(var(--est-warn-bg))]" data-testid="status-map">
                  {requested ? t("snow.plan.requestedOn", { date: shortDate(requested) }) : t("snow.plan.drawer.missing")}</Badge>}
            </div>
            <div className="text-xs text-muted-foreground mt-1">{t("snow.plan.drawer.mapHelp")}</div>
            <div className="flex flex-wrap gap-2 mt-2">
              <Button asChild variant="outline" size="sm" className="h-7 text-xs">
                <Link href={`/dashboard/maps?customerId=${encodeURIComponent(property.id)}`} data-testid={!property.hasSnowMap && requested ? "button-map-received" : "link-manage-map"}>
                  <MapIcon className="h-3.5 w-3.5 mr-1" />{property.hasSnowMap ? t("snow.plan.drawer.openMaps") : requested ? t("snow.plan.drawer.markReceived") : t("snow.plan.drawer.addMap")}
                </Link>
              </Button>
              {canEdit && !property.hasSnowMap && !requested && !!today && (
                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => sitePatch({ mapRequestedOn: today }, t("snow.plan.drawer.markedRequested"))} data-testid="button-map-requested">{t("snow.plan.drawer.markRequested")}</Button>
              )}
              {canEdit && property.hasSnowMap && requested && (
                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => sitePatch({ mapRequestedOn: null }, t("snow.plan.drawer.markedReceived"))} data-testid="button-clear-request">{t("snow.plan.drawer.clearRequest")}</Button>
              )}
            </div>
            {!property.hasSnowMap && requested && <p className="text-xs text-muted-foreground mt-2" data-testid="text-map-received-hint">{t("snow.plan.drawer.receivedHint")}</p>}
          </div>

          <Label className="text-sm">{t("snow.plan.drawer.priority")}</Label>
          <Select value={tag ?? NONE} disabled={!canEdit} onValueChange={v => sitePatch({ priorityTag: v === NONE ? null : (v as SnowPriorityTag) }, t("snow.plan.saved"))}>
            <SelectTrigger className="mt-1.5" data-testid="select-priority"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{t("snow.plan.drawer.none")}</SelectItem>
              <SelectItem value="open_by_7am">{t("snow.plan.tag.open_by_7am")}</SelectItem>
              <SelectItem value="daytime_traffic">{t("snow.plan.tag.daytime_traffic")}</SelectItem>
            </SelectContent>
          </Select>

          <Label className="text-sm mt-3 block" htmlFor="site-notes">{t("snow.plan.drawer.siteNotes")}</Label>
          <Textarea id="site-notes" className="mt-1.5 text-sm" rows={3} value={notes} disabled={!canEdit} onChange={e => setNotes(e.target.value)}
            onBlur={() => { if (notes.trim() !== (property.settings.notes ?? "").trim()) void sitePatch({ notes: notes.trim() || null }, t("snow.plan.saved")); }} data-testid="input-site-notes" />
        </div>

        <SheetFooter className="px-6 py-3 border-t flex-row items-center justify-between sm:justify-between gap-2">
          <span className="text-xs text-muted-foreground" data-testid="text-save-state">
            {!canEdit ? t("snow.plan.readOnly") : busy(q.current) ? t("snow.plan.drawer.saving") : problem || q.current.failed ? t("snow.plan.drawer.notSaved") : t("snow.plan.drawer.savesAsYouGo")}
          </span>
          <Button onClick={close} data-testid="button-drawer-done">{t("snow.plan.drawer.done")}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
