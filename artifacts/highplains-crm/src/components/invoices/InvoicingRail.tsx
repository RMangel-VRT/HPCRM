import type { JSX, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SectionRail, SectionRailLayout, type RailSection } from "@/components/nav/SectionRail";
import { useInvoicingCounts } from "@/hooks/use-invoicing-counts";
import { useUnbilledContracts } from "@/hooks/use-unbilled-contracts";
import { INVOICING_STATEMENTS_PATH } from "@/lib/statements";
import {
  INVOICING_BASE, INVOICING_DRAFTS_PATH, INVOICING_MONTHLY_RUN_PATH, INVOICING_IN_QBO_PATH, INVOICING_PAID_PATH, INVOICING_QBO_REVIEW_PATH, INVOICING_REVENUE_BY_TRADE_PATH, INVOICING_TIE_OUT_PATH,
} from "@/lib/invoices";

export type InvoicingRailKey = "to_invoice" | "drafts" | "in_quickbooks" | "paid" | "quickbooks_review" | "monthly_run" | "statements" | "revenue_by_trade" | "tie_out";

export function invoicingRailSections(t: (k: string) => string, counts: { drafts: number; billing: number; unbilled?: number }): RailSection[] {
  return [
    { items: [
      { key: "to_invoice", label: t("invoiceCenter.rail.toInvoice"), href: INVOICING_BASE, badge: counts.drafts + counts.billing || undefined },
      { key: "drafts", label: t("invoiceCenter.rail.drafts"), href: INVOICING_DRAFTS_PATH, badge: counts.drafts || undefined },
      { key: "in_quickbooks", label: t("invoiceCenter.rail.inQuickBooks"), href: INVOICING_IN_QBO_PATH },
      { key: "paid", label: t("invoiceCenter.rail.paid"), href: INVOICING_PAID_PATH },
    ] },
    { label: t("invoiceCenter.rail.runs"), items: [
      { key: "monthly_run", label: t("invoiceCenter.rail.monthlyRun"), href: INVOICING_MONTHLY_RUN_PATH, badge: counts.unbilled || undefined },
      { key: "statements", label: t("invoiceCenter.rail.statements"), href: INVOICING_STATEMENTS_PATH },
    ] },
    { label: t("invoiceCenter.rail.reports"), items: [
      { key: "revenue_by_trade", label: t("invoiceCenter.rail.revenueByTrade"), href: INVOICING_REVENUE_BY_TRADE_PATH },
      { key: "tie_out", label: t("invoiceCenter.rail.tieOut"), href: INVOICING_TIE_OUT_PATH },
    ] },
    { label: t("invoiceCenter.rail.setup"), items: [
      { key: "quickbooks_review", label: t("invoiceCenter.rail.qboReview"), href: INVOICING_QBO_REVIEW_PATH },
    ] },
  ];
}

export function InvoicingRail({ activeKey, companyId, userId }: { activeKey: InvoicingRailKey; companyId: string; userId: string }): JSX.Element {
  const { t } = useTranslation();
  const counts = useInvoicingCounts(companyId, userId);
  const unbilled = useUnbilledContracts(companyId, userId).data?.count;
  return (
    <SectionRail
      title={t("invoiceCenter.title")}
      ariaLabel={t("invoiceCenter.rail.label")}
      activeKey={activeKey}
      sections={invoicingRailSections(t, { ...counts, unbilled })}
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
