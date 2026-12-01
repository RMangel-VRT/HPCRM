import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";

/** CI1: read-only billing schedule findings. The server never repairs anything from this list. */
export const INTEGRITY_API = "/api/contract-center/integrity";
export type IntegrityKind = "outside_window" | "schedule_conflict" | "worked_excluded" | "gap" | "missing_payments";
export const INTEGRITY_KINDS: IntegrityKind[] = ["worked_excluded", "schedule_conflict", "outside_window", "gap", "missing_payments"];
export interface IntegrityItem {
  id: string; kind: IntegrityKind;
  agreementId: string; termId: string; customerId: string; customerName: string; seasonLabel: string;
  startDate: string; endDate: string;
  component?: string; month?: string; excluded?: boolean; warning?: boolean;
  otherTermId?: string; otherSeasonLabel?: string; fromDate?: string; toDate?: string;
}
export interface IntegrityResponse { companyDay: string; count: number; items: IntegrityItem[] }

/** Company- and user-scoped so a company switch never shows another company's findings. */
export const integrityKey = (companyId: string, userId: string) => [INTEGRITY_API, companyId, userId] as const;

export function useContractIntegrity(companyId: string | null | undefined, userId: string | null | undefined, enabled = true) {
  return useQuery<IntegrityResponse>({
    queryKey: integrityKey(companyId ?? "", userId ?? ""),
    enabled: enabled && !!companyId && !!userId,
    retry: false, staleTime: 30_000, refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => (await apiRequest("GET", INTEGRITY_API, undefined, { headers: { "X-Company-Id": companyId! }, signal })).json(),
  });
}

/** Same season link convention the monthly run uses (`#term-<id>`). */
export const seasonPath = (i: { agreementId: string; termId: string }) =>
  `/dashboard/contracts/${encodeURIComponent(i.agreementId)}#term-${encodeURIComponent(i.termId)}`;

/** Findings that concern one season (as either side of a collision). */
export const findingsForTerm = (data: IntegrityResponse | undefined, termId: string) =>
  (data?.items ?? []).filter(i => i.termId === termId || i.otherTermId === termId);
