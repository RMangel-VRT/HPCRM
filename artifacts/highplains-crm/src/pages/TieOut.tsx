import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, Redirect } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InvoicingLayout } from "@/components/invoices/InvoicingRail";
import { DrilldownLines, MonthPicker, coloradoMonth } from "@/components/invoices/ReportParts";
import { useAuth } from "@/hooks/use-auth";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { formatCents } from "@/lib/hardscapeCatalog";
import { INVOICES_API, INVOICING_BASE, invoiceEditorPath, invoiceErrorMessage, invoiceGet, invoiceKeys, invoiceSend, useInvoiceCenterFeature } from "@/lib/invoices";
import { queryClient } from "@/lib/queryClient";
import type { TieOutInvoiceDto, TieOutReportDto } from "@shared/schema";

const QBO_SETUP_PATH = "/dashboard/estimates/settings/quickbooks";

export default function TieOutPage() {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const feature = useInvoiceCenterFeature(companyId, userId);
  if (!feature.settled) return null;
  if (!feature.enabled) return <Redirect to={INVOICING_BASE} replace />;
  const role = accessRole(user?.activeRole ?? "");
  return (
    <InvoicingLayout activeKey="tie_out" companyId={companyId} userId={userId}>
      <Report key={`${companyId}:${userId}`} companyId={companyId} userId={userId}
        admin={role === "admin"} canSetUp={role === "admin" || role === "office"} />
    </InvoicingLayout>
  );
}

/** What is open under the table: the lines behind a CRM amount, or why a row differs. */
type Open = { key: string; view: "lines" | "difference" } | null;

function Report({ companyId, userId, admin, canSetUp }: { companyId: string; userId: string; admin: boolean; canSetUp: boolean }) {
  const { t, i18n } = useTranslation();
  const [month, setMonth] = useState(coloradoMonth);
  const [open, setOpen] = useState<Open>(null);
  const query = useQuery<TieOutReportDto>({
    queryKey: [...invoiceKeys.all(companyId, userId), "tie-out", month],
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/reports/tie-out?month=${month}`, companyId, signal),
    refetchOnMount: "always",
  });
  const year = Number(month.slice(0, 4));
  const refresh = useMutation({
    mutationFn: (target: number) => invoiceSend("POST", "/api/revenue/qbo/refresh", companyId, { year: target }),
    onSuccess: () => queryClient.invalidateQueries({ predicate: (q) => {
      const head = String(q.queryKey[0]);
      return head.startsWith("/api/revenue") || head === INVOICES_API;
    } }),
  });
  const report = query.data;
  const money = (cents: number) => formatCents(cents, i18n.language);
  const pick = (value: string) => { setMonth(value); setOpen(null); refresh.reset(); };
  const toggle = (key: string, view: "lines" | "difference") =>
    setOpen(open?.key === key && open.view === view ? null : { key, view });
  const thisYear = Number(coloradoMonth().slice(0, 4));
  const loadedOn = report?.loadedAt && new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium", timeStyle: "short", timeZone: "America/Denver",
  }).format(new Date(report.loadedAt));

  const crmButton = (key: string, cents: number) => (
    <button type="button" className="text-primary underline" aria-pressed={open?.key === key && open.view === "lines"}
      onClick={() => toggle(key, "lines")} data-testid={`button-crm-${key}`}>{money(cents)}</button>
  );
  const notLoaded = <span className="text-muted-foreground">{t("invoiceCenter.tieOut.notLoadedShort")}</span>;
  /** QuickBooks, Difference and Status cells for one CRM amount. */
  const compared = (key: string, crmCents: number, qboCents: number | null) => {
    if (qboCents === null) return <><td className="px-3 py-1.5 text-right">{notLoaded}</td><td className="px-3 py-1.5 text-right">—</td><td /></>;
    const difference = qboCents - crmCents;
    return (
      <>
        <td className="whitespace-nowrap px-3 py-1.5 text-right" data-testid={`qbo-${key}`}>{money(qboCents)}</td>
        <td className="whitespace-nowrap px-3 py-1.5 text-right" data-testid={`difference-${key}`}>
          {difference === 0 ? money(0) : (
            <button type="button" className="text-destructive underline" aria-pressed={open?.key === key && open.view === "difference"}
              onClick={() => toggle(key, "difference")} data-testid={`button-difference-${key}`}>{money(difference)}</button>
          )}
        </td>
        <td className="px-3 py-1.5 text-center" data-testid={`status-${key}`}>
          {difference === 0
            ? <Check role="img" aria-label={t("invoiceCenter.tieOut.agrees")} className="mx-auto h-4 w-4 text-primary" />
            : <span className="whitespace-nowrap font-semibold text-destructive">{money(difference)}</span>}
        </td>
      </>
    );
  };

  const selected = (() => {
    if (!open || !report) return null;
    if (open.key === "discount") return { name: t("invoiceCenter.tieOut.discounts"), lines: [], unreconciled: report.discount.unreconciled };
    const account = report.accounts.find((a) => a.accountId === open.key);
    if (account) return account;
    const group = report.unknown.find((g) => g.reason === open.key);
    return group ? { name: t(`invoiceCenter.tieOut.unknown.${group.reason}`), lines: group.lines, unreconciled: [] } : null;
  })();

  const notice = (testId: string, children: ReactNode) => (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border bg-card px-3.5 py-2.5 text-sm" data-testid={testId}>{children}</div>
  );
  const warningIcon = <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" />;
  const setupLink = canSetUp
    ? <Link href={QBO_SETUP_PATH} className="text-primary underline" data-testid="link-qbo-setup">{t("invoiceCenter.tieOut.openSetup")}</Link>
    : <span className="text-muted-foreground">{t("invoiceCenter.tieOut.askAdmin")}</span>;

  return (
    <div data-testid="page-tie-out">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("invoiceCenter.tieOut.title")}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">{t("invoiceCenter.tieOut.sub")}</p>
        </div>
        <MonthPicker month={month} onChange={pick} />
      </div>

      {query.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border bg-card px-4 py-6 text-sm">
          <span className="text-destructive">{invoiceErrorMessage(query.error, t)}</span>
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>{t("invoiceCenter.retry")}</Button>
        </div>
      ) : !report ? (
        <div role="status" className="h-64 animate-pulse rounded-md bg-muted" />
      ) : (
        <>
          {!report.connected && notice("state-not-connected", <>{warningIcon}<span>{t("invoiceCenter.tieOut.notConnected")}</span>{setupLink}</>)}
          {!report.loadedAt && notice("state-not-loaded", <>{warningIcon}<span>{t("invoiceCenter.tieOut.notLoaded", { year })}</span></>)}
          {report.loadedAt && !report.hasQboIncome && notice("state-no-income", <span>{t("invoiceCenter.tieOut.noIncome", { year })}</span>)}

          <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            {loadedOn && <span data-testid="text-loaded-at">{t("invoiceCenter.tieOut.loadedAt", { year, date: loadedOn })}</span>}
            {admin && report.connected && year >= 2015 && year <= thisYear && (
              <Button size="sm" variant="outline" disabled={refresh.isPending} onClick={() => refresh.mutate(year)} data-testid="button-tie-out-refresh">
                <RefreshCw aria-hidden className={`mr-1.5 h-3.5 w-3.5 ${refresh.isPending ? "animate-spin" : ""}`} />
                {t("invoiceCenter.tieOut.refresh")}
              </Button>
            )}
            {refresh.isError && <span role="alert" className="text-destructive">{t("invoiceCenter.tieOut.refreshFailed")}</span>}
          </div>

          <div className="overflow-x-auto rounded-md border bg-card">
            <table className="w-full text-sm tabular-nums" data-testid="table-tie-out">
              <thead className="bg-muted/80 text-xs">
                <tr>
                  {(["account", "crm", "quickbooks", "difference", "status"] as const).map((column) => (
                    <th key={column} className={`px-3 py-2 font-semibold ${column === "account" ? "text-left" : column === "status" ? "text-center" : "text-right"}`}>
                      {t(`invoiceCenter.tieOut.col.${column}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.accounts.map((account) => (
                  <tr key={account.accountId} className="border-t" data-testid={`row-account-${account.accountId}`}>
                    <th className="px-3 py-1.5 text-left font-normal">{account.name}</th>
                    <td className="whitespace-nowrap px-3 py-1.5 text-right">{crmButton(account.accountId, account.crmCents)}</td>
                    {compared(account.accountId, account.crmCents, account.qboCents)}
                  </tr>
                ))}
                {report.accounts.length === 0 && (
                  <tr className="border-t"><td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">{t("invoiceCenter.tieOut.empty")}</td></tr>
                )}
                <tr className="border-t-2" data-testid="row-discounts">
                  <th className="px-3 py-1.5 text-left font-normal">
                    {t("invoiceCenter.tieOut.discounts")}
                    {report.discount.name && <span className="text-muted-foreground"> · {report.discount.name}</span>}
                  </th>
                  <td className="whitespace-nowrap px-3 py-1.5 text-right">{money(report.discount.crmCents)}</td>
                  {report.discount.status === "compared"
                    ? compared("discount", report.discount.crmCents, report.discount.qboCents)
                    : (
                      <td colSpan={3} className="px-3 py-1.5 text-center text-muted-foreground" data-testid="status-discount">
                        {report.discount.status === "in_account"
                          ? t("invoiceCenter.tieOut.inAccount", { name: report.discount.name })
                          : t("invoiceCenter.tieOut.notCompared")}
                      </td>
                    )}
                </tr>
              </tbody>
            </table>
          </div>

          {report.unknown.map((group) => (
            <section key={group.reason} className="mt-4 rounded-md border bg-card px-4 py-3 text-sm" data-testid={`group-unknown-${group.reason}`}>
              <div className="flex flex-wrap items-center gap-2">
                {warningIcon}
                <h2 className="font-semibold">{t(`invoiceCenter.tieOut.unknown.${group.reason}`)}</h2>
                <span className="ml-auto tabular-nums">{crmButton(group.reason, group.crmCents)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                {group.items.length > 0 && <span className="text-muted-foreground">{group.items.join(", ")}</span>}
                {setupLink}
              </div>
            </section>
          ))}

          {report.outside.length > 0 && (
            <section className="mt-4 overflow-hidden rounded-md border bg-card" data-testid="group-outside">
              <h2 className="border-b px-4 py-2 text-sm font-semibold">{t("invoiceCenter.tieOut.outside")}</h2>
              <table className="w-full text-sm tabular-nums">
                <tbody>
                  {report.outside.map((account) => (
                    <tr key={account.accountId} className="border-t first:border-t-0" data-testid={`row-outside-${account.accountId}`}>
                      <th className="px-4 py-1.5 text-left font-normal">{account.name}</th>
                      <td className="whitespace-nowrap px-4 py-1.5 text-right">{money(account.qboCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {open && selected && (
            <section className="mt-4 overflow-hidden rounded-md border bg-card" data-testid={`panel-${open.view}`}>
              <h2 className="border-b px-4 py-2 text-sm font-semibold">
                {t(`invoiceCenter.tieOut.panel.${open.view}`, { name: selected.name })}
              </h2>
              {open.view === "lines" ? <DrilldownLines lines={selected.lines} />
                : <Unreconciled invoices={selected.unreconciled} hasUnknown={report.unknown.length > 0} />}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function Unreconciled({ invoices, hasUnknown }: { invoices: TieOutInvoiceDto[]; hasUnknown: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="px-4 py-2 text-sm">
      {invoices.length === 0 ? <p>{t("invoiceCenter.tieOut.fromQuickBooks")}</p> : (
        <ul>
          {invoices.map((invoice) => (
            <li key={invoice.invoiceId} className="flex flex-wrap gap-x-3 py-1" data-testid={`row-unreconciled-${invoice.invoiceId}`}>
              <Link href={invoiceEditorPath(invoice.invoiceId)} className="font-mono text-primary underline">{invoice.invoiceNumber}</Link>
              <span>{invoice.customerName}</span>
              <span className="text-muted-foreground">
                {t(`invoiceCenter.tieOut.state.${invoice.voidedInQuickBooks ? "voided" : invoice.qboState}`)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {hasUnknown && <p className="mt-1 text-muted-foreground">{t("invoiceCenter.tieOut.unknownNote")}</p>}
    </div>
  );
}
