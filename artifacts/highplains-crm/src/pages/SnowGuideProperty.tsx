import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { SnowCustomerSheet } from "@/components/snow/SnowCustomerSheet";
import { GuideChart, type GuideDot } from "@/components/snow/GuideChart";
import { SnowSeasonPicker } from "@/components/snow/SnowSeasonPicker";
import { useToast } from "@/hooks/use-toast";
import { formatCentsUsd } from "@/lib/snowRun";
import { apiErrorText, shortDateYear, snowJson, SNOW_QUERY_OPTIONS, useSnowSeason, withSeason } from "@/lib/snow";
import { ICE_MELT_POUNDS_RATE_KEY, SNOW_METHOD_RATE_KEYS } from "../../../../lib/db/src/snowBillingPricing";
import {
  SNOWFALL_BANDS, SNOW_SERVICE_LEVELS, SNOW_WORK_MEASURES, analyzeGuideHistory, cellQuantities, changedMeasures,
  guideCellKey, guideValueKey, priceGuide, type SnowGuideDetailDto, type SnowGuideValue, type SnowServiceLevel,
  type SnowfallBand, type SnowWorkMeasure,
} from "../../../../lib/db/src/snowGuideContracts";

const API = "/api/snow/guide";
type Values = Record<string, string>;
/** Edits on top of what the server sent; a missing part still follows the server (or the suggestions). */
interface Draft { cutoff?: string; values?: Values }

const toValues = (list: readonly SnowGuideValue[]): Values => Object.fromEntries(list.map(v => [guideValueKey(v), String(v.quantity)]));
const parse = (text: string) => (/^\s*(\d+(\.\d*)?|\.\d+)\s*$/.test(text) && Number(text) <= 999999 ? Number(text) : null);
function fromValues(values: Values): SnowGuideValue[] {
  return Object.entries(values).flatMap(([key, text]) => {
    const [level, band, measure] = key.split("|") as [SnowServiceLevel, SnowfallBand, SnowWorkMeasure];
    const quantity = parse(text);
    return quantity == null ? [] : [{ level, band, measure, quantity }];
  });
}
const sameNumbers = (a: Values, b: Values) => {
  const left = fromValues(a), right = new Map(fromValues(b).map(v => [guideValueKey(v), v.quantity]));
  return left.length === right.size && left.every(v => right.get(guideValueKey(v)) === v.quantity);
};

export default function SnowGuideProperty() {
  const { t } = useTranslation();
  const customerId = useParams<{ customerId: string }>().customerId ?? "";
  const { data: seasonData, companyId } = useSnowSeason();
  const seasonId = seasonData?.season?.id ?? null;
  const q = useQuery<SnowGuideDetailDto>({
    queryKey: [API, companyId, seasonId, customerId],
    queryFn: () => snowJson("GET", `${API}/${encodeURIComponent(customerId)}?season=${encodeURIComponent(seasonId!)}`, companyId),
    enabled: !!companyId && !!seasonId && !!customerId,
    ...SNOW_QUERY_OPTIONS,
  });
  return (
    <div className="space-y-6" data-testid="snow-guide-property-page">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href={withSeason("/dashboard/snow/guide", seasonId)} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline" data-testid="link-guide-back">
            <ArrowLeft className="h-4 w-4" />{t("snow.guide.back")}
          </Link>
          <h1 className="text-2xl font-bold tracking-tight" data-testid="text-page-title">{q.data?.customer.name ?? t("snow.guide.title")}</h1>
        </div>
        <SnowSeasonPicker />
      </div>
      {!seasonId && seasonData && <p className="text-sm text-muted-foreground">{t("snow.guide.pickSeason")}</p>}
      {q.isLoading && <Skeleton className="h-64 w-full" />}
      {q.isError && (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-destructive">{t("snow.guide.loadFailed")}</span>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>{t("snow.shell.retry")}</Button>
        </div>
      )}
      {q.data && companyId && seasonId && (
        <GuideEditor key={`${companyId}|${seasonId}|${customerId}`} data={q.data} companyId={companyId} seasonId={seasonId} />
      )}
    </div>
  );
}

function GuideEditor({ data, companyId, seasonId }: { data: SnowGuideDetailDto; companyId: string; seasonId: string }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft>({});
  const [chosenLevel, setLevel] = useState<SnowServiceLevel>("full");
  const [confirming, setConfirming] = useState(false);
  const { guide, previous, rates, asOf } = data;

  const savedCutoff = guide?.lightMaxHandHours ?? null;
  const cutoffText = draft.cutoff ?? (savedCutoff == null ? "" : String(savedCutoff));
  const cutoffValid = cutoffText.trim() === "" || parse(cutoffText) != null;
  const cutoff = cutoffText.trim() === "" ? null : parse(cutoffText);
  const analysis = analyzeGuideHistory(data.storms, cutoff);
  const suggested: SnowGuideValue[] = SNOW_SERVICE_LEVELS.flatMap(level => SNOWFALL_BANDS.flatMap(band =>
    Object.entries(analysis.cells[guideCellKey(level, band)].suggestion ?? {})
      .map(([measure, quantity]) => ({ level, band, measure: measure as SnowWorkMeasure, quantity: quantity! }))));
  const savedValues = guide ? toValues(guide.standards) : null;
  const values = draft.values ?? savedValues ?? toValues(suggested);
  const list = fromValues(values);
  const invalid = !cutoffValid || Object.values(values).some(v => v.trim() !== "" && parse(v) == null);
  const approved = !!guide?.approvedAt;
  const dirty = !guide || cutoff !== savedCutoff || !sameNumbers(values, savedValues!);

  // Accepting replaces every cell that has a suggestion and leaves the others as they are.
  const accepted: Values = {
    ...Object.fromEntries(Object.entries(values).filter(([key]) => {
      const [level, band] = key.split("|") as [SnowServiceLevel, SnowfallBand];
      return !analysis.cells[guideCellKey(level, band)].suggestion;
    })),
    ...toValues(suggested),
  };

  // Compared against what was approved, using the approved cutoff.
  const changes = approved ? (() => {
    const saved = analyzeGuideHistory(data.storms, savedCutoff);
    return SNOW_SERVICE_LEVELS.flatMap(level => SNOWFALL_BANDS.flatMap(band => {
      const was = cellQuantities(guide!.standards, level, band), now = saved.cells[guideCellKey(level, band)].suggestion;
      return changedMeasures(was, now).map(measure => ({ level, band, measure, approved: was[measure] ?? 0, suggested: now![measure] ?? 0 }));
    }));
  })() : [];

  const light = analysis.storms.filter(s => s.level === "light").length;
  const showLevels = light > 0 || list.some(v => v.level === "light") || !!guide?.standards.some(v => v.level === "light");
  const level = showLevels ? chosenLevel : "full";
  const prices = Object.fromEntries(SNOWFALL_BANDS.map(band => [band, priceGuide(cellQuantities(list, level, band), rates, asOf)])) as
    Record<SnowfallBand, ReturnType<typeof priceGuide>>;

  const storms = analysis.storms.map((s, index) => ({ ...s, key: `${s.source}-${s.eventId ?? s.stormDate}-${index}`, price: priceGuide(s.quantities, rates, asOf) }));
  const dots: GuideDot[] = storms.flatMap(s => s.price.cents == null ? [] : [{
    key: s.key, inches: s.snowfallIn, cents: s.price.cents, light: s.level === "light",
    label: t("snow.guide.dot", {
      date: shortDateYear(s.stormDate), inches: s.snowfallIn, amount: formatCentsUsd(s.price.cents), source: t(`snow.guide.source.${s.source}`),
    }),
  }]);
  const unpriced = storms.filter(s => s.price.missingRate).length;

  const save = useMutation({
    mutationFn: (approve: boolean) => snowJson<SnowGuideDetailDto>("PUT",
      `${API}/${encodeURIComponent(data.customer.id)}?season=${encodeURIComponent(seasonId)}`, companyId,
      { lightMaxHandHours: cutoff, standards: list, approve }),
    onSuccess: (saved, approve) => {
      qc.setQueryData([API, companyId, seasonId, data.customer.id], saved);
      setDraft({});
      void qc.invalidateQueries({ queryKey: [API] });
      toast({ title: t(approve ? "snow.guide.approvedToast" : "snow.guide.saved") });
    },
    onError: e => toast({ title: t("snow.guide.saveFailed"), description: apiErrorText(e), variant: "destructive" }),
  });
  const setValue = (key: string, text: string) => setDraft(d => ({ ...d, values: { ...values, [key]: text } }));
  const work = (quantities: Partial<Record<SnowWorkMeasure, number>>) => SNOW_WORK_MEASURES.filter(m => quantities[m])
    .map(m => `${t(`snow.history.measures.${m}`)} ${quantities[m]} ${m === "ice_melt_lbs" ? "lb" : "h"}`).join(", ");
  const rateText = (measure: SnowWorkMeasure) => {
    const rate = rates?.find(r => r.rateKey === (measure === "ice_melt_lbs" ? ICE_MELT_POUNDS_RATE_KEY : SNOW_METHOD_RATE_KEYS[measure]));
    if (rate?.priceCents == null) return <span className="text-destructive">{t("snow.guide.missingRate")}</span>;
    return t(measure === "ice_melt_lbs" ? "snow.guide.perLb" : "snow.guide.perHour", { rate: formatCentsUsd(rate.priceCents) });
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={approved ? "default" : guide ? "secondary" : "outline"} data-testid="badge-guide-status">
          {t(`snow.guide.status.${approved ? "approved" : guide ? "draft" : "not_set"}`)}
        </Badge>
        {approved && (
          <span className="text-sm text-muted-foreground">
            {guide!.approvedByName ? t("snow.guide.approvedBy", { name: guide!.approvedByName }) : t("snow.guide.approvedOn")}
          </span>
        )}
        {showLevels && (
          <div className="ml-auto flex gap-1" role="group" aria-label={t("snow.guide.levelLabel")} data-testid="guide-level-switch">
            {(["full", "light"] as const).map(l => (
              <Button key={l} size="sm" variant={level === l ? "default" : "outline"} aria-pressed={level === l} onClick={() => setLevel(l)} data-testid={`level-${l}`}>
                {t(`snow.guide.level.${l}`)}
              </Button>
            ))}
          </div>
        )}
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">{t("snow.guide.sheet.title")}</CardTitle></CardHeader>
        <CardContent>
          <SnowCustomerSheet companyId={companyId} seasonId={seasonId} seasonName={data.season.name}
            customerId={data.customer.id} name={data.customer.name} block={data.sheetBlock} preview />
        </CardContent>
      </Card>

      {changes.length > 0 && (
        <div className="rounded-md border p-3 text-sm" role="status" data-testid="guide-change-banner">
          <p className="font-medium">{t("snow.guide.changeSuggested")}</p>
          <ul className="mt-1 space-y-0.5 text-muted-foreground">
            {changes.map(c => (
              <li key={guideValueKey(c)}>{t("snow.guide.changeLine", {
                level: t(`snow.guide.level.${c.level}`), band: t(`snow.guide.band.${c.band}`), measure: t(`snow.history.measures.${c.measure}`),
                approved: c.approved, suggested: c.suggested,
              })}</li>
            ))}
          </ul>
        </div>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">{t("snow.guide.chartTitle")}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {!storms.length ? <p className="text-sm text-muted-foreground">{t("snow.guide.noStorms")}</p> : (
            <>
              {!rates ? <p className="text-sm text-muted-foreground">{t("snow.guide.noChart")}</p> : (
                <>
                  <p className="text-sm text-muted-foreground">{t("snow.guide.repriced")}</p>
                  <GuideChart dots={dots} lines={SNOWFALL_BANDS.flatMap(band => prices[band].cents == null ? [] : [{ band, cents: prices[band].cents! }])} />
                  <p className="text-xs text-muted-foreground">{t("snow.guide.legend")}</p>
                  {unpriced > 0 && <p className="text-xs text-destructive">{t("snow.guide.unpriced", { count: unpriced })}</p>}
                </>
              )}
              <div className="max-h-96 overflow-auto">
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>{t("snow.guide.table.date")}</TableHead>
                    <TableHead className="text-right">{t("snow.guide.table.snowfall")}</TableHead>
                    <TableHead>{t("snow.guide.table.level")}</TableHead>
                    <TableHead>{t("snow.guide.table.work")}</TableHead>
                    <TableHead>{t("snow.guide.table.source")}</TableHead>
                    {rates && <TableHead className="text-right">{t("snow.guide.table.amount")}</TableHead>}
                  </TableRow></TableHeader>
                  <TableBody>{[...storms].reverse().map(s => (
                    <TableRow key={s.key} data-testid={`row-storm-${s.key}`}>
                      <TableCell className="whitespace-nowrap">
                        {s.eventId ? <Link className="text-primary hover:underline" href={`/dashboard/snow/${s.eventId}`}>{shortDateYear(s.stormDate)}</Link> : shortDateYear(s.stormDate)}
                      </TableCell>
                      <TableCell className="text-right">{s.snowfallIn}"</TableCell>
                      <TableCell>{t(`snow.guide.level.${s.level}`)}</TableCell>
                      <TableCell>{work(s.quantities)}</TableCell>
                      <TableCell>{t(`snow.guide.source.${s.source}`)}</TableCell>
                      {rates && (
                        <TableCell className="text-right whitespace-nowrap">
                          {s.price.missingRate ? <span className="text-destructive">{t("snow.guide.missingRate")}</span> : formatCentsUsd(s.price.cents)}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}</TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle className="text-base">{t("snow.guide.standards")}: {t(`snow.guide.level.${level}`)}</CardTitle>
          <div className="flex flex-wrap gap-2">
            {suggested.length > 0 && !sameNumbers(values, accepted) && (
              <Button size="sm" variant="outline" onClick={() => setDraft(d => ({ ...d, values: accepted }))} data-testid="button-accept-suggestions">
                {t("snow.guide.accept")}
              </Button>
            )}
            {!guide && previous && (
              <Button size="sm" variant="outline" data-testid="button-keep-previous"
                onClick={() => setDraft({ cutoff: previous.lightMaxHandHours == null ? "" : String(previous.lightMaxHandHours), values: toValues(previous.standards) })}>
                {t("snow.guide.keep", { season: previous.season.name })}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">{t("snow.guide.hoursNote")}</p>
          <Table>
            <TableHeader><TableRow>
              <TableHead>{t("snow.guide.measure")}</TableHead>
              {rates && <TableHead>{t("snow.guide.rate")}</TableHead>}
              {SNOWFALL_BANDS.map(band => <TableHead key={band}>{t(`snow.guide.band.${band}`)}</TableHead>)}
            </TableRow></TableHeader>
            <TableBody>
              {SNOW_WORK_MEASURES.map(measure => (
                <TableRow key={measure}>
                  <TableCell className="font-medium">{t(`snow.history.measures.${measure}`)}</TableCell>
                  {rates && <TableCell className="whitespace-nowrap">{rateText(measure)}</TableCell>}
                  {SNOWFALL_BANDS.map(band => {
                    const key = guideValueKey({ level, band, measure });
                    const suggestion = analysis.cells[guideCellKey(level, band)].suggestion;
                    const offered = suggestion?.[measure] ?? 0;
                    const last = previous?.standards.find(s => guideValueKey(s) === key);
                    const saved = guide?.standards.find(s => guideValueKey(s) === key);
                    const text = values[key] ?? "";
                    return (
                      <TableCell key={band} className="align-top">
                        <Input inputMode="decimal" className="h-9 w-24" value={text} data-testid={`input-${key}`}
                          aria-label={t("snow.guide.cell", { measure: t(`snow.history.measures.${measure}`), band: t(`snow.guide.band.${band}`) })}
                          aria-invalid={text.trim() !== "" && parse(text) == null} onChange={e => setValue(key, e.target.value)} />
                        <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                          {suggestion && offered !== (parse(text) ?? 0) && <div>{t("snow.guide.suggested", { value: offered })}</div>}
                          {last && <div>{t("snow.guide.lastSeason", { season: previous!.season.name, value: last.quantity })}</div>}
                          {saved && saved.quantity === parse(text) && (
                            <div>{saved.source === "history" ? t("snow.guide.fromHistory", { count: saved.stormsUsed ?? 0 }) : t("snow.guide.byHand")}</div>
                          )}
                        </div>
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
              <TableRow>
                <TableCell />
                {rates && <TableCell />}
                {SNOWFALL_BANDS.map(band => {
                  const cell = analysis.cells[guideCellKey(level, band)];
                  return (
                    <TableCell key={band} className="text-xs text-muted-foreground" data-testid={`storms-${level}-${band}`}>
                      {t(cell.suggestion ? "snow.guide.used" : "snow.guide.notEnough", { count: cell.storms })}
                    </TableCell>
                  );
                })}
              </TableRow>
              {rates && (
                <TableRow>
                  <TableCell className="font-semibold">{t("snow.guide.price")}</TableCell>
                  <TableCell />
                  {SNOWFALL_BANDS.map(band => (
                    <TableCell key={band} className="font-semibold whitespace-nowrap" data-testid={`price-${level}-${band}`}>
                      {prices[band].missingRate ? <span className="text-destructive">{t("snow.guide.missingRate")}</span> : formatCentsUsd(prices[band].cents)}
                    </TableCell>
                  ))}
                </TableRow>
              )}
            </TableBody>
          </Table>

          <div className="space-y-1 border-t pt-3">
            {analysis.hasShoveling ? (
              <>
                <Label htmlFor="guide-cutoff">{t("snow.guide.cutoff")}</Label>
                <div className="flex flex-wrap items-center gap-3">
                  <Input id="guide-cutoff" inputMode="decimal" className="h-9 w-28" value={cutoffText} aria-invalid={!cutoffValid}
                    placeholder={t("snow.guide.cutoffDefault", { value: analysis.defaultCutoff })}
                    onChange={e => setDraft(d => ({ ...d, cutoff: e.target.value }))} data-testid="input-cutoff" />
                  <span className="text-sm" data-testid="text-cutoff-counts">{t("snow.guide.cutoffCounts", { light, full: analysis.storms.length - light })}</span>
                </div>
                <p className="text-xs text-muted-foreground">{t("snow.guide.cutoffHelp")} {t("snow.guide.cutoffDefault", { value: analysis.defaultCutoff })}</p>
                {!cutoffValid && <p className="text-xs text-destructive">{t("snow.guide.cutoffInvalid")}</p>}
              </>
            ) : <p className="text-sm text-muted-foreground">{t("snow.guide.noShoveling")}</p>}
          </div>

          {approved && dirty && <p className="text-sm text-destructive" role="alert" data-testid="text-edit-warning">{t("snow.guide.editWarning")}</p>}
          {invalid && <p className="text-sm text-destructive">{t("snow.guide.invalid")}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={invalid || !dirty || save.isPending} data-testid="button-save-guide"
              onClick={() => (approved ? setConfirming(true) : save.mutate(false))}>{t("snow.guide.save")}</Button>
            <Button disabled={invalid || (approved && !dirty) || !list.some(v => v.quantity > 0) || save.isPending}
              onClick={() => save.mutate(true)} data-testid="button-approve-guide">{t("snow.guide.approve")}</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">{t("snow.guide.billedTitle")}</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm" data-testid="guide-billing">
          <p className="font-medium">{t(`snow.guide.basis.${data.billingBasis}`)}{data.contract ? ` · ${data.contract.label}` : ""}</p>
          <p className="text-muted-foreground">
            {t(data.billingBasis === "time_and_materials" ? "snow.guide.tm" : data.billingBasis === "flat_rate" ? "snow.guide.flat" : "snow.guide.noContract")}
          </p>
          {data.contract && (
            <Link className="text-primary hover:underline" data-testid="link-guide-contract"
              href={`/dashboard/contracts/${data.contract.agreementId}#term-${data.contract.termId}`}>{t("snow.guide.contractLink")}</Link>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("snow.guide.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("snow.guide.confirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("snow.guide.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => save.mutate(false)} data-testid="button-confirm-save">{t("snow.guide.confirmSave")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
