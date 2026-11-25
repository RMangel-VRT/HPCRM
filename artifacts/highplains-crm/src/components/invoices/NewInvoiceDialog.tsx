import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import CustomerSearchInput from "@/components/CustomerSearchInput";
import { cn } from "@/lib/utils";
import {
  INVOICES_API, invoiceEditorPath, invoiceErrorMessage, invoiceSend, storeInvoiceDetail, useCompanyGuard, type InvoiceDetailDto,
} from "@/lib/invoices";
import type { InvoicePrefix } from "@shared/schema";

const TYPES: InvoicePrefix[] = ["PR", "MA", "SN"];

export function NewInvoiceDialog({ open, onOpenChange, companyId, userId }: {
  open: boolean; onOpenChange: (open: boolean) => void; companyId: string; userId: string;
}) {
  const { t } = useTranslation();
  const [, navigate] = useLocation();
  const sameCompany = useCompanyGuard(companyId);
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const [prefix, setPrefix] = useState<InvoicePrefix>("PR");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function reset() { setCustomer(null); setPrefix("PR"); setTitle(""); setError(null); setSaving(false); }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!customer) { setError(t("invoiceCenter.newDialog.needCustomer")); return; }
    if (!title.trim()) { setError(t("invoiceCenter.newDialog.needTitle")); return; }
    setSaving(true); setError(null);
    const captured = companyId;
    try {
      const detail = await invoiceSend<InvoiceDetailDto>("POST", INVOICES_API, captured, {
        customerId: customer.id, prefix, kind: "standalone", title: title.trim(),
      });
      if (!sameCompany(captured)) return;
      storeInvoiceDetail(captured, userId, detail);
      onOpenChange(false); reset();
      navigate(invoiceEditorPath(detail.id));
    } catch (err) {
      if (!sameCompany(captured)) return;
      setError(invoiceErrorMessage(err, t, prefix));
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) reset(); }}>
      <DialogContent className="max-w-md" data-testid="dialog-new-invoice">
        <DialogHeader>
          <DialogTitle>{t("invoiceCenter.newDialog.title")}</DialogTitle>
          <DialogDescription>{t("invoiceCenter.newDialog.desc")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label>{t("invoiceCenter.newDialog.customer")}</Label>
            <CustomerSearchInput mode="any" expectedCompanyId={companyId} requestScope={`${userId}|${companyId}`}
              selectedId={customer?.id} selectedCustomerName={customer?.name}
              onSelect={(c) => { setCustomer({ id: c.id, name: c.name }); setError(null); }}
              placeholder={t("invoiceCenter.newDialog.customerPlaceholder")} testId="input-new-invoice-customer" />
          </div>
          <div className="space-y-1.5">
            <Label id="new-invoice-type">{t("invoiceCenter.newDialog.type")}</Label>
            <div role="radiogroup" aria-labelledby="new-invoice-type" className="grid grid-cols-3 rounded-md border bg-muted/50 p-0.5">
              {TYPES.map((p) => (
                <button key={p} type="button" role="radio" aria-checked={prefix === p} onClick={() => setPrefix(p)}
                  className={cn("rounded px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    prefix === p ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
                  data-testid={`toggle-invoice-type-${p}`}>
                  {t(`invoiceCenter.typeOption.${p}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-invoice-title">{t("invoiceCenter.newDialog.titleLabel")}</Label>
            <Input id="new-invoice-title" value={title} maxLength={500} onChange={(e) => { setTitle(e.target.value); setError(null); }}
              placeholder={t("invoiceCenter.newDialog.titlePlaceholder")} data-testid="input-new-invoice-title" />
          </div>
          {error && <p role="alert" className="text-sm text-destructive" data-testid="text-new-invoice-error">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="button-new-invoice-cancel">{t("common.cancel")}</Button>
            <Button type="submit" disabled={saving} data-testid="button-new-invoice-create">
              {saving ? t("invoiceCenter.newDialog.creating") : t("invoiceCenter.newDialog.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
