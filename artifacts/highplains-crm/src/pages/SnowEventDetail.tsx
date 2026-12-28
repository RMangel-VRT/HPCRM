import { useQuery, useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useState, useEffect, useMemo } from "react";
import { useRoute, Link, useLocation } from "wouter";
import { SnowSeasonPicker } from "@/components/snow/SnowSeasonPicker";
import { useSnowSeasonParam, withSeason } from "@/lib/snow";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Snowflake,
  ArrowLeft,
  Lock,
  Trash2,
  Plus,
  Check,
  Clock,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import type { SnowEvent } from "@shared/schema";
import { SNOW_RANGES } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { canViewBilling } from "@/lib/billing";
import { apiErrorText, canEditSnow, snowJson } from "@/lib/snow";
import {
  DEFAULT_ACCUMULATION_CHECK_CENTS, LIVE_QUERY, PREVIEW_QUERY, STORM_TIMINGS, formatCentsUsd,
  invalidateStorm, parseInches, previewKey, runSheetsKey, stormBillingKey, stormEventKey, stormPhotosKey,
  teamTriggeredMethods, toLocalInput,
  type AccumulationCheckScope, type RunSheetsEnvelope, type SnowBillingReview, type SnowStormPhoto,
  type StormEntryMode, type StormTiming,
} from "@/lib/snowRun";
import { OneOffDialog, RunSheetsCard, StormLogCard } from "@/components/snow/runSheetBits";
import { StopWorkLanes } from "@/components/snow/StopWorkLanes";
import { StormReviewPanel } from "@/components/snow/StormReviewPanel";
import { MethodChip, teamColor } from "@/components/snow/teamBits";
import { ReviewSend } from "@/components/invoices/monthlySend/ReviewSend";
import { useCompanyGuard } from "@/lib/invoices";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { unrecordedServices } from "../../../../lib/db/src/snowRunContracts";
import { snowBillingSettingsKey, stormInvoicesKey, type SnowBillingSettings } from "@/lib/snowRun";

function getStatusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "draft": return "secondary";
    case "ready": return "default";
    case "locked": return "outline";
    default: return "secondary";
  }
}

export default function SnowEventDetail() {
  const { t, i18n } = useTranslation();
  const [, params] = useRoute("/dashboard/snow/:id");
  const [, navigate] = useLocation();
  const seasonParam = useSnowSeasonParam();
  const { toast } = useToast();
  const eventId = params?.id;
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? null;
  const sameCompany = useCompanyGuard(companyId ?? "");
  const [invoiceRunning, setInvoiceRunning] = useState(false);
  const settingsQ = useQuery<SnowBillingSettings>({
    queryKey: snowBillingSettingsKey(companyId, user?.id),
    queryFn: () => snowJson("GET", "/api/snow/billing-settings", companyId),
    enabled: !!companyId,
  });
  const saveDefault = useMutation({
    mutationFn: () => snowJson("PATCH", "/api/snow/billing-settings", companyId, {
      accumulationCheckCents: Math.round(Number(editCheckFeeDollars) * 100),
    }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: snowBillingSettingsKey(companyId, user?.id) });
      toast({ title: t("snow.steps.defaultSaved") });
    },
    onError: (err: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" }),
  });

  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [stepInitialized, setStepInitialized] = useState(false);
  const [formDirty, setFormDirty] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showLockConfirm, setShowLockConfirm] = useState(false);
  const [showDepth, setShowDepth] = useState(false);
  const [showOneOff, setShowOneOff] = useState(false);

  const [editName, setEditName] = useState("");
  const [editRange, setEditRange] = useState("");
  const [editStartDate, setEditStartDate] = useState("");
  const [editEndDate, setEditEndDate] = useState("");
  const [editTotalInches, setEditTotalInches] = useState("");
  const [editTiming, setEditTiming] = useState<StormTiming>("overnight");
  const [editEntryMode, setEditEntryMode] = useState<StormEntryMode>("run_sheets");
  const [editCheckEnabled, setEditCheckEnabled] = useState(false);
  const [editCheckFeeDollars, setEditCheckFeeDollars] = useState("75");
  const [editCheckScope, setEditCheckScope] = useState<AccumulationCheckScope>("unserviced");
  const [editMeasurementNotes, setEditMeasurementNotes] = useState("");
  const [editEventNotes, setEditEventNotes] = useState("");

  const { data: event, isLoading: eventLoading } = useQuery<SnowEvent & { billed?: boolean }>({
    queryKey: stormEventKey(companyId, eventId),
    queryFn: () => snowJson<SnowEvent>("GET", `/api/snow-events/${eventId}`, companyId),
    enabled: !!eventId && !!companyId,
    ...LIVE_QUERY,
  });

  useEffect(() => {
    setStepInitialized(false);
    setFormDirty(false);
  }, [eventId]);

  useEffect(() => {
    if (!event) return;
    if (!stepInitialized || !formDirty) {
      setEditName(event.eventName || "");
      setEditRange(event.snowRange);
      setEditStartDate(event.eventStartDateTime ? toLocalInput(String(event.eventStartDateTime)) : "");
      setEditEndDate(event.eventEndDateTime ? toLocalInput(String(event.eventEndDateTime)) : "");
      setEditTotalInches(event.reportedTotalInches != null ? String(event.reportedTotalInches) : (event.triggerInches != null ? String(event.triggerInches) : ""));
      setEditTiming((event.timing as StormTiming) || "overnight");
      setEditEntryMode((event.entryMode as StormEntryMode) || "run_sheets");
      setEditCheckEnabled(!!event.accumulationCheckEnabled);
      const feeCents = event.accumulationCheckCents ?? settingsQ.data?.accumulationCheckCents ?? DEFAULT_ACCUMULATION_CHECK_CENTS;
      setEditCheckFeeDollars(feeCents % 100 === 0 ? String(feeCents / 100) : (feeCents / 100).toFixed(2));
      setEditCheckScope((event.accumulationCheckScope as AccumulationCheckScope) || "unserviced");
      setEditMeasurementNotes(event.measurementNotes || "");
      setEditEventNotes(event.eventNotes || "");
    }
    if (!stepInitialized) {
      setStep(event.status === "locked" ? 2 : 0);
      setStepInitialized(true);
    }
  }, [event, stepInitialized, formDirty, settingsQ.data]);

  const loadedEventId = event?.id ?? null;
  const loadedEventName = event?.eventName ?? null;
  useEffect(() => {
    if (!loadedEventId) return;
    const displayName = loadedEventName || t("snow.untitledStorm");
    document.title = `${displayName} | High Plains Property Maintenance`;
    return () => {
      document.title = "High Plains Property Maintenance";
    };
  }, [loadedEventId, loadedEventName, t]);

  const canBill = canViewBilling(user);
  const billingQ = useQuery<SnowBillingReview>({
    queryKey: stormBillingKey(companyId, user?.id, eventId),
    queryFn: () => snowJson<SnowBillingReview>("GET", `/api/snow-events/${eventId}/billing`, companyId),
    enabled: !!eventId && !!companyId && canBill,
    ...LIVE_QUERY,
  });

  const canEdit = canEditSnow(user);
  const canEditPhotos = canEdit || canBill;
  const photosQ = useQuery<SnowStormPhoto[]>({
    queryKey: stormPhotosKey(companyId, eventId),
    queryFn: () => snowJson<SnowStormPhoto[]>("GET", `/api/snow-events/${eventId}/photos`, companyId),
    enabled: !!eventId && !!companyId && canEditPhotos,
    ...LIVE_QUERY,
  });
  const stormPhotos = Array.isArray(photosQ.data) ? photosQ.data : [];

  const sheetsQ = useQuery<RunSheetsEnvelope>({
    queryKey: runSheetsKey(companyId, eventId),
    queryFn: () => snowJson<RunSheetsEnvelope>("GET", `/api/snow-events/${eventId}/run-sheets`, companyId),
    enabled: !!eventId && !!companyId,
    ...LIVE_QUERY,
  });
  const sheets = sheetsQ.data;

  const editInches = parseInches(editTotalInches);
  const editInchesInvalid = Number.isNaN(editInches);

  const [previewJson, setPreviewJson] = useState<string | null>(null);
  useEffect(() => {
    const h = setTimeout(() => {
      if (editInches == null || Number.isNaN(editInches) || !editStartDate) { setPreviewJson(null); return; }
      setPreviewJson(JSON.stringify({ eventStartDateTime: new Date(editStartDate).toISOString(), timing: editTiming, reportedTotalInches: editInches }));
    }, 350);
    return () => clearTimeout(h);
  }, [editInches, editTiming, editStartDate]);

  const preview = useQuery<RunSheetsEnvelope>({
    queryKey: previewKey(companyId, previewJson ?? ""),
    queryFn: () => snowJson<RunSheetsEnvelope>("GET", `/api/snow-events?preview=${encodeURIComponent(previewJson!)}`, companyId),
    enabled: step === 0 && !!previewJson && !!companyId,
    ...PREVIEW_QUERY,
  });

  const updateEventMutation = useMutation({
    mutationFn: async (data: Record<string, unknown>) => {
      return snowJson<SnowEvent>("PATCH", `/api/snow-events/${eventId}`, companyId, data);
    },
    onSuccess: () => {
      setFormDirty(false);
      invalidateStorm(queryClient);
      setShowDepth(false);
      toast({ title: t("snow.eventUpdated") });
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const deleteEventMutation = useMutation({
    mutationFn: async () => {
      await snowJson("DELETE", `/api/snow-events/${eventId}`, companyId);
    },
    onSuccess: () => {
      invalidateStorm(queryClient);
      navigate(withSeason("/dashboard/snow", seasonParam));
      toast({ title: t("snow.eventDeleted") });
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const lockEventMutation = useMutation({
    mutationFn: async () => {
      const locked = await snowJson("POST", `/api/snow-events/${eventId}/lock`, companyId);
      if (canBill) {
        await snowJson<SnowBillingReview>("POST", `/api/snow-events/${eventId}/billing/build`, companyId);
      }
      return locked;
    },
    onSuccess: () => {
      invalidateStorm(queryClient);
      setShowLockConfirm(false);
      setStep(2);
      toast({ title: t("snow.eventLocked") });
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const parsedCheckFeeCents = useMemo(() => {
    const raw = editCheckFeeDollars.trim().replace(/[$,\s]/g, "");
    if (!raw) return DEFAULT_ACCUMULATION_CHECK_CENTS;
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN;
    const [whole, frac = ""] = raw.split(".");
    return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  }, [editCheckFeeDollars]);
  const checkFeeInvalid = Number.isNaN(parsedCheckFeeCents);

  const handleSaveCheckSettings = () => {
    if (checkFeeInvalid) return;
    updateEventMutation.mutate({
      accumulationCheckEnabled: editCheckEnabled,
      accumulationCheckCents: parsedCheckFeeCents,
      accumulationCheckScope: editCheckScope,
    });
  };

  const openDepthDialog = () => {
    if (!event) return;
    setEditRange(event.snowRange);
    setEditTotalInches(event.reportedTotalInches != null ? String(event.reportedTotalInches) : (event.triggerInches != null ? String(event.triggerInches) : ""));
    setShowDepth(true);
  };
  const handleUpdateDepth = () => {
    if (editInchesInvalid) return;
    updateEventMutation.mutate({ snowRange: editRange, reportedTotalInches: editInches });
  };

  const handleSaveAndContinue = async () => {
    if (!canEditRuns) {
      setStep(1);
      return;
    }
    if (editInchesInvalid || checkFeeInvalid) return;
    try {
      await updateEventMutation.mutateAsync({
        eventName: editName || undefined,
        snowRange: editRange,
        eventStartDateTime: editStartDate ? new Date(editStartDate).toISOString() : undefined,
        eventEndDateTime: editEndDate ? new Date(editEndDate).toISOString() : null,
        reportedTotalInches: editInches,
        timing: editTiming,
        entryMode: editEntryMode,
        accumulationCheckEnabled: editCheckEnabled,
        accumulationCheckCents: parsedCheckFeeCents,
        accumulationCheckScope: editCheckScope,
        measurementNotes: editMeasurementNotes || null,
        eventNotes: editEventNotes || null,
      });
      setStep(1);
    } catch {
      // Error toast already shown by mutation onError
    }
  };

  const isLocked = event?.status === "locked";
  const canEditRuns = canEdit && !isLocked;
  const entryMode: StormEntryMode = (event?.entryMode as StormEntryMode) || "run_sheets";
  const isLogMode = entryMode === "log";
  const timingKey = (event as { timing?: string } | undefined)?.timing ?? "overnight";
  const depth = (event as { triggerInches?: number | null } | undefined)?.triggerInches ?? null;

  const allStops = useMemo(() => (sheets?.teams ?? []).flatMap(tm => tm.stops), [sheets]);
  const doneStops = useMemo(() => allStops.filter(s => s.status === "done"), [allStops]);
  const servicedPropertyCount = useMemo(() => new Set(doneStops.map(s => s.customerId)).size, [doneStops]);

  // Log mode: a waiting property would be left off the bill, so it blocks finishing.
  const waitingNames = isLogMode
    ? [...new Set(allStops.filter(s => s.status === "waiting").map(s => s.customerName))] : [];
  const unfinishedStops = doneStops
    .map(s => ({ stop: s, missing: unrecordedServices(s) }))
    .filter(x => x.missing.length > 0);

  const populatedLanes = useMemo(
    () => (sheets?.teams ?? []).filter(tm => tm.stops.length > 0),
    [sheets],
  );
  const workEditableLanes = useMemo(
    () => (sheets?.teams ?? [])
      .map(tm => ({ ...tm, stops: tm.stops.filter(s => s.status === "done" || s.enteredByOffice || s.oneOff) }))
      .filter(tm => tm.stops.length > 0),
    [sheets],
  );

  const maxStep = isLocked ? (canBill ? 3 : 1) : 1;
  const stepsMeta = [
    { key: "storm", label: t("snow.steps.storm"), sub: t("snow.steps.stormSub") },
    { key: "work", label: t("snow.steps.work"), sub: t("snow.steps.workSub") },
    { key: "review", label: t("snow.steps.review"), sub: t("snow.steps.reviewSub") },
    { key: "invoice", label: t("snow.steps.invoice"), sub: t("snow.steps.invoiceSub") },
  ] as const;

  if (eventLoading || (!companyId && !!eventId)) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-48" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (!event) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        <p>{t("snow.noEventsFound")}</p>
        <Link href={withSeason("/dashboard/snow", seasonParam)}>
          <Button variant="outline" className="mt-4">{t("snow.backToEvents")}</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="snow-event-detail-page">
      <div className="flex items-center gap-2">
        <Link href={withSeason("/dashboard/snow", seasonParam)}>
          <Button variant="ghost" size="icon" data-testid="button-back">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div className="flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Snowflake className="h-5 w-5 text-primary" />
            <h1 className="text-2xl font-bold tracking-tight" data-testid="text-event-name">
              {event.eventName || t("snow.untitledStorm")}
            </h1>
            <Badge variant={getStatusVariant(event.status)} data-testid="badge-event-status">
              {event.billed ? t("snow.billed") : event.status}
            </Badge>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <SnowSeasonPicker />
          {canEditRuns && (
            <Button variant="destructive" size="sm" onClick={() => setShowDeleteConfirm(true)} data-testid="button-delete-event">
              <Trash2 className="h-4 w-4 mr-1" /> {t("common.delete")}
            </Button>
          )}
        </div>
      </div>

      {/* Tiles */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="pt-4">
            <div className="text-sm text-muted-foreground">{t("common.date")}</div>
            <div className="text-lg font-semibold" data-testid="text-event-date">
              {new Date(event.eventStartDateTime).toLocaleDateString()}
            </div>
            {event.eventEndDateTime && (
              <div className="text-xs text-muted-foreground">
                to {new Date(event.eventEndDateTime).toLocaleDateString()}
              </div>
            )}
            <div className="text-xs text-muted-foreground" data-testid="text-event-started">
              {t("snow.run.startedLine", {
                time: new Date(event.eventStartDateTime).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
                timing: t(`snow.run.timings.${timingKey}`),
              })}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="text-sm text-muted-foreground">{t("snow.accumulation")}</div>
            <div className="text-lg font-semibold" data-testid="text-event-range">
              {event.snowRange}
            </div>
            {event.reportedTotalInches && (
              <div className="text-xs text-muted-foreground">
                {t("snow.run.reportedLabel", { inches: event.reportedTotalInches })}
              </div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="text-sm text-muted-foreground">{t("snow.steps.propertiesServiced")}</div>
            <div className="text-lg font-semibold tabular-nums" data-testid="text-property-count">
              {servicedPropertyCount}
            </div>
            <div className="text-xs text-muted-foreground">
              {allStops.length > 0
                ? t("snow.steps.ofTotalStops", { count: allStops.length })
                : isLogMode ? t("snow.steps.loggedByOffice") : t("snow.run.fromRunSheets")}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="text-sm text-muted-foreground">{t("snow.steps.toBillThisStorm")}</div>
            <div className="text-lg font-semibold tabular-nums" data-testid="text-to-bill-total">
              {formatCentsUsd(billingQ.data?.summary?.includedTotalCents ?? 0)}
            </div>
            <div className="text-xs text-muted-foreground" data-testid="text-entry-mode">
              {t("snow.steps.toBillSub")}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Four-step bar */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2" role="tablist" data-testid="storm-step-bar">
        {stepsMeta.map((s, idx) => {
          const isCurrent = step === idx;
          const isCompleted = idx < step || (idx < 2 && isLocked && step >= 2);
          const isDisabled = idx > maxStep;
          return (
            <button
              key={s.key}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              disabled={isDisabled}
              onClick={() => { if (!isDisabled) setStep(idx as 0 | 1 | 2 | 3); }}
              data-testid={`step-tab-${s.key}`}
              className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                isCurrent
                  ? "border-2 border-primary bg-primary/5 text-foreground"
                  : isCompleted
                    ? "bg-[hsl(100_40%_95%)] border-[hsl(100_30%_80%)] text-[hsl(94_57%_33%)] dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-300"
                    : "bg-background text-muted-foreground"
              } ${isDisabled ? "opacity-55 cursor-not-allowed" : "cursor-pointer hover:bg-muted/40"}`}
            >
              <div className="flex items-center justify-between gap-1 font-semibold text-sm">
                <span>{s.label}</span>
                {isCompleted && !isCurrent && <Check className="h-4 w-4 shrink-0" />}
              </div>
              <div className="text-xs opacity-80 truncate">{s.sub}</div>
            </button>
          );
        })}
      </div>

      {/* Step 1: Storm */}
      {step === 0 && (
        <div className="space-y-4" data-testid="step-panel-storm">
          <Card>
            <CardHeader className="bg-muted/40 border-b py-3">
              <CardTitle className="text-base">{t("snow.steps.step1Title")}</CardTitle>
            </CardHeader>
            <CardContent className="pt-4 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="md:col-span-2">
                  <Label htmlFor="storm-name">{t("snow.eventName")}</Label>
                  <Input
                    id="storm-name"
                    value={editName}
                    onChange={e => { setFormDirty(true); setEditName(e.target.value); }}
                    disabled={!canEditRuns}
                    data-testid="input-edit-name"
                  />
                </div>
                <div>
                  <Label htmlFor="storm-range">{t("snow.accumulationRange")} *</Label>
                  <Select value={editRange} onValueChange={v => { setFormDirty(true); setEditRange(v); }} disabled={!canEditRuns}>
                    <SelectTrigger id="storm-range" data-testid="select-edit-range"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {SNOW_RANGES.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="storm-timing">{t("snow.run.timing")}</Label>
                  <Select value={editTiming} onValueChange={v => { setFormDirty(true); setEditTiming(v as StormTiming); }} disabled={!canEditRuns}>
                    <SelectTrigger id="storm-timing" data-testid="select-edit-timing"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {STORM_TIMINGS.map(k => <SelectItem key={k} value={k}>{t(`snow.run.timings.${k}`)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="storm-start">{t("snow.startDateTime")} *</Label>
                  <Input
                    id="storm-start"
                    type="datetime-local"
                    value={editStartDate}
                    onChange={e => { setFormDirty(true); setEditStartDate(e.target.value); }}
                    disabled={!canEditRuns}
                    data-testid="input-edit-start"
                  />
                </div>
                <div>
                  <Label htmlFor="storm-end">{t("snow.endDateTime")}</Label>
                  <Input
                    id="storm-end"
                    type="datetime-local"
                    value={editEndDate}
                    onChange={e => { setFormDirty(true); setEditEndDate(e.target.value); }}
                    disabled={!canEditRuns}
                    data-testid="input-edit-end"
                  />
                </div>
                <div className="md:col-span-2">
                  <Label htmlFor="storm-inches">{t("snow.reportedTotalInches")}</Label>
                  <Input
                    id="storm-inches"
                    value={editTotalInches}
                    onChange={e => { setFormDirty(true); setEditTotalInches(e.target.value); }}
                    inputMode="decimal"
                    placeholder="e.g. 2.5"
                    disabled={!canEditRuns}
                    data-testid="input-edit-inches"
                  />
                  <p className="text-xs mt-1 text-muted-foreground">{t("snow.run.inchesHelp")}</p>
                  {editInchesInvalid && <p className="text-xs mt-1 text-destructive">{t("snow.run.inchesInvalid")}</p>}
                </div>
              </div>

              {/* Entry mode choice */}
              <div className="space-y-2 pt-1">
                <div
                  className="rounded-lg border border-amber-200/80 bg-amber-50/90 dark:border-amber-800 dark:bg-amber-950/30 px-3 py-2 text-sm"
                  data-testid="callout-small-storm"
                >
                  <span className="font-semibold">{t("snow.steps.smallStormCalloutTitle")}</span>{" "}
                  {t("snow.steps.smallStormCalloutBody")}
                </div>
                <div className="flex flex-wrap gap-6 pt-1" role="radiogroup" aria-label={t("snow.steps.entryModeLabel")}>
                  <label className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="radio"
                      name="detailEntryMode"
                      value="run_sheets"
                      checked={editEntryMode === "run_sheets"}
                      disabled={!canEditRuns}
                      onChange={() => { setFormDirty(true); setEditEntryMode("run_sheets"); }}
                      data-testid="radio-entry-mode-run-sheets"
                    />
                    {t("snow.steps.modeRunSheets")}
                  </label>
                  <label className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="radio"
                      name="detailEntryMode"
                      value="log"
                      checked={editEntryMode === "log"}
                      disabled={!canEditRuns}
                      onChange={() => { setFormDirty(true); setEditEntryMode("log"); }}
                      data-testid="radio-entry-mode-log"
                    />
                    {t("snow.steps.modeLog")}
                  </label>
                </div>
              </div>

              {/* Trigger preview */}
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
                  ) : !preview.data?.teams.length ? (
                    <p className="px-4 py-3 text-sm text-muted-foreground">{t("snow.run.previewNoTeams")}</p>
                  ) : (
                    <table className="w-full text-sm">
                      <tbody>
                        {preview.data.teams.map(tm => {
                          const n = tm.stops.length;
                          return (
                            <tr key={tm.id} className="border-b" data-testid={`preview-team-${tm.id}`}>
                              <td className="px-4 py-2 whitespace-nowrap">
                                <span className="inline-block h-2 w-2 rounded-full mr-1.5" style={{ background: teamColor(tm.color) }} />
                                {tm.name}
                              </td>
                              <td className="px-4 py-2">
                                <div className="flex flex-wrap gap-1">{teamTriggeredMethods(tm).map(m => <MethodChip key={m} method={m} />)}</div>
                              </td>
                              <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">
                                {n ? t("snow.run.stops", { count: n }) : <span className="text-muted-foreground">{t("snow.run.staysHome")}</span>}
                              </td>
                            </tr>
                          );
                        })}
                        <tr>
                          <td className="px-4 py-2 font-semibold" colSpan={2}>{t("snow.run.total")}</td>
                          <td className="px-4 py-2 text-right font-semibold tabular-nums">
                            {preview.data.teams.reduce((a, tm) => a + tm.stops.length, 0)}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="storm-measurement-notes">{t("snow.measurementNotes")}</Label>
                  <Textarea
                    id="storm-measurement-notes"
                    value={editMeasurementNotes}
                    onChange={e => { setFormDirty(true); setEditMeasurementNotes(e.target.value); }}
                    disabled={!canEditRuns}
                    rows={2}
                    data-testid="input-edit-measurement-notes"
                  />
                </div>
                <div>
                  <Label htmlFor="storm-event-notes">{t("snow.eventNotes")}</Label>
                  <Textarea
                    id="storm-event-notes"
                    value={editEventNotes}
                    onChange={e => { setFormDirty(true); setEditEventNotes(e.target.value); }}
                    disabled={!canEditRuns}
                    rows={2}
                    data-testid="input-edit-event-notes"
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Accumulation check fee card */}
          <Card data-testid="card-accumulation-check">
            <CardHeader className="bg-muted/40 border-b py-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <CardTitle className="text-base">{t("snow.steps.accumulationCheckTitle")}</CardTitle>
                <span className="text-xs text-muted-foreground">{t("snow.steps.accumulationCheckSub")}</span>
              </div>
            </CardHeader>
            <CardContent className="pt-4 space-y-3">
              <label className="flex items-center gap-2.5 text-sm font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={editCheckEnabled}
                  disabled={!canEdit}
                  onChange={e => { setFormDirty(true); setEditCheckEnabled(e.target.checked); }}
                  data-testid="switch-accumulation-check"
                />
                <span>{t("snow.steps.accumulationCheckToggle")}</span>
              </label>

              <div
                className="rounded-lg border border-amber-200/80 bg-amber-50/90 dark:border-amber-800 dark:bg-amber-950/30 px-3 py-2 text-sm"
                data-testid="callout-accumulation-check"
              >
                {t("snow.steps.accumulationCheckNote")}{" "}
                <span className="font-semibold">
                  {t("snow.steps.accumulationCheckDepth", {
                    depth: editTotalInches ? `${editTotalInches}"` : (depth != null ? `${depth}"` : event.snowRange),
                  })}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div>
                  <Label htmlFor="accumulation-check-fee">{t("snow.steps.accumulationCheckFeeLabel")}</Label>
                  <Input
                    id="accumulation-check-fee"
                    value={editCheckFeeDollars}
                    onChange={e => { setFormDirty(true); setEditCheckFeeDollars(e.target.value); }}
                    inputMode="decimal"
                    disabled={!canEdit}
                    data-testid="input-accumulation-check-fee"
                  />
                  {checkFeeInvalid && (
                    <p className="text-xs mt-1 text-destructive">{t("snow.run.inchesInvalid")}</p>
                  )}
                  {accessRole(user?.activeRole ?? "") === "admin" && (
                    <button type="button" className="mt-1 text-xs text-primary underline disabled:opacity-50"
                      disabled={checkFeeInvalid || saveDefault.isPending}
                      onClick={() => saveDefault.mutate()} data-testid="button-make-check-default">
                      {t("snow.steps.makeDefault")}
                    </button>
                  )}
                </div>
                <div className="md:col-span-3">
                  <Label htmlFor="accumulation-check-scope">{t("snow.steps.accumulationCheckScopeLabel")}</Label>
                  <Select
                    value={editCheckScope}
                    onValueChange={v => { setFormDirty(true); setEditCheckScope(v as AccumulationCheckScope); }}
                    disabled={!canEdit}
                  >
                    <SelectTrigger id="accumulation-check-scope" data-testid="select-accumulation-check-scope">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unserviced">{t("snow.steps.accumulationCheckScopeUnserviced")}</SelectItem>
                      <SelectItem value="all">{t("snow.steps.accumulationCheckScopeAll")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-xs text-muted-foreground">{t("snow.steps.accumulationCheckHint")}</p>
                {isLocked && canEdit && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleSaveCheckSettings}
                    disabled={updateEventMutation.isPending || checkFeeInvalid}
                    data-testid="button-save-check-settings"
                  >
                    {updateEventMutation.isPending ? t("common.saving") : t("snow.steps.saveCheckSettings")}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 flex-wrap">
            <span className="text-sm text-muted-foreground">{t("snow.steps.step1BarNote")}</span>
            <Button
              onClick={() => void handleSaveAndContinue()}
              disabled={updateEventMutation.isPending || (canEditRuns && (editInchesInvalid || checkFeeInvalid))}
              data-testid="button-save-continue"
            >
              {updateEventMutation.isPending
                ? t("common.saving")
                : canEditRuns ? t("snow.steps.saveAndContinue") : t("snow.steps.continue")}
            </Button>
          </div>
        </div>
      )}

      {/* Step 2: What we did */}
      {step === 1 && (
        <div className="space-y-4" data-testid="step-panel-work">
          {isLogMode ? (
            <Card>
              <CardHeader className="bg-muted/40 border-b py-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <CardTitle className="text-base">{t("snow.steps.step2Title")}</CardTitle>
                    <p className="text-xs text-muted-foreground mt-0.5">{t("snow.steps.step2Subtitle")}</p>
                  </div>
                  {canEditRuns && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowOneOff(true)}
                      data-testid="button-add-serviced-property"
                    >
                      <Plus className="h-4 w-4 mr-1" />
                      {t("snow.steps.addServicedProperty")}
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="pt-4 space-y-4">
                {sheetsQ.isLoading || (!companyId && !sheetsQ.isError) ? (
                  <div className="grid gap-3 grid-cols-1 md:grid-cols-2">
                    {[1, 2].map(i => <Skeleton key={i} className="h-40" />)}
                  </div>
                ) : sheetsQ.isError ? (
                  <div className="flex items-center gap-2 text-sm text-destructive">
                    {t("snow.run.sheetsFailed")}
                    <Button variant="outline" size="sm" onClick={() => sheetsQ.refetch()}>{t("snow.shell.retry")}</Button>
                  </div>
                ) : populatedLanes.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-8 text-center space-y-3" data-testid="empty-log-stops">
                    <p className="text-sm text-muted-foreground">{t("snow.steps.noLoggedStops")}</p>
                    {canEditRuns && (
                      <Button variant="outline" size="sm" onClick={() => setShowOneOff(true)} data-testid="button-add-serviced-empty">
                        <Plus className="h-4 w-4 mr-1" />
                        {t("snow.steps.addServicedProperty")}
                      </Button>
                    )}
                  </div>
                ) : (
                  <StopWorkLanes
                    eventId={eventId}
                    companyId={companyId}
                    teams={populatedLanes}
                    allTeams={sheets?.teams ?? []}
                    canEdit={canEditRuns}
                    canEditPhotos={canEditPhotos}
                    photos={stormPhotos}
                    logMode
                  />
                )}
                {canEditRuns && populatedLanes.length > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    <Button variant="outline" size="sm" onClick={() => setShowOneOff(true)} data-testid="button-add-serviced-bottom">
                      <Plus className="h-4 w-4 mr-1" />
                      {t("snow.steps.addServicedProperty")}
                    </Button>
                    <span className="text-xs text-muted-foreground">{t("snow.steps.addServicedDesc")}</span>
                  </div>
                )}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {eventId && (
                <RunSheetsCard
                  eventId={eventId}
                  sheets={sheets}
                  isLoading={sheetsQ.isLoading || (!companyId && !sheetsQ.isError)}
                  isError={sheetsQ.isError}
                  onRetry={() => sheetsQ.refetch()}
                  inches={depth}
                  season={seasonParam}
                  canEdit={canEditRuns}
                  onUpdateInches={openDepthDialog}
                  onAddOneOff={() => setShowOneOff(true)}
                />
              )}
              {workEditableLanes.length > 0 && (
                <Card>
                  <CardHeader className="bg-muted/40 border-b py-3">
                    <CardTitle className="text-base">{t("snow.steps.workEntrySection")}</CardTitle>
                  </CardHeader>
                  <CardContent className="pt-4">
                    <StopWorkLanes
                      eventId={eventId}
                      companyId={companyId}
                      teams={workEditableLanes}
                      allTeams={sheets?.teams ?? []}
                      canEdit={canEditRuns}
                      canEditPhotos={canEditPhotos}
                      photos={stormPhotos}
                      logMode={false}
                    />
                  </CardContent>
                </Card>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 flex-wrap">
            <span className="text-sm text-muted-foreground" data-testid="text-step2-bar">
              {waitingNames.length > 0 && !isLocked
                ? t("snow.services.addOrRemove", { names: waitingNames.join(", ") })
                : doneStops.length === 0 && !isLocked
                ? t("snow.steps.doneServicingNeedsStop")
                : t("snow.steps.step2BarNote")}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => setStep(0)} data-testid="button-step-back">
                {t("snow.steps.back")}
              </Button>
              {isLocked ? (
                <Button onClick={() => setStep(2)} data-testid="button-continue-review">
                  {t("snow.steps.continueToReview")}
                </Button>
              ) : (
                <Button
                  onClick={() => setShowLockConfirm(true)}
                  disabled={!canEditRuns || doneStops.length === 0 || waitingNames.length > 0}
                  data-testid="button-done-servicing"
                >
                  <Lock className="h-4 w-4 mr-1" />
                  {t("snow.steps.doneServicing")}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Step 3: Review */}
      {step === 2 && eventId && (
        <StormReviewPanel
          eventId={eventId}
          companyId={companyId}
          review={billingQ.data}
          isLoading={billingQ.isLoading || (!companyId && !billingQ.isError)}
          isError={billingQ.isError}
          canBill={canBill}
          photos={stormPhotos}
          onRetry={() => billingQ.refetch()}
          onBack={() => setStep(1)}
          onCreatedInvoices={() => setStep(3)}
        />
      )}

      {/* Step 4: Invoice */}
      {step === 3 && canBill && companyId && eventId && user && (
        <div className="space-y-4" data-testid="step-panel-invoice">
          <Card>
            <CardHeader className="bg-muted/40 border-b py-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base">{t("snow.steps.step4Title")}</CardTitle>
                {event.billed && <Badge>{t("snow.billed")}</Badge>}
              </div>
            </CardHeader>
            <CardContent className="py-4">
              <ReviewSend key={`${companyId}:${user.id}:${eventId}`}
                companyId={companyId} userId={user.id} userEmail={user.email ?? ""}
                lang={i18n.language} same={sameCompany}
                source={{
                  url: `/api/snow-events/${eventId}/invoices`,
                  queryKey: stormInvoicesKey(companyId, user.id, eventId),
                  totalTileLabel: t("snow.review.stormTotal"),
                  emptyMessage: t("snow.review.noInvoices"),
                  supportPushAndMarkSent: true,
                }}
                onRefresh={async () => { await invalidateStorm(queryClient); }}
                onRunningChange={setInvoiceRunning} onDoneChange={() => undefined}
              />
              <Button className="mt-4" variant="outline" disabled={invoiceRunning} onClick={() => setStep(2)}>
                {t("snow.steps.back")}
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {eventId && <StormLogCard eventId={eventId} companyId={companyId} />}

      {eventId && sheets && (
        <OneOffDialog
          open={showOneOff}
          onOpenChange={setShowOneOff}
          eventId={eventId}
          companyId={companyId}
          seasonId={sheets.event.seasonId}
          teams={sheets.teams}
          logMode={isLogMode}
          onAdded={tid => {
            if (!isLogMode && tid) navigate(withSeason(`/dashboard/snow/${eventId}/teams/${tid}`, seasonParam));
          }}
        />
      )}

      {/* Update reported inches (used from RunSheetsCard in run_sheets mode) */}
      <Dialog open={showDepth} onOpenChange={setShowDepth}>
        <DialogContent className="max-w-lg">
          <form onSubmit={e => { e.preventDefault(); handleUpdateDepth(); }}>
            <DialogHeader>
              <DialogTitle>{t("snow.editEvent")}</DialogTitle>
              <DialogDescription>{t("snow.run.depthDesc")}</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 mt-4">
              <div>
                <Label>{t("snow.accumulationRange")} *</Label>
                <Select value={editRange} onValueChange={setEditRange}>
                  <SelectTrigger data-testid="select-depth-range"><SelectValue /></SelectTrigger>
                  <SelectContent>{SNOW_RANGES.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t("snow.reportedTotalInches")}</Label>
                <Input value={editTotalInches} onChange={(e) => setEditTotalInches(e.target.value)} inputMode="decimal" placeholder="e.g. 3.5" data-testid="input-depth-inches" />
                <p className="text-xs mt-1 text-muted-foreground">{t("snow.run.inchesHelp")}</p>
                {editInchesInvalid && <p className="text-xs mt-1 text-destructive">{t("snow.run.inchesInvalid")}</p>}
              </div>
            </div>
            <DialogFooter className="pt-5">
              <Button type="button" variant="outline" onClick={() => setShowDepth(false)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={updateEventMutation.isPending || editInchesInvalid} data-testid="button-save-depth">
                {updateEventMutation.isPending ? t("common.saving") : t("settings.saveChanges")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("snow.deleteEvent")}?</DialogTitle>
            <DialogDescription>
              {t("snow.deleteConfirm")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDeleteConfirm(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={() => deleteEventMutation.mutate()} disabled={deleteEventMutation.isPending} data-testid="button-confirm-delete">
              {deleteEventMutation.isPending ? t("common.deleting") : t("common.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Lock Confirmation ("Finishing locks the stops and hours") */}
      <Dialog open={showLockConfirm} onOpenChange={setShowLockConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("snow.steps.lockDialogTitle")}</DialogTitle>
            <DialogDescription>
              {t("snow.steps.lockDialogDesc")}
            </DialogDescription>
          </DialogHeader>
          {unfinishedStops.length > 0 && (
            <div className="text-sm" data-testid="lock-unrecorded-list">
              <p>{t("snow.services.finishOnReview")}</p>
              <ul className="list-disc pl-5 mt-1 max-h-48 overflow-y-auto">
                {unfinishedStops.map(({ stop, missing }) => (
                  <li key={stop.id}>{stop.customerName}: {missing.map(m => t(`snow.methods.long.${m}`)).join(", ")}</li>
                ))}
              </ul>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowLockConfirm(false)}>{t("common.cancel")}</Button>
            <Button onClick={() => lockEventMutation.mutate()} disabled={lockEventMutation.isPending} data-testid="button-confirm-lock">
              <Lock className="h-4 w-4 mr-1" />
              {lockEventMutation.isPending ? t("common.loading") : t("snow.steps.doneServicing")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
