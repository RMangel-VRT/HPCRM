import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SnowStormWeather } from "@workspace/api-client-react";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export function StormSummaryBox({ weather, customerId, busy, onSave }: {
  weather?: SnowStormWeather;
  customerId: string;
  busy: boolean;
  onSave: (customerId: string, input: { summaryText?: string; resetToGenerated?: boolean }) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(weather?.summaryText ?? "");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setDraft(weather?.summaryText ?? "");
  }, [weather?.summaryText, dirty]);
  return <section className="mt-3 space-y-2 min-w-64 max-w-xl rounded-md border bg-muted/20 p-3"
    aria-label={t("snow.weather.title")} data-testid={`storm-summary-${customerId}`}>
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-medium text-sm">{t("snow.weather.title")}</span>
      {weather?.snowfallStatus === "waiting" && <Badge variant="outline" className="text-amber-800 border-amber-300">
        {t("snow.weather.waiting")}</Badge>}
      {(!weather || weather.errorCode) && <Badge variant="destructive">
        {t(weather?.errorCode === "no_location" ? "snow.weather.noLocation" : "snow.weather.failed")}</Badge>}
      {weather?.summaryEdited && <Badge variant="secondary">{t("snow.weather.edited")}</Badge>}
    </div>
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
    {weather?.weatherUpdatedAfterEdit && <p className="text-xs text-amber-800">
      {t("snow.weather.updated")}{" "}
      <button className="underline" disabled={busy} onClick={() => {
        setDirty(false); onSave(customerId, { resetToGenerated: true });
      }}>{t("snow.weather.useNew")}</button>
    </p>}
    <p className="text-xs text-muted-foreground">{t("snow.weather.sources", {
      hourly: weather?.obsStationName ?? "—", hourlyMiles: weather?.obsDistanceMi ?? "—",
      snowfall: weather?.snowStationName ?? "—", snowfallMiles: weather?.snowDistanceMi ?? "—",
    })}</p>
  </section>;
}
