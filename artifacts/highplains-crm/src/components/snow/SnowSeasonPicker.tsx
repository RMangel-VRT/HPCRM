import { useTranslation } from "react-i18next";
import { Link, useLocation, useSearch } from "wouter";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { useSnowSeason } from "@/lib/snow";

/** URL-only season selector for Snow page headers. Nothing is stored. */
export function SnowSeasonPicker() {
  const { t } = useTranslation();
  const [path, setLocation] = useLocation();
  const search = useSearch();
  const { data, isLoading, isError, refetch, param } = useSnowSeason();

  const choose = (id: string) => {
    const p = new URLSearchParams(search);
    p.set("season", id);
    setLocation(`${path}?${p.toString()}`);
  };
  const clearHref = (() => {
    const p = new URLSearchParams(search);
    p.delete("season");
    const q = p.toString();
    return q ? `${path}?${q}` : path;
  })();

  if (isLoading) return <Skeleton className="h-9 w-[200px]" data-testid="snow-season-loading" />;
  if (isError) {
    return (
      <div className="flex items-center gap-2 text-sm" data-testid="snow-season-error">
        <span className="text-destructive">{param ? t("snow.shell.seasonMissing") : t("snow.shell.seasonLoadFailed")}</span>
        {param ? (
          <Button asChild variant="outline" size="sm"><Link href={clearHref} data-testid="link-current-season">{t("snow.shell.useCurrentSeason")}</Link></Button>
        ) : (
          <Button variant="outline" size="sm" onClick={() => refetch()} data-testid="button-season-retry">{t("snow.shell.retry")}</Button>
        )}
      </div>
    );
  }
  const seasons = data?.seasons ?? [];
  if (seasons.length === 0) {
    return <span className="text-xs text-muted-foreground" data-testid="text-no-seasons">{t("snow.shell.noSeasons")}</span>;
  }
  return (
    <div className="flex flex-col gap-1">
    <div className="flex items-center gap-2">
      <Select value={data?.season?.id ?? ""} onValueChange={choose}>
        <SelectTrigger className="h-9 w-[200px]" aria-label={t("snow.shell.season")} data-testid="select-snow-season">
          <SelectValue placeholder={t("snow.shell.pickSeason")} />
        </SelectTrigger>
        <SelectContent>
          {seasons.map(s => (
            <SelectItem key={s.id} value={s.id} data-testid={`option-season-${s.id}`}>{t("snow.shell.seasonLabel", { name: s.name })}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!data?.season && <span className="text-xs text-muted-foreground" data-testid="text-no-current-season">{t("snow.shell.noCurrentSeason")}</span>}
    </div>
    <p className="text-xs text-muted-foreground max-w-[260px]" data-testid="text-season-hint">{t("snow.shell.seasonHint")}</p>
    </div>
  );
}
