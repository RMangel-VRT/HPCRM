import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import CustomerSearchInput from "@/components/CustomerSearchInput";
import type { InvoiceDetailDto } from "@/lib/invoices";
import type { PatchInvoiceInput } from "@shared/schema";

type Field = "workLocationLabel" | "workLocationDescription" | "txnDate" | "poNumber" | "memo";
const FIELDS: Field[] = ["workLocationLabel", "workLocationDescription", "txnDate", "poNumber", "memo"];
type SaveState = "idle" | "saving" | "saved" | "error";

const label = "mb-1 block text-xs font-medium text-muted-foreground";

/** Header fields that save on blur. Local text is initialised once per invoice so refetches never clobber typing. */
export function InvoiceDetailsCard({ invoice, editable, companyId, userId, onPatch }: {
  invoice: InvoiceDetailDto; editable: boolean; companyId: string; userId: string;
  onPatch: (patch: PatchInvoiceInput) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<Field, string>>(() => pick(invoice));
  const [state, setState] = useState<SaveState>("idle");
  const [changingCustomer, setChangingCustomer] = useState(false);
  const initFor = useRef(invoice.id);
  useEffect(() => {
    if (initFor.current !== invoice.id) { initFor.current = invoice.id; setValues(pick(invoice)); setState("idle"); }
  }, [invoice]);

  async function save(field: Field) {
    const raw = values[field];
    const next = field === "txnDate" ? (raw || null) : (raw.trim() === "" ? null : raw.trim());
    const current = invoice[field] ?? null;
    if (next === current) return;
    setState("saving");
    const ok = await onPatch({ [field]: next } as PatchInvoiceInput);
    setState(ok ? "saved" : "error");
    if (!ok) setValues((v) => ({ ...v, [field]: current ?? "" }));
  }
  const bind = (field: Field) => ({
    value: values[field], disabled: !editable || (field === "txnDate" && !!invoice.supersedesInvoiceId),
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [field]: e.target.value })),
    onBlur: () => { void save(field); },
  });
  const canChangeCustomer = editable && !invoice.supersedesInvoiceId && invoice.lines.length === 0;

  return (
    <section className="rounded-md border bg-card" data-testid="card-invoice-details">
      <div className="flex items-center justify-between border-b px-5 py-3">
        <h2 className="text-sm font-semibold">{t("invoiceCenter.details.title")}</h2>
        <span aria-live="polite" className="text-xs text-muted-foreground" data-testid="text-details-save-state">
          {state === "saving" ? t("invoiceCenter.saving") : state === "saved" ? t("invoiceCenter.saved") : state === "error" ? <span className="text-destructive">{t("invoiceCenter.notSaved")}</span> : null}
        </span>
      </div>
      <div className="grid gap-4 p-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <span className={label}>{t("invoiceCenter.details.billTo")}</span>
          {changingCustomer && canChangeCustomer ? (
            <div className="space-y-1">
              <CustomerSearchInput mode="any" expectedCompanyId={companyId} requestScope={`${userId}|${companyId}`} testId="input-change-customer"
                placeholder={t("invoiceCenter.newDialog.customerPlaceholder")}
                onSelect={async (c) => { setState("saving"); const ok = await onPatch({ customerId: c.id }); setState(ok ? "saved" : "error"); if (ok) setChangingCustomer(false); }} />
              <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => setChangingCustomer(false)} data-testid="button-change-customer-cancel">{t("common.cancel")}</button>
            </div>
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-medium" data-testid="text-bill-to">{invoice.customerName}</span>
              {canChangeCustomer && <button type="button" onClick={() => setChangingCustomer(true)} className="text-xs font-medium text-[hsl(var(--rail-heading))] hover:underline" data-testid="button-change-customer">{t("invoiceCenter.details.changeCustomer")}</button>}
            </div>
          )}
          {invoice.billsThrough && !changingCustomer && (
            <p className="mt-0.5 text-xs text-muted-foreground" data-testid="text-bills-through">{t("invoiceCenter.details.billsThrough", { name: invoice.billsThrough.name })}</p>
          )}
          <p className="mt-0.5 text-xs text-muted-foreground">{t("invoiceCenter.details.billToHint")}</p>
        </div>
        {invoice.sourceJob ? (
          <div className="space-y-1 sm:col-span-2" data-testid="work-location-from-job">
            <span className={label}>{t("invoiceCenter.details.workLocation")}</span>
            <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="font-medium" data-testid="text-work-location-label">{invoice.workLocationLabel || invoice.propertyAddress || "—"}</span>
              {invoice.workLocationDescription && <span className="text-muted-foreground" data-testid="text-work-location-description">{invoice.workLocationLabel?.trim() ? "· " : ""}{invoice.workLocationDescription}</span>}
              <span className="rounded-sm bg-muted px-1.5 py-px text-[11px] text-muted-foreground" data-testid="chip-location-from-job">{t("invoiceCenter.ic8.fromJob")}</span>
            </div>
            <p className="text-xs text-muted-foreground">{t("invoiceCenter.ic8.fromJobHint")}</p>
          </div>
        ) : (
        <div className="space-y-1.5 sm:col-span-2">
            <label htmlFor="inv-wl-label" className={label}>{t("invoiceCenter.details.workLocation")}</label>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <Input id="inv-wl-label" {...bind("workLocationLabel")} maxLength={500} placeholder={invoice.propertyAddress || t("invoiceCenter.details.workLocationLabel")}
                aria-label={t("invoiceCenter.details.workLocationLabel")} data-testid="input-work-location-label" />
              <Input {...bind("workLocationDescription")} placeholder={invoice.propertyAddress ? t("invoiceCenter.details.workLocationFallback", { address: invoice.propertyAddress }) : t("invoiceCenter.details.workLocationDetails")}
                aria-label={t("invoiceCenter.details.workLocationDetails")} data-testid="input-work-location-description" />
            </div>
          </div>
        )}
        <div>
          <label htmlFor="inv-date" className={label}>{t("invoiceCenter.details.invoiceDate")}</label>
          <Input id="inv-date" type="date" {...bind("txnDate")} data-testid="input-invoice-date" />
          {!values.txnDate && <p className="mt-0.5 text-xs text-muted-foreground">{t("invoiceCenter.details.dateHint")}</p>}
        </div>
        <div>
          <label htmlFor="inv-po" className={label}>{t("invoiceCenter.details.po")}</label>
          <Input id="inv-po" {...bind("poNumber")} placeholder={t("invoiceCenter.optional")} data-testid="input-po-number" />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="inv-memo" className={label}>{t("invoiceCenter.details.memo")}</label>
          <Textarea id="inv-memo" rows={2} {...bind("memo")} placeholder={t("invoiceCenter.details.memoHint")} data-testid="input-memo" />
        </div>
      </div>
    </section>
  );
}

function pick(i: InvoiceDetailDto): Record<Field, string> {
  return Object.fromEntries(FIELDS.map((f) => [f, (i[f] as string | null) ?? ""])) as Record<Field, string>;
}
