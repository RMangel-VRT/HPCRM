import { useState, useEffect, useRef } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { SnowStormWeather } from "@workspace/api-client-react";
import { StormSummaryBox } from "./StormSummaryBox";
import { SnowGuideStrip } from "./SnowGuideStrip";
import { SnowPropertyPhotoSlot } from "./SnowPropertyPhotoSlot";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { apiErrorText, snowJson } from "@/lib/snow";
import {
  formatCentsUsd,
  formatQtyClean,
  invalidateStorm,
  stormPhotosKey,
  type CreateStormInvoicesResult,
  type SnowBillingLine,
  type SnowBillingReview,
  type SnowGuideCheckInput,
  type SnowMissingService,
  type SnowStormPhoto,
} from "@/lib/snowRun";
import { INVOICES_API } from "@/lib/invoices";

interface StormReviewPanelProps {
  eventId: string;
  companyId: string | null;
  review: SnowBillingReview | undefined;
  isLoading: boolean;
  isError: boolean;
  canBill: boolean;
  photos?: SnowStormPhoto[];
  onRetry: () => void;
  onBack: () => void;
  onCreatedInvoices?: () => void;
}

function parseDollarsToCents(raw: string): number | null {
  const s = raw.trim().replace(/[$,\s]/g, "");
  if (!s) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  const [whole, frac = ""] = s.split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}

function centsToDollarInput(cents: number | null): string {
  if (cents == null) return "";
  return (cents / 100).toFixed(2);
}

function formatStormRangeLabel(startIso: string, endIso?: string | null): string {
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) return "";
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Denver",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  if (!endIso) return fmt.format(start);
  const end = new Date(endIso);
  if (Number.isNaN(end.getTime())) return fmt.format(start);
  return `${fmt.format(start)} – ${fmt.format(end)}`;
}

function toDateTimeLocalInput(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface EditableLineRowProps {
  line: SnowBillingLine;
  canBill: boolean;
  onPatch: (lineId: string, body: Record<string, unknown>) => void;
  onPatchWork: (stopWorkId: string, body: { people?: number; hours?: number }) => void;
  onPatchIce: (stopId: string, body: { lbs: number }) => void;
  onDelete: (lineId: string) => void;
  isBusy: boolean;
  firstCell?: React.ReactNode;
  secondCell?: React.ReactNode;
}

const REVIEW_WORK_METHODS = [
  { value: "hand", label: "Hand shovel" },
  { value: "snowblower", label: "Snowblower" },
  { value: "atv", label: "ATV" },
  { value: "plow", label: "Plow truck" },
  { value: "skid", label: "Skid loader" },
  { value: "ice_melt", label: "Ice melt application" },
] as const;

function EditableLineRow({
  line,
  canBill,
  onPatch,
  onPatchWork,
  onPatchIce,
  onDelete,
  isBusy,
  firstCell,
  secondCell,
}: EditableLineRowProps) {
  const { t } = useTranslation();
  const [qtyDraft, setQtyDraft] = useState(() => formatQtyClean(line.quantity));
  const [peopleDraft, setPeopleDraft] = useState(() => line.workPeople != null ? String(line.workPeople) : "1");
  const [hoursDraft, setHoursDraft] = useState(() => line.workHours != null ? formatQtyClean(line.workHours) : "0");
  const [lbsDraft, setLbsDraft] = useState(() => formatQtyClean(line.quantity));
  const [rateDraft, setRateDraft] = useState(() => centsToDollarInput(line.rateCents));
  const [descDraft, setDescDraft] = useState(line.description);

  useEffect(() => { setQtyDraft(formatQtyClean(line.quantity)); }, [line.quantity]);
  useEffect(() => { setPeopleDraft(line.workPeople != null ? String(line.workPeople) : "1"); }, [line.workPeople]);
  useEffect(() => { setHoursDraft(line.workHours != null ? formatQtyClean(line.workHours) : "0"); }, [line.workHours]);
  useEffect(() => { setLbsDraft(formatQtyClean(line.quantity)); }, [line.quantity]);
  useEffect(() => { setRateDraft(centsToDollarInput(line.rateCents)); }, [line.rateCents]);
  useEffect(() => { setDescDraft(line.description); }, [line.description]);

  const commitQty = () => {
    const trimmed = qtyDraft.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
      setQtyDraft(formatQtyClean(line.quantity));
      return;
    }
    if (formatQtyClean(trimmed) !== formatQtyClean(line.quantity)) {
      onPatch(line.id, { quantity: trimmed });
    }
  };

  const commitWork = () => {
    if (!line.stopWorkId) return;
    const people = Number.parseInt(peopleDraft.trim(), 10);
    const hours = Number(hoursDraft.trim());
    if (
      !Number.isInteger(people) || people < 1 || people > 99 ||
      !Number.isFinite(hours) || hours < 0 || hours > 99 ||
      Math.abs(hours * 4 - Math.round(hours * 4)) > 1e-6
    ) {
      setPeopleDraft(line.workPeople != null ? String(line.workPeople) : "1");
      setHoursDraft(line.workHours != null ? formatQtyClean(line.workHours) : "0");
      return;
    }
    const snappedHours = Math.round(hours * 4) / 4;
    const changedPeople = line.method === "hand" && people !== line.workPeople;
    const changedHours = snappedHours !== line.workHours;
    if (changedPeople || changedHours) {
      onPatchWork(line.stopWorkId, line.method === "hand" ? { people, hours: snappedHours } : { hours: snappedHours });
    }
  };

  const commitIce = () => {
    if (!line.stopId) return;
    const lbs = Number(lbsDraft.trim());
    if (!Number.isFinite(lbs) || lbs < 0 || lbs > 999999) {
      setLbsDraft(formatQtyClean(line.quantity));
      return;
    }
    if (formatQtyClean(lbs) !== formatQtyClean(line.quantity)) {
      onPatchIce(line.stopId, { lbs });
    }
  };

  const commitRate = () => {
    const cents = parseDollarsToCents(rateDraft);
    if (cents !== null && Number.isNaN(cents)) {
      setRateDraft(centsToDollarInput(line.rateCents));
      return;
    }
    if (cents !== line.rateCents) {
      onPatch(line.id, { rateCents: cents });
    }
  };

  const commitDesc = () => {
    const trimmed = descDraft.trim();
    if (!trimmed) {
      setDescDraft(line.description);
      return;
    }
    if (trimmed !== line.description) {
      onPatch(line.id, { description: trimmed });
    }
  };

  const hasNoRate = line.flags.includes("no_rate");
  const hasMinUnparsed = line.flags.includes("minimum_unparsed");
  const hasDateChanged = line.flags.includes("storm_date_changed");
  const lockedByInvoice = !!line.invoiced;
  const lineDisabled = !canBill || isBusy || lockedByInvoice;
  const isServiceWork = line.kind === "service" && !!line.stopWorkId;
  const isIceMeltWork = line.kind === "ice_melt" && !!line.stopId;
  const rateWasEdited = line.edited && line.computedRateCents !== line.rateCents;

  // SB4d §C: Legacy hand-edited quantity mismatch on a service line
  const hasLegacyQtyMismatch =
    isServiceWork &&
    line.edited &&
    line.computedQuantity != null &&
    line.quantity !== line.computedQuantity &&
    line.workPeople != null &&
    line.workHours != null;

  let legacyOneClickHours: number | null = null;
  if (hasLegacyQtyMismatch && line.workPeople && line.workPeople > 0) {
    const qtyNum = Number(line.quantity);
    const derived = line.method === "hand" ? qtyNum / line.workPeople : qtyNum;
    if (Number.isFinite(derived) && derived >= 0 && derived <= 99 && Math.abs(derived * 4 - Math.round(derived * 4)) < 1e-6) {
      legacyOneClickHours = Math.round(derived * 4) / 4;
    }
  }

  return (
    <tr className="border-t align-top" data-testid={`billing-line-row-${line.id}`}>
      {firstCell}
      {secondCell}
      <td className="px-3 py-2.5">
        {line.kind === "added" && canBill && !lockedByInvoice ? (
          <Input
            value={descDraft}
            onChange={e => setDescDraft(e.target.value)}
            onBlur={commitDesc}
            disabled={isBusy}
            className="h-8 text-sm"
            data-testid={`input-line-desc-${line.id}`}
          />
        ) : (
          <div className="font-medium text-sm">{line.description}</div>
        )}
        {line.detail && (
          <div className="text-xs text-muted-foreground mt-0.5">{line.detail}</div>
        )}
        {lockedByInvoice && (
          <div className="mt-1">
            <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 text-[11px]" data-testid={`badge-line-invoiced-${line.id}`}>
              {t("snow.review.invoicedBadge", { number: line.invoiceNumber ?? "" })}
            </Badge>
          </div>
        )}
        {rateWasEdited && (
          <div className="text-xs text-blue-700 dark:text-blue-400 font-medium mt-0.5" data-testid={`text-line-edited-${line.id}`}>
            {t("snow.review.editedRateWas", {
              rate: formatCentsUsd(line.computedRateCents),
            })}
          </div>
        )}
        {line.workCorrectedFrom && (
          <div className="text-xs text-blue-700 dark:text-blue-400 font-medium mt-0.5" data-testid={`text-line-corrected-${line.id}`}>
            {t("snow.review.correctedOnReviewWas", { was: line.workCorrectedFrom })}
          </div>
        )}
        {hasLegacyQtyMismatch && (
          <div
            className="mt-1.5 rounded border border-amber-300 bg-amber-50/90 dark:bg-amber-950/40 px-2 py-1.5 text-xs text-amber-900 dark:text-amber-200 space-y-1"
            data-testid={`legacy-qty-note-${line.id}`}
          >
            <div>
              {t("snow.review.legacyQtyMismatch", {
                qty: formatQtyClean(line.quantity),
                unit: line.unit,
                people: line.workPeople,
                hours: formatQtyClean(line.workHours),
              })}
            </div>
            {legacyOneClickHours !== null && !lineDisabled && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-xs border-amber-400 bg-white dark:bg-amber-950 hover:bg-amber-100"
                onClick={() => onPatchWork(line.stopWorkId!, { people: line.workPeople!, hours: legacyOneClickHours! })}
                data-testid={`button-legacy-qty-fix-${line.id}`}
              >
                {t("snow.review.legacyQtyOneClick", {
                  qty: formatQtyClean(line.quantity),
                  unit: line.unit,
                  people: line.workPeople,
                  hours: formatQtyClean(legacyOneClickHours),
                })}
              </Button>
            )}
          </div>
        )}
        {line.kind === "added" && (
          <div className="text-xs text-blue-700 dark:text-blue-400 font-medium mt-0.5">
            {t("snow.review.addedByOffice")}
          </div>
        )}
        {(hasNoRate || hasMinUnparsed || hasDateChanged) && (
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            {hasNoRate && (
              <Badge variant="outline" className="border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 text-[11px]" data-testid={`flag-no-rate-${line.id}`}>
                <AlertTriangle className="h-3 w-3 mr-1" />
                {t("snow.review.flagNoRate")}
              </Badge>
            )}
            {hasMinUnparsed && (
              <Badge variant="outline" className="border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 text-[11px]" data-testid={`flag-min-unparsed-${line.id}`}>
                <AlertTriangle className="h-3 w-3 mr-1" />
                {t("snow.review.flagMinUnparsed")}
              </Badge>
            )}
            {hasDateChanged && (
              <span className="inline-flex items-center gap-1.5">
                <Badge variant="outline" className="border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 text-[11px]" data-testid={`flag-storm-date-changed-${line.id}`}>
                  <AlertTriangle className="h-3 w-3 mr-1" />
                  {t("snow.review.flagStormDateChanged")}
                </Badge>
                {!lineDisabled && (
                  <button
                    type="button"
                    className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
                    onClick={() => onPatch(line.id, { dismissFlag: "storm_date_changed" })}
                    data-testid={`button-dismiss-date-flag-${line.id}`}
                  >
                    {t("snow.review.looksRight")}
                  </button>
                )}
              </span>
            )}
          </div>
        )}
      </td>
      <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
        {isServiceWork ? (
          <div className="inline-flex flex-col items-end gap-0.5">
            <div className="inline-flex items-center justify-end gap-1">
              {line.method === "hand" && (
                <>
                  <Input
                    aria-label={t("snow.review.peopleLabel")}
                    value={peopleDraft}
                    onChange={e => setPeopleDraft(e.target.value)}
                    onBlur={commitWork}
                    disabled={lineDisabled}
                    inputMode="numeric"
                    className="h-8 w-14 text-right tabular-nums text-sm"
                    data-testid={`input-work-people-${line.id}`}
                  />
                  <span className="text-xs text-muted-foreground">&times;</span>
                </>
              )}
              <Input
                aria-label={t("snow.review.hoursLabel")}
                value={hoursDraft}
                onChange={e => setHoursDraft(e.target.value)}
                onBlur={commitWork}
                disabled={lineDisabled}
                inputMode="decimal"
                step="0.25"
                className="h-8 w-16 text-right tabular-nums text-sm"
                data-testid={`input-work-hours-${line.id}`}
              />
              <span className="text-xs text-muted-foreground text-left">{t("snow.review.hoursLabel")}</span>
            </div>
            <div className="text-[11px] text-muted-foreground" data-testid={`text-billed-qty-${line.id}`}>
              {t("snow.review.billedQty", { qty: formatQtyClean(line.quantity), unit: line.unit })}
            </div>
          </div>
        ) : isIceMeltWork ? (
          <div className="inline-flex items-center justify-end gap-1">
            <Input
              aria-label={line.unit}
              value={lbsDraft}
              onChange={e => setLbsDraft(e.target.value)}
              onBlur={commitIce}
              disabled={lineDisabled}
              inputMode="decimal"
              className="h-8 w-20 text-right tabular-nums text-sm"
              data-testid={`input-ice-lbs-${line.id}`}
            />
            <span className="text-xs text-muted-foreground w-7 text-left">{line.unit}</span>
          </div>
        ) : (
          <div className="inline-flex items-center justify-end gap-1">
            <Input
              value={qtyDraft}
              onChange={e => setQtyDraft(e.target.value)}
              onBlur={commitQty}
              disabled={lineDisabled}
              inputMode="decimal"
              className="h-8 w-20 text-right tabular-nums text-sm"
              data-testid={`input-line-qty-${line.id}`}
            />
            <span className="text-xs text-muted-foreground w-7 text-left">{line.unit}</span>
          </div>
        )}
      </td>
      <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
        <div className="inline-flex items-center justify-end gap-1">
          <span className="text-xs text-muted-foreground">$</span>
          <Input
            value={rateDraft}
            onChange={e => setRateDraft(e.target.value)}
            onBlur={commitRate}
            disabled={lineDisabled}
            inputMode="decimal"
            placeholder="0.00"
            className="h-8 w-24 text-right tabular-nums text-sm"
            data-testid={`input-line-rate-${line.id}`}
          />
        </div>
      </td>
      <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
        <div className="inline-flex items-center justify-end gap-1.5">
          <span className="font-semibold" data-testid={`text-line-amount-${line.id}`}>
            {formatCentsUsd(line.amountCents)}
          </span>
          {canBill && !lockedByInvoice && rateWasEdited && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
              title={t("snow.review.restoreLine")}
              disabled={isBusy}
              onClick={() => onPatch(line.id, {
                rateCents: line.computedRateCents,
              })}
              data-testid={`button-restore-line-${line.id}`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          )}
          {canBill && !lockedByInvoice && line.kind === "added" && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground hover:text-destructive"
              title={t("snow.review.removeLine")}
              disabled={isBusy}
              onClick={() => onDelete(line.id)}
              data-testid={`button-delete-line-${line.id}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </td>
    </tr>
  );
}

function MissingServiceRow({
  entry, savedPeople, disabled, onSave, onDrop,
}: {
  entry: SnowMissingService; savedPeople: number | null | undefined; disabled: boolean;
  onSave: (values: { people?: number; hours?: number; lbs?: number }) => void; onDrop: () => void;
}) {
  const { t } = useTranslation();
  const suggestion = entry.suggestedHours ? String(entry.suggestedHours) : "";
  const [people, setPeople] = useState("");
  // Null until typed: the suggestion is shown, and only Save can store it.
  const [hoursDraft, setHoursDraft] = useState<string | null>(null);
  const [lbs, setLbs] = useState("");
  const key = `${entry.stopId}-${entry.method}`;
  const isIce = entry.method === "ice_melt";
  // With pounds typed, an untouched suggestion is not saved as application hours.
  const hoursRaw = (hoursDraft ?? (lbs.trim() ? "" : suggestion)).trim();
  const hours = hoursRaw ? Number(hoursRaw) : undefined;
  const pounds = lbs.trim() ? Number(lbs) : undefined;
  const count = people.trim() ? Number(people) : undefined;
  const valid = (hours !== undefined || pounds !== undefined)
    && (hours === undefined || (hours > 0 && hours <= 99 && Number.isInteger(hours * 4)))
    && (pounds === undefined || (pounds > 0 && pounds <= 999999))
    && (count === undefined || (Number.isInteger(count) && count >= 1 && count <= 99));
  const inputClass = "h-8 w-16 text-right tabular-nums text-sm";
  return (
    <tr className="border-t bg-amber-50/40 dark:bg-amber-950/10" data-testid={`missing-service-${key}`}>
      <td className="px-3 py-2.5">
        <div className="font-medium text-sm">{t(`snow.methods.long.${entry.method}`)}</div>
        <Badge variant="outline" className="mt-1 border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 text-[11px]">
          <AlertTriangle className="h-3 w-3 mr-1" />{t("snow.services.needsHours")}
        </Badge>
      </td>
      <td colSpan={3} className="px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="inline-flex items-center gap-1">
          {entry.method === "hand" && (
            <>
              <Input aria-label={t("snow.review.peopleLabel")} value={people} placeholder={String(savedPeople ?? 1)}
                onChange={e => setPeople(e.target.value)} disabled={disabled} inputMode="numeric" className={inputClass}
                data-testid={`input-missing-people-${key}`} />
              <span className="text-xs text-muted-foreground">&times;</span>
            </>
          )}
          <Input aria-label={t(isIce ? "snow.services.appHours" : "snow.review.hoursLabel")} value={hoursDraft ?? suggestion}
            onChange={e => setHoursDraft(e.target.value)} disabled={disabled} inputMode="decimal" className={inputClass}
            data-testid={`input-missing-hours-${key}`} />
          <span className="text-xs text-muted-foreground">{t("snow.review.hoursLabel")}</span>
          {isIce && (
            <>
              <Input aria-label={t("snow.services.pounds")} value={lbs} onChange={e => setLbs(e.target.value)}
                disabled={disabled} inputMode="decimal" className={inputClass} data-testid={`input-missing-lbs-${key}`} />
              <span className="text-xs text-muted-foreground">LB</span>
            </>
          )}
        </div>
          <Button type="button" size="sm" className="h-7 px-2.5 text-xs" disabled={disabled || !valid}
            onClick={() => onSave({ people: count, hours, lbs: pounds })} data-testid={`button-save-missing-${key}`}>
            {t("common.save")}
          </Button>
          {!entry.onlyService && (
            <button type="button" className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-50"
              disabled={disabled} onClick={onDrop} data-testid={`button-drop-service-${key}`}>
              {t("snow.services.didntDo")}
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

export function StormReviewPanel({
  eventId,
  companyId,
  review,
  isLoading,
  isError,
  canBill,
  photos: externalPhotos,
  onRetry,
  onBack,
  onCreatedInvoices,
}: StormReviewPanelProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { user } = useAuth();
  const isAdmin = (user?.activeRole ?? user?.role) === "admin";
  // The guide pages are admin and office only.
  const canOpenGuide = ["admin", "office"].includes(user?.activeRole ?? user?.role ?? "");
  const [addingCustomerId, setAddingCustomerId] = useState<string | null>(null);
  const [addDesc, setAddDesc] = useState("");
  const [addQty, setAddQty] = useState("1");
  const [addUnit, setAddUnit] = useState("HR");
  const [addRate, setAddRate] = useState("75.00");
  const [addingWorkCustomerId, setAddingWorkCustomerId] = useState<string | null>(null);
  const [addWorkMethod, setAddWorkMethod] = useState<string>("ice_melt");
  const [addWorkPeople, setAddWorkPeople] = useState("1");
  const [addWorkHours, setAddWorkHours] = useState("1");
  const [showWeatherWarning, setShowWeatherWarning] = useState(false);
  const [showDatesDialog, setShowDatesDialog] = useState(false);
  const [startDraft, setStartDraft] = useState("");
  const [endDraft, setEndDraft] = useState("");
  const [datesReason, setDatesReason] = useState("");
  const [showWordingDialog, setShowWordingDialog] = useState(false);
  const [wordingDraft, setWordingDraft] = useState("");
  const [polledWeatherStatus, setPolledWeatherStatus] = useState<"idle" | "running" | "done" | "failed" | null>(null);
  const prevRunningRef = useRef(false);

  const effectiveWeatherStatus = polledWeatherStatus ?? review?.weatherStatus ?? "idle";
  const weatherKey = ["/api/snow-events", eventId, "weather", companyId] as const;

  const refreshWeather = useMutation({
    mutationFn: () =>
      snowJson<{ weatherStatus: "idle" | "running" | "done" | "failed"; weatherStatusAt: string | null }>(
        "POST",
        `/api/snow-events/${eventId}/weather/refresh`,
        companyId,
      ),
    onSuccess: res => {
      setPolledWeatherStatus(res.weatherStatus);
      void queryClient.invalidateQueries({ queryKey: weatherKey });
    },
    onError: (err: Error) => toast({ title: t("snow.weather.failed"), description: apiErrorText(err), variant: "destructive" }),
  });

  const isWeatherRunning = effectiveWeatherStatus === "running" || refreshWeather.isPending;

  const weatherQ = useQuery<SnowStormWeather[]>({
    queryKey: weatherKey,
    queryFn: async () => {
      const res = await fetch(`/api/snow-events/${eventId}/weather`, {
        credentials: "include",
        headers: companyId ? { "X-Company-Id": companyId } : undefined,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`${res.status}: ${text}`);
      }
      const headerStatus = res.headers.get("X-Weather-Status");
      if (headerStatus === "idle" || headerStatus === "running" || headerStatus === "done" || headerStatus === "failed") {
        setPolledWeatherStatus(headerStatus);
      }
      return (await res.json()) as SnowStormWeather[];
    },
    enabled: canBill && !!companyId,
    refetchInterval: isWeatherRunning ? 5000 : false,
  });

  useEffect(() => {
    if (prevRunningRef.current && !isWeatherRunning) {
      invalidateStorm(queryClient);
    }
    prevRunningRef.current = isWeatherRunning;
  }, [isWeatherRunning]);

  const weatherRows = weatherQ.data ?? [];
  const hasAcisSnowfallFailure =
    !isWeatherRunning && weatherRows.some(w => (w.snowfallFlags ?? []).includes("acis_failed"));

  const updateDatesMutation = useMutation({
    mutationFn: (body: { eventStartDateTime: string; eventEndDateTime: string; reason: string }) =>
      snowJson<SnowBillingReview>("PATCH", `/api/snow-events/${eventId}/dates`, companyId, body),
    onSuccess: res => {
      setShowDatesDialog(false);
      setDatesReason("");
      if (res.weatherStatus) setPolledWeatherStatus(res.weatherStatus);
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: weatherKey });
      toast({ title: t("snow.review.datesUpdated") });
    },
    onError: (err: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" }),
  });

  const saveSummary = useMutation({
    mutationFn: ({
      customerId,
      input,
    }: {
      customerId: string;
      input: {
        summaryText?: string;
        resetToGenerated?: boolean;
        acceptPendingSummary?: boolean;
        dismissPendingSummary?: boolean;
      };
    }) =>
      snowJson<SnowStormWeather>("PATCH", `/api/snow-events/${eventId}/weather/${customerId}`, companyId, input),
    onSuccess: row => {
      queryClient.setQueryData<SnowStormWeather[]>(weatherKey, old => [...(old ?? []).filter(w => w.customerId !== row.customerId), row]);
      void queryClient.invalidateQueries({ queryKey: [INVOICES_API] });
    },
    onError: (err: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" }),
  });

  const patchWorkMutation = useMutation({
    mutationFn: ({ stopWorkId, body }: { stopWorkId: string; body: { people?: number; hours?: number } }) =>
      snowJson<SnowBillingReview>("PATCH", `/api/snow-events/${eventId}/billing/work/${stopWorkId}`, companyId, body),
    onSuccess: () => {
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: weatherKey });
    },
    onError: (err: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" }),
  });

  const patchIceMutation = useMutation({
    mutationFn: ({ stopId, body }: { stopId: string; body: { lbs: number } }) =>
      snowJson<SnowBillingReview>("PATCH", `/api/snow-events/${eventId}/billing/ice/${stopId}`, companyId, body),
    onSuccess: () => {
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: weatherKey });
    },
    onError: (err: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" }),
  });

  const addWorkMutation = useMutation({
    mutationFn: (body: { stopId: string; method: string; people: number; hours: number }) =>
      snowJson<SnowBillingReview>("POST", `/api/snow-events/${eventId}/billing/work`, companyId, body),
    onSuccess: () => {
      setAddingWorkCustomerId(null);
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: weatherKey });
    },
    onError: (err: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" }),
  });
  const dropServiceMutation = useMutation({
    mutationFn: ({ stopId, method }: { stopId: string; method: string }) =>
      snowJson<SnowBillingReview>("DELETE", `/api/snow-events/${eventId}/billing/stops/${stopId}/services/${method}`, companyId),
    onSuccess: () => {
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: weatherKey });
    },
    onError: (err: Error) => toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" }),
  });

  const saveMissing = async (entry: SnowMissingService, savedPeople: number | null | undefined,
    values: { people?: number; hours?: number; lbs?: number }) => {
    try {
      if (values.hours !== undefined) {
        if (entry.stopWorkId) {
          await patchWorkMutation.mutateAsync({ stopWorkId: entry.stopWorkId,
            body: { hours: values.hours, ...(values.people !== undefined ? { people: values.people } : {}) } });
        } else {
          await addWorkMutation.mutateAsync({ stopId: entry.stopId, method: entry.method,
            people: values.people ?? savedPeople ?? 1, hours: values.hours });
        }
      }
      if (values.lbs !== undefined) await patchIceMutation.mutateAsync({ stopId: entry.stopId, body: { lbs: values.lbs } });
    } catch {
      // Each mutation reports its own error.
    }
  };

  const photosQ = useQuery<SnowStormPhoto[]>({
    queryKey: stormPhotosKey(companyId, eventId),
    queryFn: () => snowJson<SnowStormPhoto[]>("GET", `/api/snow-events/${eventId}/photos`, companyId),
    enabled: externalPhotos === undefined && canBill && !!companyId,
  });
  const safePhotos = Array.isArray(externalPhotos)
    ? externalPhotos
    : Array.isArray(photosQ.data)
      ? photosQ.data
      : [];
  const photoByCustomer = new Map(safePhotos.map(p => [p.customerId, p]));

  const summaryBox = (customerId: string, serviced: boolean) => <StormSummaryBox customerId={customerId}
    weather={weatherRows.find(w => w.customerId === customerId)}
    weatherRunning={isWeatherRunning}
    busy={saveSummary.isPending || refreshWeather.isPending}
    photo={photoByCustomer.get(customerId) ?? null}
    showPhotoPreview={serviced}
    onChangePhoto={serviced ? onBack : undefined}
    onSave={(id, input) => saveSummary.mutate({ customerId: id, input })} />;
  const saveCheckWordingMutation = useMutation({
    mutationFn: (memo: string) =>
      snowJson("PATCH", "/api/snow/billing-settings", companyId, {
        accumulationCheckMemo: memo,
        snowEventId: eventId,
      }),
    onSuccess: () => {
      setShowWordingDialog(false);
      invalidateStorm(queryClient);
      toast({ title: t("snow.review.wordingSaved") });
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  // SB4c: "Create anyway?" list for waiting or failed weather only names serviced customers.
  const servicedInvoiceableIds = new Set(
    (review?.customers ?? []).filter(g => g.lines.some(l => l.included && !l.invoiced)).map(g => g.customerId),
  );
  const weatherWarnings = (review?.customers ?? [])
    .filter(g => servicedInvoiceableIds.has(g.customerId))
    .filter(g => {
      const w = weatherRows.find(w => w.customerId === g.customerId);
      return !w?.summaryText || !!w.errorCode || w.snowfallStatus === "waiting";
    });

  const rebuildMutation = useMutation({
    mutationFn: () => snowJson<SnowBillingReview>("POST", `/api/snow-events/${eventId}/billing/build`, companyId),
    onSuccess: res => {
      if (res.weatherStatus) setPolledWeatherStatus(res.weatherStatus);
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: weatherKey });
      toast({ title: t("snow.review.rebuilt") });
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const patchLineMutation = useMutation({
    mutationFn: ({ lineId, body }: { lineId: string; body: Record<string, unknown> }) =>
      snowJson<SnowBillingLine>("PATCH", `/api/snow-events/${eventId}/billing/lines/${lineId}`, companyId, body),
    onSuccess: () => {
      invalidateStorm(queryClient);
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const addLineMutation = useMutation({
    mutationFn: (body: { customerId: string; description: string; quantity: string; unit: string; rateCents: number }) =>
      snowJson<SnowBillingLine>("POST", `/api/snow-events/${eventId}/billing/lines`, companyId, body),
    onSuccess: () => {
      setAddingCustomerId(null);
      setAddDesc("");
      setAddQty("1");
      setAddUnit("HR");
      setAddRate("75.00");
      invalidateStorm(queryClient);
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const deleteLineMutation = useMutation({
    mutationFn: (lineId: string) =>
      snowJson("DELETE", `/api/snow-events/${eventId}/billing/lines/${lineId}`, companyId),
    onSuccess: () => {
      invalidateStorm(queryClient);
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const saveGuideMutation = useMutation({
    mutationFn: ({ customerId, input }: { customerId: string; input: SnowGuideCheckInput }) =>
      snowJson<SnowBillingReview>("PUT", `/api/snow-events/${eventId}/billing/guide-check/${encodeURIComponent(customerId)}`, companyId, input),
    onSuccess: () => {
      invalidateStorm(queryClient);
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const createInvoicesMutation = useMutation({
    mutationFn: () =>
      snowJson<CreateStormInvoicesResult>("POST", `/api/snow-events/${eventId}/invoices`, companyId),
    onSuccess: (res) => {
      invalidateStorm(queryClient);
      void queryClient.invalidateQueries({ queryKey: [INVOICES_API] });
      const totalChanged = res.created + res.appended;
      if (totalChanged > 0) {
        toast({
          title: t("snow.review.invoicesCreated", {
            created: res.created,
            appended: res.appended,
          }),
        });
      }
      onCreatedInvoices?.();
    },
    onError: (err: Error) => {
      toast({ title: t("snow.run.error"), description: apiErrorText(err), variant: "destructive" });
    },
  });

  const isBusy =
    patchLineMutation.isPending ||
    addLineMutation.isPending ||
    deleteLineMutation.isPending ||
    rebuildMutation.isPending ||
    createInvoicesMutation.isPending || saveSummary.isPending || refreshWeather.isPending || saveGuideMutation.isPending;

  const submitAddedLine = (customerId: string) => {
    const desc = addDesc.trim();
    const qty = addQty.trim();
    const rateCents = parseDollarsToCents(addRate);
    if (!desc || !/^\d+(\.\d{1,2})?$/.test(qty) || rateCents == null || Number.isNaN(rateCents)) return;
    addLineMutation.mutate({
      customerId,
      description: desc,
      quantity: qty,
      unit: addUnit.trim() || "HR",
      rateCents,
    });
  };

  if (!canBill) {
    return (
      <div className="space-y-4" data-testid="step-panel-review">
        <Card>
          <CardHeader className="bg-muted/40 border-b py-3">
            <CardTitle className="text-base">{t("snow.steps.step3Title")}</CardTitle>
          </CardHeader>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {t("snow.review.billingAccessRequired")}
          </CardContent>
        </Card>
      </div>
    );
  }

  const validReview = review && Array.isArray(review.customers) && Array.isArray(review.checks) && review.summary ? review : null;

  return (
    <div className="space-y-4" data-testid="step-panel-review">
      <Card>
        <CardHeader className="bg-muted/40 border-b py-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <CardTitle className="text-base">{t("snow.steps.step3Title")}</CardTitle>
              <p className="text-xs text-muted-foreground mt-0.5">{t("snow.review.subtitle")}</p>
              {validReview?.eventStartDateTime && (
                <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1.5" data-testid="text-review-storm-dates">
                  <span>
                    {t("snow.review.stormRange", {
                      range: formatStormRangeLabel(validReview.eventStartDateTime, validReview.eventEndDateTime),
                    })}
                  </span>
                  {canBill && (validReview.summary.liveInvoiceCount ?? 0) === 0 && (
                    <>
                      <span>·</span>
                      <button
                        type="button"
                        className="font-medium text-blue-700 dark:text-blue-400 hover:underline"
                        onClick={() => {
                          setStartDraft(toDateTimeLocalInput(validReview.eventStartDateTime));
                          setEndDraft(toDateTimeLocalInput(validReview.eventEndDateTime ?? validReview.eventStartDateTime));
                          setDatesReason("");
                          setShowDatesDialog(true);
                        }}
                        data-testid="button-change-storm-dates"
                      >
                        {t("snow.review.changeDates")}
                      </button>
                    </>
                  )}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" disabled={isBusy || isWeatherRunning} onClick={() => refreshWeather.mutate()}
                data-testid="button-refresh-storm-weather">
                <RefreshCw className={`h-3.5 w-3.5 mr-1 ${isWeatherRunning ? "animate-spin" : ""}`} />
                {t("snow.weather.refresh")}
              </Button>
              {isWeatherRunning ? (
                <span className="text-xs text-muted-foreground" data-testid="text-weather-pulling">
                  {t("snow.weather.pulling")}
                </span>
              ) : weatherRows.length > 0 && (
                <span className="text-xs text-muted-foreground">
                  {t("snow.weather.pulled", { time: new Date(Math.max(...weatherRows.map(w => Date.parse(w.fetchedAt))))
                    .toLocaleString(undefined, { timeZone: "America/Denver" }) })}
                </span>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => rebuildMutation.mutate()}
              disabled={isBusy}
              data-testid="button-rebuild-billing"
            >
              <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${rebuildMutation.isPending ? "animate-spin" : ""}`} />
              {t("snow.review.rebuildFromContracts")}
            </Button>
          </div>
          {hasAcisSnowfallFailure && (
            <div
              className="mt-2 flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
              data-testid="banner-acis-snowfall-warning"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{t("snow.weather.acisFailedPrefix")}</span>
              <button
                type="button"
                className="font-medium underline hover:no-underline"
                disabled={isBusy || isWeatherRunning}
                onClick={() => refreshWeather.mutate()}
                data-testid="button-retry-acis-snowfall"
              >
                {t("snow.weather.acisFailedAction")}
              </button>
            </div>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-4 space-y-2">
              {[1, 2, 3].map(i => <Skeleton key={i} className="h-10" />)}
            </div>
          ) : isError || !validReview ? (
            <div className="p-6 text-sm text-destructive flex items-center gap-3">
              <span>{t("snow.review.loadFailed")}</span>
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                {t("snow.shell.retry")}
              </Button>
            </div>
          ) : validReview.customers.length === 0 && validReview.checks.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground" data-testid="review-empty">
              {t("snow.review.empty")}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-muted/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-2">{t("snow.review.colProperty")}</th>
                    <th className="px-3 py-2">{t("snow.review.colBilling")}</th>
                    <th className="px-3 py-2">{t("snow.review.colWork")}</th>
                    <th className="px-3 py-2 text-right">{t("snow.review.colQty")}</th>
                    <th className="px-3 py-2 text-right">{t("snow.review.colRate")}</th>
                    <th className="px-3 py-2 text-right">{t("snow.review.colAmount")}</th>
                  </tr>
                </thead>
                <tbody>
                  {validReview.customers.map(group => {
                    const isAdding = addingCustomerId === group.customerId;
                    const isAddingWork = addingWorkCustomerId === group.customerId;
                    const extraRows = (isAdding ? 1 : 0) + (isAddingWork ? 1 : 0) + 1;
                    const missing = group.missingServices ?? [];
                    const rowSpan = Math.max(1, group.lines.length) + missing.length + extraRows + (group.guide ? 1 : 0);
                    const customerHasInvoicedLine = group.lines.some(l => l.invoiced);

                    const propertyCell = (
                      <td rowSpan={rowSpan} className="px-3 py-2.5 align-top border-r bg-background/50" data-testid={`review-customer-${group.customerId}`}>
                        <div className="font-semibold">{group.customerName}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {group.seasonLabel
                            ? `${group.seasonLabel}${group.termStatus ? ` \u00b7 ${group.termStatus}` : ""}`
                            : t("snow.review.noSnowContract")}
                        </div>
                        {group.teamSummary && (
                          <div className="text-xs text-muted-foreground">
                            {t("snow.review.doneBySummary", { summary: group.teamSummary })}
                          </div>
                        )}
                        {summaryBox(group.customerId, true)}
                      </td>
                    );

                    const billingCell = (
                      <td rowSpan={rowSpan} className="px-3 py-2.5 align-top border-r bg-background/50">
                        {group.billingBasis === "time_and_materials" ? (
                          <>
                            <span className="inline-block rounded px-2 py-0.5 text-xs font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                              {t("snow.review.billThisStorm")}
                            </span>
                            <div className="text-xs text-muted-foreground mt-0.5">
                              {t("snow.review.timeAndMaterials")}
                            </div>
                          </>
                        ) : group.billingBasis === "flat_rate" ? (
                          <>
                            <span className="inline-block rounded px-2 py-0.5 text-xs font-semibold bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300" data-testid={`badge-flat-rate-${group.customerId}`}>
                              {t("snow.review.flatRateMonthly")}
                            </span>
                            <div className="text-xs text-muted-foreground mt-0.5">
                              {t("snow.review.flatRateNote")}
                            </div>
                          </>
                        ) : (
                          <span className="inline-block rounded px-2 py-0.5 text-xs font-semibold bg-muted text-muted-foreground" data-testid={`badge-no-contract-${group.customerId}`}>
                            {t("snow.review.noSnowContract")}
                          </span>
                        )}
                      </td>
                    );

                    return (
                      <ReactFragmentWithKey key={group.customerId}>
                        {group.lines.length === 0 ? (
                          <tr className="border-t">
                            {propertyCell}
                            {billingCell}
                            <td colSpan={4} className="px-3 py-2.5 text-xs text-muted-foreground italic">
                              {group.billingBasis === "flat_rate"
                                ? t("snow.review.flatRateNoLines")
                                : group.billingBasis === "no_contract"
                                  ? t("snow.review.noContractNoLines")
                                  : t("snow.review.noComputedLines")}
                            </td>
                          </tr>
                        ) : (
                          group.lines.map((line, idx) => (
                            <EditableLineRow
                              key={line.id}
                              line={line}
                              canBill={canBill}
                              isBusy={isBusy || patchWorkMutation.isPending || patchIceMutation.isPending || addWorkMutation.isPending}
                              onPatch={(lineId, body) => patchLineMutation.mutate({ lineId, body })}
                              onPatchWork={(stopWorkId, body) => patchWorkMutation.mutate({ stopWorkId, body })}
                              onPatchIce={(stopId, body) => patchIceMutation.mutate({ stopId, body })}
                              onDelete={lineId => deleteLineMutation.mutate(lineId)}
                              firstCell={idx === 0 ? propertyCell : undefined}
                              secondCell={idx === 0 ? billingCell : undefined}
                            />
                          ))
                        )}
                        {missing.map(entry => {
                          const savedPeople = group.lines.find(l => entry.stopWorkId && l.stopWorkId === entry.stopWorkId)?.workPeople;
                          return (
                            <MissingServiceRow
                              key={`${entry.stopId}-${entry.method}`}
                              entry={entry}
                              savedPeople={savedPeople}
                              disabled={isBusy || patchWorkMutation.isPending || patchIceMutation.isPending
                                || addWorkMutation.isPending || dropServiceMutation.isPending}
                              onSave={values => void saveMissing(entry, savedPeople, values)}
                              onDrop={() => dropServiceMutation.mutate({ stopId: entry.stopId, method: entry.method })}
                            />
                          );
                        })}
                        {isAdding && (
                          <tr className="border-t bg-muted/20" data-testid={`add-line-form-${group.customerId}`}>
                            <td className="px-3 py-2">
                              <Input
                                value={addDesc}
                                onChange={e => setAddDesc(e.target.value)}
                                placeholder={t("snow.review.addLineDescPlaceholder")}
                                className="h-8 text-sm"
                                data-testid={`input-add-line-desc-${group.customerId}`}
                              />
                            </td>
                            <td className="px-3 py-2 text-right">
                              <div className="inline-flex items-center gap-1">
                                <Input
                                  value={addQty}
                                  onChange={e => setAddQty(e.target.value)}
                                  inputMode="decimal"
                                  className="h-8 w-16 text-right tabular-nums text-sm"
                                  data-testid={`input-add-line-qty-${group.customerId}`}
                                />
                                <Input
                                  value={addUnit}
                                  onChange={e => setAddUnit(e.target.value)}
                                  className="h-8 w-14 text-xs"
                                  data-testid={`input-add-line-unit-${group.customerId}`}
                                />
                              </div>
                            </td>
                            <td className="px-3 py-2 text-right">
                              <div className="inline-flex items-center gap-1">
                                <span className="text-xs text-muted-foreground">$</span>
                                <Input
                                  value={addRate}
                                  onChange={e => setAddRate(e.target.value)}
                                  inputMode="decimal"
                                  className="h-8 w-20 text-right tabular-nums text-sm"
                                  data-testid={`input-add-line-rate-${group.customerId}`}
                                />
                              </div>
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  className="h-7 px-2.5 text-xs"
                                  disabled={isBusy || !addDesc.trim()}
                                  onClick={() => submitAddedLine(group.customerId)}
                                  data-testid={`button-submit-add-line-${group.customerId}`}
                                >
                                  {t("common.add")}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-xs"
                                  onClick={() => setAddingCustomerId(null)}
                                >
                                  {t("common.cancel")}
                                </Button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {isAddingWork && group.primaryStopId && (
                          <tr className="border-t bg-muted/20" data-testid={`add-work-form-${group.customerId}`}>
                            <td className="px-3 py-2">
                              <select
                                aria-label={t("snow.review.addWorkMethod")}
                                value={addWorkMethod}
                                onChange={e => setAddWorkMethod(e.target.value)}
                                className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
                                data-testid={`select-add-work-method-${group.customerId}`}
                              >
                                {REVIEW_WORK_METHODS.map(m => (
                                  <option key={m.value} value={m.value}>{m.label}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-3 py-2 text-right">
                              <div className="inline-flex items-center gap-1">
                                <Input
                                  aria-label={t("snow.review.peopleLabel")}
                                  value={addWorkPeople}
                                  onChange={e => setAddWorkPeople(e.target.value)}
                                  inputMode="numeric"
                                  className="h-8 w-14 text-right tabular-nums text-sm"
                                  data-testid={`input-add-work-people-${group.customerId}`}
                                />
                                <span className="text-xs text-muted-foreground">&times;</span>
                                <Input
                                  aria-label={t("snow.review.hoursLabel")}
                                  value={addWorkHours}
                                  onChange={e => setAddWorkHours(e.target.value)}
                                  inputMode="decimal"
                                  step="0.25"
                                  className="h-8 w-16 text-right tabular-nums text-sm"
                                  data-testid={`input-add-work-hours-${group.customerId}`}
                                />
                                <span className="text-xs text-muted-foreground">{t("snow.review.hoursLabel")}</span>
                              </div>
                            </td>
                            <td className="px-3 py-2 text-right text-xs text-muted-foreground">
                              &mdash;
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  className="h-7 px-2.5 text-xs"
                                  disabled={addWorkMutation.isPending}
                                  onClick={() => {
                                    const people = Number.parseInt(addWorkPeople.trim(), 10);
                                    const hours = Number(addWorkHours.trim());
                                    if (!Number.isInteger(people) || people < 1 || !Number.isFinite(hours) || hours < 0 || hours > 99) {
                                      return;
                                    }
                                    addWorkMutation.mutate({
                                      stopId: group.primaryStopId!,
                                      method: addWorkMethod,
                                      people,
                                      hours: Math.round(hours * 4) / 4,
                                    });
                                  }}
                                  data-testid={`button-submit-add-work-${group.customerId}`}
                                >
                                  {t("common.add")}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-xs"
                                  onClick={() => setAddingWorkCustomerId(null)}
                                >
                                  {t("common.cancel")}
                                </Button>
                              </div>
                            </td>
                          </tr>
                        )}
                        <tr className="border-t">
                          <td colSpan={4} className="px-3 py-1.5">
                            <div className="flex flex-wrap items-center gap-3">
                              {canBill && group.serviced && group.primaryStopId && !customerHasInvoicedLine && (
                                <button
                                  type="button"
                                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
                                  onClick={() => {
                                    setAddingWorkCustomerId(group.customerId);
                                    setAddingCustomerId(null);
                                    setAddWorkMethod("ice_melt");
                                    setAddWorkPeople("1");
                                    setAddWorkHours("1");
                                  }}
                                  data-testid={`button-add-work-${group.customerId}`}
                                >
                                  <Plus className="h-3.5 w-3.5" />
                                  {t("snow.review.addWork")}
                                </button>
                              )}
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
                                onClick={() => {
                                  setAddingCustomerId(group.customerId);
                                  setAddingWorkCustomerId(null);
                                  setAddDesc("");
                                  setAddQty("1");
                                  setAddUnit("HR");
                                  setAddRate("75.00");
                                }}
                                data-testid={`button-add-line-${group.customerId}`}
                              >
                                <Plus className="h-3.5 w-3.5" />
                                {t("snow.review.addLine")}
                              </button>
                              <span className="text-xs text-muted-foreground">
                                {t("snow.review.addLineHint")}
                              </span>
                            </div>
                          </td>
                        </tr>
                        {group.guide && (
                          <tr className="border-t" data-testid={`guide-row-${group.customerId}`}>
                            <td colSpan={4} className="px-3 py-2">
                              <SnowGuideStrip
                                customerId={group.customerId}
                                customerName={group.customerName}
                                guide={group.guide}
                                disabled={isBusy}
                                canOpenGuide={canOpenGuide}
                                onSave={input => saveGuideMutation.mutate({ customerId: group.customerId, input })}
                              />
                            </td>
                          </tr>
                        )}
                      </ReactFragmentWithKey>
                    );
                  })}

                  {/* Accumulation checks section */}
                  {validReview.checks.length > 0 && (
                    <>
                      <tr className="border-t bg-muted/40" data-testid="review-checks-header">
                        <td colSpan={6} className="px-3 py-2">
                          <span className="font-semibold">{t("snow.review.checksHeading")}</span>
                          <span className="text-xs text-muted-foreground ml-2">
                            {t("snow.review.checksSubheading", {
                              fee: formatCentsUsd(validReview.accumulationCheck.cents),
                              included: validReview.summary.includedChecksCount,
                              total: validReview.summary.totalChecksCount,
                            })}
                          </span>
                        </td>
                      </tr>
                      {validReview.accumulationCheck.memo && (
                        <tr className="border-t bg-muted/20" data-testid="review-checks-memo-note">
                          <td colSpan={6} className="px-3 py-2 text-xs text-muted-foreground">
                            <span className="font-semibold text-foreground">{t("snow.review.onEveryCheckInvoice")}</span>{" "}
                            <span data-testid="text-check-invoice-memo">{validReview.accumulationCheck.memo}</span>
                            {isAdmin && (
                              <button
                                type="button"
                                className="ml-2 font-medium text-blue-700 dark:text-blue-400 hover:underline"
                                onClick={() => {
                                  setWordingDraft(validReview.accumulationCheck.memo ?? "");
                                  setShowWordingDialog(true);
                                }}
                                data-testid="button-edit-check-wording"
                              >
                                {t("snow.review.editWording")}
                              </button>
                            )}
                          </td>
                        </tr>
                      )}
                      {validReview.checks.map(chk => (
                        <tr key={chk.id} className="border-t align-top" data-testid={`check-line-row-${chk.customerId}`}>
                          <td className="px-3 py-2">
                            <label className="flex items-center gap-2 cursor-pointer font-medium">
                              <input
                                type="checkbox"
                                checked={chk.included}
                                disabled={isBusy || !!chk.invoiced}
                                onChange={e => patchLineMutation.mutate({
                                  lineId: chk.id,
                                  body: { included: e.target.checked },
                                })}
                                data-testid={`checkbox-check-line-${chk.customerId}`}
                              />
                              <span>{chk.customerName}</span>
                              {chk.invoiced && chk.invoiceNumber && (
                                <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 text-[10px]">
                                  {chk.invoiceNumber}
                                </Badge>
                              )}
                            </label>
                            <SnowPropertyPhotoSlot
                              eventId={eventId}
                              customerId={chk.customerId}
                              companyId={companyId}
                              photo={photoByCustomer.get(chk.customerId) ?? null}
                              canEdit={canBill}
                              mode="check"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <span className="inline-block rounded px-2 py-0.5 text-xs font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                              {t("snow.review.checkFeeBadge")}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            <div>{chk.description}</div>
                            {chk.detail && <div className="text-xs text-muted-foreground">{chk.detail}</div>}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                            {formatQtyClean(chk.quantity)} {chk.unit}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                            {formatCentsUsd(chk.rateCents)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap" data-testid={`text-check-amount-${chk.customerId}`}>
                            {chk.included ? (
                              <span className="font-semibold">{formatCentsUsd(chk.amountCents)}</span>
                            ) : (
                              <span className="text-xs text-muted-foreground">{t("snow.review.notCharged")}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Green storm total box */}
          {validReview && (
            <div
              className="m-4 rounded-lg border border-emerald-200 bg-emerald-50/90 dark:border-emerald-800 dark:bg-emerald-950/30 px-4 py-3 flex items-start justify-between gap-4 flex-wrap"
              data-testid="review-total-box"
            >
              <div className="space-y-1 text-xs">
                <div className="text-muted-foreground">{t("snow.review.flatRateFooterNote")}</div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-medium">
                  <span className="inline-flex items-center gap-1 text-emerald-800 dark:text-emerald-300" data-testid="review-holiday-status">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {validReview.holiday.isHoliday
                      ? (validReview.summary.holidayApplied
                        ? t("snow.review.holidayApplied", { name: validReview.holiday.name })
                        : t("snow.review.holidayNoRate", { name: validReview.holiday.name }))
                      : t("snow.review.notAHoliday", { date: validReview.stormDate })}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 ${
                      validReview.summary.missingRateCount > 0
                        ? "text-amber-800 dark:text-amber-300"
                        : "text-emerald-800 dark:text-emerald-300"
                    }`}
                    data-testid="review-rates-status"
                  >
                    {validReview.summary.missingRateCount > 0 ? (
                      <>
                        <AlertTriangle className="h-3.5 w-3.5" />
                        {t("snow.review.missingRatesCount", { count: validReview.summary.missingRateCount })}
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {t("snow.review.everyRateFound")}
                      </>
                    )}
                  </span>
                  {(validReview.summary.missingServiceCount ?? 0) > 0 && (
                    <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300" data-testid="review-missing-hours-status">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {t("snow.services.needHoursCount", { count: validReview.summary.missingServiceCount })}
                    </span>
                  )}
                  {(validReview.summary.guideReasonNeededCount ?? 0) > 0 && (
                    <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300" data-testid="review-guide-reason-status">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {t("snow.review.guide.needReasonCount", { count: validReview.summary.guideReasonNeededCount })}
                    </span>
                  )}
                  {validReview.summary.unparsedMinimumCount > 0 && (
                    <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300" data-testid="review-minimums-status">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {t("snow.review.unparsedMinimumsCount", { count: validReview.summary.unparsedMinimumCount })}
                    </span>
                  )}
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs text-emerald-800 dark:text-emerald-300 font-medium">
                  {t("snow.review.toBillLabel")}
                </div>
                <div className="text-2xl font-bold tabular-nums text-emerald-900 dark:text-emerald-200" data-testid="text-review-total">
                  {formatCentsUsd(validReview.summary.includedTotalCents)}
                </div>
                {validReview.customers.some(g => g.guide?.guideCents != null) && (
                  <div className="text-xs tabular-nums text-muted-foreground" data-testid="text-review-guide-total">
                    {t("snow.review.guide.total", { amount: formatCentsUsd(validReview.summary.guideTotalCents) })}
                  </div>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Bottom bar */}
      <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 flex-wrap">
        <span className="text-sm text-muted-foreground">{t("snow.review.step3BarNote")}</span>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={onBack} data-testid="button-review-back">
            {t("snow.steps.back")}
          </Button>
          {(() => {
            const uninvoiced = validReview?.summary.uninvoicedCustomerCount ?? validReview?.summary.invoiceableCustomerCount ?? 0;
            const liveCount = validReview?.summary.liveInvoiceCount ?? 0;
            const onlyViewExisting = uninvoiced === 0 && liveCount > 0;
            return (
              <Button
                disabled={isBusy || (!onlyViewExisting && (uninvoiced === 0 || (validReview?.summary.missingServiceCount ?? 0) > 0
                  || (validReview?.summary.guideReasonNeededCount ?? 0) > 0))}
                onClick={() => {
                  if (onlyViewExisting) onCreatedInvoices?.();
                   else if (weatherWarnings.length > 0) setShowWeatherWarning(true);
                   else createInvoicesMutation.mutate();
                }}
                data-testid="button-create-snow-invoices"
              >
                {createInvoicesMutation.isPending
                  ? t("snow.review.creatingInvoices")
                  : onlyViewExisting
                    ? t("snow.review.openSnowInvoices", { count: liveCount })
                    : t("snow.review.createSnowInvoices", { count: uninvoiced })}
              </Button>
            );
          })()}
        </div>
      </div>
      <Dialog open={showWeatherWarning} onOpenChange={setShowWeatherWarning}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("snow.weather.createAnyway")}</DialogTitle>
            <DialogDescription>{t("snow.weather.warning")}</DialogDescription>
          </DialogHeader>
          <ul className="text-sm list-disc pl-5">{weatherWarnings.map(g =>
            <li key={g.customerId}>{g.customerName}</li>)}</ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowWeatherWarning(false)}>{t("common.cancel")}</Button>
            <Button onClick={() => { setShowWeatherWarning(false); createInvoicesMutation.mutate(); }}>
              {t("snow.weather.createAnyway")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showDatesDialog} onOpenChange={setShowDatesDialog}>
        <DialogContent data-testid="dialog-change-storm-dates">
          <DialogHeader>
            <DialogTitle>{t("snow.review.changeDatesTitle")}</DialogTitle>
            <DialogDescription>{t("snow.review.changeDatesDesc")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="storm-date-start">{t("snow.review.startDateLabel")}</Label>
              <Input
                id="storm-date-start"
                type="datetime-local"
                value={startDraft}
                onChange={e => setStartDraft(e.target.value)}
                data-testid="input-change-storm-start"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="storm-date-end">{t("snow.review.endDateLabel")}</Label>
              <Input
                id="storm-date-end"
                type="datetime-local"
                value={endDraft}
                onChange={e => setEndDraft(e.target.value)}
                data-testid="input-change-storm-end"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="storm-date-reason">{t("snow.review.reasonLabel")}</Label>
              <Input
                id="storm-date-reason"
                value={datesReason}
                onChange={e => setDatesReason(e.target.value)}
                placeholder={t("snow.review.reasonPlaceholder")}
                data-testid="input-change-storm-reason"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDatesDialog(false)}>{t("common.cancel")}</Button>
            <Button
              disabled={updateDatesMutation.isPending || !startDraft || !endDraft || !datesReason.trim()}
              onClick={() => {
                const startIso = new Date(startDraft).toISOString();
                const endIso = new Date(endDraft).toISOString();
                updateDatesMutation.mutate({
                  eventStartDateTime: startIso,
                  eventEndDateTime: endIso,
                  reason: datesReason.trim(),
                });
              }}
              data-testid="button-save-storm-dates"
            >
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showWordingDialog} onOpenChange={setShowWordingDialog}>
        <DialogContent data-testid="dialog-edit-check-wording">
          <DialogHeader>
            <DialogTitle>{t("snow.review.editCheckWordingTitle")}</DialogTitle>
            <DialogDescription>{t("snow.review.editCheckWordingHint")}</DialogDescription>
          </DialogHeader>
          <div className="py-1">
            <Textarea
              rows={4}
              value={wordingDraft}
              onChange={e => setWordingDraft(e.target.value)}
              data-testid="textarea-check-wording"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowWordingDialog(false)}>{t("common.cancel")}</Button>
            <Button
              disabled={saveCheckWordingMutation.isPending || !wordingDraft.trim()}
              onClick={() => saveCheckWordingMutation.mutate(wordingDraft.trim())}
              data-testid="button-save-check-wording"
            >
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReactFragmentWithKey({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
