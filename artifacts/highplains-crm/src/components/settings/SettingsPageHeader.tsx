import { useTranslation } from "react-i18next";
import { Lock } from "lucide-react";
import { settingsEditorsKey, settingsPage } from "../../../../../lib/db/src/settingsPages";

/** Shared line above every Settings page: the app areas it affects, and the view-only notice when the viewer can't change it. */
export function SettingsPageHeader({ pageKey, readOnly }: { pageKey: string; readOnly: boolean }) {
  const { t } = useTranslation();
  const def = settingsPage(pageKey);
  if (!def) return null;
  return (
    <div className="mb-5 space-y-2" data-testid="settings-page-header">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-testid="settings-used-by">
        <span className="font-medium">{t("settings.usedBy.label")}</span>
        {def.usedBy.map(area => (
          <span key={area} className="rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] leading-4">{t(area)}</span>
        ))}
      </div>
      {readOnly && (
        <div role="note" className="flex items-center gap-2 rounded-md border border-border bg-muted/60 px-3 py-2 text-sm text-muted-foreground" data-testid="settings-view-only">
          <Lock aria-hidden className="h-4 w-4 shrink-0" />
          <span>{t("settings.viewOnly.bar", { who: t(settingsEditorsKey(pageKey)) })}</span>
        </div>
      )}
    </div>
  );
}
