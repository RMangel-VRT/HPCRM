import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Camera, Loader2, Plus, Trash2, X } from "lucide-react";
import {
  TICKET_WORK_LINE_CATEGORIES,
  type TicketWorkDto,
  type TicketWorkLineCategory,
  type TicketWorkLinePriceSource,
  type TicketWorkLineType,
} from "@shared/schema";
import { accessRole } from "../../../../../lib/db/src/accessRole";
import { useAuth } from "@/hooks/use-auth";
import { activePostingOptions, useRevenueGrid } from "@/hooks/use-revenue-grid";
import { TradeGroupedSelectItems } from "@/components/revenue/RevenueTradeUI";
import { postingType, type PostingKey } from "@shared/estimateSetup";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { formatCents, parseDollarsToCents } from "@/lib/hardscapeCatalog";
import { PickerApiContext, ticketPickerApi, type PickerLinePreview } from "@/lib/pickerSources";
import { SectionSearch, type SearchHandoff } from "@/components/estimates/SectionSearch";
import { AddLineDialog, type AddLineBody, type AddLineInitial } from "@/components/estimates/AddLineDialog";
import type { EstimateLineType } from "@/lib/estimateBuilder";
import { DatePickerField } from "@/components/DatePickerField";
import { dateDistanceWarningDays } from "@/lib/ticketDateFields";
import {
  calendarDateString,
  companyToday,
  invalidateTicketScheduling,
  parseCalendarDate,
} from "@/lib/schedulingStatus";
import { extractApiErrorMessage, parseApiValidationError } from "@/lib/apiError";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type RecordWorkMode =
  | "log_completed"
  | "record_from_needs_scheduling"
  | "record_from_scheduled"
  | "edit";

export interface DraftWorkLine {
  localId: string;
  lineType: TicketWorkLineType;
  catalogRef: string | null;
  name: string;
  detail: string | null;
  quantity: string;
  unit: string;
  unitPriceCents: number;
  priceInput: string;
  category: TicketWorkLineCategory;
  priceSource: TicketWorkLinePriceSource;
}

const DEFAULT_RATE_KEY = "rate_general_labor";

/** Exact integer-cents line amount for up to 3 decimal places in quantity. */
export function calculateWorkLineExtendedCents(quantity: string, unitPriceCents: number): number | null {
  const trimmed = quantity.trim();
  if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const thousandths = BigInt(whole) * 1000n + BigInt(frac.padEnd(3, "0"));
  if (thousandths <= 0n || !Number.isSafeInteger(unitPriceCents) || unitPriceCents < 0) return null;
  const extended = (thousandths * BigInt(unitPriceCents) + 500n) / 1000n;
  if (extended > 2147483647n) return null;
  return Number(extended);
}

/** Exact integer-cents labor total for quarter-hour increments (0–999.75). */
export function calculateLaborTotalCents(hours: string, rateCents: number | null | undefined): number | null {
  if (rateCents == null || !Number.isSafeInteger(rateCents) || rateCents < 0) return null;
  const trimmed = hours.trim();
  if (!trimmed) return 0;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const hundredths = BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0"));
  if (hundredths < 0n || hundredths > 99975n || hundredths % 25n !== 0n) return null;
  const total = (hundredths * BigInt(rateCents) + 50n) / 100n;
  if (total > 2147483647n) return null;
  return Number(total);
}

export function isValidQuarterHours(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed)) return false;
  const [whole, frac = ""] = trimmed.split(".");
  const hundredths = BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0"));
  return hundredths >= 0n && hundredths <= 99975n && hundredths % 25n === 0n;
}

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

function mapUmbrellaToCategory(
  umbrella: string | undefined,
  lineType: EstimateLineType,
  activeSet?: ReadonlySet<string>,
): TicketWorkLineCategory {
  if (lineType === "equipment") {
    if (
      umbrella &&
      (TICKET_WORK_LINE_CATEGORIES as readonly string[]).includes(umbrella) &&
      postingType(umbrella as PostingKey) === "equipment" &&
      (!activeSet || activeSet.has(umbrella))
    ) {
      return umbrella as TicketWorkLineCategory;
    }
    if (activeSet?.has("maintenance_equipment")) {
      return "maintenance_equipment";
    }
  }
  if (umbrella && (TICKET_WORK_LINE_CATEGORIES as readonly string[]).includes(umbrella)) {
    return umbrella as TicketWorkLineCategory;
  }
  if (lineType === "plant") return "plants";
  if (lineType === "irrigation") return "irrigation_materials";
  if (lineType === "fee") return "fees_surcharges";
  return "landscape_materials";
}

function formatTrimmedHours(hours: string | null | undefined): string {
  if (!hours) return "";
  const n = Number(hours);
  if (!Number.isFinite(n)) return hours;
  return String(n);
}

interface RecordWorkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ticketId: string;
  companyId: string;
  customerId: string | null;
  ticketTitle: string;
  ticketDescription: string | null;
  mode: RecordWorkMode;
  workData: TicketWorkDto | undefined;
  completionPhotoUrls: { key: string; url: string }[];
  startInvoiceOnSave?: boolean;
  onSaved?: () => void;
}

export function RecordWorkDialog({
  open,
  onOpenChange,
  ticketId,
  companyId,
  customerId,
  ticketTitle,
  ticketDescription,
  mode,
  workData,
  completionPhotoUrls,
  startInvoiceOnSave = false,
  onSaved,
}: RecordWorkDialogProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { toast } = useToast();
  const { user } = useAuth();
  const qc = useQueryClient();

  const { activeSet } = useRevenueGrid(companyId);
  const activeTicketWorkCategories = useMemo(
    () => activePostingOptions(TICKET_WORK_LINE_CATEGORIES, activeSet),
    [activeSet],
  );
  const canSaveToCatalog = ["admin", "office"].includes(accessRole(String(user?.activeRole ?? "")));
  const pickerApi = useMemo(() => ticketPickerApi(canSaveToCatalog), [canSaveToCatalog]);

  const [workDate, setWorkDate] = useState<string>(companyToday());
  const [laborHours, setLaborHours] = useState<string>("");
  const [laborRateKey, setLaborRateKey] = useState<string>(DEFAULT_RATE_KEY);
  const [lines, setLines] = useState<DraftWorkLine[]>([]);
  const [summary, setSummary] = useState<string>("");
  const [internalNotes, setInternalNotes] = useState<string>("");
  const [photoKeys, setPhotoKeys] = useState<string[]>([]);
  const [uploadingFileNames, setUploadingFileNames] = useState<string[]>([]);
  const newlyUploadedKeysRef = useRef<string[]>([]);
  const nextLineSeqRef = useRef(1);

  // Catalog "See all" dialog state
  const [catalogPicker, setCatalogPicker] = useState<{ type: EstimateLineType; initial: AddLineInitial } | null>(null);

  // Small Custom Item dialog state
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customQty, setCustomQty] = useState("1");
  const [customUnit, setCustomUnit] = useState("EA");
  const [customPrice, setCustomPrice] = useState("");
  const [customCategory, setCustomCategory] = useState<TicketWorkLineCategory>("landscape_materials");
  const [customError, setCustomError] = useState<string | null>(null);

  // Track whether form has been initialized for the current open cycle so background
  // workData refetches (e.g. window focus) never wipe unsaved edits.
  const initializedForOpenRef = useRef(false);

  // Initialize form once when dialog opens
  useEffect(() => {
    if (!open) {
      initializedForOpenRef.current = false;
      return;
    }
    if (initializedForOpenRef.current) return;
    if (workData !== undefined) {
      initializedForOpenRef.current = true;
    }
    newlyUploadedKeysRef.current = [];
    setUploadingFileNames([]);
    const initialDate = workData?.workDate ?? workData?.defaultWorkDate ?? companyToday();
    setWorkDate(initialDate);
    setLaborHours(formatTrimmedHours(workData?.laborHours));
    const initialRateKey =
      workData?.laborRateKey ||
      workData?.resolvedLaborRate?.rateKey ||
      workData?.laborRates?.[0]?.rateKey ||
      DEFAULT_RATE_KEY;
    setLaborRateKey(initialRateKey);
    setLines(
      (workData?.lines ?? []).map((line) => ({
        localId: line.id || `line-${nextLineSeqRef.current++}`,
        lineType: line.lineType,
        catalogRef: line.catalogRef ?? null,
        name: line.name,
        detail: line.detail ?? null,
        quantity: String(Number(line.quantity)),
        unit: line.unit,
        unitPriceCents: line.unitPriceCents,
        priceInput: centsToInput(line.unitPriceCents),
        category: line.category,
        priceSource: line.priceSource,
      })),
    );
    const defaultSummary = `${ticketTitle}${ticketDescription ? `\n\n${ticketDescription}` : ""}`;
    setSummary(workData?.summary ?? defaultSummary);
    setInternalNotes(workData?.internalNotes ?? "");
    setPhotoKeys(workData?.photoKeys ?? []);
  }, [open, workData, ticketTitle, ticketDescription]);

  const laborRates = workData?.laborRates ?? [];
  const selectedRate = useMemo(() => {
    const match = laborRates.find((r) => r.rateKey === laborRateKey);
    if (match) return match;
    if (workData?.resolvedLaborRate?.rateKey === laborRateKey) return workData.resolvedLaborRate;
    return {
      rateKey: laborRateKey,
      label: workData?.resolvedLaborRate?.label ?? t("recordWork.generalLabor"),
      unit: "HR",
      rateCents: null,
      priceText: null,
      source: "unset" as const,
    };
  }, [laborRates, laborRateKey, workData?.resolvedLaborRate, t]);

  const hoursValid = isValidQuarterHours(laborHours);
  const parsedHoursPositive = hoursValid && laborHours.trim() !== "" && Number(laborHours) > 0;
  const laborTotalCents = hoursValid ? calculateLaborTotalCents(laborHours, selectedRate.rateCents) : null;

  const linesTotalInfo = useMemo(() => {
    let sum = 0;
    let invalid = false;
    for (const line of lines) {
      const parsedPrice = parseDollarsToCents(line.priceInput.trim());
      if (typeof parsedPrice !== "number" || parsedPrice < 0) {
        invalid = true;
        continue;
      }
      const ext = calculateWorkLineExtendedCents(line.quantity, parsedPrice);
      if (ext == null) invalid = true;
      else sum += ext;
    }
    return { sum, invalid };
  }, [lines]);

  const runningTotalCents = useMemo(() => {
    if (linesTotalInfo.invalid) return null;
    if (parsedHoursPositive && (selectedRate.source === "unset" || selectedRate.rateCents == null)) {
      return null;
    }
    if (parsedHoursPositive && laborTotalCents == null) return null;
    return (laborTotalCents ?? 0) + linesTotalInfo.sum;
  }, [linesTotalInfo, parsedHoursPositive, selectedRate.source, selectedRate.rateCents, laborTotalCents]);

  const dateWarningDays = dateDistanceWarningDays(workDate);

  const dialogTitle =
    mode === "log_completed"
      ? t("recordWork.titleLogCompleted")
      : mode === "edit"
        ? t("recordWork.titleEdit")
        : t("recordWork.titleRecord");

  const advanceAction: "accept_skip_and_record" | "record" | undefined =
    mode === "log_completed" || mode === "record_from_needs_scheduling"
      ? "accept_skip_and_record"
      : mode === "record_from_scheduled"
        ? "record"
        : undefined;

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        workDate,
        laborHours: laborHours.trim() ? laborHours.trim() : null,
        laborRateKey: laborHours.trim() ? laborRateKey : workData?.laborRateKey ?? null,
        lines: lines.map((line) => ({
          lineType: line.lineType,
          catalogRef: line.catalogRef,
          name: line.name,
          detail: line.detail,
          quantity: line.quantity.trim(),
          unit: line.unit.trim(),
          unitPriceCents: line.unitPriceCents,
          category: line.category,
          priceSource: line.priceSource,
        })),
        summary: summary.trim() || null,
        internalNotes: internalNotes.trim() || null,
        photoKeys,
        advance: advanceAction,
        ...(startInvoiceOnSave && mode !== "edit" ? { startInvoice: true } : {}),
      };
      const res = await apiRequest("PUT", `/api/tickets/${ticketId}/work`, payload, {
        headers: { "X-Company-Id": companyId },
      });
      return res.json() as Promise<TicketWorkDto>;
    },
    onSuccess: () => {
      newlyUploadedKeysRef.current = [];
      qc.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "work"] });
      qc.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "details"] });
      qc.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "photo-urls"] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      invalidateTicketScheduling(qc, ticketId, customerId);
      onOpenChange(false);
      onSaved?.();
      toast({ title: t("recordWork.saved") });
    },
    onError: (err: Error) => {
      toast({
        title: t("recordWork.saveFailed"),
        description: parseApiValidationError(err).message ?? extractApiErrorMessage(err) ?? err.message,
        variant: "destructive",
      });
    },
  });

  function addCatalogPreview(type: EstimateLineType, preview: PickerLinePreview, catalogRef: string | null, quantity = "1") {
    const lineType: TicketWorkLineType = type === "labor" ? "custom" : type;
    const category = mapUmbrellaToCategory(preview.umbrellaKey, type, activeSet);
    setLines((prev) => [
      ...prev,
      {
        localId: `line-${nextLineSeqRef.current++}`,
        lineType,
        catalogRef,
        name: preview.name,
        detail: preview.detail ?? null,
        quantity,
        unit: preview.unit || "EA",
        unitPriceCents: preview.unitPriceCents ?? 0,
        priceInput: centsToInput(preview.unitPriceCents ?? 0),
        category,
        priceSource: lineType === "custom" ? "custom" : "catalog",
      },
    ]);
  }

  function handleSearchOpen(h: SearchHandoff) {
    if (h.type === "custom") {
      setCustomName(h.name ?? "");
      setCustomQty("1");
      setCustomUnit("EA");
      setCustomPrice("");
      setCustomCategory("landscape_materials");
      setCustomError(null);
      setCustomOpen(true);
      return;
    }
    if (h.row?.preview) {
      addCatalogPreview(h.type, h.row.preview, h.row.key ?? null, "1");
      return;
    }
    setCatalogPicker({ type: h.type, initial: { search: h.search, rowKey: h.rowKey, name: h.name } });
  }

  async function handleAddLineFromDialog(body: AddLineBody, preview?: PickerLinePreview): Promise<boolean> {
    if (preview) {
      const ref =
        (body.plantCatalogItemId as string) ||
        (body.hardscapeCatalogItemId as string) ||
        (body.irrigationCatalogItemId as string) ||
        (body.quickItemId as string) ||
        null;
      addCatalogPreview(body.lineType, preview, ref, body.quantity || "1");
      return true;
    }
    const name = String(body.name ?? "").trim();
    const unit = String(body.unit ?? "EA").trim() || "EA";
    const unitPriceCents = typeof body.unitPriceCents === "number" ? body.unitPriceCents : 0;
    if (!name) return false;
    setLines((prev) => [
      ...prev,
      {
        localId: `line-${nextLineSeqRef.current++}`,
        lineType: body.lineType === "labor" ? "custom" : body.lineType,
        catalogRef: null,
        name,
        detail: typeof body.detail === "string" ? body.detail : null,
        quantity: body.quantity || "1",
        unit,
        unitPriceCents,
        priceInput: centsToInput(unitPriceCents),
        category: mapUmbrellaToCategory(body.umbrellaKey as string | undefined, body.lineType, activeSet),
        priceSource: body.lineType === "custom" ? "custom" : "catalog",
      },
    ]);
    return true;
  }

  function handleAddCustomItem() {
    const name = customName.trim();
    const unit = customUnit.trim();
    const qty = customQty.trim();
    const priceCents = parseDollarsToCents(customPrice.trim());
    if (!name) {
      setCustomError(t("recordWork.customItemNameRequired"));
      return;
    }
    if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(qty) || Number(qty) <= 0) {
      setCustomError(t("recordWork.customItemQtyInvalid"));
      return;
    }
    if (!unit) {
      setCustomError(t("recordWork.customItemUnitRequired"));
      return;
    }
    if (typeof priceCents !== "number" || priceCents < 0) {
      setCustomError(t("recordWork.customItemPriceRequired"));
      return;
    }
    setLines((prev) => [
      ...prev,
      {
        localId: `line-${nextLineSeqRef.current++}`,
        lineType: "custom",
        catalogRef: null,
        name,
        detail: null,
        quantity: qty,
        unit,
        unitPriceCents: priceCents,
        priceInput: centsToInput(priceCents),
        category: customCategory,
        priceSource: "custom",
      },
    ]);
    setCustomOpen(false);
    setCustomError(null);
  }

  async function handleCancel() {
    const keysToClean = newlyUploadedKeysRef.current.filter((k) => photoKeys.includes(k));
    newlyUploadedKeysRef.current = [];
    if (keysToClean.length > 0) {
      await Promise.all(
        keysToClean.map((key) =>
          fetch(`/api/tickets/${ticketId}/photos/${key.split("/").map(encodeURIComponent).join("/")}`, {
            method: "DELETE",
            credentials: "include",
          }).catch(() => {}),
        ),
      );
      qc.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "photo-urls"] });
    }
    onOpenChange(false);
  }

  const canSubmit =
    !saveMutation.isPending &&
    !!workDate &&
    hoursValid &&
    !linesTotalInfo.invalid &&
    workData?.editable !== false;

  return (
    <PickerApiContext.Provider value={pickerApi}>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) void handleCancel();
          else onOpenChange(true);
        }}
      >
        <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto" data-testid="dialog-record-work">
          <DialogHeader>
            <DialogTitle data-testid="record-work-dialog-title">{dialogTitle}</DialogTitle>
            <DialogDescription>{t("recordWork.dialogDescription")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-5 py-2">
            {/* 1. Date worked */}
            <div className="space-y-1.5">
              <Label>{t("recordWork.dateWorked")}</Label>
              <DatePickerField
                value={workDate ? parseCalendarDate(workDate) : undefined}
                onChange={(date) => {
                  if (date) setWorkDate(calendarDateString(date));
                }}
                placeholder={t("recordWork.dateWorked")}
                data-testid="input-record-work-date"
              />
              {dateWarningDays !== null && (
                <p
                  className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400"
                  data-testid="record-work-date-warning"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {t("recordWork.dateDistanceWarning", { days: dateWarningDays })}
                </p>
              )}
            </div>

            {/* 2. Total labor hours + labor rate selector */}
            <div className="space-y-1.5">
              <Label htmlFor="rw-labor-hours">{t("recordWork.totalLaborHours")}</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <Input
                  id="rw-labor-hours"
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  value={laborHours}
                  onChange={(e) => setLaborHours(e.target.value)}
                  data-testid="input-record-work-hours"
                />
                <Select value={laborRateKey} onValueChange={setLaborRateKey}>
                  <SelectTrigger data-testid="select-record-work-rate">
                    <SelectValue placeholder={t("recordWork.selectLaborRate")} />
                  </SelectTrigger>
                  <SelectContent>
                    {laborRates.length > 0 ? (
                      laborRates.map((rate) => (
                        <SelectItem key={rate.rateKey} value={rate.rateKey}>
                          {rate.label}
                          {rate.rateCents != null ? ` (${formatCents(rate.rateCents, lang)}/hr)` : ""}
                        </SelectItem>
                      ))
                    ) : (
                      <SelectItem value={selectedRate.rateKey}>{selectedRate.label}</SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>
              {!hoursValid ? (
                <p className="text-xs text-destructive" data-testid="record-work-hours-error">
                  {t("recordWork.quarterHoursError")}
                </p>
              ) : selectedRate.source === "unset" || selectedRate.rateCents == null ? (
                <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="record-work-rate-summary">
                  {t("recordWork.rateUnset")}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground" data-testid="record-work-rate-summary">
                  × {selectedRate.label} {formatCents(selectedRate.rateCents, lang)}/hr
                  {parsedHoursPositive && laborTotalCents != null
                    ? ` = ${formatCents(laborTotalCents, lang)}`
                    : ""}{" "}
                  ·{" "}
                  {selectedRate.source === "contract"
                    ? t("recordWork.sourceSeasonRate")
                    : t("recordWork.sourceCompanyRateCard")}
                </p>
              )}
            </div>

            {/* 3. Items and materials */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>{t("recordWork.itemsAndMaterials")}</Label>
                <span className="text-xs text-muted-foreground">
                  {lines.length}/100
                </span>
              </div>

              <SectionSearch
                sectionId={`ticket-work-${ticketId}`}
                customerId={customerId ?? ""}
                companyId={companyId}
                allowedUmbrellas={activeTicketWorkCategories}
                excludeTypes={["labor"]}
                onOpen={handleSearchOpen}
              />

              {lines.length > 0 && (
                <div className="rounded-md border overflow-x-auto" data-testid="record-work-lines-table">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/40 border-b text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t("recordWork.colItem")}</th>
                        <th className="px-2 py-1.5 text-right font-medium w-20">{t("recordWork.colQty")}</th>
                        <th className="px-2 py-1.5 text-left font-medium w-16">{t("recordWork.colUnit")}</th>
                        <th className="px-2 py-1.5 text-right font-medium w-24">{t("recordWork.colPrice")}</th>
                        <th className="px-2.5 py-1.5 text-right font-medium w-24">{t("recordWork.colAmount")}</th>
                        <th className="w-8" />
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {lines.map((line, index) => {
                        const parsedPrice = parseDollarsToCents(line.priceInput.trim());
                        const priceInvalid = typeof parsedPrice !== "number" || parsedPrice < 0;
                        const ext = priceInvalid
                          ? null
                          : calculateWorkLineExtendedCents(line.quantity, parsedPrice);
                        return (
                          <tr key={line.localId} data-testid={`record-work-line-${index}`}>
                            <td className="px-2.5 py-1.5">
                              <div className="font-medium text-foreground">{line.name}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {t(`recordWork.category.${line.category}`)}
                              </div>
                            </td>
                            <td className="px-1.5 py-1">
                              <Input
                                type="text"
                                inputMode="decimal"
                                className="h-7 text-right text-xs px-1.5"
                                value={line.quantity}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setLines((prev) =>
                                    prev.map((item) =>
                                      item.localId === line.localId ? { ...item, quantity: val } : item,
                                    ),
                                  );
                                }}
                                data-testid={`input-line-qty-${index}`}
                              />
                            </td>
                            <td className="px-2 py-1.5 text-muted-foreground">{line.unit}</td>
                            <td className="px-1.5 py-1">
                              <Input
                                type="text"
                                inputMode="decimal"
                                aria-invalid={priceInvalid}
                                className={`h-7 text-right text-xs px-1.5${priceInvalid ? " border-destructive" : ""}`}
                                value={line.priceInput}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  const cents = parseDollarsToCents(raw.trim());
                                  setLines((prev) =>
                                    prev.map((item) =>
                                      item.localId === line.localId
                                        ? {
                                            ...item,
                                            priceInput: raw,
                                            ...(typeof cents === "number" && cents >= 0 ? { unitPriceCents: cents } : {}),
                                          }
                                        : item,
                                    ),
                                  );
                                }}
                                data-testid={`input-line-price-${index}`}
                              />
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-medium tabular-nums">
                              {ext != null ? formatCents(ext, lang) : "—"}
                            </td>
                            <td className="px-1 py-1 text-center">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-muted-foreground hover:text-destructive"
                                onClick={() =>
                                  setLines((prev) => prev.filter((item) => item.localId !== line.localId))
                                }
                                data-testid={`button-remove-line-${index}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={lines.length >= 100}
                  onClick={() => {
                    setCustomName("");
                    setCustomQty("1");
                    setCustomUnit("EA");
                    setCustomPrice("");
                    setCustomCategory("landscape_materials");
                    setCustomError(null);
                    setCustomOpen(true);
                  }}
                  data-testid="button-add-custom-item"
                >
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  {t("recordWork.addCustomItem")}
                </Button>
              </div>
            </div>

            {/* 4. Summary for the customer */}
            <div className="space-y-1.5">
              <Label htmlFor="rw-summary">{t("recordWork.summaryForCustomer")}</Label>
              <Textarea
                id="rw-summary"
                rows={3}
                placeholder={t("recordWork.summaryPlaceholder")}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                data-testid="input-record-work-summary"
              />
              <p className="text-xs text-muted-foreground">{t("recordWork.summaryHint")}</p>
            </div>

            {/* 5. Internal notes and photos */}
            <div className="space-y-1.5">
              <Label htmlFor="rw-internal-notes">{t("recordWork.internalNotes")}</Label>
              <Textarea
                id="rw-internal-notes"
                rows={2}
                placeholder={t("recordWork.internalNotesPlaceholder")}
                value={internalNotes}
                onChange={(e) => setInternalNotes(e.target.value)}
                data-testid="input-record-work-internal-notes"
              />
            </div>

            <div className="space-y-2">
              <Label>{t("recordWork.photos")}</Label>
              {photoKeys.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {photoKeys.map((key) => {
                    const urlObj = completionPhotoUrls.find((p) => p.key === key);
                    return (
                      <div key={key} className="relative group rounded-md overflow-hidden border bg-muted/30">
                        {urlObj ? (
                          <img src={urlObj.url} alt="Site photo" className="w-full h-20 object-cover" />
                        ) : (
                          <div className="w-full h-20 flex items-center justify-center text-xs text-muted-foreground px-2 truncate">
                            {t("recordWork.photoAttached")}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => setPhotoKeys((prev) => prev.filter((k) => k !== key))}
                          className="absolute top-1 right-1 bg-black/60 text-white rounded-full p-0.5 opacity-85 hover:opacity-100"
                          aria-label={t("common.delete")}
                          data-testid={`button-remove-work-photo-${key}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {uploadingFileNames.length > 0 && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Uploading {uploadingFileNames.join(", ")}...</span>
                </div>
              )}
              {photoKeys.length < 6 && (
                <div>
                  <label
                    htmlFor="rw-photo-upload"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer hover:bg-muted/50"
                    data-testid="button-upload-work-photos"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    {t("ticketDetail.addPhotos")} ({photoKeys.length}/6)
                  </label>
                  <input
                    id="rw-photo-upload"
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={async (e) => {
                      const files = Array.from(e.target.files || []);
                      e.target.value = "";
                      if (!files.length) return;
                      const remaining = 6 - photoKeys.length;
                      const batch = files.slice(0, remaining);
                      setUploadingFileNames(batch.map((f) => f.name));
                      try {
                        const formData = new FormData();
                        for (const file of batch) {
                          formData.append("files", file);
                        }
                        const res = await fetch(`/api/tickets/${ticketId}/photos`, {
                          method: "POST",
                          credentials: "include",
                          body: formData,
                        });
                        if (!res.ok) throw new Error(await res.text());
                        const data = (await res.json()) as { objectPaths?: string[] };
                        const newKeys = Array.isArray(data.objectPaths) ? data.objectPaths : [];
                        if (newKeys.length > 0) {
                          newlyUploadedKeysRef.current = [...newlyUploadedKeysRef.current, ...newKeys];
                          setPhotoKeys((prev) => [...prev, ...newKeys]);
                          qc.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "photo-urls"] });
                        }
                      } catch (err: any) {
                        toast({
                          title: "Failed to upload photos",
                          description: err?.message,
                          variant: "destructive",
                        });
                      } finally {
                        setUploadingFileNames([]);
                      }
                    }}
                  />
                </div>
              )}
            </div>
          </div>

          {/* 6. Footer with running total */}
          <DialogFooter className="flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-t pt-3">
            <div className="text-sm font-medium" data-testid="record-work-running-total">
              {runningTotalCents != null ? (
                <span>
                  {t("recordWork.invoiceStartsAt", { amount: formatCents(runningTotalCents, lang) })}
                </span>
              ) : (
                <Badge variant="outline" className="font-normal text-amber-700 dark:text-amber-400">
                  {t("recordWork.totalPendingRate")}
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" onClick={() => void handleCancel()} disabled={saveMutation.isPending}>
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                onClick={() => saveMutation.mutate()}
                disabled={!canSubmit}
                data-testid="button-save-record-work"
              >
                {saveMutation.isPending && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
                {startInvoiceOnSave && mode !== "edit" ? t("recordWork.saveAndStartInvoice") : t("common.save")}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Catalog "See all" dialog */}
      <AddLineDialog
        type={catalogPicker?.type ?? null}
        sectionId={`ticket-work-${ticketId}`}
        customerId={customerId ?? ""}
        companyId={companyId}
        initial={catalogPicker?.initial}
        allowedUmbrellas={activeTicketWorkCategories}
        onClose={() => setCatalogPicker(null)}
        onSubmit={handleAddLineFromDialog}
      />

      {/* Custom item dialog */}
      <Dialog open={customOpen} onOpenChange={setCustomOpen}>
        <DialogContent className="sm:max-w-md" data-testid="dialog-custom-work-item">
          <DialogHeader>
            <DialogTitle>{t("recordWork.customItemTitle")}</DialogTitle>
            <DialogDescription>{t("recordWork.customItemDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="cwi-name">{t("recordWork.customItemName")}</Label>
              <Input
                id="cwi-name"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder={t("recordWork.customItemNamePlaceholder")}
                data-testid="input-custom-item-name"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label htmlFor="cwi-qty">{t("recordWork.colQty")}</Label>
                <Input
                  id="cwi-qty"
                  inputMode="decimal"
                  value={customQty}
                  onChange={(e) => setCustomQty(e.target.value)}
                  data-testid="input-custom-item-qty"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="cwi-unit">{t("recordWork.colUnit")}</Label>
                <Input
                  id="cwi-unit"
                  value={customUnit}
                  onChange={(e) => setCustomUnit(e.target.value)}
                  data-testid="input-custom-item-unit"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="cwi-price">{t("recordWork.customItemPriceEach")}</Label>
                <Input
                  id="cwi-price"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={customPrice}
                  onChange={(e) => setCustomPrice(e.target.value)}
                  data-testid="input-custom-item-price"
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="cwi-category">{t("recordWork.customItemGoesUnder")}</Label>
              <Select
                value={customCategory}
                onValueChange={(v) => setCustomCategory(v as TicketWorkLineCategory)}
              >
                <SelectTrigger id="cwi-category" data-testid="select-custom-item-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <TradeGroupedSelectItems
                    keys={activeTicketWorkCategories}
                    labelFor={(k) => t(`recordWork.category.${k}`)}
                  />
                </SelectContent>
              </Select>
            </div>
            {customError && (
              <p className="text-xs text-destructive" role="alert" data-testid="custom-item-error">
                {customError}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCustomOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" onClick={handleAddCustomItem} data-testid="button-confirm-custom-item">
              {t("recordWork.addCustomItemConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PickerApiContext.Provider>
  );
}
