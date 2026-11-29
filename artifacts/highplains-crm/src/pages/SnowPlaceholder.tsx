import { useTranslation } from "react-i18next";
import { Route as RouteIcon, Users, UserRound } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { SnowSeasonPicker } from "@/components/snow/SnowSeasonPicker";

type Kind = "plan" | "teams" | "people";
const ICONS: Record<Kind, LucideIcon> = { plan: RouteIcon, teams: Users, people: UserRound };

function SnowPlaceholder({ kind }: { kind: Kind }) {
  const { t } = useTranslation();
  const Icon = ICONS[kind];
  return (
    <div className="space-y-6" data-testid={`snow-${kind}-page`}>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-2">
          <Icon className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-bold tracking-tight" data-testid="text-page-title">{t(`snow.shell.${kind}Title`)}</h1>
        </div>
        <SnowSeasonPicker />
      </div>
      <Card>
        <CardContent className="flex flex-col items-center text-center py-12 gap-2">
          <Icon className="h-10 w-10 text-muted-foreground/50" />
          <p className="font-medium" data-testid={`text-${kind}-empty`}>{t(`snow.shell.${kind}Empty`)}</p>
          <p className="text-sm text-muted-foreground max-w-md">{t(`snow.shell.${kind}EmptyBody`)}</p>
        </CardContent>
      </Card>
    </div>
  );
}

export const SnowPlanPage = () => <SnowPlaceholder kind="plan" />;
export const SnowTeamsPage = () => <SnowPlaceholder kind="teams" />;
export const SnowPeoplePage = () => <SnowPlaceholder kind="people" />;
export default SnowPlanPage;
