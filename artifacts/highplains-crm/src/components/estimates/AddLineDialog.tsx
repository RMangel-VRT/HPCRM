import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { unitLabel } from "@/lib/estimateUnits";
import type { FormEvent, KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowLeft, Search } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { activePostingOptions, useRevenueGrid } from "@/hooks/use-revenue-grid";
import { groupPostingKeysByTrade } from "@/components/revenue/RevenueTradeUI";
import { parseDollarsToCents } from "@/lib/hardscapeCatalog";
import {
  DEFAULT_UMBRELLA, FREE_UNITS, UMBRELLAS, validQuantity,
  type EstimateLineType, type EstimateUmbrella,
} from "@/lib/estimateBuilder";
import { PickerApiContext, idPart, pickerKeyFor, pickerQueryKey, pickerRows, type PickerRow, type PickerLinePreview } from "@/lib/pickerSources";
import { CustomForm } from "@/components/estimates/CustomLineForm";
import { RequiredMark } from "@/components/estimates/RequiredMark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type AddLineBody = Record<string, unknown> & { lineType: EstimateLineType; sectionId: string; quantity: string };
/** Detailed result for custom saves: the error envelope is kept so the dialog can show it inline and recover. */
export type AddLineResult = { ok: true; affectedLineId?: string; line?: import("@/lib/estimateBuilder").EstimateLineDto } | { ok: false; error: unknown };
/** Handoff from section search: query prefill, row to select, or custom Name prefill. */
export interface AddLineInitial { search?: string; rowKey?: string; name?: string }

type Row = PickerRow;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

interface DialogProps {
  type: EstimateLineType | null; sectionId: string; customerId: string; companyId: string; initial?: AddLineInitial;
  onClose: () => void; onSubmit: (body: AddLineBody, preview?: PickerLinePreview) => Promise<boolean>;
  onSubmitCustom?: (body: AddLineBody, preview?: PickerLinePreview) => Promise<AddLineResult>;
  /** Invoices only: umbrellas the document allows. Estimates omit it and offer every umbrella. */
  allowedUmbrellas?: readonly EstimateUmbrella[];
  /** Invoices only: extra Custom categories with no estimate umbrella (MA/SN contract categories). */
  extraCategories?: readonly string[];
}
/** A picker row is addable when its resolved umbrella (or its type's default) is allowed. */
export function rowAllowed(type: EstimateLineType, row: PickerRow, allowed?: readonly EstimateUmbrella[]): boolean {
  if (!allowed || row.free) return true;
  const umbrella = row.preview?.umbrellaKey ?? (type === "plant" ? "plants" : type === "hardscape" ? "landscape_materials"
    : type === "irrigation" ? "irrigation_materials" : type === "labor" ? null : DEFAULT_UMBRELLA[type]);
  return !!umbrella && allowed.includes(umbrella);
}

export function AddLineDialog(props: DialogProps) {
  const { type } = props;
  return (
    <Dialog open={!!type} onOpenChange={(o) => { if (!o) props.onClose(); }}>
      <DialogContent className="max-h-[92dvh] max-w-2xl overflow-y-auto" data-testid="dialog-add-line">
        {type === "custom" ? <CustomForm key={`custom-${props.sectionId}`} {...props} />
          : type && <PickerBody key={`${type}-${props.sectionId}-${props.initial?.search ?? ""}-${props.initial?.rowKey ?? ""}`} {...props} type={type} />}
      </DialogContent>
    </Dialog>
  );
}

function PickerBody({ type, sectionId, customerId, companyId, initial, onClose, onSubmit, allowedUmbrellas }: DialogProps & { type: EstimateLineType }) {
  const { t, i18n } = useTranslation();
  const api = useContext(PickerApiContext);
  const lang = i18n.language;
  const { user } = useAuth();
  const scopeKey = [user?.activeCompanyId, user?.id, user?.activeRole] as const;
  const [freeMode, setFreeMode] = useState(false);
  const [searchInput, setSearchInput] = useState(initial?.search ?? "");
  const search = useDebounced(searchInput.trim(), 250);
  const [category, setCategory] = useState<string | null>(null);
  const [brand, setBrand] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [quantity, setQuantity] = useState("1");
  const [qtyError, setQtyError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  // Row handed off from section search; applied once, after its rows arrive.
  const pendingKey = useRef<string | null>(initial?.rowKey ?? null);
  // Synchronous guard: a double-click (click, click, dblclick) or Enter repeat submits exactly once.
  const submittingRef = useRef(false);

  const filters = { search, category, brand, customerId };
  const q = useQuery<unknown>({
    queryKey: pickerKeyFor(api, pickerQueryKey(type, scopeKey, filters)),
    staleTime: 30_000,
    enabled: !freeMode,
    queryFn: ({ signal }) => api.fetch(type, filters, companyId, signal),
  });

  const { rows, categories, brands, serviceCats } = useMemo(() => {
    const projected = pickerRows(type, q.data, { search, category, t, lang, withFree: true });
    return allowedUmbrellas ? { ...projected, rows: projected.rows.filter((r) => rowAllowed(type, r, allowedUmbrellas)) } : projected;
  }, [q.data, type, search, category, lang, t, allowedUmbrellas]);

  useEffect(() => { setHighlight(0); }, [rows.length, search, category, brand]);
  useEffect(() => {
    // Declared after the reset effect so the handed-off row wins within the same commit.
    const k = pendingKey.current;
    if (!k || !q.data) return;
    const idx = rows.findIndex((r) => r.key === k);
    if (idx < 0) return;
    pendingKey.current = null;
    select(idx);
  }, [rows, q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${highlight}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [highlight]);

  async function submit(extra: Record<string, unknown>, preview?: PickerLinePreview) {
    const qty = validQuantity(quantity);
    if (!qty) { setQtyError(t("estimateBuilder.err.quantity")); return; }
    if (submittingRef.current) return;
    submittingRef.current = true;
    setQtyError(null); setPending(true);
    let ok = false;
    const resolvedType = (extra.lineType as EstimateLineType | undefined) ?? type;
    try { ok = await onSubmit({ ...extra, lineType: resolvedType, sectionId, quantity: qty }, preview); }
    finally { submittingRef.current = false; setPending(false); }
    if (ok) onClose();
  }
  function choose(r: Row | undefined) {
    if (!r || pending || submittingRef.current) return;
    if (r.free) { setFreeMode(true); return; }
    if (r.disabled || !r.body) return;
    void submit(r.body, r.preview);
  }
  /** Single click (every picker type): select the row and move focus to Quantity. Never adds. */
  function select(i: number) {
    setHighlight(i);
    requestAnimationFrame(() => { qtyRef.current?.focus(); qtyRef.current?.select(); });
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); if (rows.length) select(Math.min(rows.length - 1, highlight + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (rows.length) select(Math.max(0, highlight - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); choose(rows[highlight]); }
  }

  const title = t(`estimateBuilder.picker.title.${type}`);
  if (freeMode) {
    return <FreeForm type={type} title={title} companyId={companyId} allowedUmbrellas={allowedUmbrellas} pending={pending} quantity={quantity} setQuantity={setQuantity} qtyError={qtyError}
      onBack={() => setFreeMode(false)} onCancel={onClose}
      onSubmit={(fields) => void submit(fields)} />;
  }

  const chip = (on: boolean) => cn("h-7 rounded-full border px-3 text-[12.5px] transition-colors",
    on ? "border-transparent bg-rail-active font-semibold text-rail-active-foreground" : "bg-background text-muted-foreground hover:bg-rail-hover");
  const activeId = rows[highlight] ? `pick-${idPart(rows[highlight].key)}` : undefined;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{t("estimateBuilder.picker.desc")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input autoFocus type="search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} onKeyDown={onKey}
            placeholder={t("estimateBuilder.picker.searchPlaceholder")} aria-label={t("estimateBuilder.picker.search")} className="pl-8"
            role="combobox" aria-expanded aria-controls="picker-list" aria-activedescendant={activeId} data-testid="input-picker-search" />
        </div>
        {categories.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("estimateBuilder.picker.categories")}>
            {[null, ...categories].map((c) => (
              <button key={c ?? "__all"} type="button" aria-pressed={category === c} className={chip(category === c)} onClick={() => setCategory(c)} data-testid={`chip-picker-category-${c ?? "all"}`}>
                {c ?? t("estimateBuilder.picker.all")}
              </button>
            ))}
          </div>
        )}
        {serviceCats.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("estimateBuilder.picker.categories")} data-testid="group-picker-service-categories">
            {[null, ...serviceCats].map((c) => (
              <button key={c?.id ?? "__all"} type="button" aria-pressed={category === (c?.id ?? null)} className={chip(category === (c?.id ?? null))}
                onClick={() => setCategory(c?.id ?? null)} data-testid={`chip-picker-service-category-${c?.id ?? "all"}`}>
                {c?.name ?? t("estimateBuilder.picker.all")}
              </button>
            ))}
          </div>
        )}
        {brands.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("estimateBuilder.picker.brands")}>
            {[null, ...brands].map((b) => (
              <button key={b ?? "__all"} type="button" aria-pressed={brand === b} className={chip(brand === b)} onClick={() => setBrand(b)} data-testid={`chip-picker-brand-${b ?? "all"}`}>
                {b ?? t("estimateBuilder.picker.all")}
              </button>
            ))}
          </div>
        )}
        {q.isError ? (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm" data-testid="picker-error">
            {t("estimateBuilder.picker.loadError")}
            <Button size="sm" variant="outline" onClick={() => q.refetch()} data-testid="button-picker-retry">{t("estimateBuilder.picker.retry")}</Button>
          </div>
        ) : q.isLoading ? (
          <div role="status" aria-label={t("estimateBuilder.picker.loading")} className="space-y-1.5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : rows.length === 0 ? (
          <p className="rounded-md border border-dashed px-4 py-8 text-center text-sm text-muted-foreground" data-testid="picker-empty">{t("estimateBuilder.picker.empty")}</p>
        ) : (
          <ul id="picker-list" ref={listRef} role="listbox" aria-label={t("estimateBuilder.picker.results")} className="max-h-[46vh] divide-y overflow-y-auto rounded-md border bg-card" data-testid="list-picker">
            {rows.map((r, i) => (
              <li key={r.key} id={`pick-${idPart(r.key)}`} data-index={i} role="option" aria-selected={i === highlight} aria-disabled={!!r.disabled}
                onClick={() => select(i)} onDoubleClick={() => choose(r)} data-testid={`option-${r.key}`}
                className={cn("flex cursor-pointer select-none items-start justify-between gap-3 border-l-2 border-l-transparent px-3 py-2.5 text-sm hover:bg-muted/50",
                  i === highlight && "border-l-[hsl(var(--rail-active-icon))] bg-rail-hover hover:bg-rail-hover", r.disabled && "cursor-not-allowed opacity-60", r.free && "border-t-2 border-dashed")}>
                <div className="min-w-0">
                  <div className={cn("font-semibold", r.free && "italic")}>{r.title}</div>
                  {r.detail && <div className="truncate text-xs text-muted-foreground">{r.detail}</div>}
                  {r.warn && <div className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-[hsl(var(--est-warn))]" data-testid={`warn-${r.key}`}><AlertTriangle className="h-3 w-3" />{r.warn}</div>}
                  {r.disabled && <div className="mt-0.5 text-xs text-destructive">{r.disabled}</div>}
                </div>
                <div className="shrink-0 text-right">
                  {r.meta && <div className="text-xs tabular-nums text-muted-foreground">{r.meta}</div>}
                  {r.badge && <span className="mt-0.5 inline-block rounded border px-1.5 text-[10.5px] uppercase tracking-wide text-muted-foreground">{r.badge}</span>}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end justify-between gap-3">
          <div className="grid w-32 gap-1">
            <Label htmlFor="picker-qty">{t("estimateBuilder.picker.quantity")}</Label>
            <Input id="picker-qty" ref={qtyRef} inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} onKeyDown={onKey}
              aria-invalid={!!qtyError} className="tabular-nums" data-testid="input-picker-quantity" />
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose} data-testid="button-picker-cancel">{t("estimateBuilder.cancel")}</Button>
            <Button type="button" disabled={pending || !rows[highlight] || !!rows[highlight].disabled} onClick={() => choose(rows[highlight])} data-testid="button-picker-add">
              {pending ? t("estimateBuilder.picker.adding") : t("estimateBuilder.picker.add")}
            </Button>
          </DialogFooter>
        </div>
        {qtyError && <p className="text-xs font-medium text-destructive" data-testid="error-picker-quantity">{qtyError}</p>}
      </div>
    </>
  );
}

function FreeForm({ type, title, companyId, pending, quantity, setQuantity, qtyError, onBack, onCancel, onSubmit, allowedUmbrellas }: {
  companyId: string;
  allowedUmbrellas?: readonly EstimateUmbrella[];
  type: EstimateLineType; title: string; pending: boolean; quantity: string; setQuantity: (v: string) => void; qtyError: string | null;
  onBack?: () => void; onCancel: () => void; onSubmit: (fields: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  const { activeSet } = useRevenueGrid(companyId);
  const [name, setName] = useState("");
  const [detail, setDetail] = useState("");
  const [unit, setUnit] = useState<string>(type === "fee" || type === "custom" ? "EA" : type === "service" ? "1,000 SF" : "HR");
  const [rate, setRate] = useState("");
  const umbrellas = useMemo(() => {
    const base = allowedUmbrellas ? UMBRELLAS.filter((u) => allowedUmbrellas.includes(u)) : UMBRELLAS;
    return activePostingOptions(base, activeSet);
  }, [allowedUmbrellas, activeSet]);
  const preferred = DEFAULT_UMBRELLA[type as "service" | "equipment" | "fee" | "custom"] ?? "landscape_materials";
  const [umbrella, setUmbrella] = useState<EstimateUmbrella>(umbrellas.includes(preferred) ? preferred : umbrellas[0] ?? preferred);
  const [errs, setErrs] = useState<{ name?: string; rate?: string }>({});

  function submit(e: FormEvent) {
    e.preventDefault();
    const n: typeof errs = {};
    if (!name.trim()) n.name = t("estimateBuilder.err.required");
    const c = parseDollarsToCents(rate);
    if (c === null || c === "invalid") n.rate = t("estimateBuilder.err.rate");
    if (c === "tooLarge") n.rate = t("estimateBuilder.err.tooLarge");
    setErrs(n);
    if (Object.keys(n).length || typeof c !== "number") return;
    onSubmit({ name: name.trim(), ...(detail.trim() ? { detail: detail.trim() } : {}), unit, unitPriceCents: c, umbrellaKey: umbrella });
  }
  const sel = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{t("estimateBuilder.picker.freeTypeHint")} {t("estimateBuilder.customLine.requiredHint")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} noValidate className="grid gap-3" data-testid="form-free-entry">
        <div className="grid gap-1">
          <Label htmlFor="free-name">{t("estimateBuilder.picker.name")}<RequiredMark /></Label>
          <Input id="free-name" aria-required="true" autoFocus maxLength={500} value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!errs.name} data-testid="input-free-name" />
          {errs.name && <p className="text-xs text-destructive">{errs.name}</p>}
        </div>
        <div className="grid gap-1">
          <Label htmlFor="free-detail">{t("estimateBuilder.picker.detail")}</Label>
          <Input id="free-detail" value={detail} onChange={(e) => setDetail(e.target.value)} data-testid="input-free-detail" />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-1">
            <Label htmlFor="free-unit">{t("estimateBuilder.picker.unit")}<RequiredMark /></Label>
            <select id="free-unit" className={sel} value={unit} onChange={(e) => setUnit(e.target.value)} data-testid="select-free-unit">
              {FREE_UNITS.map((u) => <option key={u} value={u}>{unitLabel(u, t)}</option>)}
            </select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="free-rate">{t("estimateBuilder.picker.rate")}<RequiredMark /></Label>
            <Input id="free-rate" aria-required="true" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} aria-invalid={!!errs.rate} className="tabular-nums" data-testid="input-free-rate" />
            {errs.rate && <p className="text-xs text-destructive">{errs.rate}</p>}
          </div>
          <div className="grid gap-1">
            <Label htmlFor="free-qty">{t("estimateBuilder.picker.quantity")}<RequiredMark /></Label>
            <Input id="free-qty" aria-required="true" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} className="tabular-nums" data-testid="input-free-quantity" />
            {qtyError && <p className="text-xs text-destructive" data-testid="error-picker-quantity">{qtyError}</p>}
          </div>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="free-umbrella">{t("estimateBuilder.picker.umbrella")}</Label>
          <select id="free-umbrella" className={sel} value={umbrella} onChange={(e) => setUmbrella(e.target.value as EstimateUmbrella)} data-testid="select-free-umbrella">
            {groupPostingKeysByTrade(umbrellas).map(({ trade, keys }) => (
              <optgroup key={trade} label={t(`qboSetup.trade.${trade}`)}>
                {keys.map((u) => <option key={u} value={u}>{t(`qboSetup.umbrella.${u}`)}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
        <DialogFooter className="gap-2">
          {onBack && <Button type="button" variant="ghost" onClick={onBack} className="mr-auto" data-testid="button-free-back"><ArrowLeft className="mr-1 h-4 w-4" />{t("estimateBuilder.picker.back")}</Button>}
          <Button type="button" variant="outline" onClick={onCancel} data-testid="button-picker-cancel">{t("estimateBuilder.cancel")}</Button>
          <Button type="submit" disabled={pending} data-testid="button-free-add">{pending ? t("estimateBuilder.picker.adding") : t("estimateBuilder.picker.add")}</Button>
        </DialogFooter>
      </form>
    </>
  );
}
