import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { FileText } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { accessRole } from "../../../../../lib/db/src/accessRole";
import { useCompanyGuard, useInvoiceCenterFeature } from "@/lib/invoices";
import { INVOICING_STATEMENTS_PATH, statementErrorMessage, statementKeys, statementRequests } from "@/lib/statements";

/** Customer billing: opt in to a monthly bank statement. Admin/office only, Invoice Center gated. */
export function StatementSettingCard({ customerId }: { customerId: string }) {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const owner = !!user && (accessRole(user.activeRole ?? "") === "admin" || accessRole(user.activeRole ?? "") === "office");
  const feature = useInvoiceCenterFeature(companyId, userId, owner);
  if (!owner || !feature.enabled || !customerId) return null;
  return <SettingInner key={`${companyId}:${userId}:${customerId}`} companyId={companyId} userId={userId} customerId={customerId} />;
}

function SettingInner({ companyId, userId, customerId }: { companyId: string; userId: string; customerId: string }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const same = useCompanyGuard(companyId);
  const key = statementKeys.setting(companyId, userId, customerId);
  const q = useQuery<{ enabled: boolean }>({ queryKey: key, queryFn: () => statementRequests.setting(companyId, customerId), staleTime: 30_000 });
  const [saving, setSaving] = useState(false);

  async function save(enabled: boolean) {
    const captured = companyId;
    setSaving(true);
    try {
      const r = await statementRequests.saveSetting(captured, customerId, enabled);
      if (!same(captured)) return;
      queryClient.setQueryData(key, r);
      void queryClient.invalidateQueries({ queryKey: statementKeys.customers(captured, userId) });
      toast({ title: r.enabled ? t("statements.setting.on") : t("statements.setting.off") });
    } catch (e) {
      if (same(captured)) toast({ title: t("statements.setting.failed"), description: statementErrorMessage(e, t), variant: "destructive" });
    } finally {
      if (same(captured)) setSaving(false);
    }
  }

  return (
    <div className="flex items-start gap-3 rounded-md border bg-card px-3 py-2.5" data-testid="card-statement-setting">
      <FileText aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(var(--rail-active-icon))]" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium" id="statement-setting-label">{t("statements.setting.title")}</p>
        <p className="text-xs text-muted-foreground">{t("statements.setting.body")}</p>
        {q.data?.enabled && <Link href={INVOICING_STATEMENTS_PATH} className="text-xs text-primary underline" data-testid="link-statements">{t("statements.setting.open")}</Link>}
        {q.isError && (
          <p role="alert" className="mt-1 flex items-center gap-2 text-xs text-destructive" data-testid="error-statement-setting">
            {statementErrorMessage(q.error, t)}
            <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => void q.refetch()}>{t("statements.retry")}</Button>
          </p>
        )}
      </div>
      {q.isLoading ? <Skeleton className="h-5 w-9" /> : !q.isError && (
        <Switch checked={!!q.data?.enabled} disabled={saving} onCheckedChange={(v) => void save(v)}
          aria-labelledby="statement-setting-label" data-testid="switch-statement-setting" />
      )}
    </div>
  );
}
