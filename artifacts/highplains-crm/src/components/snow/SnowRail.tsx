import { useTranslation } from "react-i18next";
import { SectionRail } from "@/components/nav/SectionRail";
import { useAuth } from "@/hooks/use-auth";
import { canEditSnow, useSnowSeasonParam, withSeason, type SnowRailKey } from "@/lib/snow";

export const SNOW_RAIL_ITEMS: { key: SnowRailKey; labelKey: string; href: string; officeOnly?: boolean }[] = [
  { key: "events", labelKey: "snow.shell.events", href: "/dashboard/snow" },
  { key: "plan", labelKey: "snow.shell.plan", href: "/dashboard/snow/plan" },
  { key: "teams", labelKey: "snow.shell.teams", href: "/dashboard/snow/teams" },
  { key: "people", labelKey: "snow.shell.people", href: "/dashboard/snow/people" },
  { key: "equipment", labelKey: "snow.shell.equipment", href: "/dashboard/snow/equipment" },
  { key: "history", labelKey: "snow.shell.history", href: "/dashboard/snow/history", officeOnly: true },
  { key: "guide", labelKey: "snow.shell.guide", href: "/dashboard/snow/guide", officeOnly: true },
];

export function SnowRail({ activeKey }: { activeKey: SnowRailKey }) {
  const { t } = useTranslation();
  const season = useSnowSeasonParam();
  const office = canEditSnow(useAuth().user);
  const title = t("snow.shell.rail");
  return (
    <SectionRail
      title={title}
      ariaLabel={title}
      activeKey={activeKey}
      sections={[{ items: SNOW_RAIL_ITEMS.filter(i => office || !i.officeOnly).map(i => ({ key: i.key, label: t(i.labelKey), href: withSeason(i.href, season), testId: `rail-snow-${i.key}` })) }]}
    />
  );
}
