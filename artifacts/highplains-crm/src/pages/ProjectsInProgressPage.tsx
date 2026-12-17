import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Redirect } from "wouter";
import { ExternalLink, Layers } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { InvoicingLayout } from "@/components/invoices/InvoicingRail";
import { InvoiceTableSkeleton } from "@/components/invoices/InvoiceTable";
import { builderPath } from "@/lib/estimateBuilder";
import { formatCents } from "@/lib/hardscapeCatalog";
import {
  INVOICING_BASE,
  formatDenver,
  invoiceEditorPath,
  invoiceErrorMessage,
  useInvoiceCenterFeature,
} from "@/lib/invoices";
import { projectBillingPanelHref, useProjectsInProgress } from "@/lib/projectBilling";

export default function ProjectsInProgressPage() {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const feature = useInvoiceCenterFeature(companyId, userId, !!user);

  if (!user) return null;
  if (!feature.enabled) {
    if (!feature.settled) {
      return (
        <div role="status" data-testid="invoicing-projects-loading">
          <InvoiceTableSkeleton />
        </div>
      );
    }
    return <Redirect to={INVOICING_BASE} replace />;
  }

  return (
    <InvoicingLayout key={`${companyId}:${userId}`} activeKey="projects" companyId={companyId} userId={userId}>
      <ProjectsInProgressContent companyId={companyId} userId={userId} />
    </InvoicingLayout>
  );
}

export function ProjectsInProgressContent({
  companyId,
  userId,
}: {
  companyId: string;
  userId: string;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [showFinished, setShowFinished] = useState(false);

  const query = useProjectsInProgress(companyId, userId, showFinished);
  const rows = query.data ?? [];

  function formatDateCell(iso: string | null) {
    if (!iso) return "";
    const normalized = iso.length === 10 ? `${iso}T12:00:00Z` : iso;
    return formatDenver(normalized, lang, false);
  }

  return (
    <div data-testid="page-invoicing-projects">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight" data-testid="text-invoicing-title">
            {t("invoiceCenter.rail.projectsInProgress")}
          </h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t("projectBilling.projectsPage.subtitle")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox
            id="toggle-show-finished-projects"
            checked={showFinished}
            onCheckedChange={(v) => setShowFinished(v === true)}
            data-testid="checkbox-show-finished"
          />
          <Label htmlFor="toggle-show-finished-projects" className="cursor-pointer text-sm font-normal">
            {t("projectBilling.projectsPage.showFinished")}
          </Label>
        </div>
      </div>

      <section className="rounded-md border bg-card" data-testid="section-projects-in-progress">
        <div className="flex min-h-[46px] flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
          <h2 className="text-sm font-semibold">
            {t("invoiceCenter.rail.projectsInProgress")}{" "}
            <span className="font-normal text-muted-foreground">· {rows.length}</span>
          </h2>
        </div>

        {query.isLoading ? (
          <InvoiceTableSkeleton />
        ) : query.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-6 text-sm" data-testid="projects-error">
            <span className="text-destructive">{invoiceErrorMessage(query.error, t)}</span>
            <Button size="sm" variant="outline" onClick={() => void query.refetch()} data-testid="button-projects-retry">
              {t("invoiceCenter.retry")}
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center" data-testid="empty-projects-in-progress">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[hsl(var(--rail-active))] text-[hsl(var(--rail-active-icon))]">
              <Layers aria-hidden className="h-4 w-4" />
            </span>
            <p className="max-w-sm text-sm text-muted-foreground">
              {showFinished
                ? t("projectBilling.projectsPage.emptyAll")
                : t("projectBilling.projectsPage.emptyActive")}
            </p>
          </div>
        ) : (
          <div className="w-full max-w-full overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm tabular-nums" data-testid="table-projects-in-progress">
              <thead className="bg-[hsl(var(--table-header))] text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("projectBilling.projectsPage.colCustomerProject")}</th>
                  <th className="px-3 py-2 font-medium">{t("projectBilling.projectsPage.colEstimate")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("projectBilling.projectsPage.colEstimateNet")}</th>
                  <th className="px-3 py-2 font-medium">{t("projectBilling.projectsPage.colProgress")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("projectBilling.projectsPage.colLeftToBill")}</th>
                  <th className="px-3 py-2 font-medium">{t("projectBilling.projectsPage.colLastInvoice")}</th>
                  <th className="px-3 py-2 font-medium">{t("projectBilling.projectsPage.colDraft")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("projectBilling.projectsPage.colAction")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const net = r.estimateNetCents;
                  const paidW = net > 0 ? Math.min(100, (r.paidCents / net) * 100) : 0;
                  const unpaidSentW = net > 0 ? Math.min(100 - paidW, (Math.max(0, r.billedCents - r.paidCents) / net) * 100) : 0;
                  const draftW = net > 0 ? Math.min(100 - paidW - unpaidSentW, (r.draftCents / net) * 100) : 0;
                  const openHref = projectBillingPanelHref(r.ticketId, r.estimateId, false);
                  return (
                    <tr
                      key={r.estimateId}
                      data-testid={`row-project-${r.estimateId}`}
                      className="border-t transition-colors hover:bg-[hsl(var(--rail-hover))]"
                    >
                      <td className="max-w-[260px] px-3 py-2">
                        <div className="truncate font-medium">{r.customerName}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {r.ticketTitle ?? r.estimateTitle}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <Link
                          href={builderPath(r.estimateId)}
                          className="font-mono text-xs font-medium text-primary hover:underline"
                          data-testid={`link-project-estimate-${r.estimateId}`}
                        >
                          {r.estimateNumber} v{r.versionNumber}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-medium">
                        {formatCents(r.estimateNetCents, lang)}
                      </td>
                      <td className="min-w-[165px] px-3 py-2">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>{t("projectBilling.projectsPage.billedPct", { pct: r.billedPercent })}</span>
                          <span>{t("projectBilling.projectsPage.paidPct", { pct: r.paidPercent })}</span>
                        </div>
                        <div className="mt-1 flex h-2 overflow-hidden rounded-full bg-muted">
                          {paidW > 0 && <i style={{ width: `${paidW}%` }} className="block h-full bg-[#4f8524]" />}
                          {unpaidSentW > 0 && <i style={{ width: `${unpaidSentW}%` }} className="block h-full bg-[#2f6cad]" />}
                          {draftW > 0 && (
                            <i
                              style={{
                                width: `${draftW}%`,
                                background: "repeating-linear-gradient(45deg, var(--money-draft) 0 3px, var(--money-draft-2) 3px 6px)",
                              }}
                              className="block h-full"
                            />
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-semibold" data-testid={`text-project-left-${r.estimateId}`}>
                        {r.leftToBillCents <= 0 ? (
                          <span className="text-emerald-700 dark:text-emerald-400">
                            ✓ {formatCents(0, lang)}
                          </span>
                        ) : (
                          formatCents(r.leftToBillCents, lang)
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-xs">
                        {r.lastInvoice ? (
                          <div>
                            <Link
                              href={invoiceEditorPath(r.lastInvoice.id)}
                              className="font-mono font-medium text-primary hover:underline"
                            >
                              {r.lastInvoice.number}
                            </Link>
                            {r.lastInvoice.invoiceDate && (
                              <div className="text-muted-foreground">{formatDateCell(r.lastInvoice.invoiceDate)}</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-xs">
                        {r.draft ? (
                          <Link
                            href={invoiceEditorPath(r.draft.id)}
                            data-testid={`link-project-draft-${r.estimateId}`}
                            className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-mono font-semibold text-amber-800 hover:underline dark:bg-amber-950/60 dark:text-amber-200"
                          >
                            {r.draft.number}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        <Button size="sm" variant="outline" asChild data-testid={`button-open-project-${r.estimateId}`}>
                          <Link href={openHref}>
                            {t("projectBilling.projectsPage.open")}
                            <ExternalLink className="ml-1 h-3 w-3" />
                          </Link>
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
