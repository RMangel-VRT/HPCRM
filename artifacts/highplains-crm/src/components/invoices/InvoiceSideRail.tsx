import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { AlertTriangle, CheckCircle2, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  INVOICES_API, QBO_CUSTOMERS_PATH, QBO_ITEMS_SETTINGS_PATH, formatDenver, invoiceGet, invoiceKeys, type InvoiceDetailDto, type InvoiceEventDto,
} from "@/lib/invoices";

const card = "rounded-md border bg-card";
const head = "border-b px-4 py-2.5 text-sm font-semibold";

type Item = { key: string; ok: boolean; text: React.ReactNode; warning?: boolean };

/** Maps pushReadiness to plain checks: four blocking items plus non-blocking warnings. */
export function readinessItems(invoice: InvoiceDetailDto, t: (k: string, o?: Record<string, unknown>) => string, onUnpriced: (ids: string[]) => void): Item[] {
  const r = invoice.pushReadiness ?? { ready: false, problems: [], warnings: [] };
  const has = (code: string) => r.problems.find((p) => p.code === code);
  const unpriced = has("UNPRICED_LINE") as { lineIds: string[] } | undefined;
  const items: Item[] = [
    { key: "NO_LINES", ok: !has("NO_LINES"), text: has("NO_LINES") ? t("invoiceCenter.ready.NO_LINES") : t("invoiceCenter.ready.ok.lines") },
    { key: "UNPRICED_LINE", ok: !unpriced, text: unpriced
      ? <button type="button" className="text-left underline decoration-dotted underline-offset-2 hover:decoration-solid" onClick={() => onUnpriced(unpriced.lineIds)} data-testid="button-readiness-unpriced">
          {t("invoiceCenter.ready.UNPRICED_LINE", { count: unpriced.lineIds.length })}</button>
      : t("invoiceCenter.ready.ok.priced") },
    { key: "CUSTOMER_NOT_LINKED", ok: !has("CUSTOMER_NOT_LINKED"), text: has("CUSTOMER_NOT_LINKED")
      ? <Link href={QBO_CUSTOMERS_PATH} className="underline decoration-dotted underline-offset-2 hover:decoration-solid" data-testid="link-readiness-qbo-customer">{t("invoiceCenter.ready.CUSTOMER_NOT_LINKED")}</Link>
      : invoice.billsThrough ? t("invoiceCenter.ready.ok.linkedThroughParent", { name: invoice.billsThrough.name }) : t("invoiceCenter.ready.ok.linked") },
    { key: "ZERO_TOTAL", ok: !has("ZERO_TOTAL"), text: has("ZERO_TOTAL") ? t("invoiceCenter.ready.ZERO_TOTAL") : t("invoiceCenter.ready.ok.total") },
  ];
  // QuickBooks blockers only appear when present, so a clean draft keeps the short checklist.
  for (const p of r.problems) {
    if (p.code === "ESTIMATE_TOTAL_MISMATCH" || p.code === "SUPPLEMENT_TOTAL_MISMATCH") {
      items.push({ key: p.code, ok: false, text: t(p.code === "SUPPLEMENT_TOTAL_MISMATCH" ? "invoiceCenter.ic10.reviewRequired" : "invoiceCenter.ready.ESTIMATE_TOTAL_MISMATCH") });
    } else if (p.code === "CATEGORY_NOT_LINKED") {
      for (const c of p.categories) {
        items.push({ key: `CATEGORY_NOT_LINKED-${c}`, ok: false, text:
          <Link href={QBO_ITEMS_SETTINGS_PATH} className="underline decoration-dotted underline-offset-2 hover:decoration-solid" data-testid={`link-readiness-category-${c}`}>
            {t("invoiceCenter.ready.CATEGORY_NOT_LINKED", { category: t(`invoiceCenter.category.${c}`) })}</Link> });
      }
    } else if (p.code === "QBO_NOT_CONNECTED" || p.code === "QBO_WRITE_OFF" || p.code === "CUSTOMER_NOT_SYNCED") {
      items.push({ key: p.code, ok: false, text: p.code === "CUSTOMER_NOT_SYNCED"
        ? <Link href={QBO_CUSTOMERS_PATH} className="underline decoration-dotted underline-offset-2 hover:decoration-solid" data-testid="link-readiness-customer-sync">{t("invoiceCenter.ready.CUSTOMER_NOT_SYNCED")}</Link>
        : t(`invoiceCenter.ready.${p.code}`) });
    }
  }
  for (const w of r.warnings ?? []) {
    if (w.code === "RATE_DIFFERS_FROM_CONTRACT") items.push({ key: w.code, ok: false, warning: true, text: t("invoiceCenter.ready.RATE_DIFFERS_FROM_CONTRACT", { count: w.lineIds.length }) });
    else items.push({ key: w.code, ok: false, warning: true, text: t(`invoiceCenter.ready.${w.code}`) });
  }
  return items;
}

export function ReadinessCard({ invoice }: { invoice: InvoiceDetailDto }) {
  const { t } = useTranslation();
  const items = readinessItems(invoice, t, (ids) => {
    const el = [...document.querySelectorAll<HTMLElement>("[data-testid^='row-line-']")].find((x) => x.dataset.testid === `row-line-${ids[0]}`);
    el?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    el?.querySelector<HTMLInputElement>("input[data-testid^='input-rate-']")?.focus();
  });
  return (
    <section className={card} data-testid="card-readiness">
      <h2 className={head}>{t("invoiceCenter.ready.title")}</h2>
      <ul className="space-y-2 px-4 py-3 text-sm">
        {items.map((i) => (
          <li key={i.key} className="flex items-start gap-2" data-testid={`readiness-${i.key}`} data-ok={i.ok || undefined}>
            {i.ok ? <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(var(--success))]" />
              : i.warning ? <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(var(--est-warn))]" />
              : <CircleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(var(--est-warn))]" />}
            <span className={i.ok ? "text-muted-foreground" : "text-[hsl(var(--est-warn))]"}>{i.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function eventText(e: InvoiceEventDto, t: (k: string, o?: Record<string, unknown>) => string) {
  const human = e.kind.replace(/[._]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return t(`invoiceCenter.event.${e.kind}`, { defaultValue: human });
}

export function ActivityCard({ invoice, companyId, userId }: { invoice: InvoiceDetailDto; companyId: string; userId: string }) {
  const { t, i18n } = useTranslation();
  const q = useQuery<InvoiceEventDto[]>({
    queryKey: invoiceKeys.events(companyId, userId, invoice.id),
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/${encodeURIComponent(invoice.id)}/events`, companyId, signal),
    staleTime: 10_000,
  });
  const events = [...(q.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return (
    <section className={card} data-testid="card-activity">
      <h2 className={head}>{t("invoiceCenter.activity.title")}</h2>
      <div className="max-h-72 overflow-y-auto px-4 py-3">
        {q.isLoading && <div className="space-y-2" role="status">{[0, 1].map((i) => <div key={i} className="h-5 animate-pulse rounded bg-muted" />)}</div>}
        {q.isError && <p role="alert" className="text-xs text-destructive">{t("invoiceCenter.activity.error")} <button type="button" className="underline" onClick={() => void q.refetch()}>{t("invoiceCenter.retry")}</button></p>}
        {q.isSuccess && events.length === 0 && <p className="text-xs text-muted-foreground">{t("invoiceCenter.activity.empty")}</p>}
        <ol className="space-y-2.5">
          {events.map((e) => (
            <li key={e.id} className="relative pl-3.5 text-sm" data-testid={`event-${e.id}`}>
              <span aria-hidden className="absolute left-0 top-[7px] h-1.5 w-1.5 rounded-full bg-[hsl(var(--rail-active-icon))]" />
              <span className="block leading-snug">{eventText(e, t)}</span>
              <span className="block text-[11px] text-muted-foreground">{formatDenver(e.createdAt, i18n.language)}</span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export function CancelDraftDialog({ open, onOpenChange, number, onCancel, revision = false }: {
  revision?: boolean; open: boolean; onOpenChange: (o: boolean) => void; number: string; onCancel: (reason: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  async function submit() {
    if (!reason.trim()) { setInvalid(true); return; }
    setSaving(true);
    const ok = await onCancel(reason.trim());
    setSaving(false);
    if (ok) { setReason(""); onOpenChange(false); }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) { setInvalid(false); } }}>
      <DialogContent className="max-w-md" data-testid="dialog-cancel-draft">
        <DialogHeader>
          <DialogTitle>{t(revision ? "invoiceRevisions.cancel" : "invoiceCenter.cancel.title", { number })}</DialogTitle>
          <DialogDescription>{t(revision ? "invoiceRevisions.cancelDesc" : "invoiceCenter.cancel.desc", { number })}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <label htmlFor="cancel-reason" className="text-xs font-medium text-muted-foreground">{t("invoiceCenter.cancel.reason")}</label>
          <Textarea id="cancel-reason" rows={3} value={reason} aria-invalid={invalid} onChange={(e) => { setReason(e.target.value); setInvalid(false); }} data-testid="input-cancel-reason" />
          {invalid && <p role="alert" className="text-xs text-destructive" data-testid="text-cancel-reason-required">{t("invoiceCenter.cancel.reasonRequired")}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="button-cancel-draft-keep">{t("invoiceCenter.cancel.keep")}</Button>
          <Button variant="destructive" disabled={saving} onClick={() => void submit()} data-testid="button-cancel-draft-confirm">{t("invoiceCenter.cancel.confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
