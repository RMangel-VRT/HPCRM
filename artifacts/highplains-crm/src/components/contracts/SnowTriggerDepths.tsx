import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { SNOW_DEPTH_KEYS, type SnowDepthKey } from "./snowTriggerDepths";

interface Depths {
  snowWalksInches?: string | number | null;
  snowDrivesInches?: string | number | null;
}
export function SnowTriggerDepthInputs({ value, onChange }: {
  value: Depths; onChange: (key: SnowDepthKey, raw: string) => void;
}) {
  const { t } = useTranslation();
  return <div className="space-y-1">
    <div className="grid gap-3 sm:grid-cols-2">
      {SNOW_DEPTH_KEYS.map(key => <label key={key} className="block space-y-1 text-xs text-muted-foreground">
        <span>{t(`snowDepth.${key}`)}</span>
        <Input type="number" min={0} max={48} step="0.1" value={value[key] ?? ""}
          placeholder={t("cp1.notStated")} aria-describedby="snow-depth-help"
          data-testid={`input-${key}`} onChange={e => onChange(key, e.target.value)} />
      </label>)}
    </div>
    <p id="snow-depth-help" className="text-xs text-muted-foreground">{t("snowDepth.help")}</p>
  </div>;
}
export function SnowTriggerDepthDisplay({ snowWalksInches, snowDrivesInches }: {
  snowWalksInches?: number | null; snowDrivesInches?: number | null;
}) {
  const { t } = useTranslation();
  return <p className="text-xs text-muted-foreground" data-testid="text-snow-depths">
    {t("snowDepth.walks")} {snowWalksInches == null ? t("cp1.notStated") : `${snowWalksInches}”`}
    {" · "}{t("snowDepth.drives")} {snowDrivesInches == null ? t("cp1.notStated") : `${snowDrivesInches}”`}
  </p>;
}
