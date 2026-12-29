import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { withSeason } from "@/lib/snow";
import { formatCentsUsd, type SnowBillingGuide, type SnowGuideCheckInput } from "@/lib/snowRun";

const REASONS = ["drifting", "more_snow", "ice", "parked_cars", "extra_areas", "less_work", "other"] as const;
const NOTE_MAX = 200;
const GREEN = "border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 text-[11px]";
const AMBER = "border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 text-[11px]";

interface Props {
  customerId: string;
  customerName: string;
  guide: SnowBillingGuide;
  disabled: boolean;
  canOpenGuide: boolean;
  onSave: (input: SnowGuideCheckInput) => void;
}

/** SG3: how this property's bill compares with its approved guide. It never changes the bill. */
export function SnowGuideStrip({ customerId, customerName, guide, disabled, canOpenGuide, onSave }: Props) {
  const { t } = useTranslation();
  const [note, setNote] = useState(guide.note ?? "");
  useEffect(() => { setNote(guide.note ?? ""); }, [guide.note]);

  const outside = guide.status === "above" || guide.status === "below";
  const { guideCents, lowCents, highCents, billCents } = guide;
  const priced = guideCents != null && lowCents != null && highCents != null;
  const scale = priced ? Math.max(highCents, billCents) * 1.15 || 1 : 1;
  const at = (cents: number) => `${Math.min(100, Math.max(0, (cents / scale) * 100))}%`;
  const canTell = guide.status === "above" && !!guide.sentence;
  const id = (name: string) => `${name}-${customerId}`;

  return (
    <div className="space-y-1.5" data-testid={id("guide-strip")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs font-semibold">{t("snow.review.guide.title")}</span>
        {guide.status === "in_range" && (
          <Badge variant="outline" className={GREEN} data-testid={id("guide-badge")}>{t("snow.review.guide.asExpected")}</Badge>
        )}
        {outside && (
          <Badge variant="outline" className={AMBER} data-testid={id("guide-badge")}>
            {t(`snow.review.guide.${guide.status}`, { percent: Math.abs(guide.percentDiff ?? 0) })}
          </Badge>
        )}
        {(guide.status === "no_guide" || guide.status === "no_snowfall") && (
          <span className="text-xs text-muted-foreground" data-testid={id("guide-quiet")}>
            {t(`snow.review.guide.${guide.status}`)}
          </span>
        )}
        {guide.availableLevels.length > 1 && (
          <div role="group" aria-label={t("snow.review.guide.levelLabel")} className="inline-flex rounded-md border p-0.5">
            {guide.availableLevels.map(level => (
              <button key={level} type="button" aria-pressed={guide.level === level} disabled={disabled}
                className={`rounded px-2 py-0.5 text-xs ${guide.level === level ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                onClick={() => { if (guide.level !== level) onSave({ level }); }}
                data-testid={id(`guide-level-${level}`)}>
                {t(`snow.review.guide.level_${level}`)}
              </button>
            ))}
          </div>
        )}
        {priced && guide.band && (
          <span className="text-xs text-muted-foreground" data-testid={id("guide-basis")}>
            {guide.stormsUsed
              ? t("snow.review.guide.basis", { band: t(`snow.review.guide.band_${guide.band}`), count: guide.stormsUsed })
              : t("snow.review.guide.basisNoHistory", { band: t(`snow.review.guide.band_${guide.band}`) })}
          </span>
        )}
        {canOpenGuide && (
          <Link href={withSeason(`/dashboard/snow/guide/${customerId}`, guide.seasonId)}
            className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline" data-testid={id("guide-link")}>
            {t("snow.review.guide.open")}
          </Link>
        )}
      </div>

      {priced && (
        <div className="max-w-md">
          <div role="img" className="relative h-2 rounded-full bg-muted" data-testid={id("guide-bar")}
            aria-label={t("snow.review.guide.barLabel", {
              name: customerName, bill: formatCentsUsd(billCents), low: formatCentsUsd(lowCents), high: formatCentsUsd(highCents),
            })}>
            <div className="absolute inset-y-0 rounded-full bg-emerald-300 dark:bg-emerald-800"
              style={{ left: at(lowCents), width: `calc(${at(highCents)} - ${at(lowCents)})` }} />
            <div className={`absolute -top-1 h-4 w-1 -translate-x-1/2 rounded ${outside ? "bg-amber-600" : "bg-emerald-700"}`}
              style={{ left: at(billCents) }} />
          </div>
          <div className="mt-1 text-[11px] tabular-nums text-muted-foreground" data-testid={id("guide-range")}>
            {t("snow.review.guide.range", { low: formatCentsUsd(lowCents), high: formatCentsUsd(highCents) })}
          </div>
        </div>
      )}

      {outside && !guide.invoiced && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs font-medium" htmlFor={id("guide-reason")}>
              {t(guide.status === "above" ? "snow.review.guide.whyHigher" : "snow.review.guide.whyLower")}
            </label>
            <select id={id("guide-reason")} value={guide.reason ?? ""} disabled={disabled}
              onChange={e => onSave({ reason: e.target.value as SnowGuideCheckInput["reason"] })}
              className="h-8 rounded-md border border-input bg-background px-2 text-sm" data-testid={id("guide-reason")}>
              <option value="">{t("snow.review.guide.chooseReason")}</option>
              {REASONS.filter(r => r !== "less_work" || guide.status === "below").map(r => (
                <option key={r} value={r}>{t(`snow.review.guide.reason_${r}`)}</option>
              ))}
            </select>
            <Input aria-label={t("snow.review.guide.note")} placeholder={t("snow.review.guide.note")} value={note}
              maxLength={NOTE_MAX} disabled={disabled} onChange={e => setNote(e.target.value)}
              onBlur={() => { if (note.trim() !== (guide.note ?? "")) onSave({ note: note.trim() }); }}
              className="h-8 w-64 text-sm" data-testid={id("guide-note")} />
          </div>
          {guide.reasonNeeded && (
            <div className="text-xs font-medium text-amber-800 dark:text-amber-300" data-testid={id("guide-needed")}>
              {t(guide.reason === "other" ? "snow.review.guide.noteNeeded" : "snow.review.guide.reasonNeeded")}
            </div>
          )}
          {canTell && (
            <div className="space-y-0.5">
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input type="checkbox" checked={guide.printOnInvoice} disabled={disabled}
                  onChange={e => onSave({ printOnInvoice: e.target.checked })} data-testid={id("guide-tell")} />
                {t("snow.review.guide.tell")}
              </label>
              <div className="text-xs text-muted-foreground" data-testid={id("guide-sentence")}>
                {t("snow.review.guide.willPrint", { sentence: guide.sentence })}
              </div>
            </div>
          )}
        </div>
      )}
      {guide.invoiced && guide.reason && (
        <div className="text-xs text-muted-foreground" data-testid={id("guide-saved-reason")}>
          {t(`snow.review.guide.reason_${guide.reason}`)}{guide.note ? ` · ${guide.note}` : ""}
        </div>
      )}
    </div>
  );
}
