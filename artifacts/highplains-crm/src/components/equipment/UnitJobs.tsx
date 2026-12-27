import { Link } from "wouter";
import { LoadFailed } from "@/components/equipment/shopBits";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SHOP_PATHS, useShopQuery, useShopText, type ShopBoard, type ShopJob } from "@/lib/shop";

const STATUS_LABEL = { next: "next", in_shop: "inShop", waiting_parts: "waiting" } as const;

function JobRow({ job }: { job: ShopJob }) {
  const { t, day, money, num, jobTitle } = useShopText();
  const facts = job.status === "done"
    ? [`${t("shop.finished")} ${day(job.finishedOn!)}`, job.hours ? `${num(job.hours)} ${t("shop.unit.hours")}` : null, money(job.totalCents)]
    : [t(`shop.board.${STATUS_LABEL[job.status as keyof typeof STATUS_LABEL]}`), `${t("shop.opened")} ${day(job.openedOn)}`];
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border p-3" data-testid={`row-unit-job-${job.id}`}>
      <div className="min-w-0">
        <span className="block break-words font-medium">{jobTitle(job.title)}</span>
        <span className="block text-sm text-muted-foreground">{facts.filter(Boolean).join(" · ")}</span>
      </div>
      <Button asChild size="sm" variant="outline"><Link href={SHOP_PATHS.job(job.id)}>{t("common.view")}</Link></Button>
    </div>
  );
}

function JobCard({ title, jobs, failed, empty, footer }: {
  title: string; jobs: ShopJob[] | undefined; failed: boolean; empty: string; footer?: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader><CardTitle>{title}{jobs && ` (${jobs.length})`}</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {failed ? <LoadFailed /> : !jobs ? <Skeleton className="h-16 w-full" />
          : jobs.length ? jobs.map(job => <JobRow key={job.id} job={job} />)
            : <p className="text-sm text-muted-foreground">{empty}</p>}
        {footer}
      </CardContent>
    </Card>
  );
}

export function UnitOpenJobs({ equipmentId }: { equipmentId: string }) {
  const { t } = useShopText();
  const { data, isError } = useShopQuery<ShopBoard>("/board");
  const jobs = data && [...data.inShop, ...data.waitingParts, ...data.next].filter(job => job.equipmentId === equipmentId);
  return <JobCard title={t("equipment.openJobs")} jobs={jobs} failed={isError} empty={t("equipment.noOpenJobs")} />;
}

export function UnitJobHistory({ equipmentId }: { equipmentId: string }) {
  const { t } = useShopText();
  const { data, isError } = useShopQuery<{ jobs: ShopJob[]; total: number }>(
    `/history?equipmentId=${encodeURIComponent(equipmentId)}&pageSize=100`);
  return (
    <JobCard title={t("equipment.serviceHistory")} jobs={data?.jobs} failed={isError} empty={t("equipment.noFinishedJobs")}
      footer={data && data.total > data.jobs.length && (
        <Button asChild variant="ghost" size="sm"><Link href={SHOP_PATHS.history}>{t("shop.rail.history")}</Link></Button>
      )} />
  );
}
