import { invoiceGoodsTotalCents } from "../../../../../lib/db/src/invoiceContracts";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { Receipt } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { companyHeaders, formatCents } from "@/lib/hardscapeCatalog";
import { builderPath } from "@/lib/estimateBuilder";
import { canViewBilling } from "@/lib/billing";
import { centsToInput, dollarsToCents, formatDenver, invoiceEditorPath, invoiceKeys, useCompanyGuard, useInvoiceCenterFeature } from "@/lib/invoices";
import { invalidateInvoiceSources, quotedPriceMode, useInvoiceSourcePanel } from "@/lib/invoiceSources";
import type { InvoiceSourcePanelDto } from "@shared/schema";
import { ChangeOrderNotice } from "./InvoiceChangeOrders";
export { TicketInvoiceGuidedCard, guidedInvoiceStep } from "./TicketInvoiceGuidedCard";

interface TicketLike { id: string; billingBehavior?: string | null; quotedPriceCents?: number | null; quotedAt?: string | Date | null }

/** Flag + billing-access gate shared by the ticket card and the edit dialog field. */
function useTicketInvoicingContext() {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const allowed = !!user && canViewBilling(user);
  const feature = useInvoiceCenterFeature(companyId, userId, allowed);
  return { companyId, userId, on: allowed && feature.enabled, canEdit: allowed && (user?.accessRole === "admin" || user?.accessRole === "office" || canViewBilling(user)) };
}

function InvoiceChips({ panel }: { panel: InvoiceSourcePanelDto }) {
  const { t, i18n } = useTranslation();
  if (!panel.invoices.length) return <p className="text-xs text-muted-foreground" data-testid="text-no-invoices">{t("invoiceCenter.ic8.noInvoicesYet")}</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {panel.invoices.map((i) => (
        <Link key={i.id} href={invoiceEditorPath(i.id)} data-testid={`chip-invoice-${i.id}`}
          className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2 py-0.5 text-xs hover:border-[hsl(var(--rail-active-icon))]/60">
          <Receipt aria-hidden className="h-3 w-3 text-[color:var(--tt-invoice)]" />
          <span className="font-mono font-semibold">{i.number}</span>
          <span className="text-muted-foreground">{t(`invoiceCenter.status.${i.status}`)}</span>
          <span className="tabular-nums">{formatCents(i.preTaxTotalCents, i18n.language)}</span>
        </Link>
      ))}
    </div>
  );
}

export interface EstimateQuotedReadOnly {
  estimateId?: string | null;
  estimateNumber?: string | null;
  totalCents?: number | null;
}

/** Ticket detail: invoice chips linking to Invoice Center, plus the optional Quoted price. Flag-off renders nothing. */
export function TicketInvoicingCard({ ticket, editable, quoteEligible = true, waitingForDraft = false, estimateReadOnly }: {
  ticket: TicketLike; editable: boolean; quoteEligible?: boolean; waitingForDraft?: boolean; estimateReadOnly?: EstimateQuotedReadOnly | null;
}) {
  const ctx = useTicketInvoicingContext();
  if (!ctx.on) return null;
  return <TicketInvoicingBody key={`${ctx.companyId}:${ctx.userId}:${ticket.id}`} ticket={ticket} editable={editable && ctx.canEdit} quoteEligible={quoteEligible} waitingForDraft={waitingForDraft} estimateReadOnly={estimateReadOnly} companyId={ctx.companyId} userId={ctx.userId} />;
}

function TicketInvoicingBody({ ticket, editable, quoteEligible, waitingForDraft, estimateReadOnly, companyId, userId }: {
  ticket: TicketLike; editable: boolean; quoteEligible: boolean; waitingForDraft: boolean; estimateReadOnly?: EstimateQuotedReadOnly | null; companyId: string; userId: string;
}) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const sameCompany = useCompanyGuard(companyId);
  const panel = useInvoiceSourcePanel(companyId, userId, "ticket", ticket.id, true, waitingForDraft);
  const invoiceCount = useRef(0);
  const count = panel.data?.invoices.filter(i => i.status === "draft" || i.status === "issued").length ?? 0;
  useEffect(() => {
    if (waitingForDraft && invoiceCount.current === 0 && count > 0)
      void queryClient.invalidateQueries({ queryKey: invoiceKeys.all(companyId, userId) });
    invoiceCount.current = count;
  }, [count, waitingForDraft, companyId, userId]);
  const isEstimateReadOnly = estimateReadOnly !== undefined && estimateReadOnly !== null;
  const mode = isEstimateReadOnly
    ? "estimate_readonly"
    : !quoteEligible || !panel.data ? "hidden" : quotedPriceMode(ticket.billingBehavior, panel.data.acceptedEstimate);
  const saved = ticket.quotedPriceCents ?? null;
  const [value, setValue] = useState(centsToInput(saved));
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setValue(centsToInput(saved)); }, [saved]);
  if (mode === "hidden" && (panel.data?.invoices.length ?? 0) === 0) return null;
  if (mode === "estimate_readonly" && !estimateReadOnly?.estimateId && saved == null && (panel.data?.invoices.length ?? 0) === 0) return null;

  async function save() {
    const cents = dollarsToCents(value);
    if (cents === undefined) { setInvalid(true); return; }
    if (cents === saved) return;
    const captured = companyId;
    setSaving(true);
    try {
      await apiRequest("PATCH", `/api/tickets/${encodeURIComponent(ticket.id)}`, { quotedPriceCents: cents }, { headers: companyHeaders(captured) });
      if (!sameCompany(captured)) return;
      void queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticket.id] });
      void queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
      invalidateInvoiceSources(captured, userId);
      toast({ title: t("invoiceCenter.ic8.quoteSaved") });
    } catch {
      if (!sameCompany(captured)) return;
      setValue(centsToInput(saved));
      toast({ title: t("invoiceCenter.ic8.quoteSaveFailed"), variant: "destructive" });
    } finally { if (sameCompany(captured)) setSaving(false); }
  }

  return (
    <section className="rounded-md border bg-card" data-testid="card-ticket-invoicing">
      <h2 className="border-b px-4 py-2.5 text-sm font-semibold">{t("invoiceCenter.ic8.invoicing")}</h2>
      <div className="space-y-3 px-4 py-3 text-sm">
        {panel.isLoading ? <div className="h-6 animate-pulse rounded bg-muted" role="status" /> : panel.isError ? (
          <p role="alert" className="text-xs text-destructive">{t("invoiceCenter.ic8.panelError")}{" "}
            <button type="button" className="underline" onClick={() => void panel.refetch()} data-testid="button-ticket-invoicing-retry">{t("invoiceCenter.retry")}</button></p>
        ) : panel.data && <InvoiceChips panel={panel.data} />}
        {mode === "estimate_readonly" && (
          <div className="space-y-1 text-xs" data-testid="text-estimate-quoted-readonly">
            <span className="text-muted-foreground">{t("invoiceCenter.ic8.quotedPrice")}: </span>
            {estimateReadOnly?.estimateId ? (
              <>
                <span className="font-semibold tabular-nums" data-testid="text-estimate-quoted-total">
                  {estimateReadOnly.totalCents != null ? formatCents(estimateReadOnly.totalCents, i18n.language) : "—"}
                </span>
                {estimateReadOnly.estimateNumber && (
                  <>
                    {" · "}
                    <Link href={builderPath(estimateReadOnly.estimateId)} className="font-medium hover:underline" data-testid="link-priced-by-estimate">
                      {estimateReadOnly.estimateNumber}
                    </Link>
                  </>
                )}
              </>
            ) : saved != null ? (
              <span className="font-semibold tabular-nums" data-testid="text-legacy-quoted-total">{formatCents(saved, i18n.language)}</span>
            ) : (
              <span className="text-muted-foreground">{t("ticketDetail.estimateGuard.noEstimateTotal")}</span>
            )}
          </div>
        )}
        {mode === "estimate" && panel.data?.acceptedEstimate && (
          <p className="text-xs" data-testid="text-priced-by-estimate">
            {t("invoiceCenter.ic8.pricedBy")}{" "}
            <Link href={builderPath(panel.data.acceptedEstimate.id)} className="font-medium hover:underline" data-testid="link-priced-by-estimate">{panel.data.acceptedEstimate.number}</Link>
          </p>
        )}
        {mode === "editable" && !panel.isLoading && (
          <div className="space-y-1" data-testid="field-quoted-price">
            <Label htmlFor={`quoted-${ticket.id}`} className="text-xs text-muted-foreground">{t("invoiceCenter.ic8.quotedPriceOptional")}</Label>
            <div className="flex items-center gap-2">
              <div className="relative w-36">
                <span aria-hidden className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground">$</span>
                <Input id={`quoted-${ticket.id}`} inputMode="decimal" className="h-8 pl-5 tabular-nums" value={value} disabled={!editable || saving} aria-invalid={invalid}
                  placeholder="—" onFocus={() => { focused.current = true; }}
                  onChange={(e) => { setValue(e.target.value); setInvalid(false); }}
                  onBlur={() => { focused.current = false; void save(); }}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  data-testid="input-quoted-price" />
              </div>
              {saved != null && ticket.quotedAt && <span className="text-[11px] text-muted-foreground" data-testid="text-quoted-at">{t("invoiceCenter.ic8.quotedOn", { date: formatDenver(new Date(ticket.quotedAt).toISOString(), i18n.language, false) })}</span>}
            </div>
            {invalid ? <p className="text-xs text-destructive" data-testid="text-quoted-invalid">{t("invoiceCenter.ic8.quoteInvalid")}</p>
              : <p className="text-[11px] text-muted-foreground">{t("invoiceCenter.ic8.quoteHint")}</p>}
          </div>
        )}
      </div>
    </section>
  );
}

/** Full ticket edit dialog field. Returns null when the quote doesn't apply; the dialog sends the value with its PATCH. */
export function EditQuotedPriceField({ ticketId, billingBehavior, value, onChange, invalid, eligible = true, estimateReadOnly }: {
  ticketId: string; billingBehavior: string | null | undefined; value: string; onChange: (v: string) => void; invalid?: boolean; eligible?: boolean; estimateReadOnly?: EstimateQuotedReadOnly | null;
}) {
  const ctx = useTicketInvoicingContext();
  const panel = useInvoiceSourcePanel(ctx.companyId, ctx.userId, "ticket", ticketId, ctx.on);
  const { t, i18n } = useTranslation();
  if (estimateReadOnly !== undefined && estimateReadOnly !== null) {
    return (
      <div className="space-y-1" data-testid="edit-estimate-quoted-readonly">
        <Label>{t("invoiceCenter.ic8.quotedPrice")}</Label>
        <p className="text-sm text-muted-foreground tabular-nums">
          {estimateReadOnly.estimateId
            ? `${estimateReadOnly.totalCents != null ? formatCents(estimateReadOnly.totalCents, i18n.language) : "—"}${estimateReadOnly.estimateNumber ? ` (${estimateReadOnly.estimateNumber})` : ""}`
            : t("ticketDetail.estimateGuard.noEstimateTotal")}
        </p>
      </div>
    );
  }
  if (!ctx.on || panel.isLoading) return null;
  const mode = !eligible || !panel.data ? "hidden" : quotedPriceMode(billingBehavior, panel.data.acceptedEstimate);
  if (mode === "hidden") return null;
  if (mode === "estimate") return (
    <div className="space-y-1" data-testid="edit-priced-by-estimate">
      <Label>{t("invoiceCenter.ic8.quotedPrice")}</Label>
      <p className="text-sm text-muted-foreground">{t("invoiceCenter.ic8.pricedBy")} {panel.data?.acceptedEstimate?.number}</p>
    </div>
  );
  return (
    <div className="space-y-2">
      <Label htmlFor="edit-quoted-price">{t("invoiceCenter.ic8.quotedPriceOptional")}</Label>
      <div className="relative">
        <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">$</span>
        <Input id="edit-quoted-price" inputMode="decimal" className="pl-6 tabular-nums" value={value} aria-invalid={invalid}
          onChange={(e) => onChange(e.target.value)} data-testid="input-edit-quoted-price" />
      </div>
      {invalid ? <p className="text-xs text-destructive">{t("invoiceCenter.ic8.quoteInvalid")}</p>
        : <p className="text-xs text-muted-foreground">{t("invoiceCenter.ic8.quoteHint")}</p>}
    </div>
  );
}

/** Estimate builder: invoices drawn from this estimate and the difference from its accepted total. */
export function EstimateInvoicingPanel({ estimateId }: { estimateId: string }) {
  const ctx = useTicketInvoicingContext();
  const panel = useInvoiceSourcePanel(ctx.companyId, ctx.userId, "estimate", estimateId, ctx.on);
  const { t, i18n } = useTranslation();
  if (!ctx.on) return null;
  const d = panel.data;
  if (panel.isSuccess && d && d.acceptedTotalCents == null && d.invoices.length === 0) return null;
  const invoiced = d?.invoicedTotalCents ?? (d?.invoices ?? []).filter((i) => i.status !== "cancelled" && i.status !== "void" && i.status !== "superseded")
    .reduce((s, i) => s + invoiceGoodsTotalCents(i), 0);
  return (
    <section className="mt-3 rounded-md border bg-card" data-testid="card-estimate-invoicing">
      <h2 className="border-b px-4 py-2.5 text-sm font-semibold">{t("invoiceCenter.ic8.invoicing")}</h2>
      <div className="space-y-2 px-4 py-3 text-sm">
        {panel.isLoading ? <div className="h-6 animate-pulse rounded bg-muted" role="status" /> : panel.isError ? (
          <p role="alert" className="text-xs text-destructive">{t("invoiceCenter.ic8.panelError")}{" "}
            <button type="button" className="underline" onClick={() => void panel.refetch()} data-testid="button-estimate-invoicing-retry">{t("invoiceCenter.retry")}</button></p>
        ) : d && (
          <>
            <InvoiceChips panel={d} />
            <ChangeOrderNotice key={`${ctx.companyId}:${ctx.userId}:${estimateId}`} change={d.changeOrder} companyId={ctx.companyId} userId={ctx.userId} />
            <dl className="grid grid-cols-[auto_auto] justify-start gap-x-6 gap-y-0.5 text-xs">
              {d.acceptedTotalCents != null && <><dt className="text-muted-foreground">{t("invoiceCenter.ic8.acceptedTotal")}</dt>
                <dd className="tabular-nums" data-testid="text-estimate-accepted-total">{formatCents(d.acceptedTotalCents, i18n.language)}</dd></>}
              <dt className="text-muted-foreground">{t("invoiceCenter.ic8.invoicedTotal")}</dt>
              <dd className="tabular-nums" data-testid="text-estimate-invoiced-total">{formatCents(invoiced, i18n.language)}</dd>
              {d.differenceCents != null && <><dt className="text-muted-foreground">{t("invoiceCenter.ic8.difference")}</dt>
                <dd className={d.differenceCents === 0 ? "tabular-nums text-[hsl(var(--success))]" : "font-medium tabular-nums text-[hsl(var(--est-warn))]"} data-testid="text-estimate-difference">
                  {d.differenceCents === 0 ? t("invoiceCenter.ic8.matches") : `${d.differenceCents > 0 ? "+" : "−"}${formatCents(Math.abs(d.differenceCents), i18n.language)}`}</dd></>}
            </dl>
          </>
        )}
      </div>
    </section>
  );
}
