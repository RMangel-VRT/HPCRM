import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { pendingInvoicesKey } from "@/lib/billing";
import { companyHeaders } from "@/lib/hardscapeCatalog";
import { useInvoiceList } from "@/lib/invoices";
import { useWaitingInvoiceJobs } from "@/lib/invoiceSources";

/** Both navigation surfaces observe the same scoped queries and calculation. */
export function useInvoicingCounts(companyId: string, userId: string, enabled = true, poll = false) {
  const active = enabled && !!companyId && !!userId;
  const list = useInvoiceList(companyId, userId, active, poll);
  const jobs = useWaitingInvoiceJobs(companyId, userId, active, poll);
  const waiting = useQuery<Array<{ kind?: string }>>({
    queryKey: pendingInvoicesKey(companyId, userId, "all", "waiting"),
    queryFn: async ({ signal }) => (await apiRequest("GET", "/api/pending-invoices?scope=all&view=waiting",
      undefined, { headers: companyHeaders(companyId), signal })).json(),
    enabled: active, staleTime: 30_000, refetchInterval: poll && active ? 60_000 : false,
  });
  const drafts = (list.data ?? []).filter(i => i.status === "draft").length;
  const billing = (Array.isArray(waiting.data) ? waiting.data.filter(r => r.kind !== "stranded").length : 0)
    + (jobs.data?.length ?? 0);
  return { drafts, billing, total: drafts + billing };
}
