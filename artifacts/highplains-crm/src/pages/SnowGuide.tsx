import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SnowCustomerSheet } from "@/components/snow/SnowCustomerSheet";
import { SnowSeasonPicker } from "@/components/snow/SnowSeasonPicker";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { formatCentsUsd } from "@/lib/snowRun";
import { apiErrorText, shortDateYear, snowJson, SNOW_QUERY_OPTIONS, useSnowSeason, withSeason } from "@/lib/snow";
import { accessRole } from "../../../../lib/db/src/accessRole";
import {
  SNOWFALL_BANDS, SNOW_GUIDE_TOLERANCE, type SnowGuideListDto, type SnowGuideListRow, type SnowGuidePrice,
} from "../../../../lib/db/src/snowGuideContracts";

const API = "/api/snow/guide";
const FILTERS = {
  all: () => true,
  approved: (r: SnowGuideListRow) => r.status === "approved",
  needs: (r: SnowGuideListRow) => r.status !== "approved",
  history: (r: SnowGuideListRow) => !r.enoughHistory,
} as const;
type Filter = keyof typeof FILTERS;

function ToleranceSetting({ companyId, saved }: { companyId: string; saved: number }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [value, setValue] = useState(String(saved));
  useEffect(() => setValue(String(saved)), [saved, companyId]);
  const number = Number(value);
  const valid = value.trim() !== "" && Number.isInteger(number) && number >= SNOW_GUIDE_TOLERANCE.min && number <= SNOW_GUIDE_TOLERANCE.max;
  const save = useMutation({
    mutationFn: () => snowJson("PATCH", "/api/snow/billing-settings", companyId, { guideTolerancePct: number }),
    onSuccess: () => {
      toast({ title: t("snow.guide.toleranceSaved") });
      void qc.invalidateQueries({ queryKey: [API] });
      void qc.invalidateQueries({ queryKey: ["/api/snow/billing-settings"] });
    },
    onError: e => toast({ title: t("snow.guide.saveFailed"), description: apiErrorText(e), variant: "destructive" }),
  });
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">{t("snow.guide.settings")}</CardTitle></CardHeader>
      <CardContent className="space-y-1">
        <Label htmlFor="guide-tolerance">{t("snow.guide.tolerance")}</Label>
        <div className="flex items-center gap-2">
          <Input id="guide-tolerance" type="number" min={SNOW_GUIDE_TOLERANCE.min} max={SNOW_GUIDE_TOLERANCE.max} step={1}
            className="w-28" value={value} onChange={e => setValue(e.target.value)} data-testid="input-guide-tolerance" />
          <Button size="sm" disabled={!valid || number === saved || save.isPending} onClick={() => save.mutate()} data-testid="button-save-tolerance">
            {t("snow.guide.toleranceSave")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("snow.guide.toleranceHint")}</p>
      </CardContent>
    </Card>
  );
}

export default function SnowGuide() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { data: seasonData, companyId } = useSnowSeason();
  const seasonId = seasonData?.season?.id ?? null;
  const [filter, setFilter] = useState<Filter>("all");
  const q = useQuery<SnowGuideListDto>({
    queryKey: [API, companyId, seasonId],
    queryFn: () => snowJson("GET", `${API}?season=${encodeURIComponent(seasonId!)}`, companyId),
    enabled: !!companyId && !!seasonId,
    ...SNOW_QUERY_OPTIONS,
  });
  const rows = q.data?.properties.filter(FILTERS[filter]) ?? [];
  const isAdmin = accessRole(user?.activeRole ?? "") === "admin";
  const price = (p: SnowGuidePrice) =>
    p.missingRate ? <span className="text-destructive">{t("snow.guide.missingRate")}</span> : formatCentsUsd(p.cents);

  return (
    <div className="space-y-6" data-testid="snow-guide-page">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <BookOpen className="h-6 w-6 text-primary" />
            <h1 className="text-2xl font-bold tracking-tight" data-testid="text-page-title">{t("snow.guide.title")}</h1>
          </div>
          <p className="text-sm text-muted-foreground mt-2">{t("snow.guide.intro")}</p>
        </div>
        <SnowSeasonPicker />
      </div>

      {!seasonId && seasonData && <p className="text-sm text-muted-foreground">{t("snow.guide.pickSeason")}</p>}
      {q.isLoading && <Skeleton className="h-40 w-full" />}
      {q.isError && (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-destructive">{t("snow.guide.loadFailed")}</span>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>{t("snow.shell.retry")}</Button>
        </div>
      )}

      {q.data && companyId && (
        <>
          <Card>
            <CardContent className="space-y-3 pt-6">
              <div className="flex flex-wrap gap-2" role="group" aria-label={t("snow.guide.filterLabel")}>
                {(Object.keys(FILTERS) as Filter[]).map(key => (
                  <Button key={key} size="sm" variant={filter === key ? "default" : "outline"} aria-pressed={filter === key}
                    onClick={() => setFilter(key)} data-testid={`filter-${key}`}>
                    {t(`snow.guide.filter.${key}`)} ({q.data.properties.filter(FILTERS[key]).length})
                  </Button>
                ))}
              </div>
              {!rows.length ? (
                <p className="text-sm text-muted-foreground">{t(q.data.properties.length ? "snow.guide.noMatches" : "snow.guide.empty")}</p>
              ) : (
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>{t("snow.guide.col.property")}</TableHead>
                    <TableHead className="text-right">{t("snow.guide.col.storms")}</TableHead>
                    {SNOWFALL_BANDS.map(band => (
                      <TableHead key={band} className="text-right">{t("snow.guide.col.full", { band: t(`snow.guide.band.${band}`) })}</TableHead>
                    ))}
                    <TableHead>{t("snow.guide.col.basis")}</TableHead>
                    <TableHead>{t("snow.guide.col.status")}</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>{rows.map(row => (
                    <TableRow key={row.customerId} data-testid={`row-guide-${row.customerId}`}>
                      <TableCell>
                        <Link className="font-medium text-primary hover:underline" data-testid={`link-guide-${row.customerId}`}
                          href={withSeason(`/dashboard/snow/guide/${row.customerId}`, seasonId)}>{row.name}</Link>
                      </TableCell>
                      <TableCell className="text-right">{row.storms}</TableCell>
                      {SNOWFALL_BANDS.map(band => <TableCell key={band} className="text-right whitespace-nowrap">{price(row.fullPrices[band])}</TableCell>)}
                      <TableCell>{t(`snow.guide.basis.${row.billingBasis}`)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          <Badge variant={row.status === "approved" ? "default" : row.status === "draft" ? "secondary" : "outline"}>
                            {t(`snow.guide.status.${row.status}`)}
                          </Badge>
                          {row.changeSuggested && <Badge variant="outline">{t("snow.guide.changeSuggested")}</Badge>}
                        </div>
                        {row.status === "approved" && (
                          <SnowCustomerSheet key={`${companyId}|${seasonId}|${row.customerId}`} companyId={companyId} seasonId={seasonId!}
                            seasonName={q.data.season.name} customerId={row.customerId} name={row.name} block={row.sheetBlock} />
                        )}
                      </TableCell>
                    </TableRow>
                  ))}</TableBody>
                </Table>
              )}
              <p className="text-xs text-muted-foreground">{t("snow.guide.pricedAt", { date: shortDateYear(q.data.asOf) })}</p>
            </CardContent>
          </Card>
          {isAdmin && <ToleranceSetting companyId={companyId} saved={q.data.tolerancePct} />}
        </>
      )}
    </div>
  );
}
