import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CheckCircle2, FileText, Loader2, AlertTriangle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { INVOICES_API, invoiceGet, invoiceSend } from "@/lib/invoices";

interface RebuildStatusResponse {
  remaining: number;
}

interface RebuildBatchResponse {
  rebuilt: number;
  failed: Array<{ number: string; error: string }>;
  remaining: number;
  taxNotZero: string[];
}

export function RebuildIssuedPdfsCard({ companyId, userId }: { companyId: string; userId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const activeCompanyRef = useRef(companyId);
  activeCompanyRef.current = companyId;

  const statusKey = [INVOICES_API, "admin", "rebuild-issued-pdfs", "status", companyId, userId] as const;
  const statusQuery = useQuery<RebuildStatusResponse>({
    queryKey: statusKey,
    queryFn: ({ signal }) => invoiceGet<RebuildStatusResponse>(`${INVOICES_API}/admin/rebuild-issued-pdfs/status`, companyId, signal),
    enabled: !!companyId && !!userId,
    staleTime: 0,
  });

  const [running, setRunning] = useState(false);
  const [doneCount, setDoneCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [failed, setFailed] = useState<Array<{ number: string; error: string }>>([]);
  const [taxNotZero, setTaxNotZero] = useState<string[]>([]);
  const [runError, setRunError] = useState<string | null>(null);

  const remaining = statusQuery.data?.remaining ?? 0;
  const upToDate = statusQuery.isSuccess && remaining === 0 && !running;

  const handleRebuild = async () => {
    if (running || !companyId) return;
    const capturedCompany = companyId;
    setRunning(true);
    setRunError(null);
    setFailed([]);
    setTaxNotZero([]);
    const initialTotal = remaining;
    setTotalCount(initialTotal);
    setDoneCount(0);

    let completed = 0;
    const allFailed: Array<{ number: string; error: string }> = [];
    const allTaxNotZero = new Set<string>();

    try {
      while (true) {
        if (activeCompanyRef.current !== capturedCompany) return;
        const batch = await invoiceSend<RebuildBatchResponse>(
          "POST",
          `${INVOICES_API}/admin/rebuild-issued-pdfs`,
          capturedCompany,
          { limit: 20 },
        );
        if (activeCompanyRef.current !== capturedCompany) return;

        completed += batch.rebuilt;
        setDoneCount(completed);
        if (batch.rebuilt + batch.remaining > initialTotal) {
          setTotalCount(completed + batch.remaining);
        }
        for (const f of batch.failed) allFailed.push(f);
        for (const n of batch.taxNotZero) allTaxNotZero.add(n);
        setFailed([...allFailed]);
        setTaxNotZero([...allTaxNotZero]);

        queryClient.setQueryData<RebuildStatusResponse>(statusKey, { remaining: batch.remaining });

        if (batch.remaining === 0 || batch.rebuilt === 0) break;
      }
    } catch (err) {
      if (activeCompanyRef.current === capturedCompany) {
        setRunError(err instanceof Error ? err.message : t("invoiceCenter.rebuildPdfs.errorFallback"));
      }
    } finally {
      if (activeCompanyRef.current === capturedCompany) {
        setRunning(false);
        void queryClient.invalidateQueries({ queryKey: statusKey });
      }
    }
  };

  return (
    <Card className="mb-6" data-testid="card-rebuild-issued-pdfs">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <FileText className="h-4 w-4 text-muted-foreground" />
          {t("invoiceCenter.rebuildPdfs.title")}
        </CardTitle>
        <CardDescription>
          {t("invoiceCenter.rebuildPdfs.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={running || statusQuery.isLoading || upToDate}
            onClick={() => { void handleRebuild(); }}
            data-testid="button-rebuild-issued-pdfs"
          >
            {running && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t("invoiceCenter.rebuildPdfs.button")}
          </Button>
          {running && (
            <span className="text-sm text-muted-foreground tabular-nums" data-testid="text-rebuild-progress">
              {t("invoiceCenter.rebuildPdfs.progress", { done: doneCount, total: Math.max(totalCount, doneCount) })}
            </span>
          )}
          {upToDate && (
            <span className="inline-flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400" data-testid="text-rebuild-up-to-date">
              <CheckCircle2 className="h-4 w-4" />
              {t("invoiceCenter.rebuildPdfs.upToDate")}
            </span>
          )}
          {!running && statusQuery.isSuccess && remaining > 0 && (
            <span className="text-sm text-muted-foreground tabular-nums" data-testid="text-rebuild-remaining">
              {t("invoiceCenter.rebuildPdfs.remaining", { count: remaining })}
            </span>
          )}
        </div>

        {runError && (
          <p className="text-sm text-destructive" data-testid="text-rebuild-error">{runError}</p>
        )}

        {failed.length > 0 && (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm space-y-1" data-testid="list-rebuild-failed">
            <div className="font-medium text-destructive flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4" />
              {t("invoiceCenter.rebuildPdfs.failedHeading", { count: failed.length })}
            </div>
            <ul className="list-disc pl-5 text-xs space-y-0.5">
              {failed.map((f, i) => (
                <li key={`${f.number}-${i}`}>{f.number}: {f.error}</li>
              ))}
            </ul>
          </div>
        )}

        {taxNotZero.length > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50/80 dark:bg-amber-950/30 p-3 text-sm space-y-1" data-testid="list-rebuild-tax-nonzero">
            <div className="font-medium text-amber-900 dark:text-amber-200">
              {t("invoiceCenter.rebuildPdfs.taxNotZeroHeading")}
            </div>
            <p className="text-xs text-muted-foreground">{taxNotZero.join(", ")}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
