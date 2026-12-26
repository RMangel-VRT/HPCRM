import { useQuery } from "@tanstack/react-query";
import { MONTHLY_RUN_API, invoiceGet, monthlyRunKeys } from "@/lib/invoices";
import type { UnbilledContractDto } from "@shared/schema";

/** Contract payments not on an invoice, shared by the monthly page, To invoice and the side menu. */
export function useUnbilledContracts(companyId: string, userId: string) {
  return useQuery<UnbilledContractDto>({
    queryKey: monthlyRunKeys.unbilled(companyId, userId),
    queryFn: ({ signal }) => invoiceGet(`${MONTHLY_RUN_API}/unbilled`, companyId, signal),
    enabled: !!companyId && !!userId,
    staleTime: 30_000,
    refetchOnMount: "always",
  });
}
