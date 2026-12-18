import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { formatCents } from "@/lib/hardscapeCatalog";
import { storeInvoiceDetail, useCompanyGuard, type InvoiceDetailDto } from "@/lib/invoices";
import {
  billProjectProgress,
  billProjectRemaining,
  computePriorLineStates,
  computeWorkPreview,
  formatDoneLabel,
  formatPct,
  formatQtyNumber,
  invalidateProjectBilling,
  isLumpSumLine,
  projectBillingErrorMessage,
} from "@/lib/projectBilling";
import { cn } from "@/lib/utils";
import type { ProgressBillLineInput, ProjectLedgerDto, ProjectLedgerLineDto } from "@shared/schema";

export interface BillWorkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "work" | "remaining";
  ledger: ProjectLedgerDto;
  companyId: string;
  userId: string;
  onSaved?: (detail: InvoiceDetailDto) => void;
}

export function BillWorkDialog({
  open,
  onOpenChange,
  mode,
  ledger,
  companyId,
  userId,
  onSaved,
}: BillWorkDialogProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { toast } = useToast();
  const sameCompany = useCompanyGuard(companyId);

  const existingDraft = useMemo(
    () => ledger.invoices.find((i) => i.status === "draft") ?? null,
    [ledger.invoices],
  );

  const priorByLine = useMemo(
    () => computePriorLineStates(ledger, existingDraft?.id ?? null),
    [ledger, existingDraft?.id],
  );

  const acceptedLines = useMemo(
    () => ledger.lines.filter((l) => !l.removed),
    [ledger.lines],
  );

  const sections = useMemo(() => {
    const order: string[] = [];
    const grouped = new Map<string, ProjectLedgerLineDto[]>();
    for (const l of acceptedLines) {
      if (!grouped.has(l.section)) {
        order.push(l.section);
        grouped.set(l.section, []);
      }
      grouped.get(l.section)!.push(l);
    }
    return order.map((name) => ({ name, lines: grouped.get(name)! }));
  }, [acceptedLines]);

  const [targets, setTargets] = useState<Record<string, number>>({});
  const [showAll, setShowAll] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const initial: Record<string, number> = {};
    for (const line of acceptedLines) {
      const prior = priorByLine.get(line.id);
      const doneBefore = prior?.doneBefore ?? 0;
      if (mode === "remaining") {
        initial[line.id] = 1;
      } else {
        const draftCell = existingDraft ? line.cells[existingDraft.id] : undefined;
        const draftDone = draftCell?.doneToDate ?? 0;
        // PC4: start from recorded progress when it is ahead of what is billed or drafted.
        const recorded = line.completeToDate ?? 0;
        initial[line.id] = Math.min(1, Math.max(doneBefore, recorded, draftDone));
      }
    }
    setTargets(initial);
    setShowAll(false);
    setError(null);
  }, [open, mode, acceptedLines, priorByLine, existingDraft]);

  const preview = useMemo(
    () => computeWorkPreview(ledger, targets, existingDraft?.id ?? null),
    [ledger, targets, existingDraft?.id],
  );

  const openLines = useMemo(
    () => acceptedLines.filter((l) => !preview.byLine.get(l.id)?.fullyBilledBefore),
    [acceptedLines, preview.byLine],
  );
  const fullLines = useMemo(
    () => acceptedLines.filter((l) => preview.byLine.get(l.id)?.fullyBilledBefore),
    [acceptedLines, preview.byLine],
  );

  function setLineTarget(line: ProjectLedgerLineDto, nextFraction: number) {
    const doneBefore = priorByLine.get(line.id)?.doneBefore ?? 0;
    const clamped = Math.max(doneBefore, Math.min(1, Number.isFinite(nextFraction) ? nextFraction : doneBefore));
    setTargets((prev) => ({ ...prev, [line.id]: clamped }));
    setError(null);
  }

  function markSectionDone(secLines: ProjectLedgerLineDto[]) {
    setTargets((prev) => {
      const next = { ...prev };
      for (const l of secLines) next[l.id] = 1;
      return next;
    });
    setError(null);
  }

  async function handleSubmit() {
    if (saving) return;
    const captured = companyId;
    setSaving(true);
    setError(null);
    try {
      const allAt100 = acceptedLines.every((l) => (targets[l.id] ?? 0) >= 1);
      let detail: InvoiceDetailDto;
      if (mode === "remaining" && allAt100) {
        detail = await billProjectRemaining(captured, ledger.estimate.estimateId);
      } else {
        const payloadLines: ProgressBillLineInput[] = acceptedLines.map((line) => {
          const frac = targets[line.id] ?? priorByLine.get(line.id)?.doneBefore ?? 0;
          if (isLumpSumLine(line)) {
            return {
              estimateLineId: line.id,
              donePercent: Math.round(frac * 10000) / 100,
            };
          }
          const qty = Math.round((Number(line.quantity) || 0) * frac * 100) / 100;
          return {
            estimateLineId: line.id,
            doneQuantity: qty.toFixed(2),
          };
        });
        detail = await billProjectProgress(captured, ledger.estimate.estimateId, payloadLines);
      }
      if (!sameCompany(captured)) return;
      storeInvoiceDetail(captured, userId, detail);
      invalidateProjectBilling(captured, userId, ledger.estimate.estimateId, ledger.estimate.ticketId);
      toast({
        title: existingDraft
          ? t("projectBilling.toast.updated", { number: detail.number })
          : t("projectBilling.toast.created", { number: detail.number }),
      });
      onOpenChange(false);
      onSaved?.(detail);
    } catch (err) {
      if (!sameCompany(captured)) return;
      setError(projectBillingErrorMessage(err, t));
    } finally {
      if (sameCompany(captured)) setSaving(false);
    }
  }

  const net = ledger.totals.estimateNetCents;
  const heading =
    mode === "remaining"
      ? t("projectBilling.work.titleRemaining")
      : existingDraft
        ? t("projectBilling.work.titleUpdateDraft", { number: existingDraft.number })
        : t("projectBilling.work.title");

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="flex max-h-[90vh] max-w-5xl flex-col gap-3 overflow-hidden" data-testid="dialog-bill-work">
        <DialogHeader>
          <DialogTitle data-testid="text-work-dialog-title">{heading}</DialogTitle>
          <DialogDescription>
            {mode === "remaining"
              ? t("projectBilling.work.descriptionRemaining")
              : t("projectBilling.work.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {existingDraft && mode === "work" && (
            <div
              role="status"
              data-testid="banner-work-existing-draft"
              className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t("projectBilling.work.existingDraftWarning", { number: existingDraft.number })}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="alert-work-error"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          )}

          {/* Four after-discount tiles */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" data-testid="work-dialog-tiles">
            <div className="rounded-lg border border-t-[3px] border-t-[#4f8524] bg-card px-3 py-2" data-testid="tile-work-billed">
              <div className="text-xs text-muted-foreground">{t("projectBilling.work.tileBilledSoFar")}</div>
              <div className="mt-0.5 text-lg font-bold tabular-nums">{formatCents(preview.billedNetBeforeCents, lang)}</div>
              <div className="text-xs text-muted-foreground">
                {t("projectBilling.work.tileBilledSoFarSub", {
                  pct: formatPct(net > 0 ? preview.billedNetBeforeCents / net : 0),
                  count: preview.priorInvoiceCount,
                })}
              </div>
            </div>
            <div className="rounded-lg border border-t-[3px] border-t-muted-foreground/60 bg-card px-3 py-2" data-testid="tile-work-rem-before">
              <div className="text-xs text-muted-foreground">{t("projectBilling.work.tileStillBefore")}</div>
              <div className="mt-0.5 text-lg font-bold tabular-nums">{formatCents(preview.remBeforeCents, lang)}</div>
              <div className="text-xs text-muted-foreground">
                {t("projectBilling.work.tileLinesOpen", { open: preview.openCount, total: preview.totalCount })}
              </div>
            </div>
            <div className="rounded-lg border border-t-[3px] border-t-[#d9a520] bg-card px-3 py-2" data-testid="tile-work-this">
              <div className="text-xs text-muted-foreground">{t("projectBilling.work.tileThisInvoice")}</div>
              <div className="mt-0.5 text-lg font-bold tabular-nums">{formatCents(preview.thisNetCents, lang)}</div>
              <div className="text-xs text-muted-foreground">
                {t("projectBilling.work.tileThisInvoiceSub", {
                  gross: formatCents(preview.grossCents, lang),
                  discount: formatCents(preview.discountCents, lang),
                })}
              </div>
            </div>
            <div className="rounded-lg border border-t-[3px] border-t-foreground/60 bg-card px-3 py-2" data-testid="tile-work-rem-after">
              <div className="text-xs text-muted-foreground">{t("projectBilling.work.tileStillAfter")}</div>
              <div className="mt-0.5 text-lg font-bold tabular-nums">{formatCents(preview.remAfterCents, lang)}</div>
              <div className="text-xs text-muted-foreground">
                {t("projectBilling.tiles.ofEstimate", { pct: formatPct(net > 0 ? preview.remAfterCents / net : 0) })}
              </div>
            </div>
          </div>
          <p className="-mt-1 text-[11px] text-muted-foreground">{t("projectBilling.work.tilesNote")}</p>

          {/* Filter switch & legend */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div role="group" aria-label={t("projectBilling.work.filterAria")} className="inline-flex overflow-hidden rounded-md border">
              <button
                type="button"
                aria-pressed={!showAll}
                onClick={() => setShowAll(false)}
                data-testid="button-work-filter-open"
                className={cn(
                  "px-2.5 py-1 font-medium transition-colors",
                  !showAll ? "bg-foreground text-background" : "bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                {t("projectBilling.work.filterOpen", { count: openLines.length })}
              </button>
              <button
                type="button"
                aria-pressed={showAll}
                onClick={() => setShowAll(true)}
                data-testid="button-work-filter-all"
                className={cn(
                  "px-2.5 py-1 font-medium transition-colors",
                  showAll ? "bg-foreground text-background" : "bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                {t("projectBilling.work.filterAll", { count: acceptedLines.length })}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <i className="inline-block h-2.5 w-2.5 rounded-sm bg-[#4f8524]" />
                {t("projectBilling.work.legendBilledBefore")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <i className="inline-block h-2.5 w-2.5 rounded-sm bg-[#d9a520]" />
                {t("projectBilling.work.legendThisInvoice")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <i className="inline-block h-2.5 w-2.5 rounded-sm bg-muted" />
                {t("projectBilling.work.legendStillToBill")}
              </span>
            </div>
          </div>

          {/* Lines table */}
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[740px] border-collapse text-sm tabular-nums" data-testid="table-work-lines">
              <thead className="sticky top-0 z-10 bg-muted/60 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">{t("projectBilling.work.colLine")}</th>
                  <th className="px-2 py-2 text-right font-medium">{t("projectBilling.work.colDoneToDate")}</th>
                  <th className="px-2 py-2 text-right font-medium">{t("projectBilling.work.colValueDone")}</th>
                  <th className="px-2 py-2 text-right font-medium">{t("projectBilling.work.colBilledBefore")}</th>
                  <th className="px-2 py-2 text-right font-medium">{t("projectBilling.work.colThisInvoice")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("projectBilling.work.colStillAfter")}</th>
                </tr>
              </thead>
              <tbody>
                {sections.map((sec) => {
                  const secOpen = sec.lines.filter((l) => !preview.byLine.get(l.id)?.fullyBilledBefore);
                  if (!secOpen.length && !showAll) return null;
                  const secRem = sec.lines.reduce(
                    (sum, l) => sum + Math.max(0, l.amountCents - (priorByLine.get(l.id)?.billedBefore ?? 0)),
                    0,
                  );
                  const visibleLines = showAll ? sec.lines : secOpen;
                  return [
                    <tr
                      key={`sec-${sec.name}`}
                      className="border-t bg-blue-50/70 dark:bg-blue-950/30"
                      data-testid={`work-section-${sec.name}`}
                    >
                      <td colSpan={6} className="px-3 py-1.5 text-left text-xs font-semibold">
                        <span>{sec.name}</span>
                        <span className="ml-2 font-normal text-muted-foreground">
                          {secOpen.length > 0 ? (
                            t("projectBilling.work.sectionOpenSummary", {
                              amount: formatCents(secRem, lang),
                              open: secOpen.length,
                              total: sec.lines.length,
                            })
                          ) : (
                            <span className="font-medium text-emerald-700 dark:text-emerald-400">
                              ✓ {t("projectBilling.work.sectionFullyBilled")}
                            </span>
                          )}
                        </span>
                        {secOpen.length > 0 && (
                          <button
                            type="button"
                            onClick={() => markSectionDone(sec.lines)}
                            data-testid={`button-mark-section-done-${sec.name}`}
                            className="ml-2 font-normal text-primary underline hover:no-underline"
                          >
                            {t("projectBilling.work.markSectionDone")}
                          </button>
                        )}
                      </td>
                    </tr>,
                    ...visibleLines.map((line) => {
                      const calc = preview.byLine.get(line.id)!;
                      const prior = priorByLine.get(line.id)!;
                      const byText = prior.priorInvoices
                        .map((pi) => `${pi.number} ${formatCents(pi.amountCents, lang)}`)
                        .join(" · ");

                      if (calc.fullyBilledBefore) {
                        return (
                          <tr
                            key={line.id}
                            data-testid={`work-line-full-${line.id}`}
                            className="border-t bg-emerald-50/50 dark:bg-emerald-950/20"
                          >
                            <td className="px-3 py-2 text-left">
                              <div className="flex items-center gap-1 font-medium text-emerald-800 dark:text-emerald-300">
                                <Check className="h-3.5 w-3.5 shrink-0" />
                                <span>{line.name}</span>
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {t("projectBilling.work.billedInFullOn", { invoices: byText || "—" })}
                              </div>
                            </td>
                            <td colSpan={2} className="px-2 py-2 text-left text-xs text-muted-foreground">
                              {formatDoneLabel(line, 1, lang, t("projectBilling.of"))} {t("projectBilling.work.doneSuffix")}
                            </td>
                            <td className="px-2 py-2 text-right">
                              <div>{formatCents(calc.billedBefore, lang)}</div>
                              <div className="text-[11px] text-muted-foreground">100%</div>
                            </td>
                            <td className="px-2 py-2 text-right text-muted-foreground">—</td>
                            <td className="px-3 py-2 text-right font-semibold text-emerald-700 dark:text-emerald-400">
                              {formatCents(0, lang)}
                            </td>
                          </tr>
                        );
                      }

                      const lump = isLumpSumLine(line);
                      const lineQty = Number(line.quantity) || 0;
                      const minVal = lump
                        ? Math.round(prior.doneBefore * 1000) / 10
                        : Math.round(prior.doneBefore * lineQty * 100) / 100;
                      const currentInputVal = lump
                        ? Math.round(calc.target * 1000) / 10
                        : Math.round(calc.target * lineQty * 100) / 100;
                      const remBeforeLine = Math.max(0, line.amountCents - calc.billedBefore);
                      const billedPctBar = line.amountCents > 0 ? Math.min(100, (calc.billedBefore / line.amountCents) * 100) : 0;
                      const thisPctBar = line.amountCents > 0 ? Math.min(100 - billedPctBar, (calc.thisInvoice / line.amountCents) * 100) : 0;

                      return (
                        <tr key={line.id} className="border-t" data-testid={`work-line-open-${line.id}`}>
                          <td className="max-w-[300px] px-3 py-2 text-left align-top">
                            <div>
                              <span className="font-semibold">{line.name}</span>{" "}
                              <span className="text-xs text-muted-foreground">· {formatCents(line.amountCents, lang)}</span>
                            </div>
                            {/* Three-part progress bar */}
                            <div
                              className="my-1 flex h-2 max-w-[260px] overflow-hidden rounded-full bg-muted"
                              data-testid={`work-line-bar-${line.id}`}
                            >
                              <i style={{ width: `${billedPctBar}%` }} className="block h-full bg-[#4f8524]" />
                              <i style={{ width: `${thisPctBar}%` }} className="block h-full bg-[#d9a520]" />
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              <span className="text-emerald-700 dark:text-emerald-400">
                                {t("projectBilling.work.lineBilledSummary", {
                                  amount: formatCents(calc.billedBefore, lang),
                                  pct: formatPct(line.amountCents > 0 ? calc.billedBefore / line.amountCents : 0),
                                })}
                              </span>
                              {byText ? ` ${t("projectBilling.work.onWord")} ${byText}` : ""}
                              {" · "}
                              <strong className="text-foreground">
                                {t("projectBilling.work.stillToBillInline", { amount: formatCents(remBeforeLine, lang) })}
                              </strong>
                            </div>
                          </td>
                          <td className="px-2 py-2 text-right align-top">
                            <div className="inline-flex items-center gap-1">
                              <Input
                                type="number"
                                min={minVal}
                                max={lump ? 100 : lineQty}
                                step={lump ? 1 : "any"}
                                value={currentInputVal}
                                aria-label={t("projectBilling.work.doneInputAria", { name: line.name })}
                                data-testid={`input-work-done-${line.id}`}
                                onChange={(e) => {
                                  const raw = Number(e.target.value);
                                  if (!Number.isFinite(raw)) {
                                    setLineTarget(line, prior.doneBefore);
                                    return;
                                  }
                                  const frac = lump ? raw / 100 : lineQty > 0 ? raw / lineQty : 0;
                                  setLineTarget(line, frac);
                                }}
                                className="h-7 w-20 px-2 text-right text-xs tabular-nums"
                              />
                              <span className="whitespace-nowrap text-[11px] text-muted-foreground">
                                {lump
                                  ? "%"
                                  : `${t("projectBilling.of")} ${formatQtyNumber(lineQty, lang)} ${line.unit}`}
                              </span>
                            </div>
                            <div className="mt-1">
                              <button
                                type="button"
                                onClick={() => setLineTarget(line, 1)}
                                data-testid={`button-mark-line-done-${line.id}`}
                                className="text-[11px] text-primary underline hover:no-underline"
                              >
                                {t("projectBilling.work.markLineDone")}
                              </button>
                            </div>
                          </td>
                          <td className="px-2 py-2 text-right align-top">
                            <div>{formatCents(calc.valDone, lang)}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {formatPct(calc.target)} {t("projectBilling.work.doneSuffix")}
                            </div>
                          </td>
                          <td className="px-2 py-2 text-right align-top">
                            <div>{formatCents(calc.billedBefore, lang)}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {formatPct(line.amountCents > 0 ? calc.billedBefore / line.amountCents : 0)}
                            </div>
                          </td>
                          <td
                            className={cn(
                              "px-2 py-2 text-right align-top",
                              calc.thisInvoice > 0 ? "font-bold" : "text-muted-foreground",
                            )}
                            data-testid={`text-work-this-${line.id}`}
                          >
                            {formatCents(calc.thisInvoice, lang)}
                          </td>
                          <td className="px-3 py-2 text-right align-top">
                            {calc.leftAfter === 0 ? (
                              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                ✓ {formatCents(0, lang)}
                              </span>
                            ) : (
                              formatCents(calc.leftAfter, lang)
                            )}
                          </td>
                        </tr>
                      );
                    }),
                  ];
                })}
              </tbody>
            </table>
          </div>

          {/* Hidden fully billed lines summary box */}
          {!showAll && fullLines.length > 0 && (
            <div
              data-testid="box-hidden-full-lines"
              className="flex flex-wrap items-center gap-1 rounded-md border border-emerald-300/70 bg-emerald-50/70 px-3 py-2 text-xs dark:border-emerald-800 dark:bg-emerald-950/30"
            >
              <strong className="text-emerald-800 dark:text-emerald-300">
                ✓ {t("projectBilling.work.hiddenFullCount", { count: fullLines.length })}
              </strong>
              <span className="text-muted-foreground">
                {t("projectBilling.work.hiddenFullNames", { names: fullLines.map((l) => l.name).join(", ") })}
              </span>
              <button
                type="button"
                onClick={() => setShowAll(true)}
                data-testid="button-show-full-lines"
                className="ml-1 font-medium text-primary underline hover:no-underline"
              >
                {t("projectBilling.work.showThem")}
              </button>
            </div>
          )}
        </div>

        <DialogFooter className="flex flex-col gap-2 border-t pt-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm tabular-nums" data-testid="text-work-footer-total">
            {t("projectBilling.work.footerSummary", {
              gross: formatCents(preview.grossCents, lang),
              discount: formatCents(preview.discountCents, lang),
              net: formatCents(preview.thisNetCents, lang),
              remaining: formatCents(preview.remAfterCents, lang),
            })}
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" disabled={saving} onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              disabled={saving}
              onClick={() => void handleSubmit()}
              data-testid="button-submit-work"
            >
              {existingDraft
                ? t("projectBilling.actions.updateDraftShort")
                : t("projectBilling.actions.createDraft")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
