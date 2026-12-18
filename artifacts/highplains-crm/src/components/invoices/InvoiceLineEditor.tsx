import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import "@/components/estimates/estimateBuilder.css";
import { EstimateSectionCard } from "@/components/estimates/EstimateSectionCard";
import { EstimateSorting } from "@/components/estimates/EstimateSorting";
import { SectionSearch, type SearchHandoff } from "@/components/estimates/SectionSearch";
import { AddLineDialog, type AddLineBody, type AddLineInitial, type AddLineResult } from "@/components/estimates/AddLineDialog";
import { HARDSCAPE_API } from "@/lib/hardscapeCatalog";
import { QUICK_ITEMS_API, SERVICE_CATEGORIES_API } from "@/lib/estimateSettings";
import type { EstimateLineDto, EstimateLineType, EstimatePriceSource, EstimateSectionDto, EstimateUmbrella } from "@/lib/estimateBuilder";
import { INVOICE_PICKER_BASE, PickerApiContext, invoicePickerApi, type PickerLinePreview } from "@/lib/pickerSources";
import { useAuth } from "@/hooks/use-auth";
import { useRevenueGrid } from "@/hooks/use-revenue-grid";
import { isLaborPostingKey, UMBRELLA_KEYS } from "@shared/estimateSetup";
import { accessRole } from "../../../../../lib/db/src/accessRole";
import type { InvoiceDetailDto } from "@/lib/invoices";
import { INVOICE_CATEGORIES_BY_PREFIX, type InvoiceCategory, type InvoiceLineDto } from "@shared/schema";
import type { EstimateCatalogReference, EstimateOrderInput } from "../../../../../lib/db/src/estimateContracts";
import { groupLines, isSectioned, isSourceLine } from "@/lib/invoiceLineGroups";

/** Runs one invoice write; resolves with the stored detail, or null after a toast. `rethrow` keeps the error for inline display. */
export type InvoiceRun = (method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown, opts?: { rethrow?: boolean }) => Promise<InvoiceDetailDto | null>;

const PRICE_SOURCES: readonly EstimatePriceSource[] = ["catalog", "contract", "rate_card", "quick_list", "manual"];

/** Legacy (NULL lineType) lines get an icon from their category and stay free lines. */
export function invoiceDisplayType(l: Pick<InvoiceLineDto, "lineType" | "category">): EstimateLineType {
  if (l.lineType) return l.lineType;
  if (isLaborPostingKey(l.category)) return "labor";
  if (l.category === "plants") return "plant";
  if (l.category === "fees_surcharges") return "fee";
  return "custom";
}

/** Adapts an invoice line to the estimate row's DTO. Legacy lines carry no catalog reference. */
export function toEstimateLine(l: InvoiceLineDto, sectionId: string): EstimateLineDto {
  const ic12 = !!l.lineType;
  const source = l.rateSource && (PRICE_SOURCES as readonly string[]).includes(l.rateSource) ? l.rateSource as EstimatePriceSource : "manual";
  return {
    id: l.id, companyId: l.companyId, versionId: l.invoiceId, sectionId,
    lineType: invoiceDisplayType(l), priceSource: source,
    plantCatalogItemId: ic12 ? l.plantCatalogItemId ?? null : null, hardscapeCatalogItemId: ic12 ? l.hardscapeCatalogItemId ?? null : null,
    irrigationCatalogItemId: ic12 ? l.irrigationCatalogItemId ?? null : null, quickItemId: ic12 ? l.quickItemId ?? null : null,
    rateKey: ic12 ? l.rateKey : null, termId: l.termId,
    name: l.description, detail: l.detail ?? null, unit: l.unit, quantity: l.quantity ?? "",
    unitPriceCents: l.rateCents ?? 0, unitCostCents: l.unitCostCents ?? null, extendedCents: l.amountCents ?? 0,
    umbrellaKey: l.category as EstimateUmbrella, includeInPalette: false, paletteTypeLabel: null,
    sortOrder: l.displayOrder, needsPrice: l.amountCents == null, createdAt: l.createdAt, updatedAt: l.updatedAt,
  };
}

/** Estimate-row PATCH bodies use estimate field names; invoice lines store name and rate under their own. */
export function invoicePatchBody(body: Record<string, unknown>): Record<string, unknown> {
  const { name, unitPriceCents, ...rest } = body;
  return { ...rest, ...(name !== undefined && { description: name }), ...(unitPriceCents !== undefined && { rateCents: unitPriceCents }) };
}

/** A drag result is saved only when every line stays in its own group (category or section). */
export function invoiceOrderFrom(order: EstimateOrderInput, sections: EstimateSectionDto[]): string[] | null {
  for (const s of order.sections) {
    const own = sections.find((x) => x.id === s.id);
    if (!own || s.lineIds.some((id) => !own.lines.some((l) => l.id === id))) return null;
  }
  return order.sections.flatMap((s) => s.lineIds);
}

const EMPTY_ID = "invoice-new";

export function InvoiceLineEditor({ invoice, editable, companyId, base, run }: {
  invoice: InvoiceDetailDto; editable: boolean; companyId: string; base: string; run: InvoiceRun;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { toast } = useToast();
  const qc = useQueryClient();
  const { user } = useAuth();
  // Billing-tagged users read catalogs through the invoice endpoints; only admin and office may add catalog items.
  const canSave = ["admin", "office"].includes(accessRole(String(user?.activeRole ?? "")));
  const pickerApi = useMemo(() => invoicePickerApi(invoice.id, canSave, invoice.invoicePrefix), [invoice.id, canSave, invoice.invoicePrefix]);
  const [addFor, setAddFor] = useState<{ type: EstimateLineType; groupId: string; initial: AddLineInitial } | null>(null);
  const { activeSet } = useRevenueGrid(companyId);
  const allowed = INVOICE_CATEGORIES_BY_PREFIX[invoice.invoicePrefix];
  const umbrellas = useMemo(() => allowed.filter((c): c is InvoiceCategory & EstimateUmbrella =>
    (UMBRELLA_KEYS as readonly string[]).includes(c) && activeSet.has(c)), [allowed, activeSet]);
  /** MA/SN contract & snow categories: one-off Custom lines only (no catalog holds them). */
  const extraCategories = useMemo(() => allowed.filter((c) =>
    !(UMBRELLA_KEYS as readonly string[]).includes(c) && activeSet.has(c)), [allowed, activeSet]);
  const sectioned = isSectioned(invoice.lines);
  const byId = useMemo(() => new Map(invoice.lines.map((l) => [l.id, l])), [invoice.lines]);
  const groups = useMemo(() => groupLines(invoice.lines), [invoice.lines]);
  /** Section label new lines join, by card id. Category cards send none: the item's category decides its card. */
  const sectionFor = useMemo(() => new Map(groups.map((g) => [g.key, g.section || undefined])), [groups]);
  const sections: EstimateSectionDto[] = useMemo(() => groups.map((g) => ({
    id: g.key, companyId: invoice.companyId, versionId: invoice.id, sortOrder: 0, createdAt: invoice.createdAt, updatedAt: invoice.updatedAt,
    name: g.section != null ? (g.section || t("invoiceCenter.ic8.additionalWork")) : t(`invoiceCenter.category.${g.category}`),
    lines: g.lines.map((l) => toEstimateLine(l, g.key)),
  })), [groups, invoice, t]);
  const empty: EstimateSectionDto = { id: EMPTY_ID, companyId: invoice.companyId, versionId: invoice.id, sortOrder: 0,
    createdAt: invoice.createdAt, updatedAt: invoice.updatedAt, name: t("invoiceCenter.lines.title"), lines: [] };

  const cardRun = async (method: string, url: string, body?: unknown) =>
    !!(await run(method as "PATCH" | "DELETE", url, body && typeof body === "object" ? invoicePatchBody(body as Record<string, unknown>) : body));
  const addBody = ({ sectionId, ...body }: AddLineBody) => {
    const sectionLabel = sectionFor.get(sectionId);
    return { ...body, ...(sectionLabel ? { sectionLabel } : {}) };
  };
  async function addLine(body: AddLineBody) {
    const ok = !!(await run("POST", `${base}/lines`, addBody(body)));
    if (ok) toast({ title: t("estimateBuilder.lineAdded") });
    return ok;
  }
  async function addLineDetailed(body: AddLineBody): Promise<AddLineResult> {
    try {
      const detail = await run("POST", `${base}/lines`, addBody(body), { rethrow: true });
      if (!detail) return { ok: false, error: new Error("stale") };
      toast({ title: t("estimateBuilder.lineAdded") });
      if (body.saveToCatalog) for (const prefix of ["estimate-picker", "estimate-catalog-matches", HARDSCAPE_API, QUICK_ITEMS_API, SERVICE_CATEGORIES_API, INVOICE_PICKER_BASE])
        void qc.invalidateQueries({ queryKey: [prefix] });
      return { ok: true };
    } catch (error) { return { ok: false, error }; }
  }
  function searchAdd(groupId: string, { type, row, ...initial }: SearchHandoff) {
    if (row?.body) {
      const lineType = (row.body.lineType as EstimateLineType | undefined) ?? type;
      void addLine({ ...row.body, lineType, sectionId: groupId, quantity: "1" });
    } else setAddFor({ type, groupId, initial });
  }
  async function replace(line: EstimateLineDto, reference: EstimateCatalogReference, keepPrice: boolean) {
    const detail = await run("POST", `${base}/lines/${encodeURIComponent(line.id)}/replace`,
      { ...reference, keepPrice, ...(!keepPrice && { priceOnly: true }) });
    const name = detail?.lines.find((l) => l.id === line.id)?.description;
    if (name !== undefined) toast({ title: t(keepPrice ? "estimateBuilder.lineEdit.changedTo" : "estimateBuilder.lineEdit.resetDone", { name }) });
  }
  const original = (l: EstimateLineDto) => byId.get(l.id);
  const card = (s: EstimateSectionDto, extra: { showSearch: boolean; titleClassName?: string }) => (
    <EstimateSectionCard key={s.id} section={s} sections={sections.length ? sections : [s]}
      subtotal={s.lines.reduce((n, l) => n + (l.needsPrice ? 0 : l.extendedCents), 0)}
      editable={editable} lang={lang} vBase={base} run={cardRun} invalid={(m) => toast({ title: m, variant: "destructive" })}
      customerId={invoice.customerId} companyId={companyId} onAdd={(h) => searchAdd(s.id, h)}
      onSwap={(l, reference) => void replace(l, reference, true)} onReset={(l, reference) => void replace(l, reference, false)}
      onDuplicate={(l) => void run("POST", `${base}/lines/${encodeURIComponent(l.id)}/duplicate`, {})}
      titleEditable={false} showPalette={false} allowedUmbrellas={umbrellas} {...extra}
      canRemoveLine={(l) => { const o = original(l); return !!o && !isSourceLine(o) && !(invoice.supersedesInvoiceId && o.sourceType !== "manual"); }}
      fromLabel={(l) => { const o = original(l); return t("estimateBuilder.lineEdit.from", { source: o?.sourceLabel || (o ? t(`invoiceCenter.source.${o.sourceType}`) : "") }); }}
      nameEditable={(l) => !original(l)?.lineType} unitEditable={(l) => !original(l)?.lineType} />
  );

  return (
    <PickerApiContext.Provider value={pickerApi}>
    <div className="estimate-builder-sections min-w-0 space-y-4" data-testid="card-invoice-lines">
      {sections.length === 0 ? card(empty, { showSearch: true }) : (
        <EstimateSorting sections={sections} onOrder={(order) => {
          const lineIds = invoiceOrderFrom(order, sections);
          if (lineIds) void run("POST", `${base}/lines/reorder`, { lineIds });
        }}>
          {sections.map((s) => card(s, { showSearch: sectioned, titleClassName: sectioned ? undefined : "text-xs uppercase tracking-wide" }))}
        </EstimateSorting>
      )}
      {editable && sections.length > 0 && !sectioned && (
        <div className="rounded-lg border bg-muted/20 px-3 py-2.5" data-testid="bar-add-invoice">
          <SectionSearch sectionId="invoice" customerId={invoice.customerId} companyId={companyId} allowedUmbrellas={umbrellas}
            onOpen={(h) => searchAdd(EMPTY_ID, h)} />
        </div>
      )}
      {editable && (
        <AddLineDialog type={addFor?.type ?? null} sectionId={addFor?.groupId ?? ""} customerId={invoice.customerId} companyId={companyId}
          initial={addFor?.initial} allowedUmbrellas={umbrellas} extraCategories={extraCategories} onClose={() => setAddFor(null)}
          onSubmit={(body: AddLineBody, _preview?: PickerLinePreview) => addLine(body)} onSubmitCustom={(body) => addLineDetailed(body)} />
      )}
    </div>
    </PickerApiContext.Provider>
  );
}
