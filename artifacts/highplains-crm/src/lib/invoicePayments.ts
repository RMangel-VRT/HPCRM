import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { InvoicePaymentPullDto } from "@shared/schema";
import { queryClient } from "./queryClient";
import { INVOICES_API, invoiceGet, invoiceSend, invoiceKeys, useCompanyGuard } from "./invoices";

/** Opening these views requests a stale-only pull; status polling never starts
 * work. A completed pull refreshes all company/user invoice lists and details. */
export function useInvoicePayments(companyId: string, userId: string, enabled: boolean) {
  const key = [INVOICES_API, companyId, userId, "payments"] as const;
  const sameCompany = useCompanyGuard(companyId);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const last = useRef<string | null | undefined>(undefined);
  const q = useQuery<InvoicePaymentPullDto>({
    queryKey: key, enabled,
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/payments/status`, companyId, signal),
    refetchOnMount: "always", retry: false,
    refetchInterval: query => query.state.data?.running ? 1500 : 60_000,
  });
  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: invoiceKeys.all(companyId, userId),
      predicate: query => ["list", "detail", "events"].includes(String(query.queryKey[3])) });
  }
  useEffect(() => {
    if (!enabled) return;
    let mounted = true;
    void invoiceSend<InvoicePaymentPullDto>("POST", `${INVOICES_API}/payments/refresh`, companyId, { force: false })
      .then(data => { if (mounted && sameCompany(companyId)) queryClient.setQueryData(key, data); })
      .catch(e => { if (mounted && sameCompany(companyId)) setError(e); });
    return () => { mounted = false; };
  }, [companyId, userId, enabled]);
  useEffect(() => {
    const time = q.data?.lastCheckedAt;
    if (time && time !== last.current) { last.current = time; invalidate(); }
  }, [q.data?.lastCheckedAt]);
  async function checkNow() {
    setChecking(true); setError(null);
    try {
      const data = await invoiceSend<InvoicePaymentPullDto>("POST", `${INVOICES_API}/payments/refresh`, companyId, { force: true });
      if (!sameCompany(companyId)) return;
      queryClient.setQueryData(key, data); invalidate();
      if (data.skipped) setError(new Error('409: {"error":"QBO_NOT_CONNECTED"}'));
    } catch (e) { if (sameCompany(companyId)) setError(e); }
    finally { if (sameCompany(companyId)) setChecking(false); }
  }
  return { ...q, checking: checking || q.data?.running === true, error: error ?? q.error, checkNow };
}
export function coloradoToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export function invoiceOverdue(dueDate: string | null, payment: string, now = new Date()) {
  return !!dueDate && !["paid", "voided_in_qbo"].includes(payment) && dueDate < coloradoToday(now);
}
