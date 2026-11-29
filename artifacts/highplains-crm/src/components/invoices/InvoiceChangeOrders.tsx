import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "wouter";
import type { InvoiceChangeOrderDto, InvoiceDetailDto } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { formatCents } from "@/lib/hardscapeCatalog";
import { builderPath } from "@/lib/estimateBuilder";
import { INVOICES_API, invoiceKeys, invoiceGet, invoiceSend, invoiceEditorPath, storeInvoiceDetail,
  useCompanyGuard, invoiceErrorMessage } from "@/lib/invoices";
import { invalidateInvoiceSources } from "@/lib/invoiceSources";

export function ChangeOrderNotice({ change, companyId, userId }: { change: InvoiceChangeOrderDto | null | undefined; companyId: string; userId: string }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const sameCompany = useCompanyGuard(companyId);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  if (!change || change.differenceCents === 0) return null;
  const positive = change.differenceCents > 0;
  const canRevise = (user?.accessRole ?? user?.activeRole) === "admin" || (user?.accessRole ?? user?.activeRole) === "office";
  async function create() {
    if (!change || busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      const detail = await invoiceSend<InvoiceDetailDto>("POST", positive
        ? `${INVOICES_API}/estimates/${encodeURIComponent(change.estimateId)}/supplement`
        : `${INVOICES_API}/${encodeURIComponent(change.reviseInvoice!.id)}/revise`,
      companyId, positive ? { versionId: change.versionId } : {});
      if (!sameCompany(companyId)) return;
      storeInvoiceDetail(companyId, userId, detail);
      invalidateInvoiceSources(companyId, userId);
      navigate(invoiceEditorPath(detail.id));
    } catch (error) {
      if (!sameCompany(companyId)) return;
      invalidateInvoiceSources(companyId, userId);
      toast({ title: invoiceErrorMessage(error, t), variant: "destructive" });
    } finally {
      busyRef.current = false;
      if (sameCompany(companyId)) setBusy(false);
    }
  }
  return <div className="space-y-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-sm" data-testid={`change-order-${change.estimateId}`}>
    <p>{t(positive ? "invoiceCenter.ic10.positive" : "invoiceCenter.ic10.negative", {
      number: change.estimateNumber, version: change.version, amount: formatCents(Math.abs(change.differenceCents), i18n.language),
    })}</p>
    {positive ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void create()} data-testid="button-create-supplement">
      {t("invoiceCenter.ic10.create")}</Button>
      : change.reviseInvoice && canRevise ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void create()} data-testid="button-revise-change-order">
        {t("invoiceCenter.ic10.revise", { number: change.reviseInvoice.number })}</Button>
        : <p className="text-muted-foreground" data-testid="text-credit-guidance">{t("invoiceCenter.ic10.credit")}</p>}
  </div>;
}

export function ChangeOrdersSection({ companyId, userId }: { companyId: string; userId: string }) {
  const { t } = useTranslation();
  const q = useQuery<InvoiceChangeOrderDto[]>({
    queryKey: [...invoiceKeys.all(companyId, userId), "change-orders"],
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/change-orders`, companyId, signal),
    staleTime: 15_000,
  });
  const changes = (q.data ?? []).filter(c => c.differenceCents !== 0);
  if (q.isSuccess && !changes.length) return null;
  return <section className="rounded-md border bg-card" data-testid="section-change-orders">
    <h2 className="border-b px-4 py-3 text-sm font-semibold">{t("invoiceCenter.ic10.title")}</h2>
    <div className="space-y-3 p-4">
      {q.isLoading ? <div role="status" className="h-8 animate-pulse bg-muted" />
        : q.isError ? <p role="alert">{t("invoiceCenter.ic8.panelError")}{" "}
          <button className="underline" onClick={() => void q.refetch()}>{t("invoiceCenter.retry")}</button></p>
          : changes.map(c => <div key={c.estimateId}>
            <Link className="mb-1 inline-block text-xs underline" href={builderPath(c.estimateId)}>{c.estimateNumber}</Link>
            <ChangeOrderNotice change={c} companyId={companyId} userId={userId} />
          </div>)}
    </div>
  </section>;
}

export function SupplementalContext({ invoice }: { invoice: InvoiceDetailDto }) {
  const { t } = useTranslation();
  const c = invoice.supplementalContext;
  return <>
    {c && <div className="rounded-md border bg-muted/30 px-4 py-3 text-sm" data-testid="banner-supplemental">
      <p>{t("invoiceCenter.ic10.context", { number: c.estimateNumber, version: c.version })}</p>
      <Link className="underline" href={invoiceEditorPath(c.original.id)}>{t("invoiceCenter.ic10.original", { number: c.original.number })}</Link>
      {" · "}<Link className="underline" href={builderPath(c.estimateId, c.version)}>{c.estimateNumber} v{c.version}</Link>
    </div>}
    {!!invoice.supplementalInvoices?.length && <div className="rounded-md border px-4 py-3 text-sm" data-testid="links-supplemental">
      <p className="mb-1 font-medium">{t("invoiceCenter.ic10.linked")}</p>
      <div className="flex flex-wrap gap-3">{invoice.supplementalInvoices.map(i =>
        <Link className="underline" key={i.id} href={invoiceEditorPath(i.id)}>{i.number} · {t(`invoiceCenter.status.${i.status}`)}</Link>)}</div>
    </div>}
  </>;
}
