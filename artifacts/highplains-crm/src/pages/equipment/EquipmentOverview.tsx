import { useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { LogProblemDialog } from "@/components/equipment/LogProblemDialog";
import { Dot, LoadFailed, PageHeader } from "@/components/equipment/shopBits";
import { FactCard, Muted } from "@/components/equipment/office/bits";
import { PolicyActions, RenewDialog, TollButton } from "@/components/equipment/office/dialogs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useEquipmentQuery, useReasonText, type Overview, type Registration } from "@/lib/equipmentOffice";
import { SHOP_PATHS, today, useShopText } from "@/lib/shop";

function Stat({ label, value, href, testId }: { label: string; value: ReactNode; href?: string; testId: string }) {
  const card = (
    <Card className={href ? "h-full p-4 hover-elevate" : "h-full p-4"} data-testid={testId}>
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="break-words text-2xl font-bold">{value}</div>
    </Card>
  );
  return href ? <Link href={href} className="block">{card}</Link> : card;
}

function Need({ title, detail, action, testId }: { title: ReactNode; detail: ReactNode; action: ReactNode; testId: string }) {
  return (
    <div className="flex flex-col gap-2 border-t pt-3 first:border-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between" data-testid={testId}>
      <div className="min-w-0 break-words text-sm">
        <div className="font-medium">{title}</div>
        <div className="text-muted-foreground">{detail}</div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export default function EquipmentOverview() {
  const { t, day, money, jobTitle } = useShopText();
  const { i18n } = useTranslation();
  const reason = useReasonText();
  const { data, isError } = useEquipmentQuery<Overview>("/api/equipment-overview");
  const [logging, setLogging] = useState(false);
  const [renewing, setRenewing] = useState<Registration | null>(null);
  const locale = i18n?.language?.startsWith("es") ? "es-US" : "en-US";
  const expiry = (date: string, daysLeft: number) => daysLeft < 0
    ? <Dot tone="danger">{t("eqo.expiry.expired", { date: day(date) })}</Dot>
    : <Dot tone="warning">{day(date)} · {t("eqo.expiry.left", { count: daysLeft })}</Dot>;

  const needs = data?.needs;
  const count = needs ? needs.registrations.length + (needs.policy ? 1 : 0) + needs.tollGaps.length
    + needs.missing.length + needs.replacements.length : 0;

  return (
    <div className="space-y-4" data-testid="equipment-overview">
      <PageHeader title={t("eqo.overview.title")}
        subtitle={new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })
          .format(new Date(`${today()}T00:00:00Z`))}
        actions={<>
          <Button variant="outline" onClick={() => setLogging(true)}>{t("shop.problem.title")}</Button>
          <Button asChild><Link href="/dashboard/equipment/new"><Plus className="mr-2 h-4 w-4" />{t("equipment.addEquipment")}</Link></Button>
        </>} />
      {isError ? <LoadFailed /> : !data || !needs ? <Skeleton className="h-64 w-full" /> : (<>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat testId="stat-fleet" label={t("eqo.overview.fleet")} value={data.totals.fleet} href={SHOP_PATHS.list} />
          <Stat testId="stat-down" label={t("eqo.overview.down")} value={data.totals.down} href={SHOP_PATHS.shop} />
          <Stat testId="stat-overdue" label={t("eqo.overview.overdue")} value={data.totals.overdue} href={SHOP_PATHS.schedule} />
          {/* No page to open until the Costs and downtime page exists (EQ6). */}
          <Stat testId="stat-spent" label={t("eqo.overview.spent")} value={money(data.totals.spentCents)} />
        </div>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <FactCard title={`${t("eqo.overview.needs")} (${count})`} testId="overview-needs">
            <div className="space-y-3">
              {needs.registrations.map(item => (
                <Need key={item.unit.id} testId={`need-registration-${item.unit.id}`}
                  title={t("eqo.overview.registration", { name: item.unit.name })}
                  detail={expiry(item.expiresOn!, item.daysLeft!)}
                  action={<Button size="sm" variant="outline" onClick={() => setRenewing(item)}>{t("eqo.renewals.markRenewed")}</Button>} />
              ))}
              {needs.policy && (
                <Need testId="need-policy" title={t("eqo.policy.name")}
                  detail={!needs.policy.document ? t("eqo.policy.notLinked")
                    : needs.policy.expiresOn ? expiry(needs.policy.expiresOn, needs.policy.daysLeft!) : t("eqo.policy.noDate")}
                  action={<PolicyActions policy={needs.policy} />} />
              )}
              {needs.tollGaps.map(gap => (
                <Need key={gap.unit.id} testId={`need-toll-${gap.unit.id}`}
                  title={t(gap.stillOn ? "eqo.overview.stillOnToll" : "eqo.overview.notOnToll", { name: gap.unit.name })}
                  detail={gap.unit.licensePlate}
                  action={<TollButton unit={gap.unit} onAccount={gap.stillOn} />} />
              ))}
              {needs.missing.map(({ unit, missing }) => (
                <Need key={unit.id} testId={`need-missing-${unit.id}`}
                  title={t("eqo.overview.missing", { name: unit.name })}
                  detail={missing.map(key => t(`eqo.missing.${key}`)).join(", ")}
                  action={<Button asChild size="sm" variant="outline"><Link href={`${SHOP_PATHS.unit(unit.id)}?tab=paperwork`}>{t("common.add")}</Link></Button>} />
              ))}
              {needs.replacements.map(({ unit, suggestion, shopOpinion }) => (
                <Need key={unit.id} testId={`need-replace-${unit.id}`}
                  title={t("eqo.overview.replace", { name: unit.name })}
                  detail={[...suggestion.reasons.map(reason),
                    shopOpinion && `${t("eqo.opinion.shopSays")}: ${t(`eqo.opinion.${shopOpinion}`)}`].filter(Boolean).join(" · ")}
                  action={<Button asChild size="sm" variant="outline"><Link href={SHOP_PATHS.unit(unit.id)}>{t("eqo.overview.viewUnit")}</Link></Button>} />
              ))}
              {!count && <p className="text-sm text-muted-foreground">{t("eqo.overview.nothing")}</p>}
            </div>
          </FactCard>
          <div className="min-w-0 space-y-4">
            <FactCard title={t("eqo.overview.downNow")} testId="overview-down">
              <div className="space-y-3">
                {data.down.map(({ unit, job }) => (
                  <Need key={unit.id} testId={`down-${unit.id}`}
                    title={<><Link href={SHOP_PATHS.unit(unit.id)} className="hover:underline">{unit.name}</Link>
                      {unit.snowRole && <Muted> · {t(`snow.roles.${unit.snowRole}`)}</Muted>}</>}
                    detail={job ? `${jobTitle(job.title)}. ${job.status === "waiting_parts" && job.partsHere
                      ? t("shop.signal.partsIn") : t(`shop.status.${job.status}`)}` : t("eqo.overview.noJob")}
                    action={job && <Button asChild size="sm" variant="outline"><Link href={SHOP_PATHS.job(job.id)}>{t("common.view")}</Link></Button>} />
                ))}
                {!data.down.length && <p className="text-sm text-muted-foreground">{t("eqo.overview.allRunning")}</p>}
              </div>
            </FactCard>
            <FactCard title={t("eqo.overview.pulse")} testId="overview-pulse" facts={[
              [t("equipment.openJobs"), data.pulse.openJobs],
              [t("eqo.overview.finished30"), data.pulse.finished30],
              [t("eqo.overview.lastCheck"), data.pulse.lastMeterCheck ? day(data.pulse.lastMeterCheck) : t("eqo.overview.never")],
              [t("shop.meter.next"), data.pulse.nextMeterCheck <= today()
                ? <Dot tone="warning">{t("shop.due.today")}</Dot> : day(data.pulse.nextMeterCheck)],
            ]} />
          </div>
        </div>
      </>)}
      <LogProblemDialog open={logging} onOpenChange={setLogging} />
      {renewing && <RenewDialog unit={renewing.unit} expiresOn={renewing.expiresOn} onClose={() => setRenewing(null)} />}
    </div>
  );
}
