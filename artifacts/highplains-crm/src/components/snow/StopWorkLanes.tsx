import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus } from "lucide-react";
import { isServiceRecorded } from "../../../../../lib/db/src/snowRunContracts";
import { queryClient } from "@/lib/queryClient";
import { MethodChip, teamColor } from "@/components/snow/teamBits";
import { SnowPropertyPhotoSlot } from "@/components/snow/SnowPropertyPhotoSlot";
import { TEAM_METHODS, apiErrorText, snowJson, type TeamMethod } from "@/lib/snow";
import {
  OUR_CREW_TEAM_ID, canMoveTo, invalidateStorm, teamAvailableMethods, teamKindKey,
  type RunStop, type RunStopAction, type RunTeam, type SnowStormPhoto,
} from "@/lib/snowRun";

function fmtNum(n: number | string | null | undefined): string {
  const num = Number(n);
  if (!Number.isFinite(num)) return "";
  return String(Math.round(num * 100) / 100);
}

const NEEDS_BADGE = "border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 text-[11px]";

function WorkMethodRow({
  stop, method, canEdit, onSave, onRemove, isPending,
}: {
  stop: RunStop; method: TeamMethod; canEdit: boolean;
  onSave: (body: RunStopAction) => void; onRemove?: () => void; isPending: boolean;
}) {
  const { t } = useTranslation();
  const existing = (stop.work ?? []).find(w => w.method === method);
  const [people, setPeople] = useState(existing ? String(existing.people) : "1");
  const [hours, setHours] = useState(existing ? fmtNum(existing.hours) : "");
  const [iceStr, setIceStr] = useState(stop.iceMeltLbs != null ? fmtNum(stop.iceMeltLbs) : "");

  useEffect(() => {
    setPeople(existing ? String(existing.people) : "1");
    setHours(existing ? fmtNum(existing.hours) : "");
  }, [existing?.people, existing?.hours]);
  useEffect(() => {
    setIceStr(stop.iceMeltLbs != null ? fmtNum(stop.iceMeltLbs) : "");
  }, [stop.iceMeltLbs]);

  const commit = (overrideHours?: string) => {
    if (!canEdit) return;
    const hRaw = (overrideHours ?? hours).trim();
    if (hRaw === "") return;
    const hNum = Number(hRaw);
    const pNum = Number.parseInt(people.trim() || "1", 10);
    if (!Number.isFinite(hNum) || hNum < 0 || hNum > 99) return;
    if (!Number.isInteger(pNum) || pNum < 1 || pNum > 99) return;
    const roundedH = Math.round(hNum * 100) / 100;
    if (existing && existing.people === pNum && Math.round(existing.hours * 100) / 100 === roundedH) return;
    if (!existing && roundedH === 0 && pNum === 1) return;
    onSave({ action: "work", method, people: pNum, hours: roundedH });
  };
  const commitIce = () => {
    if (!canEdit) return;
    const raw = iceStr.trim();
    if (raw === "") return;
    const lbs = Number(raw);
    if (!Number.isFinite(lbs) || lbs < 0 || lbs > 100000) return;
    if (stop.iceMeltLbs != null && Math.round(Number(stop.iceMeltLbs) * 100) / 100 === Math.round(lbs * 100) / 100) return;
    onSave({ action: "ice", lbs });
  };

  const isIce = method === "ice_melt";
  // Hand shoveling counts people. Elsewhere the field only shows saved data above one.
  const showPeople = method === "hand" || (existing?.people ?? 1) > 1;
  const recorded = isServiceRecorded({ work: stop.work, iceMeltLbs: stop.iceMeltLbs }, method);
  const poundsOnly = isIce && Number(stop.iceMeltLbs ?? 0) > 0 && !(Number(existing?.hours ?? 0) > 0);
  const suggested = !existing && stop.suggestedHours != null ? stop.suggestedHours : null;

  return (
    <div className="space-y-1" data-testid={`row-work-${stop.id}-${method}`}>
      <div className="flex items-center gap-2">
        <MethodChip method={method} />
        {!recorded && stop.status !== "skipped" && (
          <Badge variant="outline" className={NEEDS_BADGE} data-testid={`badge-needs-hours-${stop.id}-${method}`}>
            {t(isIce ? "snow.services.needsHoursOrPounds" : "snow.services.needsHours")}
          </Badge>
        )}
        <span className="flex-1" />
        {onRemove && (
          <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs text-muted-foreground"
            disabled={isPending} onClick={onRemove} data-testid={`button-remove-service-${stop.id}-${method}`}>
            {t("snow.services.remove")}
          </Button>
        )}
      </div>
      <div className="flex gap-2 items-end">
        {showPeople && (
          <div className="flex-1 min-w-0">
            <Label className="text-[11px] text-muted-foreground" htmlFor={`people-${stop.id}-${method}`}>
              {t("snow.steps.people")}
            </Label>
            <Input
              id={`people-${stop.id}-${method}`}
              type="number"
              min={1}
              max={99}
              step={1}
              className="h-8 text-sm tabular-nums"
              value={people}
              disabled={!canEdit || isPending}
              onChange={e => setPeople(e.target.value)}
              onBlur={() => commit()}
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
              data-testid={`input-work-people-${stop.id}-${method}`}
            />
          </div>
        )}
        <div className="flex-1 min-w-0">
          <Label className="text-[11px] text-muted-foreground" htmlFor={`hours-${stop.id}-${method}`}>
            {t(isIce ? "snow.services.appHours" : "snow.steps.hoursOnSite")}
          </Label>
          <Input
            id={`hours-${stop.id}-${method}`}
            type="number"
            min={0}
            max={99}
            step={0.25}
            placeholder={suggested != null ? String(suggested) : "0"}
            className="h-8 text-sm tabular-nums"
            value={hours}
            disabled={!canEdit || isPending}
            onChange={e => setHours(e.target.value)}
            onBlur={() => commit()}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
            data-testid={`input-work-hours-${stop.id}-${method}`}
          />
        </div>
        {isIce && (
          <div className="flex-1 min-w-0">
            <Label className="text-[11px] text-muted-foreground" htmlFor={`ice-${stop.id}`}>
              {t("snow.steps.iceMeltLb")}
            </Label>
            <Input
              id={`ice-${stop.id}`}
              type="number"
              min={0}
              max={100000}
              step={10}
              placeholder="0"
              className="h-8 text-sm tabular-nums"
              value={iceStr}
              disabled={!canEdit || isPending}
              onChange={e => setIceStr(e.target.value)}
              onBlur={commitIce}
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); commitIce(); } }}
              data-testid={`input-stop-ice-${stop.id}`}
            />
          </div>
        )}
      </div>
      {poundsOnly && (
        <p className="text-xs text-muted-foreground" data-testid={`text-pounds-only-${stop.id}`}>{t("snow.services.poundsOnly")}</p>
      )}
      {suggested != null && canEdit && (
        <div className="flex items-center justify-between text-xs text-muted-foreground pt-0.5">
          <span>{t("snow.steps.suggestedHoursHint", { hours: fmtNum(suggested) })}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => { setHours(fmtNum(suggested)); commit(fmtNum(suggested)); }}
            data-testid={`button-use-suggested-${stop.id}-${method}`}
          >
            {t("snow.steps.useSuggested", { hours: fmtNum(suggested) })}
          </Button>
        </div>
      )}
    </div>
  );
}

function StopCard({
  stop, team, allTeams, canEdit, logMode, onAction, isPending,
  eventId, companyId, photo, canEditPhotos,
}: {
  stop: RunStop; team: RunTeam; allTeams: RunTeam[]; canEdit: boolean; logMode: boolean;
  onAction: (stopId: string, body: RunStopAction) => void; isPending: boolean;
  eventId?: string; companyId: string | null; photo: SnowStormPhoto | null; canEditPhotos: boolean;
}) {
  const { t } = useTranslation();
  /** A service, or "stop" for the whole property, awaiting confirmation. */
  const [confirm, setConfirm] = useState<TeamMethod | "stop" | null>(null);

  const teamLabel = team.id === OUR_CREW_TEAM_ID ? t("snow.steps.ourCrew") : team.name;
  const movedFromName = stop.movedFromTeamId
    ? allTeams.find(tm => tm.id === stop.movedFromTeamId)?.name ?? stop.movedFromTeamId
    : null;

  const moveTargets = allTeams.filter(tm =>
    tm.id !== OUR_CREW_TEAM_ID && tm.id !== stop.teamId && canMoveTo(stop.methods, tm),
  );
  const canMoveToOurCrew = stop.teamId !== null;
  const showMove = canEdit && stop.status !== "on_site" && (canMoveToOurCrew || moveTargets.length > 0);

  const workRows = stop.work ?? [];
  const iceNum = stop.iceMeltLbs != null ? Number(stop.iceMeltLbs) : 0;
  const summaryParts: string[] = [];
  if (workRows.length > 0 || iceNum > 0) {
    summaryParts.push(teamLabel);
    for (const w of workRows) {
      summaryParts.push(t(`snow.methods.short.${w.method}`));
      summaryParts.push(t("snow.steps.peopleCount", { count: w.people }));
      summaryParts.push(t("snow.steps.hoursShort", { hours: fmtNum(w.hours) }));
    }
    if (iceNum > 0) {
      summaryParts.push(t("snow.steps.lbsShort", { lbs: fmtNum(iceNum) }));
    }
  }

  const rowMethods: TeamMethod[] = TEAM_METHODS.filter(m =>
    stop.methods.includes(m) || workRows.some(w => w.method === m) || (m === "ice_melt" && iceNum > 0));
  const addable = TEAM_METHODS.filter(m => !rowMethods.includes(m)
    && (team.id === OUR_CREW_TEAM_ID || m === "ice_melt" || teamAvailableMethods(team).includes(m)));
  const removeService = (m: TeamMethod) => onAction(stop.id, { action: "services", methods: rowMethods.filter(x => x !== m) });
  const requestRemove = (m: TeamMethod) => {
    if (workRows.some(w => w.method === m && Number(w.hours) > 0) || (m === "ice_melt" && iceNum > 0)) setConfirm(m);
    else removeService(m);
  };
  const showEditable = logMode || stop.status === "done" || stop.enteredByOffice || stop.oneOff;

  const statusTone = stop.status === "done"
    ? "border-l-[hsl(94_57%_33%)]"
    : stop.status === "skipped"
      ? "border-l-muted-foreground opacity-70"
      : "border-l-border";

  return (
    <div
      className={`rounded-lg border border-l-4 ${statusTone} bg-background p-3 space-y-2.5`}
      data-testid={`stop-work-card-${stop.id}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-sm truncate" data-testid={`text-stop-name-${stop.id}`}>
            {stop.customerName}
          </div>
          {movedFromName && (
            <div className="text-xs text-blue-700 dark:text-blue-400 mt-0.5" data-testid={`text-moved-from-${stop.id}`}>
              {t("snow.steps.movedForThisStorm", { team: movedFromName })}
            </div>
          )}
        </div>
        <Badge
          variant={stop.status === "done" ? "default" : "secondary"}
          className="shrink-0 text-[11px]"
          data-testid={`badge-stop-status-${stop.id}`}
        >
          {stop.status === "done" ? t("snow.run.done")
            : stop.status === "skipped" ? t("snow.run.skipped")
              : stop.status === "on_site" ? t("snow.run.onSite")
                : t("snow.run.notStarted")}
        </Badge>
      </div>

      {summaryParts.length > 0 && (
        <div
          className="rounded-md bg-muted/50 px-2.5 py-1.5 text-xs font-medium text-foreground tabular-nums"
          data-testid={`text-stop-summary-${stop.id}`}
        >
          {summaryParts.join(" \u00b7 ")}
        </div>
      )}

      {showEditable && (
        <div className="space-y-2 pt-1">
          {rowMethods.map(m => (
            <WorkMethodRow
              key={m}
              stop={stop}
              method={m}
              canEdit={canEdit}
              isPending={isPending}
              onSave={body => onAction(stop.id, body)}
              onRemove={canEdit && rowMethods.length > 1 ? () => requestRemove(m) : undefined}
            />
          ))}
          {canEdit && (addable.length > 0 || stop.oneOff) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {addable.map(m => (
                <Button key={m} type="button" variant="outline" size="sm" className="h-6 rounded-full px-2 text-xs"
                  disabled={isPending} onClick={() => onAction(stop.id, { action: "services", methods: [...rowMethods, m] })}
                  data-testid={`button-add-service-${stop.id}-${m}`}>
                  <Plus className="h-3 w-3 mr-0.5" />{t(`snow.methods.long.${m}`)}
                </Button>
              ))}
              <span className="flex-1" />
              {stop.oneOff && (
                <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs text-destructive"
                  disabled={isPending} onClick={() => setConfirm("stop")} data-testid={`button-remove-property-${stop.id}`}>
                  {t("snow.services.removeProperty")}
                </Button>
              )}
            </div>
          )}
          {showMove && (
            <div className="pt-1 border-t border-dashed">
              <Label className="text-[11px] text-muted-foreground">{t("snow.steps.moveTeam")}</Label>
              <Select
                value=""
                disabled={isPending}
                onValueChange={v => {
                  if (!v) return;
                  onAction(stop.id, { action: "move", toTeamId: v === OUR_CREW_TEAM_ID ? null : v });
                }}
              >
                <SelectTrigger className="h-8 text-xs" data-testid={`select-move-stop-${stop.id}`}>
                  <SelectValue placeholder={t("snow.steps.moveTeam")} />
                </SelectTrigger>
                <SelectContent>
                  {canMoveToOurCrew && (
                    <SelectItem value={OUR_CREW_TEAM_ID}>{t("snow.steps.ourCrew")}</SelectItem>
                  )}
                  {moveTargets.map(tm => (
                    <SelectItem key={tm.id} value={tm.id}>{tm.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {eventId && (
            <SnowPropertyPhotoSlot
              eventId={eventId}
              customerId={stop.customerId}
              companyId={companyId}
              photo={photo}
              canEdit={canEditPhotos}
              mode="stop"
            />
          )}
        </div>
      )}
      <Dialog open={confirm !== null} onOpenChange={o => { if (!o) setConfirm(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {confirm === "stop" ? t("snow.services.removePropertyTitle", { name: stop.customerName })
                : confirm ? t("snow.services.removeServiceTitle", { name: t(`snow.methods.long.${confirm}`) }) : ""}
            </DialogTitle>
            <DialogDescription>
              {t(confirm === "stop" ? "snow.services.removePropertyDesc" : "snow.services.removeServiceDesc")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
            <Button variant="destructive" disabled={isPending} data-testid="button-confirm-remove"
              onClick={() => {
                if (confirm === "stop") onAction(stop.id, { action: "remove" });
                else if (confirm) removeService(confirm);
                setConfirm(null);
              }}>
              {t("snow.services.remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function StopWorkLanes({
  eventId, companyId, teams, allTeams, canEdit, canEditPhotos, photos = [], logMode,
}: {
  eventId?: string;
  companyId: string | null;
  teams: RunTeam[];
  allTeams: RunTeam[];
  canEdit: boolean;
  canEditPhotos?: boolean;
  photos?: SnowStormPhoto[];
  logMode: boolean;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const photoByCustomer = new Map((Array.isArray(photos) ? photos : []).map(p => [p.customerId, p]));

  const act = useMutation({
    mutationFn: ({ id, body }: { id: string; body: RunStopAction }) =>
      snowJson("PATCH", `/api/snow/run-stops/${id}`, companyId, body),
    onSuccess: (_result, { body }) => {
      const refreshed = invalidateStorm(queryClient);
      // A service list is sent whole, so stay busy until the card shows the saved one.
      if (body.action === "services" || body.action === "remove") return refreshed.then(() => undefined);
      return undefined;
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  if (!teams.length) return null;

  return (
    <div className="grid gap-3 grid-cols-1 md:grid-cols-2 lg:grid-cols-3" data-testid="stop-work-lanes">
      {teams.map(tm => {
        const crewColor = tm.id === OUR_CREW_TEAM_ID ? "hsl(80 61% 42%)" : teamColor(tm.color);
        return (
          <div
            key={tm.id}
            className="rounded-lg border bg-card flex flex-col"
            data-testid={`lane-${tm.id}`}
          >
            <div className="px-3 py-2.5 border-b bg-muted/40 rounded-t-lg">
              <div className="flex items-center gap-2">
                <span className="inline-block h-2.5 w-2.5 rounded-full shrink-0" style={{ background: crewColor }} />
                <span className="font-semibold text-sm">
                  {tm.id === OUR_CREW_TEAM_ID ? t("snow.steps.ourCrew") : tm.name}
                </span>
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">{t(teamKindKey(tm))}</div>
            </div>
            <div className="p-2.5 space-y-2.5 flex-1">
              {tm.stops.map(s => (
                <StopCard
                  key={s.id}
                  stop={s}
                  team={tm}
                  allTeams={allTeams}
                  canEdit={canEdit}
                  logMode={logMode}
                  isPending={act.isPending}
                  onAction={(id, body) => act.mutate({ id, body })}
                  eventId={eventId}
                  companyId={companyId}
                  photo={photoByCustomer.get(s.customerId) ?? null}
                  canEditPhotos={canEditPhotos ?? canEdit}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
