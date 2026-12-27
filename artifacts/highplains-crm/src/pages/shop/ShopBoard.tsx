import { useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Link, useLocation } from "wouter";
import { LogProblemDialog } from "@/components/equipment/LogProblemDialog";
import { Dot, DueLabel, LoadFailed, PageHeader } from "@/components/equipment/shopBits";
import { useStartService } from "@/components/equipment/useStartService";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import {
  daysUntil, SHOP_PATHS, shopFailure, shopRequest, useRefreshShop, useShopQuery, useShopText, worksShop,
  type DueUnit, type MeterCheck, type ShopBoard as Board, type ShopJob,
} from "@/lib/shop";

const CARD = "block w-full rounded-lg border bg-background p-3 text-left hover:border-primary";

export default function ShopBoard() {
  const { t, day, name, money, jobTitle } = useShopText();
  const { user } = useAuth();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const refresh = useRefreshShop();
  const shop = worksShop(user?.activeRole);
  const [logging, setLogging] = useState(false);
  const { data: board, isError } = useShopQuery<Board>("/board");
  const { data: meter } = useShopQuery<MeterCheck>("/meter-check", shop);
  const start = useStartService();

  // Opening an Up next job from the board puts it in the shop, for the shop only.
  const open = useMutation({
    mutationFn: async (job: ShopJob) => {
      if (shop && job.status === "next") {
        await shopRequest(user?.activeCompanyId, "POST", `/jobs/${job.id}/status`, { status: "in_shop" });
        refresh();
      }
      return job.id;
    },
    onSuccess: id => navigate(SHOP_PATHS.job(id)),
    onError: error => { refresh(); toast({ title: t("shop.saveFailed"), description: shopFailure(error).message, variant: "destructive" }); },
  });

  /** One signal per card, most urgent first. */
  const signal = (job: ShopJob) => {
    if (job.status === "done") return null;
    if (job.status === "waiting_parts" && job.partsHere) return <Dot tone="success">{t("shop.signal.partsIn")}</Dot>;
    if (job.unit.status === "out_of_service") return <Dot tone="danger">{t("shop.signal.cantRun")}</Dot>;
    if (job.unit.snowRole) return <Dot tone="info">{t("shop.signal.snow")}: {t(`snow.roles.${job.unit.snowRole}`)}</Dot>;
    return null;
  };

  const jobCard = (job: ShopJob) => (
    <button key={job.id} type="button" className={CARD} data-testid={`card-job-${job.id}`} disabled={open.isPending}
      onClick={() => open.mutate(job)}>
      <span className="block font-semibold">{job.unit.name}</span>
      <span className="block text-xs text-muted-foreground">{job.unit.description}</span>
      <span className="mt-1 block break-words text-sm">{jobTitle(job.title)}</span>
      <span className="block text-xs text-muted-foreground">
        {job.status === "done"
          ? `${t("shop.finished")} ${day(job.finishedOn!)} · ${money(job.totalCents)}`
          : `${t(job.status === "next" && job.kind === "repair" ? "shop.logged" : "shop.opened")} ${day(job.openedOn)}`}
      </span>
      <span className="mt-1 block">{signal(job)}</span>
    </button>
  );

  const dueCard = (unit: DueUnit) => (
    <div key={unit.id} className="space-y-2 rounded-lg border bg-background p-3" data-testid={`card-due-${unit.id}`}>
      <Link href={SHOP_PATHS.unit(unit.id)} className="block font-semibold hover:underline">{unit.name}</Link>
      <span className="block text-xs text-muted-foreground">{unit.description}</span>
      <span className="block text-sm">{unit.nextService.tasks.map(task => name(task.name)).join(", ")}</span>
      <DueLabel date={unit.nextService.dueDate} />
      {shop && (
        <Button size="sm" className="w-full" disabled={start.isPending} onClick={() => start.mutate(unit.id)}
          data-testid={`button-start-service-${unit.id}`}>
          {t("shop.startService")}
        </Button>
      )}
    </div>
  );

  const columns: { key: string; count: number; body: ReactNode[] }[] = board ? [
    { key: "next", count: board.due.length + board.next.length, body: [...board.due.map(dueCard), ...board.next.map(jobCard)] },
    { key: "inShop", count: board.inShop.length, body: board.inShop.map(jobCard) },
    { key: "waiting", count: board.waitingParts.length, body: board.waitingParts.map(jobCard) },
    { key: "finished", count: board.finished.length, body: board.finished.map(jobCard) },
  ] : [];
  const meterDays = meter ? daysUntil(meter.nextDueOn) : null;

  return (
    <div className="space-y-4" data-testid="shop-board">
      <PageHeader title={t("shop.board.title")} subtitle={t("shop.board.subtitle")} actions={
        <Button onClick={() => setLogging(true)} data-testid="button-log-problem"><Plus className="mr-2 h-4 w-4" />{t("shop.problem.title")}</Button>
      } />
      {meter && meterDays !== null && meterDays <= 2 && (
        <Card className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between" data-testid="banner-meter-check">
          <span className="text-sm">
            <b>{t("shop.meter.title")}: {meterDays < 0 ? t("shop.due.overdue", { count: -meterDays })
              : meterDays === 0 ? t("shop.due.today") : t("shop.due.in", { count: meterDays })}.</b>{" "}
            {t("shop.meter.unitsToRead", { count: meter.units.length })}
          </span>
          <Button asChild size="sm" variant="outline"><Link href={SHOP_PATHS.meter}>{t("shop.meter.start")}</Link></Button>
        </Card>
      )}
      {isError ? <LoadFailed /> : !board ? <Skeleton className="h-64 w-full" /> : (
        // Narrow screens scroll the columns inside this box, never the page.
        <div className="grid snap-x snap-mandatory auto-cols-[82%] grid-flow-col gap-4 overflow-x-auto pb-2 lg:auto-cols-fr lg:snap-none">
          {columns.map(column => (
            <Card key={column.key} className="min-w-[180px] snap-start space-y-2.5 self-start p-3" data-testid={`column-${column.key}`}>
              <h2 className="flex justify-between px-1 text-sm font-semibold">
                {t(`shop.board.${column.key}`)}<span className="text-muted-foreground">{column.count}</span>
              </h2>
              {column.body.length ? column.body : <p className="px-1 text-sm text-muted-foreground">{t("shop.board.empty")}</p>}
            </Card>
          ))}
        </div>
      )}
      <LogProblemDialog open={logging} onOpenChange={setLogging} />
    </div>
  );
}
