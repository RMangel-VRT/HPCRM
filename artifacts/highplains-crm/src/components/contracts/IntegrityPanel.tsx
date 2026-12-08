import { useMemo } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowRight, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { dateOnly } from "./contractFormat";
import { INTEGRITY_KINDS, seasonPath } from "./contractIntegrity";
import type { IntegrityItem, IntegrityKind, IntegrityResponse } from "./contractIntegrity";

const monthText = (month: string, lang: string) => {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return new Intl.DateTimeFormat(lang.startsWith("es") ? "es-US" : "en-US", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
};

/** One line of supporting detail per finding; the kind heading carries the main wording. */
export function findingDetail(i: IntegrityItem, t: (k: string, o?: Record<string, unknown>) => string, lang: string): string {
  const parts: string[] = [];
  if (i.component) parts.push(i.component);
  if (i.month) parts.push(monthText(i.month, lang));
  if (i.kind === "outside_window") parts.push(i.excluded === false ? t("contractIntegrity.stillBilled") : t("contractIntegrity.excluded"));
  if (i.kind === "worked_excluded") parts.push(t("contractIntegrity.workedHint"));
  if (i.kind === "schedule_conflict" && i.otherSeasonLabel) parts.push(t("contractIntegrity.conflictWith", { season: i.otherSeasonLabel }));
  if (i.kind === "gap" && i.fromDate && i.toDate) parts.push(t("contractIntegrity.gapRange", { from: dateOnly(i.fromDate), to: dateOnly(i.toDate) }));
  if (i.warning) parts.push(t("contractIntegrity.warning"));
  return parts.join(" · ");
}

/** Contract Center attention group: "Billing schedule problems". Hidden when the list is clean. */
export function IntegrityGroup({ query }: { query: { data?: IntegrityResponse; isLoading: boolean; isError: boolean; refetch: () => unknown } }) {
  const { t, i18n } = useTranslation();
  const items = query.data?.items ?? [];
  const grouped = useMemo(() => {
    const by = new Map<IntegrityKind, IntegrityItem[]>();
    for (const k of INTEGRITY_KINDS) by.set(k, []);
    for (const i of items) (by.get(i.kind) ?? by.set(i.kind, []).get(i.kind)!).push(i);
    return [...by].filter(([, list]) => list.length);
  }, [items]);
  if (query.isLoading) return <Skeleton className="h-14 w-full" data-testid="loading-integrity" />;
  if (query.isError) return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5 text-sm" role="alert" data-testid="error-integrity">
      <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden /><span>{t("contractIntegrity.loadError")}</span>
      <Button size="sm" variant="outline" onClick={() => void query.refetch()} data-testid="button-retry-integrity">{t("contractIntegrity.retry")}</Button>
    </div>
  );
  if (!items.length) return null;
  const count = query.data?.count ?? items.length;
  return (
    <section className="rounded-lg border bg-card/60 dark:bg-card px-3 py-2.5 space-y-2" aria-labelledby="integrity-title" data-testid="group-integrity"
      style={{ borderColor: "color-mix(in srgb, var(--ts-waiting) 45%, transparent)" }}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="integrity-title" className="flex items-center gap-1.5 text-sm font-semibold">
          <ShieldAlert className="h-4 w-4" style={{ color: "var(--ts-waiting)" }} aria-hidden />
          {t("contractIntegrity.group")} <b className="tabular-nums" data-testid="count-integrity">{count}</b>
        </h2>
        <span className="text-xs text-muted-foreground">{t("contractIntegrity.readOnly")}</span>
      </div>
      <div className="space-y-2">
        {grouped.map(([kind, list]) => (
          <div key={kind} data-testid={`integrity-kind-${kind}`}>
            <p className="text-xs font-medium text-muted-foreground">{t(`contractIntegrity.kind.${kind}`)} · <span className="tabular-nums">{list.length}</span></p>
            <ul className="mt-1 divide-y rounded-md border bg-background/60 text-sm">
              {list.map(i => (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2.5 py-1.5" data-testid={`integrity-item-${i.id}`}>
                  <span className="font-medium">{i.customerName}</span>
                  <span className="text-muted-foreground">{i.seasonLabel} · {dateOnly(i.startDate)} – {dateOnly(i.endDate)}</span>
                  <span className="text-xs" data-testid={`text-integrity-detail-${i.id}`}>{findingDetail(i, t, i18n.language ?? "en")}</span>
                  <Link href={seasonPath(i)} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline" data-testid={`link-integrity-${i.id}`}>
                    {t("contractIntegrity.open")}<ArrowRight className="h-3 w-3" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Monthly contract billing banner: "N contract schedule problems — review before running". */
export function IntegrityBanner({ data, isError, retrying, onRetry }: { data?: IntegrityResponse; isError?: boolean; retrying?: boolean; onRetry?: () => void }) {
  const { t } = useTranslation();
  const count = data?.count ?? 0;
  // A failed check must never read as "no problems".
  if (isError && !data) return (
    <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-4 py-2 text-sm" data-testid="banner-integrity-error">
      <AlertTriangle aria-hidden className="h-4 w-4 text-destructive" />
      <span className="font-medium" data-testid="text-integrity-unavailable">{t("contractIntegrity.unavailable")}</span>
      {onRetry && <Button size="sm" variant="outline" className="ml-auto" disabled={retrying} onClick={onRetry} data-testid="button-retry-integrity-banner">{t("contractIntegrity.retry")}</Button>}
    </div>
  );
  if (!count) return null;
  return (
    <div role="status" className="mt-3 flex flex-wrap items-center gap-2 rounded-md border px-4 py-2 text-sm" data-testid="banner-integrity"
      style={{ borderColor: "color-mix(in srgb, var(--ts-waiting) 45%, transparent)", backgroundColor: "color-mix(in srgb, var(--ts-waiting) 8%, transparent)" }}>
      <AlertTriangle aria-hidden className="h-4 w-4" style={{ color: "var(--ts-waiting)" }} />
      <span className="font-medium" data-testid="text-integrity-banner">{t("contractIntegrity.banner", { count })}</span>
      <Link href="/dashboard/contracts#billing-schedule-problems" className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline" data-testid="link-integrity-review">
        {t("contractIntegrity.review")}<ArrowRight className="h-3 w-3" aria-hidden />
      </Link>
    </div>
  );
}
