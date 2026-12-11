import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation, Link } from "wouter";
import { SnowSeasonPicker } from "@/components/snow/SnowSeasonPicker";
import { useSnowSeasonParam, withSeason } from "@/lib/snow";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ArrowLeft, Snowflake } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { MethodChip, teamColor } from "@/components/snow/teamBits";
import { apiErrorText, snowJson } from "@/lib/snow";
import { PREVIEW_QUERY, STORM_TIMINGS, invalidateStorm, parseInches, previewKey, teamTriggeredMethods, type RunSheetsEnvelope, type StormEntryMode, type StormTiming } from "@/lib/snowRun";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { SNOW_RANGES } from "@shared/schema";
import type { SnowEvent } from "@shared/schema";

export default function NewSnowEvent() {
  const { t } = useTranslation();
  const seasonParam = useSnowSeasonParam();
  const [, navigate] = useLocation();
  const { toast } = useToast();

  const now = new Date();
  const localDatetime = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

  const [eventName, setEventName] = useState("");
  const [startDateTime, setStartDateTime] = useState(localDatetime);
  const [endDateTime, setEndDateTime] = useState("");
  const [snowRange, setSnowRange] = useState("");
  const [reportedTotalInches, setReportedTotalInches] = useState("");
  const [measurementNotes, setMeasurementNotes] = useState("");
  const [eventNotes, setEventNotes] = useState("");
  const [timing, setTiming] = useState<StormTiming>("overnight");
  const [entryMode, setEntryMode] = useState<StormEntryMode>("run_sheets");
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? null;
  const inches = parseInches(reportedTotalInches);
  const inchesInvalid = Number.isNaN(inches);

  // Debounced preview input; the server builder is the only owner of sheet logic.
  const [previewJson, setPreviewJson] = useState<string | null>(null);
  useEffect(() => {
    const h = setTimeout(() => {
      if (inches == null || Number.isNaN(inches) || !startDateTime) { setPreviewJson(null); return; }
      setPreviewJson(JSON.stringify({ eventStartDateTime: new Date(startDateTime).toISOString(), timing, reportedTotalInches: inches }));
    }, 350);
    return () => clearTimeout(h);
  }, [inches, timing, startDateTime]);
  const preview = useQuery<RunSheetsEnvelope>({
    queryKey: previewKey(companyId, previewJson ?? ""),
    queryFn: () => snowJson<RunSheetsEnvelope>("GET", `/api/snow-events?preview=${encodeURIComponent(previewJson!)}`, companyId),
    enabled: !!previewJson && !!companyId,
    ...PREVIEW_QUERY,
  });

  const createMutation = useMutation({
    mutationFn: async (data: Record<string, unknown>) => {
      return snowJson<SnowEvent>("POST", "/api/snow-events", companyId, data);
    },
    onSuccess: (event) => {
      invalidateStorm(queryClient);
      toast({ title: t("snow.stormCreated") });
      navigate(withSeason(`/dashboard/snow/${event.id}`, seasonParam));
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (inchesInvalid) {
      toast({ title: t("snow.missingFields"), description: t("snow.run.inchesInvalid"), variant: "destructive" });
      return;
    }
    if (!snowRange || !startDateTime) {
      toast({ title: t("snow.missingFields"), description: t("snow.missingFieldsMsg"), variant: "destructive" });
      return;
    }
    createMutation.mutate({
      eventName: eventName || undefined,
      eventStartDateTime: new Date(startDateTime).toISOString(),
      eventEndDateTime: endDateTime ? new Date(endDateTime).toISOString() : undefined,
      snowRange,
      reportedTotalInches: inches ?? undefined,
      timing,
      entryMode,
      measurementNotes: measurementNotes || undefined,
      eventNotes: eventNotes || undefined,
    });
  };

  return (
    <div className="space-y-6 max-w-2xl" data-testid="new-snow-event-page">
      <div className="flex items-center gap-2">
        <Link href={withSeason("/dashboard/snow", seasonParam)}>
          <Button variant="ghost" size="icon" data-testid="button-back">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <Snowflake className="h-5 w-5 text-primary" />
        <h1 className="text-2xl font-bold tracking-tight">{t("snow.newStormEvent")}</h1>
        <div className="ml-auto"><SnowSeasonPicker /></div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("snow.stormDetails")}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <Label htmlFor="eventName">{t("snow.eventName")}</Label>
              <Input
                id="eventName"
                value={eventName}
                onChange={(e) => setEventName(e.target.value)}
                placeholder={t("snow.autoGenerateName")}
                data-testid="input-event-name"
              />
              <p className="text-xs text-muted-foreground mt-1">
                {t("snow.autoGenerateName")}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="startDateTime">{t("snow.startDateTime")}</Label>
                <Input
                  id="startDateTime"
                  type="datetime-local"
                  value={startDateTime}
                  onChange={(e) => setStartDateTime(e.target.value)}
                  required
                  data-testid="input-start-datetime"
                />
              </div>
              <div>
                <Label htmlFor="endDateTime">{t("snow.endDateTime")}</Label>
                <Input
                  id="endDateTime"
                  type="datetime-local"
                  value={endDateTime}
                  onChange={(e) => setEndDateTime(e.target.value)}
                  data-testid="input-end-datetime"
                />
              </div>
            </div>

            <div>
              <Label htmlFor="snowRange">{t("snow.accumulationRange")}</Label>
              <Select value={snowRange} onValueChange={setSnowRange} required>
                <SelectTrigger data-testid="select-snow-range">
                  <SelectValue placeholder={t("snow.selectRange")} />
                </SelectTrigger>
                <SelectContent>
                  {SNOW_RANGES.map(r => (
                    <SelectItem key={r} value={r}>{r}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="reportedTotalInches">{t("snow.reportedTotalInches")}</Label>
              <Input
                id="reportedTotalInches"
                value={reportedTotalInches}
                onChange={(e) => setReportedTotalInches(e.target.value)}
                placeholder="e.g. 3.5"
                inputMode="decimal"
                aria-invalid={inchesInvalid}
                data-testid="input-total-inches"
              />
              <p className="text-xs mt-1 text-muted-foreground">{t("snow.run.inchesHelp")}</p>
              {inchesInvalid && <p className="text-xs mt-1 text-destructive" data-testid="text-inches-invalid">{t("snow.run.inchesInvalid")}</p>}
            </div>

            <div>
              <Label htmlFor="timing">{t("snow.run.timing")}</Label>
              <Select value={timing} onValueChange={v => setTiming(v as StormTiming)}>
                <SelectTrigger id="timing" data-testid="select-timing"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {STORM_TIMINGS.map(k => <SelectItem key={k} value={k}>{t(`snow.run.timings.${k}`)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="measurementNotes">{t("snow.measurementNotes").replace(":", "")}</Label>
              <Textarea
                id="measurementNotes"
                value={measurementNotes}
                onChange={(e) => setMeasurementNotes(e.target.value)}
                data-testid="input-measurement-notes"
              />
            </div>

            <div>
              <div className="text-sm font-medium mb-1.5">{t("snow.run.previewTitle")}</div>
              <div className="rounded-xl border bg-background" data-testid="preview-run-sheets">
                {!previewJson ? (
                  <p className="px-4 py-3 text-sm text-muted-foreground">{t("snow.run.previewEmpty")}</p>
                ) : preview.isLoading ? (
                  <div className="p-3 space-y-2">{[1, 2, 3].map(i => <Skeleton key={i} className="h-6" />)}</div>
                ) : preview.isError ? (
                  <div className="px-4 py-3 text-sm text-destructive flex items-center gap-2">
                    {t("snow.run.previewFailed")}
                    <Button type="button" variant="outline" size="sm" onClick={() => preview.refetch()}>{t("snow.shell.retry")}</Button>
                  </div>
                ) : !preview.data?.event.seasonId && !preview.data?.teams.length ? (
                  <p className="px-4 py-3 text-sm text-muted-foreground">{t("snow.run.previewNoSeason")}</p>
                ) : !preview.data?.teams.length ? (
                  <p className="px-4 py-3 text-sm text-muted-foreground">{t("snow.run.previewNoTeams")}</p>
                ) : (
                  <table className="w-full text-sm">
                    <tbody>
                      {preview.data.teams.map(tm => {
                        const n = tm.stops.length;
                        return (
                          <tr key={tm.id} className="border-b" data-testid={`preview-team-${tm.id}`}>
                            <td className="px-4 py-2 whitespace-nowrap"><span className="inline-block h-2 w-2 rounded-full mr-1.5" style={{ background: teamColor(tm.color) }} />{tm.name}</td>
                            <td className="px-4 py-2"><div className="flex flex-wrap gap-1">{teamTriggeredMethods(tm).map(m => <MethodChip key={m} method={m} />)}</div></td>
                            <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">{n ? t("snow.run.stops", { count: n }) : <span className="text-muted-foreground">{t("snow.run.staysHome")}</span>}</td>
                          </tr>
                        );
                      })}
                      <tr>
                        <td className="px-4 py-2 font-semibold" colSpan={2}>{t("snow.run.total")}</td>
                        <td className="px-4 py-2 text-right font-semibold tabular-nums">{preview.data.teams.reduce((a, tm) => a + tm.stops.length, 0)}</td>
                      </tr>
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <div className="rounded-lg border border-amber-200/80 bg-amber-50/90 dark:border-amber-800 dark:bg-amber-950/30 px-3 py-2 text-sm">
                <span className="font-semibold">{t("snow.steps.smallStormCalloutTitle")}</span>{" "}
                {t("snow.steps.smallStormCalloutBody")}
              </div>
              <div className="flex flex-wrap gap-5 pt-1" role="radiogroup" aria-label={t("snow.steps.entryModeLabel")}>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="radio"
                    name="entryMode"
                    value="run_sheets"
                    checked={entryMode === "run_sheets"}
                    onChange={() => setEntryMode("run_sheets")}
                    data-testid="radio-entry-mode-run-sheets"
                  />
                  {t("snow.steps.modeRunSheets")}
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="radio"
                    name="entryMode"
                    value="log"
                    checked={entryMode === "log"}
                    onChange={() => setEntryMode("log")}
                    data-testid="radio-entry-mode-log"
                  />
                  {t("snow.steps.modeLog")}
                </label>
              </div>
              {entryMode === "log" && (
                <p className="text-xs text-muted-foreground">{t("snow.steps.logModePreviewNote")}</p>
              )}
            </div>

            <div>
              <Label htmlFor="eventNotes">{t("snow.eventNotes").replace(":", "")}</Label>
              <Textarea
                id="eventNotes"
                value={eventNotes}
                onChange={(e) => setEventNotes(e.target.value)}
                data-testid="input-event-notes"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Link href={withSeason("/dashboard/snow", seasonParam)}>
                <Button type="button" variant="outline">{t("snow.cancelBtn")}</Button>
              </Link>
              <Button type="submit" disabled={createMutation.isPending || inchesInvalid} data-testid="button-create-event">
                {createMutation.isPending ? t("common.loading") : t("snow.createContinue")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
