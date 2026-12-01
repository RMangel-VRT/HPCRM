import { useTranslation } from "react-i18next";
import { EstimateDiscountRow, type DiscountScope } from "@/components/estimates/EstimateDiscountRow";
import { formatCents } from "@/lib/hardscapeCatalog";
import type { InvoiceDetailDto } from "@/lib/invoices";
import type { EstimateDiscountInput } from "../../../../../lib/db/src/estimateContracts";

/** Totals exactly as the server computed them; the client never recalculates money. */
export function InvoiceTotalsCard({ invoice, editable, onDiscount }: {
  invoice: InvoiceDetailDto; editable: boolean;
  onDiscount: (scope: DiscountScope | "fuel", input: EstimateDiscountInput | null) => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const warnings = invoice.pushReadiness?.warnings ?? [];
  // A revision copies the current remote mirrors, but those still describe the
  // effective predecessor until push. Never present them as the edited total.
  const issuedAmounts = ["issued", "void", "superseded"].includes(invoice.status);
  // The invoice carries the same discount column names as an estimate version, so the row is shared as-is.
  const version = invoice as never;
  const totals = {
    laborDiscountCents: invoice.laborDiscountCents, totalDiscountCents: invoice.totalDiscountCents,
    laborDiscountCapped: false, totalDiscountCapped: false,
    laborDiscountNoLaborLines: warnings.some((w) => w.code === "LABOR_DISCOUNT_NO_LABOR_LINES"),
  } as never;
  return (
    <section className="rounded-md border bg-card" data-testid="card-invoice-totals">
      <div className="ml-auto max-w-sm space-y-2 px-5 py-4">
        <Row label={t("invoiceCenter.totals.subtotal")} value={formatCents(invoice.subtotalCents, lang)} testId="text-invoice-subtotal" />
        <EstimateDiscountRow scope="labor" version={version} totals={totals} editable={editable} lang={lang}
          textPrefix="invoiceCenter.discount" onSave={(input) => onDiscount("labor", input)} />
        <EstimateDiscountRow scope="total" version={version} totals={totals} editable={editable} lang={lang}
          textPrefix="invoiceCenter.discount" onSave={(input) => onDiscount("total", input)} />
        <EstimateDiscountRow scope="total" variant="surcharge"
          version={{ ...invoice, totalDiscountKind: invoice.fuelSurchargeKind, totalDiscountValue: invoice.fuelSurchargeValue,
            totalDiscountLabel: invoice.fuelSurchargeLabel } as never}
          totals={{ totalDiscountCents: invoice.fuelSurchargeCents ?? 0 } as never}
          editable={editable} lang={lang} textPrefix="invoiceCenter.surcharge" onSave={(input) => onDiscount("fuel", input)} />
        <div className="border-t pt-2">
          <Row strong label={t("invoiceCenter.totals.preTax")} value={formatCents(invoice.preTaxTotalCents, lang)} testId="text-invoice-pretax" />
        </div>
        <Row muted={!issuedAmounts || invoice.taxCents == null} label={t("invoiceCenter.totals.tax")} value={!issuedAmounts || invoice.taxCents == null ? "—" : formatCents(invoice.taxCents, lang)} testId="text-invoice-tax" />
        {!issuedAmounts && invoice.supersedesInvoiceId && <p className="text-xs text-muted-foreground">{t("invoiceRevisions.totalsPending")}</p>}
        {issuedAmounts && invoice.totalCents != null && (
          <div className="border-t pt-2">
            <Row strong label={t("invoiceCenter.totals.qboTotal")} value={formatCents(invoice.totalCents, lang)} testId="text-invoice-total" />
          </div>
        )}
      </div>
    </section>
  );
}

function Row({ label, value, strong, muted, testId }: { label: string; value: string; strong?: boolean; muted?: boolean; testId: string }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 text-sm ${strong ? "font-semibold" : ""} ${muted ? "text-muted-foreground" : ""}`}>
      <span className={strong || muted ? "" : "text-muted-foreground"}>{label}</span>
      <span className="tabular-nums" data-testid={testId}>{value}</span>
    </div>
  );
}
