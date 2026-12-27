import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { format } from "date-fns";
import { Link } from "wouter";
import { DatePickerField } from "@/components/DatePickerField";
import { DueLabel, LoadFailed, PageHeader } from "@/components/equipment/shopBits";
import { useStartService } from "@/components/equipment/useStartService";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { equipmentDescription } from "@/lib/equipmentPresentation";
import {
  parseNumber, SHOP_PATHS, shopFailure, shopRequest, today, useRefreshShop, useShopQuery, useShopText, worksShop,
  type ScheduleUnit, type ShopBoard,
} from "@/lib/shop";
import { addMonthsClamped, shiftDays } from "../../../../../lib/db/src/equipmentService";

export default function ServiceSchedule() {
  const { t, num, unit: meterUnit, name } = useShopText();
  const { user } = useAuth();
  const shop = worksShop(user?.activeRole);
  const { data: units, isError } = useShopQuery<ScheduleUnit[]>("/schedule");
  const { data: board } = useShopQuery<ShopBoard>("/board");
  const start = useStartService();
  const [baselineFor, setBaselineFor] = useState<ScheduleUnit | null>(null);

  const openService = new Map([...(board?.next ?? []), ...(board?.inShop ?? []), ...(board?.waitingParts ?? [])]
    .filter(job => job.kind === "service").map(job => [job.equipmentId, job.id]));
  const dated = (units ?? []).filter(u => u.nextService)
    .sort((a, b) => a.nextService!.dueDate.localeCompare(b.nextService!.dueDate));
  const needsStart = (units ?? []).filter(u => u.needsStart.length);

  return (
    <div className="space-y-6" data-testid="shop-schedule">
      <PageHeader title={t("shop.rail.schedule")} subtitle={t("shop.schedule.subtitle")} />
      {isError ? <LoadFailed /> : !units ? <Skeleton className="h-64 w-full" /> : (
        <>
          <Card className="divide-y">
            {dated.map(row => {
              const service = row.nextService!;
              const dueAt = service.tasks.find(task => task.dueAt !== null)?.dueAt;
              const jobId = openService.get(row.id);
              return (
                <div key={row.id} className="grid gap-2 p-3 md:grid-cols-[1.2fr_1fr_1.6fr_1fr_auto] md:items-center" data-testid={`row-schedule-${row.id}`}>
                  <div className="min-w-0">
                    <Link href={SHOP_PATHS.unit(row.id)} className="font-semibold hover:underline">{row.name}</Link>
                    <p className="text-xs text-muted-foreground">{equipmentDescription(row)}</p>
                  </div>
                  <div><DueLabel date={service.dueDate} /></div>
                  <p className="text-sm">{service.tasks.map(task => name(task.name)).join(", ")}</p>
                  <p className="text-sm text-muted-foreground">
                    {row.estimate
                      ? `${t("shop.schedule.estimated")} ${num(row.estimate.value)} ${meterUnit(row.meterType)}${dueAt ? ` · ${t("shop.schedule.dueAt")} ${num(dueAt)}` : ""}`
                      : t("shop.schedule.dateOnly")}
                  </p>
                  <div className="md:justify-self-end">
                    {jobId ? <Button asChild size="sm" variant="outline"><Link href={SHOP_PATHS.job(jobId)}>{t("shop.schedule.openJob")}</Link></Button>
                      : shop && <Button size="sm" variant="outline" disabled={start.isPending} onClick={() => start.mutate(row.id)}
                        data-testid={`button-start-service-${row.id}`}>{t("shop.startService")}</Button>}
                  </div>
                </div>
              );
            })}
            {!dated.length && <p className="p-3 text-sm text-muted-foreground">{t("shop.schedule.none")}</p>}
          </Card>
          {needsStart.length > 0 && (
            <section className="space-y-3" data-testid="section-needs-start">
              <div>
                <h2 className="text-lg font-semibold">{t("shop.schedule.needsStart")}</h2>
                <p className="text-sm text-muted-foreground">{t("shop.schedule.needsStartHelp")}</p>
              </div>
              <Card className="divide-y">
                {needsStart.map(row => (
                  <div key={row.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between" data-testid={`row-needs-start-${row.id}`}>
                    <div className="min-w-0">
                      <Link href={SHOP_PATHS.unit(row.id)} className="font-semibold hover:underline">{row.name}</Link>
                      <p className="text-sm text-muted-foreground">{row.needsStart.map(task => name(task.name)).join(", ")}</p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => setBaselineFor(row)} data-testid={`button-baseline-${row.id}`}>
                      {t("shop.schedule.setStart")}
                    </Button>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </>
      )}
      <Dialog open={!!baselineFor} onOpenChange={open => { if (!open) setBaselineFor(null); }}>
        <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
          <DialogHeader><DialogTitle>{t("shop.schedule.lastDone")}: {baselineFor?.name}</DialogTitle></DialogHeader>
          {baselineFor && <BaselineForm unit={baselineFor} close={() => setBaselineFor(null)} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** "Set last done", also used by the unit page's Service tab. */
export function BaselineForm({ unit, close }: {
  unit: Pick<ScheduleUnit, "id" | "meterType" | "estimate" | "needsStart">; close: () => void;
}) {
  const { t, name, unit: meterUnit } = useShopText();
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshShop();
  const [tasks, setTasks] = useState(() => new Set(unit.needsStart.map(task => task.taskId)));
  const [date, setDate] = useState("");
  const [reading, setReading] = useState("");
  const { data: plans } = useShopQuery<{ id: string; everyMonths: number | null; everyMeter: number | null }[]>("/plans");
  const metered = unit.meterType !== "none";

  const save = useMutation({
    mutationFn: (dueNow: boolean) => {
      const now = today();
      const meter = parseNumber(reading);
      const baselines = [...tasks].map(taskId => {
        if (!dueNow) return { taskId, doneOn: date, meterValue: meter };
        // Dated one interval back, so the task falls due today. A task counted
        // by use alone is set one interval of use below the present reading.
        const plan = plans?.find(p => p.id === taskId);
        const present = meter ?? unit.estimate?.value ?? null;
        return {
          taskId,
          doneOn: plan?.everyMonths ? shiftDays(addMonthsClamped(now, -plan.everyMonths), -1) : now,
          meterValue: plan?.everyMeter && present !== null ? Math.max(0, present - plan.everyMeter) : null,
        };
      });
      return shopRequest(user?.activeCompanyId, "POST", `/equipment/${unit.id}/baselines`, { baselines });
    },
    onSuccess: () => { refresh(); toast({ title: t("shop.saved") }); close(); },
    onError: error => toast({ title: t("shop.saveFailed"), description: shopFailure(error).message, variant: "destructive" }),
  });

  // "Due now" for a use-only task needs a reading to count back from.
  const useOnly = [...tasks].some(id => {
    const plan = plans?.find(p => p.id === id);
    return plan && !plan.everyMonths;
  });
  const readingOk = Number.isFinite(parseNumber(reading) ?? 0);
  const cannotDueNow = useOnly && parseNumber(reading) === null && !unit.estimate;

  return (
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (date && tasks.size && readingOk) save.mutate(false); }}>
      <fieldset className="space-y-1">
        {unit.needsStart.map(task => (
          <label key={task.taskId} className="flex min-h-9 items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4" checked={tasks.has(task.taskId)} onChange={() => setTasks(current => {
              const next = new Set(current);
              if (!next.delete(task.taskId)) next.add(task.taskId);
              return next;
            })} />
            {name(task.name)}
          </label>
        ))}
      </fieldset>
      <div className="space-y-1.5">
        <Label>{t("shop.schedule.date")}</Label>
        <DatePickerField value={date ? new Date(`${date}T00:00:00`) : undefined} placeholder={t("shop.schedule.date")}
          onChange={value => setDate(value ? format(value, "yyyy-MM-dd") : "")} data-testid="input-baseline-date" />
      </div>
      {metered && (
        <div className="space-y-1.5">
          <Label htmlFor="baseline-reading">{t("shop.schedule.reading")} ({meterUnit(unit.meterType)})</Label>
          <Input id="baseline-reading" inputMode="decimal" value={reading} onChange={e => setReading(e.target.value)}
            aria-invalid={!readingOk} data-testid="input-baseline-reading" />
        </div>
      )}
      {cannotDueNow && <p className="text-sm text-muted-foreground">{t("shop.schedule.dueNowNeedsReading")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={!plans || !tasks.size || !readingOk || cannotDueNow || save.isPending}
          onClick={() => save.mutate(true)} data-testid="button-due-now">
          {t("shop.schedule.dontKnow")}
        </Button>
        <Button type="submit" disabled={!date || !tasks.size || !readingOk || save.isPending} data-testid="button-save-baseline">
          {t("common.save")}
        </Button>
      </div>
    </form>
  );
}
