import { useEffect } from "react";
import { useLocation, useParams } from "wouter";
import { Skeleton } from "@/components/ui/skeleton";
import { useProposalHistory } from "@/components/proposals/ProposalHistory";

/**
 * Redirects retired /dashboard/tools/proposals* URLs to the owning customer's
 * Legacy proposals view with that proposal's modal open. Unknown, foreign, or
 * bare list URLs redirect to the customers list (company-scoped).
 */
export default function LegacyProposalRedirect() {
  const { id } = useParams<{ id?: string; versionId?: string }>();
  const [, navigate] = useLocation();
  const query = useProposalHistory(id);

  useEffect(() => {
    if (!id) {
      navigate("/dashboard/customers", { replace: true });
      return;
    }
    if (query.isPending) return;
    if (query.data?.customerId) {
      navigate(
        `/dashboard/customers/${encodeURIComponent(query.data.customerId)}?tab=projects&view=past-proposals&proposal=${encodeURIComponent(query.data.id)}`,
        { replace: true },
      );
      return;
    }
    navigate("/dashboard/customers", { replace: true });
  }, [id, query.isPending, query.data, query.isError, navigate]);

  return (
    <div className="p-6 max-w-3xl mx-auto space-y-3" data-testid="legacy-proposal-redirect">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}
