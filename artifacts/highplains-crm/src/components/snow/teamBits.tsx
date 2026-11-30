import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { METHOD_COLORS, useSnowSeasonParam, withSeason, type SnowTeam, type TeamMethod } from "@/lib/snow";

export const teamColor = (c: string | null | undefined) => c || "#5b6470";

/** Coloured dot + team name, or the warn "Not on a team" text. */
export function TeamCell({ team, testId }: { team: Pick<SnowTeam, "name" | "color"> | null | undefined; testId?: string }) {
  const { t } = useTranslation();
  const season = useSnowSeasonParam();
  return team ? (
    <Link href={withSeason("/dashboard/snow/teams", season)} className="inline-flex items-center gap-1.5 text-sm hover:underline" data-testid={testId}>
      <span className="h-2 w-2 rounded-full shrink-0" style={{ background: teamColor(team.color) }} />{team.name}
    </Link>
  ) : <span className="text-sm text-[hsl(var(--est-warn))]" data-testid={testId}>{t("snow.teams.notOnTeam")}</span>;
}

export function MethodChip({ method }: { method: TeamMethod }) {
  const { t } = useTranslation();
  const c = METHOD_COLORS[method];
  return (
    <span className="inline-flex items-center rounded-[5px] px-1.5 py-px text-[11px] font-semibold whitespace-nowrap"
      style={{ color: c, background: `color-mix(in srgb, ${c} 11%, hsl(var(--background)))`, border: `1px solid color-mix(in srgb, ${c} 30%, transparent)` }}>
      {t(`snow.methods.short.${method}`)}
    </span>
  );
}
