import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { LogProblemDialog } from "@/components/equipment/LogProblemDialog";
import { Dot, DueLabel, LoadFailed, PageHeader, PART_TONE } from "@/components/equipment/shopBits";
import { useStartService } from "@/components/equipment/useStartService";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import {
  daysUntil, SHOP_PATHS, today, useShopQuery, useShopText,
  type DueUnit, type MeterCheck, type OpenPart, type ScheduleUnit, type ShopBoard, type ShopJob,
} from "@/lib/shop";
import { equipmentDescription } from "@/lib/equipmentPresentation";

export type NextUp =
  | { type: "job"; reason: "partsIn" | "inShop" | "snow" | "cantRun"; job: ShopJob }
  | { type: "due"; unit: DueUnit };

/** What the shop should pick up, in the order it matters. */
export function doNext(board: ShopBoard): NextUp[] {
  const jobs = (reason: Extract<NextUp, { type: "job" }>["reason"], list: ShopJob[]) =>
    list.map(job => ({ type: "job" as const, reason, job }));
  const due = (state: "overdue" | "soon") =>
    board.due.filter(unit => unit.nextService.state === state).map(unit => ({ type: "due" as const, unit }));
  const snow = board.next.filter(job => job.kind === "repair" && job.unit.snowRole);
  return [
    ...jobs("partsIn", board.waitingParts.filter(job => job.partsHere)),
    ...jobs("inShop", board.inShop),
    ...due("overdue"),
    ...jobs("snow", snow),
    ...jobs("cantRun", board.next.filter(job => job.unit.status === "out_of_service" && !snow.includes(job))),
    ...due("soon"),
  ];
}

interface MyTicket { id: string; title: string; dueDate?: string | null; completedAt?: string | null }

function Section({ title, action, testId, children }: { title: string; action?: ReactNode; testId: string; children: ReactNode }) {
  return (
    <Card className="space-y-3 p-4" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  );
}

/** One line: what it is on the left, a state or button on the right. */
function Row({ title, detail, end, testId }: { title: ReactNode; detail?: ReactNode; end?: ReactNode; testId?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-t pt-3 first:border-0 first:pt-0" data-testid={testId}>
      <div className="min-w-0 break-words text-sm">
        <div className="font-medium">{title}</div>
        {detail && <div className="text-muted-foreground">{detail}</div>}
      </div>
      {end && <div className="shrink-0">{end}</div>}
    </div>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;
const Loading = ({ failed }: { failed: boolean }) => failed ? <LoadFailed /> : <Skeleton className="h-16 w-full" />;

export default function ShopHome() {
  const { t, day, name, num, jobTitle } = useShopText();
  const { i18n } = useTranslation();
  const { user } = useAuth();
  const [logging, setLogging] = useState(false);
  const start = useStartService();
  const board = useShopQuery<ShopBoard>("/board");
  const schedule = useShopQuery<ScheduleUnit[]>("/schedule");
  const meter = useShopQuery<MeterCheck>("/meter-check");
  const parts = useShopQuery<OpenPart[]>("/parts");
  const tickets = useQuery<MyTicket[]>({
    queryKey: ["/api/tickets/my", { userId: user?.id }],
    queryFn: async () => {
      const res = await fetch("/api/tickets/my", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch tickets");
      return res.json();
    },
    staleTime: 0,
  });

  const locale = i18n?.language?.startsWith("es") ? "es-US" : "en-US";
  const next = board.data && doNext(board.data);
  const coming = schedule.data?.flatMap(unit => unit.nextService?.state === "ok" ? [{ ...unit, nextService: unit.nextService }] : [])
    .sort((a, b) => a.nextService.dueDate.localeCompare(b.nextService.dueDate)).slice(0, 4);
  const toGet = parts.data?.filter(part => part.state !== "here");
  const todos = tickets.data?.filter(ticket => !ticket.completedAt);
  const meterDays = meter.data ? daysUntil(meter.data.nextDueOn) : null;
  const taskNames = (tasks: { name: string }[]) => tasks.map(task => name(task.name)).join(", ");
  const unitTitle = (unit: { id: string; name: string }, description: string, work?: string) => (
    <>
      <Link href={SHOP_PATHS.unit(unit.id)} className="font-semibold hover:underline">{unit.name}</Link>
      {work && `: ${work}`}
      {description && <span className="block text-xs font-normal text-muted-foreground">{description}</span>}
    </>
  );

  const nextRow = (item: NextUp) => {
    if (item.type === "due") {
      const { unit } = item;
      return (
        <Row key={`due-${unit.id}`} testId={`next-due-${unit.id}`}
          title={unitTitle(unit, unit.description, taskNames(unit.nextService.tasks))}
          detail={<DueLabel date={unit.nextService.dueDate} />}
          end={<Button size="sm" disabled={start.isPending} onClick={() => start.mutate(unit.id)}
            data-testid={`button-start-service-${unit.id}`}>{t("shop.startService")}</Button>} />
      );
    }
    const { job, reason } = item;
    const inShop = reason === "inShop";
    return (
      <Row key={job.id} testId={`next-job-${job.id}`} title={unitTitle(job.unit, job.unit.description, jobTitle(job.title))}
        detail={reason === "partsIn" ? <Dot tone="success">{t("shop.signal.partsIn")}</Dot>
          : inShop ? `${t("shop.home.since")} ${day(job.startedOn ?? job.openedOn)}`
            : job.unit.status === "out_of_service" ? <Dot tone="danger">{t("shop.signal.cantRun")}</Dot>
              : <Dot tone="info">{t("shop.signal.snow")}: {t(`snow.roles.${job.unit.snowRole}`)}</Dot>}
        end={<Button asChild size="sm" variant={inShop ? "default" : "outline"}>
          <Link href={SHOP_PATHS.job(job.id)}>{t(inShop ? "shop.home.continue" : "shop.home.open")}</Link>
        </Button>} />
    );
  };

  return (
    <div className="space-y-4" data-testid="shop-home">
      <PageHeader title={t("shop.home.title")}
        subtitle={new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })
          .format(new Date(`${today()}T00:00:00Z`))}
        actions={<>
          <Button asChild variant="outline"><Link href={SHOP_PATHS.shop}>{t("shop.home.openBoard")}</Link></Button>
          <Button onClick={() => setLogging(true)} data-testid="button-log-problem"><Plus className="mr-2 h-4 w-4" />{t("shop.problem.title")}</Button>
        </>} />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <Section title={t("shop.home.doNext")} testId="home-do-next">
            {!next ? <Loading failed={board.isError} />
              : next.length ? <div className="space-y-3">{next.map(nextRow)}</div> : <Empty>{t("shop.home.caughtUp")}</Empty>}
          </Section>
          <Section title={t("shop.home.comingUp")} testId="home-coming-up">
            {!coming ? <Loading failed={schedule.isError} /> : coming.length ? (
              <div className="space-y-3">
                {coming.map(unit => (
                  <Row key={unit.id} testId={`coming-${unit.id}`} title={unitTitle(unit, equipmentDescription(unit))}
                    detail={taskNames(unit.nextService.tasks)} end={<DueLabel date={unit.nextService.dueDate} />} />
                ))}
              </div>
            ) : <Empty>{t("shop.home.nothingComing")}</Empty>}
          </Section>
        </div>

        <div className="min-w-0 space-y-4">
          <Section title={t("shop.meter.title")} testId="home-meter-check" action={meter.data && meterDays !== null && (
            meterDays < 0 ? <Dot tone="warning">{t("shop.due.overdue", { count: -meterDays })}</Dot>
              : meterDays === 0 ? <Dot tone="warning">{t("shop.due.today")}</Dot>
                : <Dot tone="success">{day(meter.data.nextDueOn)}</Dot>
          )}>
            {!meter.data ? <Loading failed={meter.isError} /> : (<>
              <Empty>
                {meter.data.lastCheck ? `${t("shop.meter.lastDone")} ${day(meter.data.lastCheck.doneOn)}.` : t("shop.meter.never")}{" "}
                {t("shop.meter.unitsToRead", { count: meter.data.units.length })}
              </Empty>
              <Button asChild className="w-full" variant={meterDays! <= 0 ? "default" : "outline"}>
                <Link href={SHOP_PATHS.meter}>{t("shop.meter.start")}</Link>
              </Button>
            </>)}
          </Section>

          <Section title={t("shop.rail.parts")} testId="home-parts" action={
            <Button asChild size="sm" variant="outline"><Link href={SHOP_PATHS.parts}>{t("shop.home.seeAll")}</Link></Button>
          }>
            {!toGet ? <Loading failed={parts.isError} /> : toGet.length ? (
              <div className="space-y-3">
                {toGet.map(part => (
                  <Row key={part.id} testId={`part-${part.id}`} title={part.name} detail={part.unitName}
                    end={<Dot tone={PART_TONE[part.state]}>{t(`shop.parts.states.${part.state}`)}</Dot>} />
                ))}
              </div>
            ) : <Empty>{t("shop.home.nothingToGet")}</Empty>}
          </Section>

          <Section title={t("shop.home.todos")} testId="home-todos">
            {!todos ? <Loading failed={tickets.isError} /> : todos.length ? (
              <div className="space-y-3">
                {todos.map(ticket => (
                  <Row key={ticket.id} testId={`todo-${ticket.id}`}
                    title={<Link href={`/dashboard/tickets/${ticket.id}`} className="block hover:underline">{ticket.title}</Link>}
                    detail={ticket.dueDate && `${t("shop.home.due")} ${new Date(ticket.dueDate).toLocaleDateString(locale, { month: "short", day: "numeric" })}`} />
                ))}
              </div>
            ) : <Empty>{t("shop.home.noTodos")}</Empty>}
            <p className="text-xs text-muted-foreground">{t("shop.home.todosFrom")}</p>
          </Section>

          <Section title={t("shop.home.last30")} testId="home-last-30">
            {!board.data ? <Loading failed={board.isError} /> : (
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">
                <dt className="text-muted-foreground">{t("shop.home.jobsFinished")}</dt>
                <dd className="text-right font-medium" data-testid="text-jobs-finished">{board.data.finished.length}</dd>
                <dt className="text-muted-foreground">{t("shop.home.shopHours")}</dt>
                <dd className="text-right font-medium" data-testid="text-shop-hours">
                  {num(board.data.finished.reduce((sum, job) => sum + (job.hours ?? 0), 0))}
                </dd>
              </dl>
            )}
          </Section>
        </div>
      </div>
      <LogProblemDialog open={logging} onOpenChange={setLogging} />
    </div>
  );
}
