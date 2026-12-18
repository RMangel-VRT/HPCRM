import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { INVOICES_API, invoiceGet, invoiceSend } from "@/lib/invoices";
import { apiErrorMessage } from "@/lib/hardscapeCatalog";

interface FreezeStatusResponse { remaining: number }
interface FreezeReport { frozen: number; alreadyFrozen: number; missingBinding: string[]; remaining: number }

export const FREEZE_QBO_ITEMS_STATUS_KEY = [INVOICES_API, "admin", "freeze-qbo-items", "status"] as const;

/** RC2: admin action that records, on each issued invoice without one, the
 * QuickBooks items it posted to. Item links cannot change until this has run. */
export function FreezeQboItemsCard({ companyId, userId }: { companyId: string; userId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const activeCompanyRef = useRef(companyId);
  activeCompanyRef.current = companyId;
  const statusKey = [...FREEZE_QBO_ITEMS_STATUS_KEY, companyId, userId] as const;
  const status = useQuery<FreezeStatusResponse>({
    queryKey: statusKey,
    queryFn: ({ signal }) => invoiceGet<FreezeStatusResponse>(`${INVOICES_API}/admin/freeze-qbo-items/status`, companyId, signal),
    enabled: !!companyId && !!userId,
    staleTime: 0,
  });
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<FreezeReport | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const remaining = status.data?.remaining ?? 0;
  const upToDate = status.isSuccess && remaining === 0 && !running;

  const run = async () => {
    if (running || !companyId) return;
    const captured = companyId;
    setRunning(true); setRunError(null); setReport(null);
    try {
      const result = await invoiceSend<FreezeReport>("POST", `${INVOICES_API}/admin/freeze-qbo-items`, captured, {});
      if (activeCompanyRef.current !== captured) return;
      setReport(result);
      queryClient.setQueryData<FreezeStatusResponse>(statusKey, { remaining: result.remaining });
    } catch (err) {
      if (activeCompanyRef.current === captured) setRunError(apiErrorMessage(err) || t("qboSetup.freeze.errorFallback"));
    } finally {
      if (activeCompanyRef.current === captured) {
        setRunning(false);
        void queryClient.invalidateQueries({ queryKey: statusKey });
      }
    }
  };

  return (
    <section className="mt-5 rounded-md border bg-card p-4" data-testid="card-freeze-qbo-items">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Lock className="h-4 w-4 text-muted-foreground" />
            {t("qboSetup.freeze.title")}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t("qboSetup.freeze.description")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {upToDate && (
            <span className="inline-flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400" data-testid="text-freeze-up-to-date">
              <CheckCircle2 className="h-4 w-4" />
              {t("qboSetup.freeze.upToDate")}
            </span>
          )}
          {!running && status.isSuccess && remaining > 0 && (
            <span className="text-sm font-semibold tabular-nums" data-testid="text-freeze-remaining">
              {t("qboSetup.freeze.remaining", { count: remaining })}
            </span>
          )}
          {status.isError && (
            <span className="text-sm text-destructive" data-testid="text-freeze-status-error">{t("qboSetup.freeze.statusError")}</span>
          )}
          <Button type="button" variant="outline" disabled={running || status.isLoading || upToDate}
            onClick={() => { void run(); }} data-testid="button-freeze-qbo-items">
            {running && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("qboSetup.freeze.button")}
          </Button>
        </div>
      </div>

      {runError && <p className="mt-3 text-sm text-destructive" data-testid="text-freeze-error">{runError}</p>}

      {report && (
        <div className="mt-3 space-y-2 text-sm" data-testid="text-freeze-report">
          <p className="tabular-nums">{t("qboSetup.freeze.result", { frozen: report.frozen, alreadyFrozen: report.alreadyFrozen })}</p>
          {report.missingBinding.length > 0 && (
            <div className="rounded-md border border-[hsl(var(--est-warn))]/40 bg-[hsl(var(--est-warn))]/5 p-3" data-testid="list-freeze-missing">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="h-4 w-4" />
                {t("qboSetup.freeze.missingHeading", { count: report.missingBinding.length })}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{t("qboSetup.freeze.missingBody")}</p>
              <p className="mt-1 text-xs">{report.missingBinding.join(", ")}</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
