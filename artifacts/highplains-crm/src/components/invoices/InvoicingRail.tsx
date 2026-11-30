import type { JSX, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { SectionRail, SectionRailLayout, type RailSection } from "@/components/nav/SectionRail";
import { apiRequest } from "@/lib/queryClient";
import { pendingInvoicesKey } from "@/lib/billing";
import { companyHeaders } from "@/lib/hardscapeCatalog";
import { INVOICING_STATEMENTS_PATH } from "@/lib/statements";
import { useWaitingInvoiceJobs } from "@/lib/invoiceSources";
import {
  INVOICING_BASE, INVOICING_DRAFTS_PATH, INVOICING_MONTHLY_RUN_PATH, INVOICING_IN_QBO_PATH, INVOICING_PAID_PATH, INVOICING_QBO_REVIEW_PATH, useInvoiceList,
} from "@/lib/invoices";

export type InvoicingRailKey = "to_invoice" | "drafts" | "in_quickbooks" | "paid" | "quickbooks_review" | "monthly_run" | "statements";

export function invoicingRailSections(t: (k: string) => string, counts: { drafts: number; billing: number }): RailSection[] {
  return [
    { items: [
      { key: "to_invoice", label: t("invoiceCenter.rail.toInvoice"), href: INVOICING_BASE, badge: counts.drafts + counts.billing || undefined },
      { key: "drafts", label: t("invoiceCenter.rail.drafts"), href: INVOICING_DRAFTS_PATH, badge: counts.drafts || undefined },
      { key: "in_quickbooks", label: t("invoiceCenter.rail.inQuickBooks"), href: INVOICING_IN_QBO_PATH },
      { key: "paid", label: t("invoiceCenter.rail.paid"), href: INVOICING_PAID_PATH },
    ] },
    { label: t("invoiceCenter.rail.runs"), items: [
      { key: "monthly_run", label: t("invoiceCenter.rail.monthlyRun"), href: INVOICING_MONTHLY_RUN_PATH },
      { key: "statements", label: t("invoiceCenter.rail.statements"), href: INVOICING_STATEMENTS_PATH },
    ] },
    { label: t("invoiceCenter.rail.setup"), items: [
      { key: "quickbooks_review", label: t("invoiceCenter.rail.qboReview"), href: INVOICING_QBO_REVIEW_PATH },
    ] },
  ];
}

export function InvoicingRail({ activeKey, companyId, userId }: { activeKey: InvoicingRailKey; companyId: string; userId: string }): JSX.Element {
  const { t } = useTranslation();
  const list = useInvoiceList(companyId, userId);
  // Legacy holders and new missing drafts are separate; sourced jobs with an
  // existing draft must not be counted a second time.
  const jobs = useWaitingInvoiceJobs(companyId, userId);
  const waiting = useQuery<Array<{ kind?: string }>>({
    queryKey: pendingInvoicesKey(companyId, userId, "all", "waiting"),
    queryFn: async ({ signal }) => (await apiRequest("GET", "/api/pending-invoices?scope=all&view=waiting", undefined, { headers: companyHeaders(companyId), signal })).json(),
    enabled: !!companyId,
  });
  const drafts = (list.data ?? []).filter((i) => i.status === "draft").length;
  return (
    <SectionRail
      title={t("invoiceCenter.title")}
      ariaLabel={t("invoiceCenter.rail.label")}
      activeKey={activeKey}
      sections={invoicingRailSections(t, { drafts, billing:
        (Array.isArray(waiting.data) ? waiting.data.filter(r => r.kind !== "stranded").length : 0) + (jobs.data?.length ?? 0) })}
    />
  );
}

export function InvoicingLayout(props: { activeKey: InvoicingRailKey; companyId: string; userId: string; children: ReactNode }): JSX.Element {
  return (
    <SectionRailLayout rail={<InvoicingRail activeKey={props.activeKey} companyId={props.companyId} userId={props.userId} />}>
      {props.children}
    </SectionRailLayout>
  );
}
