import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SnowStormWeather } from "@workspace/api-client-react";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatSnowPhotoFileName, type SnowStormPhoto } from "@/lib/snowRun";

function formatInchesClean(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(/\.0$/, "");
}

export function StormSummaryBox({ weather, customerId, busy, weatherRunning, onSave, photo, showPhotoPreview, onChangePhoto }: {
  weather?: SnowStormWeather;
  customerId: string;
  busy: boolean;
  weatherRunning?: boolean;
  onSave: (
    customerId: string,
    input: {
      summaryText?: string;
      resetToGenerated?: boolean;
      acceptPendingSummary?: boolean;
      dismissPendingSummary?: boolean;
    },
  ) => void;
  photo?: SnowStormPhoto | null;
  showPhotoPreview?: boolean;
  onChangePhoto?: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(weather?.summaryText ?? "");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setDraft(weather?.summaryText ?? "");
  }, [weather?.summaryText, dirty]);
  const showWaiting = !!weatherRunning && !weather?.summaryText;
  const showError = !weatherRunning && (!weather || !!weather.errorCode);
  const flags = weather?.snowfallFlags ?? [];
  const hasAcisFailed = flags.includes("acis_failed");
  const dropped = flags
    .filter(f => f.startsWith("dropped:"))
    .map(f => f.slice("dropped:".length));

  let snowfallDetail = "—";
  if (weather?.snowfallObserverCount != null && weather.snowfallObserverCount > 0) {
    const parts: string[] = [
      t("snow.weather.snowfallObserver", {
        count: weather.snowfallObserverCount,
        miles: weather.snowDistanceMi ?? 10,
      }),
    ];
    if (weather.snowfallStatus === "trace") {
      parts.push(t("snow.weather.traceShort"));
    } else if (weather.snowfallLowIn != null && weather.snowfallHighIn != null) {
      const lowStr = formatInchesClean(weather.snowfallLowIn);
      const highStr = formatInchesClean(weather.snowfallHighIn);
      parts.push(lowStr === highStr ? `${lowStr}"` : `${lowStr}–${highStr}"`);
    } else if (weather.snowfallIn != null) {
      parts.push(`${formatInchesClean(weather.snowfallIn)}"`);
    }
    if (dropped.length > 0) {
      parts.push(`${t("snow.weather.droppedPrefix")} ${dropped.join(", ")}`);
    }
    if (flags.includes("partial_reports")) {
      parts.push(t("snow.weather.partialShort"));
    }
    snowfallDetail = parts.join(" · ");
  } else if (weather?.snowStationName) {
    snowfallDetail = `${weather.snowStationName} (${weather.snowDistanceMi ?? "—"} mi)`;
  }

  return <section className="mt-3 space-y-2 min-w-64 max-w-xl rounded-md border bg-muted/20 p-3"
    aria-label={t("snow.weather.title")} data-testid={`storm-summary-${customerId}`}>
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-medium text-sm">{t("snow.weather.title")}</span>
      {showWaiting && <Badge variant="outline" className="text-muted-foreground" data-testid={`badge-weather-waiting-${customerId}`}>
        {t("snow.weather.waitingForWeather")}</Badge>}
      {!showWaiting && weather?.snowfallStatus === "waiting" && <Badge variant="outline" className="text-amber-800 border-amber-300">
        {t("snow.weather.waiting")}</Badge>}
      {showError && <Badge variant="destructive" data-testid={`badge-weather-error-${customerId}`}>
        {t(weather?.errorCode === "no_location" ? "snow.weather.noLocation" : "snow.weather.failed")}</Badge>}
      {weather?.summaryEdited && <Badge variant="secondary">{t("snow.weather.edited")}</Badge>}
    </div>
    {showError && weather?.errorCode && weather.errorMessage && (
      <p className="text-xs text-destructive" data-testid={`text-weather-error-${customerId}`}>
        {t(weather.errorCode === "no_location" ? "snow.weather.noLocation" : "snow.weather.failed")} · {weather.errorMessage}
      </p>
    )}
    {!weather?.errorCode && weather?.errorMessage && !hasAcisFailed && (
      <p className="text-xs text-amber-800" data-testid={`text-weather-warning-${customerId}`}>
        {weather.errorMessage}
      </p>
    )}
    <Textarea aria-label={t("snow.weather.title")} value={draft} maxLength={2000} disabled={busy}
      onChange={e => { setDraft(e.target.value); setDirty(true); }}
      className="text-sm min-h-32" data-testid={`input-storm-summary-${customerId}`} />
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy || !dirty} onClick={() => {
        onSave(customerId, { summaryText: draft }); setDirty(false);
      }}>{t("common.save")}</Button>
      <Button size="sm" variant="ghost" disabled={busy || !weather?.generatedSummaryText} onClick={() => {
        setDirty(false); onSave(customerId, { resetToGenerated: true });
      }}>{t("snow.weather.reset")}</Button>
    </div>
    {weather?.pendingSummaryText && (
      <div
        className="rounded-md border border-amber-300 bg-amber-50/80 dark:bg-amber-950/30 p-2.5 space-y-1.5 text-xs"
        data-testid={`pending-summary-${customerId}`}
      >
        <div className="font-medium text-amber-900 dark:text-amber-200">
          {t("snow.review.workChangedSinceEdit")}
        </div>
        <p className="text-foreground/90 whitespace-pre-wrap" data-testid={`text-pending-summary-${customerId}`}>
          {weather.pendingSummaryText}
        </p>
        <div className="flex flex-wrap gap-2 pt-0.5">
          <Button
            type="button"
            size="sm"
            variant="default"
            className="h-7 text-xs"
            disabled={busy}
            onClick={() => {
              setDirty(false);
              onSave(customerId, { acceptPendingSummary: true });
            }}
            data-testid={`button-use-new-summary-${customerId}`}
          >
            {t("snow.review.useNewText")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            disabled={busy}
            onClick={() => {
              onSave(customerId, { dismissPendingSummary: true });
            }}
            data-testid={`button-keep-my-summary-${customerId}`}
          >
            {t("snow.review.keepMine")}
          </Button>
        </div>
      </div>
    )}
    {weather?.weatherUpdatedAfterEdit && !weather?.pendingSummaryText && <p className="text-xs text-amber-800">
      {t("snow.weather.updated")}{" "}
      <button className="underline" disabled={busy} onClick={() => {
        setDirty(false); onSave(customerId, { resetToGenerated: true });
      }}>{t("snow.weather.useNew")}</button>
    </p>}
    <p className="text-xs text-muted-foreground" data-testid={`text-weather-sources-${customerId}`}>{t("snow.weather.sourcesArea", {
      hourly: weather?.obsStationName ?? "—",
      hourlyMiles: weather?.obsDistanceMi ?? "—",
      snowfall: snowfallDetail,
    })}</p>
    {showPhotoPreview && (
      photo ? (
        <div
          className="pt-2 border-t flex items-center gap-2.5"
          data-testid={`summary-photo-preview-${customerId}`}
        >
          <img
            src={photo.url}
            alt={photo.caption || t("snow.photos.title")}
            className="h-14 w-20 shrink-0 rounded border object-cover"
            data-testid={`summary-photo-thumb-${customerId}`}
          />
          <div className="min-w-0 flex-1 text-xs space-y-0.5">
            {photo.caption && (
              <div className="text-foreground break-words" data-testid={`summary-photo-caption-${customerId}`}>
                {photo.caption}
              </div>
            )}
            {formatSnowPhotoFileName(photo.originalFileName) && (
              <div className="truncate text-[11px] text-muted-foreground" data-testid={`summary-photo-filename-${customerId}`}>
                {formatSnowPhotoFileName(photo.originalFileName)}
              </div>
            )}
            {onChangePhoto && !photo.invoiceIssued && (
              <button
                type="button"
                className="font-medium text-blue-700 dark:text-blue-400 hover:underline"
                onClick={onChangePhoto}
                data-testid={`button-change-storm-photo-${customerId}`}
              >
                {t("snow.photos.change")}
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="pt-1 text-xs text-muted-foreground" data-testid={`summary-no-photo-${customerId}`}>
          {t("snow.photos.noPhotoPrefix")}{" "}
          {onChangePhoto ? (
            <button
              type="button"
              className="underline hover:text-foreground"
              onClick={onChangePhoto}
              data-testid={`button-add-storm-photo-${customerId}`}
            >
              {t("snow.photos.addOnStep2")}
            </button>
          ) : (
            t("snow.photos.addOnStep2")
          )}{" "}
          {t("snow.photos.optionalSuffix")}
        </p>
      )
    )}
  </section>;
}
