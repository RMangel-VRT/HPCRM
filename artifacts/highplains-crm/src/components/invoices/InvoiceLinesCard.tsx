import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { formatCents } from "@/lib/hardscapeCatalog";
import { moneyOrText } from "@/lib/estimateSettings";
import { cn } from "@/lib/utils";
import {
  INVOICES_API, centsToInput, displayQty, dollarsToCents, invoiceGet, invoiceKeys, normalizeQty,
  type InvoiceDetailDto, type InvoiceLaborRates,
} from "@/lib/invoices";
import { INVOICE_CATEGORIES_BY_PREFIX, type InvoiceCategory, type InvoiceLineDto, type InvoicePrefix, type PatchInvoiceLineInput } from "@shared/schema";

export const DEFAULT_MANUAL_CATEGORY: Record<InvoicePrefix, InvoiceCategory> = { PR: "landscape_materials", MA: "grounds_contract", SN: "snow_services" };

type Focus = "description" | "quantity" | null;
export interface LinesActions {
  addLabor: (rateKey: string) => Promise<void>;
  /** sectionLabel is sent only for sectioned (accepted-estimate) invoices. */
  addLine: (sectionLabel?: string) => Promise<void>;
  patchLine: (lineId: string, patch: PatchInvoiceLineInput) => Promise<boolean>;
  deleteLine: (lineId: string) => Promise<void>;
  reorder: (lineIds: string[]) => Promise<void>;
}

/** Ticket and estimate source lines carry the draft's claim on its job; they can be edited but never deleted. */
export const isSourceLine = (l: Pick<InvoiceLineDto, "sourceType">) => l.sourceType === "ticket" || l.sourceType === "estimate_line";

/** Lines with any section label group by section (estimate invoices); all others group by category, matching the PDF. */
export const isSectioned = (lines: InvoiceLineDto[]) => lines.some((l) => !!l.sectionLabel);
const groupKey = (l: InvoiceLineDto, sectioned: boolean) => sectioned ? `section:${l.sectionLabel ?? ""}` : l.category;
export function groupLines(lines: InvoiceLineDto[]) {
  const sectioned = isSectioned(lines);
  const groups: { key: string; category: InvoiceCategory; section: string | null; lines: InvoiceLineDto[] }[] = [];
  for (const l of [...lines].sort((a, b) => a.displayOrder - b.displayOrder)) {
    const key = groupKey(l, sectioned);
    const g = groups.find((x) => x.key === key);
    if (g) g.lines.push(l); else groups.push({ key, category: l.category, section: sectioned ? (l.sectionLabel ?? "") : null, lines: [l] });
  }
  return groups;
}

/** Swap a line with its neighbour inside its category group; returns the full new id order. */
export function moveWithinGroup(lines: InvoiceLineDto[], lineId: string, dir: -1 | 1): string[] | null {
  const ordered = groupLines(lines).flatMap((g) => g.lines);
  const idx = ordered.findIndex((l) => l.id === lineId);
  const target = idx + dir;
  const sectioned = isSectioned(lines);
  if (idx < 0 || target < 0 || target >= ordered.length || groupKey(ordered[target], sectioned) !== groupKey(ordered[idx], sectioned)) return null;
  const ids = ordered.map((l) => l.id);
  [ids[idx], ids[target]] = [ids[target], ids[idx]];
  return ids;
}

export function InvoiceLinesCard({ invoice, editable, companyId, userId, actions, focus }: {
  invoice: InvoiceDetailDto; editable: boolean; companyId: string; userId: string; actions: LinesActions;
  focus: { lineId: string; field: Focus } | null;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const groups = useMemo(() => groupLines(invoice.lines), [invoice.lines]);
  const [deleting, setDeleting] = useState<InvoiceLineDto | null>(null);
  const allowed = INVOICE_CATEGORIES_BY_PREFIX[invoice.invoicePrefix];
  const canAddLabor = allowed.includes("landscape_labor") || allowed.includes("irrigation_labor");
  const sectioned = isSectioned(invoice.lines);
  const sections = useMemo(() => groups.map((g) => g.section).filter((x): x is string => !!x), [groups]);

  return (
    <section className="min-w-0 max-w-full overflow-hidden rounded-md border bg-card" data-testid="card-invoice-lines">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <h2 className="text-sm font-semibold">{t("invoiceCenter.lines.title")} <span className="font-normal text-muted-foreground" data-testid="text-lines-grouping">· {t(sectioned ? "invoiceCenter.ic8.groupedSections" : "invoiceCenter.lines.grouped")}</span></h2>
        {editable && (
          <div className="flex gap-2">
            {canAddLabor && <AddLaborMenu invoice={invoice} companyId={companyId} userId={userId} onPick={actions.addLabor} />}
            {sectioned ? <AddSectionLineMenu sections={sections} onPick={(s) => void actions.addLine(s)} /> : (
              <Button size="sm" variant="outline" onClick={() => void actions.addLine()} data-testid="button-add-line"><Plus className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.lines.addLine")}</Button>
            )}
          </div>
        )}
      </div>
      {invoice.lines.length === 0 ? (
        <div className="px-5 py-10 text-center text-sm text-muted-foreground" data-testid="empty-lines">
          {t(editable ? "invoiceCenter.lines.empty" : "invoiceCenter.lines.emptyReadOnly")}
        </div>
      ) : (
        <div className="w-full max-w-full overflow-x-auto">
          <table className="w-full min-w-[720px] table-fixed text-sm">
            <thead className="bg-[hsl(var(--table-header))] text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">{t("invoiceCenter.lines.description")}</th>
                <th className="w-[76px] px-2 py-2 text-right font-medium">{t("invoiceCenter.lines.qty")}</th>
                <th className="w-[76px] px-2 py-2 font-medium">{t("invoiceCenter.lines.unit")}</th>
                <th className="w-[150px] px-2 py-2 text-right font-medium">{t("invoiceCenter.lines.rate")}</th>
                <th className="w-[104px] px-2 py-2 text-right font-medium">{t("invoiceCenter.lines.amount")}</th>
                {editable && <th className="relative w-[84px] px-2 py-2"><span className="sr-only">{t("invoiceCenter.lines.actions")}</span></th>}
              </tr>
            </thead>
            {groups.map((g) => {
              const groupTotal = g.lines.reduce((s, l) => s + (l.amountCents ?? 0), 0);
              return (
                <tbody key={g.key} data-testid={g.section != null ? `group-section-${g.section}` : `group-${g.category}`}>
                  <tr className="border-t bg-muted/40">
                    <td colSpan={4} className={cn("px-3 py-1.5 text-xs font-semibold text-[hsl(var(--rail-heading))]", g.section == null && "uppercase tracking-wide")}>
                      {g.section != null ? (g.section || t("invoiceCenter.ic8.additionalWork")) : t(`invoiceCenter.category.${g.category}`)}</td>
                    <td className="px-2 py-1.5 text-right text-xs font-semibold tabular-nums" data-testid={g.section != null ? `text-section-total-${g.section}` : `text-group-total-${g.category}`}>{formatCents(groupTotal, lang)}</td>
                    {editable && <td />}
                  </tr>
                  {g.lines.map((l, i) => (
                    <LineRow key={l.id} line={l} prefix={invoice.invoicePrefix} editable={editable} lang={lang} actions={actions}
                      sourceProtected={!!invoice.supersedesInvoiceId && l.sourceType !== "manual"}
                      canUp={i > 0} canDown={i < g.lines.length - 1} focusField={focus?.lineId === l.id ? focus.field : null}
                      onMove={(dir) => { const ids = moveWithinGroup(invoice.lines, l.id, dir); if (ids) void actions.reorder(ids); }}
                      onDelete={() => setDeleting(l)} />
                  ))}
                </tbody>
              );
            })}
          </table>
        </div>
      )}
      <AlertDialog open={!!deleting} onOpenChange={(o) => { if (!o) setDeleting(null); }}>
        <AlertDialogContent data-testid="dialog-delete-line">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("invoiceCenter.lines.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("invoiceCenter.lines.deleteDesc", { name: deleting?.description || t("invoiceCenter.lines.untitled") })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-delete-line-cancel">{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" data-testid="button-delete-line-confirm"
              onClick={() => { if (deleting) void actions.deleteLine(deleting.id); setDeleting(null); }}>{t("invoiceCenter.lines.delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** Sectioned invoices: a new line joins an existing estimate section or "Additional work". */
function AddSectionLineMenu({ sections, onPick }: { sections: string[]; onPick: (section: string) => void }) {
  const { t } = useTranslation();
  const extra = t("invoiceCenter.ic8.additionalWork");
  const options = sections.includes(extra) ? sections : [...sections, extra];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" data-testid="button-add-line"><Plus className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.lines.addLine")}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" onCloseAutoFocus={(e) => e.preventDefault()} data-testid="menu-add-line-section">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t("invoiceCenter.ic8.pickSection")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {options.map((s) => (
          <DropdownMenuItem key={s} onSelect={() => onPick(s)} data-testid={`item-add-line-section-${s}`}>{s}</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AddLaborMenu({ invoice, companyId, userId, onPick }: { invoice: InvoiceDetailDto; companyId: string; userId: string; onPick: (rateKey: string) => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const rates = useQuery<InvoiceLaborRates>({
    queryKey: [...invoiceKeys.laborRates(companyId, userId, invoice.id), invoice.customerId],
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/${encodeURIComponent(invoice.id)}/labor-rates`, companyId, signal),
    enabled: open,
    staleTime: 60_000,
  });
  const allowed = INVOICE_CATEGORIES_BY_PREFIX[invoice.invoicePrefix];
  const items = (rates.data?.items ?? []).filter((r) => allowed.includes(r.line === "irrigation" ? "irrigation_labor" : "landscape_labor"));
  const season = (line?: string) => rates.data?.governingContexts?.find((g) => g.line === line)?.seasonLabel ?? null;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" data-testid="button-add-labor"><Plus className="mr-1 h-3.5 w-3.5" />{t("invoiceCenter.lines.addLabor")}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80" onCloseAutoFocus={(e) => e.preventDefault()} data-testid="menu-add-labor">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t("invoiceCenter.lines.ratesFor", { customer: invoice.customerName })}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {rates.isLoading && <div className="space-y-1.5 p-2" role="status" data-testid="labor-rates-loading">{[0, 1, 2].map((i) => <div key={i} className="h-8 animate-pulse rounded bg-muted" />)}</div>}
        {rates.isError && <div className="p-2 text-xs text-destructive" role="alert" data-testid="labor-rates-error">
          {t("invoiceCenter.lines.ratesError")} <button type="button" className="underline" onClick={() => void rates.refetch()}>{t("invoiceCenter.retry")}</button>
        </div>}
        {rates.isSuccess && items.length === 0 && <div className="p-2 text-xs text-muted-foreground" data-testid="labor-rates-empty">{t("invoiceCenter.lines.ratesEmpty")}</div>}
        {items.map((r) => {
          const price = moneyOrText(r.rateCents, r.priceText, i18n.language);
          const s = season(r.line);
          return (
            <DropdownMenuItem key={r.rateKey} className="flex items-start justify-between gap-3" onSelect={() => void onPick(r.rateKey)} data-testid={`item-labor-rate-${r.rateKey}`}>
              <span className="min-w-0">
                <span className="block font-medium">{r.label}</span>
                <span className="block text-[11px] text-muted-foreground">
                  {r.source === "contract" ? (s ? t("invoiceCenter.lines.contractSeason", { season: s }) : t("invoiceCenter.lines.contract")) : t("invoiceCenter.lines.standardCard")}
                </span>
              </span>
              <span className="shrink-0 tabular-nums">{price ?? "—"}{price && r.unit ? `/${r.unit}` : ""}</span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type Draft = { description: string; quantity: string; unit: string; rate: string };
const draftOf = (l: InvoiceLineDto): Draft => ({ description: l.description, quantity: displayQty(l.quantity), unit: l.unit, rate: centsToInput(l.rateCents) });
const cellInput = "h-7 w-full rounded border border-transparent bg-transparent px-1.5 text-sm hover:border-input focus:border-input focus:bg-background focus:outline-none focus:ring-1 focus:ring-ring disabled:hover:border-transparent aria-[invalid=true]:border-destructive";

function LineRow({ line, prefix, editable, lang, actions, canUp, canDown, focusField, onMove, onDelete, sourceProtected }: {
  line: InvoiceLineDto; prefix: InvoicePrefix; editable: boolean; lang: string; actions: LinesActions;
  sourceProtected: boolean;
  canUp: boolean; canDown: boolean; focusField: Focus; onMove: (dir: -1 | 1) => void; onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [d, setD] = useState<Draft>(() => draftOf(line));
  const [invalid, setInvalid] = useState<keyof Draft | null>(null);
  const focused = useRef<keyof Draft | null>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLInputElement>(null);
  // Server values win after each save, except for the field the user is typing in.
  useEffect(() => {
    const fresh = draftOf(line);
    setD((cur) => (focused.current ? { ...fresh, [focused.current]: cur[focused.current] } : fresh));
  }, [line]);
  useEffect(() => {
    if (focusField === "quantity") qtyRef.current?.focus();
    if (focusField === "description") descRef.current?.focus();
  }, [focusField]);

  const unpriced = line.amountCents == null;
  const allowed = INVOICE_CATEGORIES_BY_PREFIX[prefix];
  const options = allowed.includes(line.category) ? allowed : [line.category, ...allowed];

  async function commit(field: keyof Draft) {
    focused.current = null;
    const v = d[field];
    let patch: PatchInvoiceLineInput | null = null;
    if (field === "description") { if (v.trim() !== line.description) patch = { description: v.trim() }; }
    else if (field === "unit") { if (!v.trim()) { setD((x) => ({ ...x, unit: line.unit })); return; } if (v.trim() !== line.unit) patch = { unit: v.trim() }; }
    else if (field === "quantity") {
      const q = normalizeQty(v);
      if (q === undefined) { setInvalid("quantity"); return; }
      const same = q === null ? line.quantity === null : line.quantity !== null && displayQty(line.quantity) === displayQty(q.includes(".") ? q.padEnd(q.indexOf(".") + 3, "0") : `${q}.00`);
      if (!same) patch = { quantity: q };
    } else {
      const c = dollarsToCents(v);
      if (c === undefined) { setInvalid("rate"); return; }
      if (c !== line.rateCents) patch = { rateCents: c };
    }
    setInvalid(null);
    if (patch) { const ok = await actions.patchLine(line.id, patch); if (!ok) setD(draftOf(line)); }
  }
  const bind = (field: keyof Draft) => ({
    value: d[field], disabled: !editable, "aria-invalid": invalid === field,
    onFocus: () => { focused.current = field; },
    onChange: (e: { target: { value: string } }) => { setD((x) => ({ ...x, [field]: e.target.value })); if (invalid === field) setInvalid(null); },
    onBlur: () => { void commit(field); },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); },
  });

  return (
    <tr id={`invoice-line-${line.id}`} className={cn("border-t align-top", unpriced && "bg-[hsl(var(--est-warn-bg)/0.55)]")} data-testid={`row-line-${line.id}`} data-unpriced={unpriced || undefined}>
      <td className="px-3 py-1.5">
        <input ref={descRef} {...bind("description")} className={cn(cellInput, "font-medium")} placeholder={t("invoiceCenter.lines.descPlaceholder")}
          aria-label={t("invoiceCenter.lines.description")} maxLength={500} data-testid={`input-line-description-${line.id}`} />
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 px-1.5">
          <select value={line.category} disabled={!editable} aria-label={t("invoiceCenter.lines.category")}
            onChange={(e) => void actions.patchLine(line.id, { category: e.target.value as InvoiceCategory })}
            className="h-6 rounded border bg-background px-1 text-[11px] text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring disabled:border-transparent disabled:bg-transparent"
            data-testid={`select-line-category-${line.id}`}>
            {options.map((c) => <option key={c} value={c}>{t(`invoiceCenter.category.${c}`)}</option>)}
          </select>
          <span className="rounded-sm bg-muted px-1.5 py-px text-[11px] text-muted-foreground" data-testid={`chip-line-source-${line.id}`}>
            {line.sourceLabel || t(`invoiceCenter.source.${line.sourceType}`)}
          </span>
        </div>
      </td>
      <td className="px-2 py-1.5">
        <input ref={qtyRef} {...bind("quantity")} inputMode="decimal" className={cn(cellInput, "text-right tabular-nums")} aria-label={t("invoiceCenter.lines.qty")} data-testid={`input-line-qty-${line.id}`} />
      </td>
      <td className="px-2 py-1.5">
        <input {...bind("unit")} className={cellInput} aria-label={t("invoiceCenter.lines.unit")} maxLength={500} data-testid={`input-line-unit-${line.id}`} />
      </td>
      <td className="px-2 py-1.5 text-right">
        <div className="flex items-center justify-end">
          <span aria-hidden className="pr-0.5 text-muted-foreground">$</span>
          <input {...bind("rate")} inputMode="decimal" className={cn(cellInput, "w-[96px] text-right tabular-nums")} aria-label={t("invoiceCenter.lines.rate")} placeholder="—" data-testid={`input-line-rate-${line.id}`} />
        </div>
        <RateProvenance line={line} lang={lang} editable={editable} onReset={(cents) => void actions.patchLine(line.id, { rateCents: cents })} />
      </td>
      <td className="px-2 py-2 text-right tabular-nums" data-testid={`text-line-amount-${line.id}`}>
        {unpriced ? <span className="text-xs font-medium text-[hsl(var(--est-warn))]">{t("invoiceCenter.lines.needsPrice")}</span> : formatCents(line.amountCents, lang)}
      </td>
      {editable && (
        <td className="px-1 py-1.5">
          <div className="flex justify-end gap-0.5">
            <IconBtn label={t("invoiceCenter.lines.moveUp")} disabled={!canUp} onClick={() => onMove(-1)} testId={`button-line-up-${line.id}`}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
            <IconBtn label={t("invoiceCenter.lines.moveDown")} disabled={!canDown} onClick={() => onMove(1)} testId={`button-line-down-${line.id}`}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
            {isSourceLine(line) || sourceProtected
              ? <span className="inline-block w-[22px]" title={t("invoiceCenter.ic8.sourceLineKept")} aria-label={t("invoiceCenter.ic8.sourceLineKept")} data-testid={`text-line-source-kept-${line.id}`} />
              : <IconBtn label={t("invoiceCenter.lines.delete")} onClick={onDelete} danger testId={`button-line-delete-${line.id}`}><Trash2 className="h-3.5 w-3.5" /></IconBtn>}
          </div>
        </td>
      )}
    </tr>
  );
}

function IconBtn({ label, onClick, disabled, danger, testId, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; testId: string; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
      className={cn("rounded p-1 text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30 disabled:hover:bg-transparent",
        danger ? "hover:text-destructive" : "hover:text-foreground")} data-testid={testId}>{children}</button>
  );
}

/** Green "Contract rate" / grey "Standard rate" when matching; amber "Contract $85.00 · reset" when it differs. */
export function RateProvenance({ line, lang, editable, onReset }: { line: InvoiceLineDto; lang: string; editable: boolean; onReset: (cents: number) => void }) {
  const { t } = useTranslation();
  if (line.rateSource !== "contract" && line.rateSource !== "rate_card") return null;
  const isContract = line.rateSource === "contract";
  if (line.resolvedRateCents == null || line.rateCents === line.resolvedRateCents) {
    return (
      <span className={cn("mt-0.5 block px-1.5 text-[11px]", isContract ? "text-[hsl(var(--success))]" : "text-muted-foreground")} data-testid={`text-rate-source-${line.id}`}>
        {t(isContract ? "invoiceCenter.lines.contractRate" : "invoiceCenter.lines.standardRate")}
      </span>
    );
  }
  const resolved = line.resolvedRateCents;
  return (
    <span className="mt-0.5 block px-1.5 text-[11px] text-[hsl(var(--est-warn))]" data-testid={`text-rate-differs-${line.id}`}>
      {t(isContract ? "invoiceCenter.lines.contractWas" : "invoiceCenter.lines.standardWas", { amount: formatCents(resolved, lang) })}
      {editable && <> · <button type="button" className="font-medium underline underline-offset-2 hover:no-underline" onClick={() => onReset(resolved)} data-testid={`button-rate-reset-${line.id}`}>{t("invoiceCenter.lines.reset")}</button></>}
    </span>
  );
}
