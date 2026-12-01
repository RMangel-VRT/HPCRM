import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { INVOICES_API, invoiceGet, invoiceKeys } from "@/lib/invoices";
import type { InvoiceSourcePanelDto, WaitingInvoiceJobDto } from "@shared/schema";

export type InvoiceSourceKind = "ticket" | "estimate";

/** IC8 query keys: always company + user scoped, under the invoice root so storeInvoiceDetail-style invalidations reach them. */
export const invoiceSourceKeys = {
  waiting: (companyId: string, userId: string) => [...invoiceKeys.all(companyId, userId), "jobs-waiting"] as const,
  source: (companyId: string, userId: string, kind: InvoiceSourceKind, id: string) => [...invoiceKeys.all(companyId, userId), "source", kind, id] as const,
};

export function useWaitingInvoiceJobs(companyId: string, userId: string, enabled = true, poll = false) {
  return useQuery<WaitingInvoiceJobDto[]>({
    queryKey: invoiceSourceKeys.waiting(companyId, userId),
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/jobs/waiting`, companyId, signal),
    enabled: enabled && !!companyId && !!userId,
    refetchInterval: poll && enabled ? 60_000 : false,
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

export function useInvoiceSourcePanel(companyId: string, userId: string, kind: InvoiceSourceKind, id: string, enabled = true, awaitingDraft = false) {
  return useQuery<InvoiceSourcePanelDto>({
    queryKey: invoiceSourceKeys.source(companyId, userId, kind, id),
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/sources/${kind}/${encodeURIComponent(id)}`, companyId, signal),
    enabled: enabled && !!companyId && !!userId && !!id,
    staleTime: 15_000,
    refetchInterval: q => awaitingDraft && q.state.status !== "error"
      && !q.state.data?.invoices.some(i => i.status === "draft" || i.status === "issued") ? 1500 : false,
    retry: false,
  });
}

export function invalidateInvoiceSources(companyId: string, userId: string) {
  void queryClient.invalidateQueries({ queryKey: [...invoiceKeys.all(companyId, userId), "change-orders"] });
  void queryClient.invalidateQueries({ queryKey: [...invoiceKeys.all(companyId, userId), "source"] });
  void queryClient.invalidateQueries({ queryKey: invoiceSourceKeys.waiting(companyId, userId) });
}

/**
 * Splits free text into plain and dollar-figure pieces for highlighting.
 * Display only: nothing is parsed into a price.
 */
const DOLLAR_RE = /\$\s?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?:\s?k\b)?/gi;
export function splitDollarFigures(text: string): { text: string; dollar: boolean }[] {
  const out: { text: string; dollar: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(DOLLAR_RE)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ text: text.slice(last, i), dollar: false });
    out.push({ text: m[0], dollar: true });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), dollar: false });
  return out;
}

/** Sections in first-appearance order when any line carries a section label; null means category grouping. */
export function sectionNames(lines: { sectionLabel?: string | null; displayOrder: number }[]): string[] | null {
  if (!lines.some((l) => l.sectionLabel)) return null;
  const names: string[] = [];
  for (const l of [...lines].sort((a, b) => a.displayOrder - b.displayOrder)) {
    const n = l.sectionLabel || "";
    if (n && !names.includes(n)) names.push(n);
  }
  return names;
}

/** Quoted price shows only on invoice-required work that isn't priced by an accepted estimate. */
export function quotedPriceMode(billingBehavior: string | null | undefined, acceptedEstimate: { number: string } | null | undefined): "hidden" | "estimate" | "editable" {
  if (billingBehavior !== "invoice_required") return "hidden";
  return acceptedEstimate ? "estimate" : "editable";
}
