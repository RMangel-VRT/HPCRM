import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { ESTIMATES_API, sendEstimate } from "@/lib/estimateBuilder";
import { projectCenterEstimateHref } from "@/lib/ticketListReturn";
import CustomerSearchInput from "@/components/CustomerSearchInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export interface NewEstimateDialogProps {
  open: boolean;
  onClose: () => void;
  companyId: string;
  scope: string;
  returnUrl?: string | null;
}

export function NewEstimateDialog({ open, onClose, companyId, scope, returnUrl }: NewEstimateDialogProps) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const [title, setTitle] = useState("");
  const [errors, setErrors] = useState<{ customer?: string; title?: string; form?: string }>({});
  const scopeRef = useRef(scope);
  useEffect(() => { scopeRef.current = scope; return () => { scopeRef.current = ""; }; }, [scope]);
  useEffect(() => { if (open) { setCustomer(null); setTitle(""); setErrors({}); } }, [open]);

  const create = useMutation({
    mutationFn: (v: { customerId: string; title: string; scope: string }) =>
      sendEstimate("POST", ESTIMATES_API, companyId, { customerId: v.customerId, title: v.title }),
    onSuccess: (d, v) => {
      qc.invalidateQueries({ queryKey: [ESTIMATES_API, "list"] });
      if (v.scope !== scopeRef.current) return;
      onClose();
      setLocation(projectCenterEstimateHref(d.id, returnUrl));
    },
    onError: (_err, v) => { if (v.scope === scopeRef.current) setErrors({ form: t("estimateBuilder.createFailed") }); },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: typeof errors = {};
    if (!customer) errs.customer = t("estimateBuilder.errCustomer");
    if (!title.trim()) errs.title = t("estimateBuilder.errTitle");
    setErrors(errs);
    if (Object.keys(errs).length || !customer) return;
    create.mutate({ customerId: customer.id, title: title.trim(), scope });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="dialog-new-estimate">
        <DialogHeader>
          <DialogTitle>{t("estimateBuilder.newTitle")}</DialogTitle>
          <DialogDescription>{t("estimateBuilder.newBody")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="grid gap-4">
          <div className="grid gap-1.5">
            <Label>{t("estimateBuilder.customer")}</Label>
            <CustomerSearchInput
              onSelect={(c) => setCustomer(c.id ? { id: c.id, name: c.name } : null)}
              selectedId={customer?.id}
              selectedCustomerName={customer?.name ?? ""}
              placeholder={t("estimateBuilder.customerPlaceholder")}
              testId="input-estimate-customer"
              expectedCompanyId={companyId}
              requestScope={scope}
            />
            {errors.customer && <p className="text-xs font-medium text-destructive" data-testid="error-customer">{errors.customer}</p>}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="est-new-title">{t("estimateBuilder.title")}</Label>
            <Input
              id="est-new-title"
              value={title}
              maxLength={500}
              onChange={(e) => setTitle(e.target.value)}
              aria-invalid={!!errors.title}
              data-testid="input-estimate-title"
            />
            {errors.title && <p className="text-xs font-medium text-destructive" data-testid="error-title">{errors.title}</p>}
          </div>
          {errors.form && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="error-form">{errors.form}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} data-testid="button-cancel-new">{t("estimateBuilder.cancel")}</Button>
            <Button type="submit" disabled={create.isPending} data-testid="button-create-estimate">
              {create.isPending ? t("estimateBuilder.creating") : t("estimateBuilder.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
