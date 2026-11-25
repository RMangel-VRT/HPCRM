import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { firstProblemKey, type InvoiceListItemDto } from "@/lib/invoices";

type Tone = "ok" | "warn" | "muted" | "info";
const TONES: Record<Tone, string> = {
  ok: "border-[hsl(var(--success)/0.35)] bg-[hsl(var(--success)/0.1)] text-[hsl(var(--success))]",
  warn: "border-[hsl(var(--est-warn)/0.35)] bg-[hsl(var(--est-warn-bg))] text-[hsl(var(--est-warn))]",
  muted: "border-border bg-muted text-muted-foreground",
  info: "border-[color:var(--ts-active)]/30 bg-[color-mix(in_srgb,var(--ts-active)_12%,transparent)] text-[color:var(--ts-active)]",
};

export function Pill({ tone, children, testId }: { tone: Tone; children: React.ReactNode; testId?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-[11px] font-medium leading-[18px]", TONES[tone])} data-testid={testId}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />
      {children}
    </span>
  );
}

/** Draft pill reads "Ready to push" or the first blocking problem, as in the mockup. */
export function InvoiceStatusPill({ invoice }: { invoice: Pick<InvoiceListItemDto, "id" | "status" | "paymentState" | "pushReadiness"> }) {
  const { t } = useTranslation();
  const testId = `status-invoice-${invoice.id}`;
  if (invoice.status === "draft") {
    const key = firstProblemKey(invoice.pushReadiness?.problems ?? []);
    return key ? <Pill tone="warn" testId={testId}>{t(key)}</Pill> : <Pill tone="ok" testId={testId}>{t("invoiceCenter.status.ready")}</Pill>;
  }
  if (invoice.status === "issued") {
    return invoice.paymentState === "paid"
      ? <Pill tone="ok" testId={testId}>{t("invoiceCenter.status.paid")}</Pill>
      : <Pill tone="info" testId={testId}>{t("invoiceCenter.status.inQuickBooks")}</Pill>;
  }
  return <Pill tone="muted" testId={testId}>{t(`invoiceCenter.status.${invoice.status}`)}</Pill>;
}
