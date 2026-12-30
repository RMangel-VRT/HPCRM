import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { normalizeEstimateUnit, unitLabel } from "@/lib/estimateUnits";
import type { FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, BookPlus, FileText } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useRevenueGrid } from "@/hooks/use-revenue-grid";
import { fetchJson, formatCents, parseDollarsToCents } from "@/lib/hardscapeCatalog";
import { SERVICE_CATEGORIES_API, type ServiceCategory } from "@/lib/estimateSettings";
import { validQuantity, type EstimateLineType, type EstimateUmbrella } from "@/lib/estimateBuilder";
import {
  POSTING_KEY_META,
  REVENUE_TRADES,
  type PostingKey,
  type RevenueTrade,
  type RevenueType,
} from "@shared/estimateSetup";
import {
  CUSTOM_UNITS, FIXED_BY_TRADE, FIXED_TARGETS, canReuse, catalogMatchesUrl, customSaveError, referenceBody, resolveFixedTarget, saveToCatalogBody, unitAllowed,
  type CatalogMatch, type CategoryTarget, type CustomSaveError, type FixedCategory, type SaveCatalog,
} from "@/lib/customLine";
import { TradeChip, TypeIcon } from "@/components/revenue/RevenueTradeUI";
import { RequiredMark } from "@/components/estimates/RequiredMark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { PickerApiContext, pickerKeyFor, type PickerLinePreview } from "@/lib/pickerSources";
import type { ExistingItem } from "@/lib/customLine";

type Body = Record<string, unknown> & { lineType: EstimateLineType; sectionId: string; quantity: string };
type Result = { ok: true } | { ok: false; error: unknown };

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

const SVC = "svc:";
const INV = "inv:";
/** Invoice-only categories post where they say and are never saved to a catalog. */
type Target = { umbrella: string; save: CategoryTarget["save"] | { reason: "invoiceOnly" } };

/** Category-led custom line (Slice 4.7): category decides the umbrella; optional atomic save to a catalog. */
export function CustomForm({ sectionId, companyId, initial, onClose, onSubmit, onSubmitCustom, allowedUmbrellas, extraCategories }: {
  sectionId: string; companyId: string; initial?: { name?: string };
  /** Invoices only: extra categories with no estimate umbrella (MA/SN contract categories). */
  extraCategories?: readonly string[];
  /** Invoices only: categories whose umbrella the document does not allow are not offered. */
  allowedUmbrellas?: readonly EstimateUmbrella[];
  onClose: () => void; onSubmit: (body: Body, preview?: PickerLinePreview) => Promise<boolean>;
  onSubmitCustom?: (body: Body, preview?: PickerLinePreview) => Promise<Result>;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { user } = useAuth();
  const api = useContext(PickerApiContext);
  const qc = useQueryClient();
  const scopeKey = [user?.activeCompanyId, user?.id, user?.activeRole] as const;
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [name, setName] = useState(initial?.name ?? "");
  const [detail, setDetail] = useState("");
  const [unit, setUnit] = useState<string>("EA");
  const [rate, setRate] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [save, setSave] = useState(false);
  const [errs, setErrs] = useState<{ name?: string; rate?: string; quantity?: string; category?: string }>({});
  const [serverError, setServerError] = useState<CustomSaveError | null>(null);
  const [pending, setPending] = useState(false);
  const submittingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const catsKey = pickerKeyFor(api, [SERVICE_CATEGORIES_API, ...scopeKey]);
  const cats = useQuery<ServiceCategory[]>({
    queryKey: catsKey,
    staleTime: 30_000,
    queryFn: ({ signal }) => fetchJson<ServiceCategory[]>(api.serviceCategoriesUrl, companyId, signal),
  });
  const { activeSet, itemByKey } = useRevenueGrid(companyId);
  const visibleExtraCategories = useMemo(
    () => extraCategories?.filter((k) => activeSet.has(k)),
    [extraCategories, activeSet],
  );
  const offered = (umbrella: EstimateUmbrella) => activeSet.has(umbrella) && (!allowedUmbrellas || allowedUmbrellas.includes(umbrella));
  const activeCats = useMemo(() => (cats.data ?? []).filter((c) => c.isActive && activeSet.has(c.defaultUmbrellaKey) && (!allowedUmbrellas || allowedUmbrellas.includes(c.defaultUmbrellaKey)))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)), [cats.data, allowedUmbrellas, activeSet]);

  // Hidden or inactive categories resolve to no target: never reused, never submitted.
  const target: Target | null = useMemo(() => {
    if (!categoryId) return null;
    if (categoryId.startsWith(INV)) {
      const key = categoryId.slice(INV.length);
      return visibleExtraCategories?.includes(key) ? { umbrella: key, save: { reason: "invoiceOnly" } } : null;
    }
    if (categoryId.startsWith(SVC)) {
      const c = activeCats.find((x) => x.id === categoryId.slice(SVC.length));
      return c ? { umbrella: c.defaultUmbrellaKey, save: { catalog: "service", serviceCategoryId: c.id } } : null;
    }
    if (categoryId in FIXED_TARGETS) {
      const resolved = resolveFixedTarget(categoryId as FixedCategory, activeSet);
      return offered(resolved.umbrella) ? resolved : null;
    }
    return null;
  }, [categoryId, activeCats, visibleExtraCategories, activeSet, allowedUmbrellas]);

  const saveTarget = target && "catalog" in target.save ? target.save : null;
  const catalogName = (c: SaveCatalog) => t(`estimateBuilder.customLine.catalogName.${c}`);
  const saveReason = !api.canSaveToCatalog ? t("estimateBuilder.customLine.saveReason.permission")
    : !target ? t("estimateBuilder.customLine.saveReason.category")
    : !saveTarget ? t(`estimateBuilder.customLine.saveReason.${(target.save as { reason: string }).reason}`)
    : !unitAllowed(saveTarget.catalog, unit) ? t("estimateBuilder.customLine.saveReason.unit", { unit: unitLabel(unit, t), catalog: catalogName(saveTarget.catalog) })
    : null;
  const saveOn = save && !saveReason && !!saveTarget;

  const debName = useDebounced(name.trim(), 250);
  const matchesEnabled = saveOn && debName.length >= 3 && name.trim() === debName;
  const matches = useQuery<CatalogMatch[]>({
    queryKey: ["estimate-catalog-matches", ...scopeKey, saveTarget?.catalog ?? null, saveTarget?.serviceCategoryId ?? null, debName],
    staleTime: 0,
    enabled: matchesEnabled,
    queryFn: ({ signal }) => fetchJson<CatalogMatch[]>(catalogMatchesUrl(saveTarget!, debName), companyId, signal),
  });
  const matchRows = matchesEnabled ? (matches.data ?? []).slice(0, 5) : [];

  // Any edit makes the previous server message stale; fields are never cleared.
  useEffect(() => { setServerError(null); }, [categoryId, name, unit, save]);

  async function send(body: Body, preview?: PickerLinePreview): Promise<boolean> {
    if (submittingRef.current) return false;
    submittingRef.current = true; setPending(true); setServerError(null);
    let result: Result;
    try {
      result = onSubmitCustom ? await onSubmitCustom(body, preview) : (await onSubmit(body, preview)) ? { ok: true } : { ok: false, error: null };
    } catch (error) { result = { ok: false, error }; }
    finally { submittingRef.current = false; if (mounted.current) setPending(false); }
    if (!mounted.current) return false;
    if (result.ok) { onClose(); return true; }
    const e = customSaveError(result.error);
    setServerError(e);
    if (e.code === "UMBRELLA_MISMATCH" || (e.status === 422 && saveTarget?.catalog === "service")) void qc.invalidateQueries({ queryKey: [...catsKey] });
    return false;
  }

  function checkQty(): string | null {
    const q = validQuantity(quantity);
    setErrs((x) => ({ ...x, quantity: q ? undefined : t("estimateBuilder.err.quantity") }));
    return q;
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const n: typeof errs = {};
    if (!target) n.category = t("estimateBuilder.customLine.categoryRequired");
    if (!name.trim()) n.name = t("estimateBuilder.err.required");
    const c = parseDollarsToCents(rate);
    if (c === null || c === "invalid") n.rate = t("estimateBuilder.err.rate");
    if (c === "tooLarge") n.rate = t("estimateBuilder.err.tooLarge");
    const qty = validQuantity(quantity);
    if (!qty) n.quantity = t("estimateBuilder.err.quantity");
    setErrs(n);
    if (Object.keys(n).length || typeof c !== "number" || !qty || !target) return;
    void send({
      lineType: "custom", sectionId, quantity: qty, name: name.trim(), ...(detail.trim() ? { detail: detail.trim() } : {}),
      unit, unitPriceCents: c, umbrellaKey: target.umbrella,
      reportCategory: chipReportCategory(),
      ...(saveOn && saveTarget ? { saveToCatalog: saveToCatalogBody(saveTarget) } : {}),
    });
  }

  /** Reuse an existing catalog item with the entered quantity, via its normal typed reference body. */
  function reuse(kind: SaveCatalog, item: CatalogMatch | ExistingItem) {
    const qty = checkQty();
    if (!qty) return;
    const preview: PickerLinePreview | undefined = item.unit && item.umbrellaKey && item.priceCents !== undefined
      ? { name: item.name, unit: normalizeEstimateUnit(item.unit) ?? item.unit, unitPriceCents: item.priceCents ?? 0,
        detail: "detail" in item ? item.detail ?? null : null, unitCostCents: "unitCostCents" in item ? item.unitCostCents ?? null : null,
        umbrellaKey: item.umbrellaKey, priceSource: kind === "hardscape" ? "catalog" : "quick_list" } : undefined;
    void send({ ...referenceBody(kind, item.id), sectionId, quantity: qty }, preview);
  }

  const chip = (on: boolean) => cn("inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--rail-active-icon))]",
    on ? "border-transparent bg-rail-active font-semibold text-rail-active-foreground" : "bg-background text-muted-foreground hover:bg-rail-hover");
  const sel = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
  const chipBtn = (id: string, label: string, type: RevenueType) => (
    <button key={id} type="button" role="radio" aria-checked={categoryId === id} className={chip(categoryId === id)}
      onClick={() => { setCategoryId(id); setErrs((x) => ({ ...x, category: undefined })); }} data-testid={`chip-custom-category-${id.replace(SVC, "service-").replace(INV, "invoice-")}`}>
      <TypeIcon type={type} className="h-3 w-3 shrink-0" />
      <span>{label}</span>
    </button>
  );

  const tradeGroups = useMemo(() => {
    const groups: Array<{
      id: string;
      trade?: RevenueTrade;
      isContracts?: boolean;
      chips: Array<{ id: string; label: string; type: RevenueType }>;
    }> = [];

    for (const trade of REVENUE_TRADES) {
      const chips: Array<{ id: string; label: string; type: RevenueType }> = [];
      const fixedForTrade = FIXED_BY_TRADE[trade] ?? [];
      for (const k of fixedForTrade) {
        const resolved = resolveFixedTarget(k, activeSet);
        if (!offered(resolved.umbrella)) continue;
        const meta = POSTING_KEY_META[resolved.umbrella];
        chips.push({ id: k, label: t(`estimateBuilder.customLine.cat.${k}`), type: meta.type });
      }
      for (const c of activeCats) {
        const meta = POSTING_KEY_META[c.defaultUmbrellaKey];
        if (meta.trade === trade) {
          chips.push({ id: `${SVC}${c.id}`, label: c.name, type: meta.type });
        }
      }
      if (trade === "snow" && visibleExtraCategories?.length) {
        for (const k of visibleExtraCategories) {
          const meta = POSTING_KEY_META[k as PostingKey];
          if (meta && meta.trade === "snow" && meta.type !== "contract") {
            chips.push({ id: `${INV}${k}`, label: t(`estimateBuilder.customLine.cat.${k}`), type: meta.type });
          }
        }
      }
      if (chips.length > 0) {
        groups.push({ id: trade, trade, chips });
      }
    }

    const contractKeys = (visibleExtraCategories ?? []).filter((k) => {
      const meta = POSTING_KEY_META[k as PostingKey];
      return meta?.type === "contract";
    });
    if (contractKeys.length > 0) {
      groups.push({
        id: "contracts",
        isContracts: true,
        chips: contractKeys.map((k) => ({
          id: `${INV}${k}`,
          label: t(`invoiceCenter.category.${k}`),
          type: "contract",
        })),
      });
    }

    return groups;
  }, [activeSet, activeCats, visibleExtraCategories, allowedUmbrellas, t]);

  /** RC4: the chosen chip's label, in English so reports group the same in every language. */
  function chipReportCategory(): string | undefined {
    if (!categoryId) return undefined;
    if (categoryId.startsWith(SVC)) return activeCats.find((c) => c.id === categoryId.slice(SVC.length))?.name;
    if (categoryId.startsWith(INV)) {
      const key = categoryId.slice(INV.length);
      return POSTING_KEY_META[key as PostingKey]?.type === "contract"
        ? t(`invoiceCenter.category.${key}`, { lng: "en" }) : t(`estimateBuilder.customLine.cat.${key}`, { lng: "en" });
    }
    return t(`estimateBuilder.customLine.cat.${categoryId}`, { lng: "en" });
  }

  const targetMeta = target ? POSTING_KEY_META[target.umbrella as PostingKey] : null;
  const targetQboName = target ? (itemByKey.get(target.umbrella)?.qboItemName ?? null) : null;

  const existing = serverError?.code === "CATALOG_ITEM_EXISTS" ? serverError.existing : undefined;
  const errorMsg = !serverError ? null
    : serverError.code === "CATALOG_ITEM_EXISTS" ? null
    : serverError.code === "UMBRELLA_MISMATCH" ? t("estimateBuilder.customLine.err.UMBRELLA_MISMATCH")
    : serverError.status === 404 || serverError.status === 409 ? t("estimateBuilder.conflict")
    : serverError.status === 422 ? t("estimateBuilder.err.unprocessable")
    : serverError.status === 400 ? t("estimateBuilder.err.invalid")
    : t("estimateBuilder.err.generic");

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("estimateBuilder.picker.title.custom")}</DialogTitle>
        <DialogDescription data-testid="text-custom-header">{t("estimateBuilder.customLine.header")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} noValidate className="grid gap-3" data-testid="form-free-entry">
        <div className="grid gap-2">
          <span id="custom-category-label" className="text-sm font-medium leading-none">{t("estimateBuilder.customLine.category")}<RequiredMark /></span>
          <div role="radiogroup" aria-labelledby="custom-category-label" aria-required="true" className="grid gap-2" data-testid="group-custom-category">
            {tradeGroups.map((group) => (
              <div key={group.id} className="flex flex-wrap items-center gap-1.5" data-testid={`group-custom-trade-${group.id}`}>
                {group.trade ? (
                  <TradeChip trade={group.trade} size="xs" />
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border bg-muted/60 px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-muted-foreground">
                    <FileText aria-hidden className="h-2.5 w-2.5 shrink-0" />
                    <span>{t("estimateBuilder.customLine.contractsGroup")}</span>
                  </span>
                )}
                {group.chips.map((c) => chipBtn(c.id, c.label, c.type))}
              </div>
            ))}
          </div>
          {cats.isError && (
            <p className="text-xs text-muted-foreground" data-testid="error-custom-service-categories">
              {t("estimateBuilder.customLine.catsError")}{" "}
              <button type="button" className="font-medium underline" onClick={() => void cats.refetch()} data-testid="button-custom-categories-retry">{t("estimateBuilder.picker.retry")}</button>
            </p>
          )}
          {target && categoryId === "landscape_all_in" && (
            <p className="text-xs text-muted-foreground" data-testid="text-custom-all-in-hint">{t("estimateBuilder.customLine.allInHint")}</p>
          )}
          <p className="text-xs text-muted-foreground" data-testid="text-custom-posts-to">
            {target && targetMeta ? (
              <>
                {t("estimateBuilder.customLine.postsTo")}{" "}
                <strong className="font-semibold text-foreground">
                  {t(`qboSetup.trade.${targetMeta.trade}`)} · {target.umbrella === "plants" ? t("qboSetup.umbrella.plants") : t(`qboSetup.typeCol.${targetMeta.type}`)}
                </strong>
                {" → "}
                <strong className={cn("font-semibold", targetQboName ? "text-foreground" : "text-[hsl(var(--est-warn))]")} data-testid="text-custom-qbo-item">
                  {targetQboName ?? t("qboSetup.notLinkedShort")}
                </strong>
              </>
            ) : t("estimateBuilder.customLine.pickCategory")}
          </p>
          {errs.category && <p className="text-xs text-destructive" data-testid="error-custom-category">{errs.category}</p>}
        </div>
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
            <select id="free-unit" aria-required="true" className={sel} value={unit} onChange={(e) => setUnit(e.target.value)} data-testid="select-free-unit">
              {CUSTOM_UNITS.map((u) => <option key={u} value={u}>{unitLabel(u, t)}</option>)}
            </select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="free-rate">{t("estimateBuilder.picker.rate")}<RequiredMark /></Label>
            <Input id="free-rate" aria-required="true" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} aria-invalid={!!errs.rate} className="tabular-nums" data-testid="input-free-rate" />
            {errs.rate && <p className="text-xs text-destructive">{errs.rate}</p>}
          </div>
          <div className="grid gap-1">
            <Label htmlFor="free-qty">{t("estimateBuilder.picker.quantity")}<RequiredMark /></Label>
            <Input id="free-qty" aria-required="true" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-invalid={!!errs.quantity} className="tabular-nums" data-testid="input-free-quantity" />
            {errs.quantity && <p className="text-xs text-destructive" data-testid="error-picker-quantity">{errs.quantity}</p>}
          </div>
        </div>

        <label className={cn("flex items-start gap-3 rounded-md border px-3 py-2.5 text-sm transition-colors",
          saveReason ? "cursor-not-allowed bg-muted/40" : "cursor-pointer bg-card hover:bg-rail-hover", saveOn && "border-[hsl(var(--rail-active-icon))]/50 bg-rail-active/40")}
          data-testid="card-save-catalog">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[hsl(var(--rail-active-icon))]" checked={saveOn} disabled={!!saveReason}
            onChange={(e) => setSave(e.target.checked)} aria-describedby="custom-save-help" data-testid="checkbox-save-catalog" />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 font-medium"><BookPlus className="h-3.5 w-3.5 text-muted-foreground" />
              {saveTarget ? t("estimateBuilder.customLine.saveTo", { catalog: catalogName(saveTarget.catalog) }) : t("estimateBuilder.customLine.saveGeneric")}
            </span>
            <span id="custom-save-help" className="block text-xs text-muted-foreground">
              {saveReason ? <span data-testid="text-save-reason">{saveReason}</span> : t("estimateBuilder.customLine.saveHelp")}
            </span>
          </span>
        </label>

        {matchRows.length > 0 && (
          <div role="region" aria-label={t("estimateBuilder.customLine.matchesLabel")} data-testid="panel-catalog-matches"
            className="rounded-md border border-[hsl(var(--est-warn))]/40 bg-[hsl(var(--est-warn-bg))]/60 p-3 text-sm">
            <p className="mb-2 flex items-start gap-1.5 text-[hsl(var(--est-warn))]"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="font-medium">{t("estimateBuilder.customLine.matches", { count: matchRows.length })}</span></p>
            <ul className="divide-y rounded border bg-background">
              {matchRows.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 px-2.5 py-1.5" data-testid={`row-match-${m.id}`}>
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{m.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {[m.categoryName, unitLabel(m.unit, t), m.priceCents != null ? formatCents(m.priceCents, lang) : t("estimateBuilder.picker.noDefault")].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <Button type="button" size="sm" variant="outline" className="h-7 shrink-0" disabled={pending} onClick={() => reuse(saveTarget!.catalog, m)} data-testid={`button-use-match-${m.id}`}>
                    {t("estimateBuilder.customLine.useInstead")}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {matchesEnabled && matches.isError && (
          <p role="alert" className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="error-catalog-matches">
            <AlertTriangle className="h-3.5 w-3.5 text-[hsl(var(--est-warn))]" />{t("estimateBuilder.customLine.matchesError")}
            <button type="button" className="font-medium underline" onClick={() => void matches.refetch()} data-testid="button-matches-retry">{t("estimateBuilder.picker.retry")}</button>
          </p>
        )}
        {existing && (
          <div role="alert" className="rounded-md border border-[hsl(var(--est-warn))]/40 bg-[hsl(var(--est-warn-bg))]/60 p-3 text-sm" data-testid="alert-catalog-exists">
            <p className="font-medium">{t("estimateBuilder.customLine.exists", { name: existing.name, catalog: catalogName(existing.kind) })}</p>
            {canReuse(existing) ? (
              <Button type="button" size="sm" variant="outline" className="mt-2 h-7" disabled={pending} onClick={() => reuse(existing.kind, existing)} data-testid="button-use-existing">
                {t("estimateBuilder.customLine.useInstead")}
              </Button>
            ) : <p className="mt-1 text-xs text-muted-foreground" data-testid="text-existing-inactive">{t("estimateBuilder.customLine.existsInactive")}</p>}
          </div>
        )}
        {serverError?.code === "CATALOG_ITEM_EXISTS" && !existing && (
          <p role="alert" className="text-xs font-medium text-destructive" data-testid="error-custom-save">{t("estimateBuilder.customLine.existsUnknown")}</p>
        )}
        {errorMsg && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" data-testid="error-custom-save">{errorMsg}</p>}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={onClose} data-testid="button-picker-cancel">{t("estimateBuilder.cancel")}</Button>
          <Button type="submit" disabled={pending || !target} data-testid="button-free-add">
            {pending ? t("estimateBuilder.picker.adding") : saveOn ? t("estimateBuilder.customLine.addAndSave") : t("estimateBuilder.picker.add")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
