import { useAuth } from "@/hooks/use-auth";
import { canViewBilling } from "@/lib/billing";
import { useInvoiceCenterFeature } from "@/lib/invoices";
import { useEstimateProjectLedger } from "@/lib/projectBilling";
import { accessRole } from "../../../../../lib/db/src/accessRole";

/**
 * PC4: the Progress card and the project band read the same estimate ledger query as
 * ProjectBillingPanel, behind the same gates (billing access plus the Invoice Center flag).
 */
export function useProjectLedgerGate(estimateId: string | null | undefined) {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const allowed = !!user && canViewBilling(user);
  const feature = useInvoiceCenterFeature(companyId, userId, allowed);
  const enabled = allowed && feature.enabled && !!companyId && !!userId && !!estimateId;
  const query = useEstimateProjectLedger(companyId, userId, estimateId, enabled);
  /** "Update progress" and the Project Center pages are admin and office only. */
  const isOffice = !!user?.activeRole && ["admin", "office"].includes(accessRole(user.activeRole));
  return { enabled, companyId, userId, isOffice, ledger: enabled ? query.data : undefined, query };
}
