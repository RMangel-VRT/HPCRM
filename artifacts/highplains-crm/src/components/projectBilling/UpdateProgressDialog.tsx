import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import { useCompanyGuard } from "@/lib/invoices";
import {
  formatPct,
  formatQtyNumber,
  groupLinesBySection,
  invalidateProjectProgress,
  isLumpSumLine,
  projectBillingErrorMessage,
  recordProjectProgress,
  valueCompleteCents,
} from "@/lib/projectBilling";
import type { ProjectLedgerDto, ProjectLedgerLineDto, RecordProjectProgressInput } from "@shared/schema";
import "./ProjectProgress.css";

const NOTE_MAX = 500;
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface UpdateProgressDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ledger: ProjectLedgerDto;
  companyId: string;
  userId: string;
  estimateId: string;
  /** When set, progress posts to the ticket route; otherwise to the estimate route. */
  ticketId?: string | null;
}

/** Input units: percent for lump sums, the line's quantity otherwise. */
const inputMax = (line: ProjectLedgerLineDto) => (isLumpSumLine(line) ? 100 : Number(line.quantity) || 0);
const initialInput = (line: ProjectLedgerLineDto) => round2(Math.max(0, Math.min(1, line.completeToDate)) * inputMax(line));
function fractionOf(line: ProjectLedgerLineDto, value: number): number {
  const max = inputMax(line);
  return max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
}
function parseInput(raw: string): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? round2(n) : null;
}

/** PC4: records complete to date per line without billing. Only changed lines are sent. */
export function UpdateProgressDialog({ open, onOpenChange, ledger, companyId, userId, estimateId, ticketId }: UpdateProgressDialogProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { toast } = useToast();
  const sameCompany = useCompanyGuard(companyId);
  const sections = useMemo(() => groupLinesBySection(ledger.lines), [ledger.lines]);
  const lines = useMemo(() => sections.flatMap(s => s.lines), [sections]);

  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setInputs(Object.fromEntries(lines.map(l => [l.id, String(initialInput(l))])));
    setNote("");
    setError(null);
  }, [open, lines]);

  const rows = useMemo(() => lines.map(line => {
    const parsed = parseInput(inputs[line.id] ?? String(initialInput(line)));
    const changed = parsed !== null && parsed !== initialInput(line);
    const fraction = parsed === null ? line.completeToDate : fractionOf(line, parsed);
    // Unchanged lines keep the server's figure so the footer matches the card exactly.
    const valueCents = changed ? valueCompleteCents(line, fraction) : line.valueCompleteCents;
    const belowBilled = fraction < line.doneToDate - 1e-6;
    return { line, parsed, changed, fraction, valueCents, belowBilled };
  }), [lines, inputs]);
  const byId = useMemo(() => new Map(rows.map(r => [r.line.id, r])), [rows]);

  const invalid = rows.some(r => r.parsed === null);
  const changedRows = rows.filter(r => r.changed);
  const canSave = !saving && !invalid && changedRows.length > 0;

  const { billedCents, draftCents, estimateNetCents } = ledger.totals;
  const workCents = rows.reduce((sum, r) => sum + r.valueCents, 0);
  const needsCents = Math.max(0, workCents - (billedCents + draftCents));
  const money = (c: number) => formatCents(c, lang);

  function setLine(line: ProjectLedgerLineDto, raw: string) {
    const n = Number(raw);
    const max = inputMax(line);
    const next = raw.trim() !== "" && Number.isFinite(n) && n > max ? String(max) : raw;
    setInputs(prev => ({ ...prev, [line.id]: next }));
  }
  const markFull = (targets: ProjectLedgerLineDto[]) =>
    setInputs(prev => ({ ...prev, ...Object.fromEntries(targets.map(l => [l.id, String(inputMax(l))])) }));

  async function save() {
    if (!canSave) return;
    const body: RecordProjectProgressInput = {
      lines: changedRows.map(r => isLumpSumLine(r.line)
        ? { estimateLineId: r.line.id, completePercent: r.parsed! }
        : { estimateLineId: r.line.id, completeQuantity: r.parsed! }),
      ...(note.trim() ? { note: note.trim().slice(0, NOTE_MAX) } : {}),
    };
    setSaving(true);
    setError(null);
    try {
      await recordProjectProgress(companyId, ticketId ? { ticketId } : { estimateId }, body);
      if (!sameCompany(companyId)) return;
      invalidateProjectProgress(companyId, userId, estimateId, ticketId ?? null);
      toast({ title: t("projectBilling.updateProgress.saved") });
      onOpenChange(false);
    } catch (e) {
      if (sameCompany(companyId)) setError(projectBillingErrorMessage(e, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={o => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="pp max-h-[90vh] max-w-3xl overflow-y-auto" data-testid="dialog-update-progress">
        <DialogHeader>
          <DialogTitle>{t("projectBilling.updateProgress.title")}</DialogTitle>
          <DialogDescription>{t("projectBilling.updateProgress.description")}</DialogDescription>
        </DialogHeader>

        {lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("projectBilling.updateProgress.noLines")}</p>
        ) : (
          <div className="space-y-4">
            {sections.map(section => (
              <div key={section.name} data-testid={`progress-section-${section.name}`}>
                <div className="flex items-center justify-between gap-2 border-b pb-1">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">{section.name}</h3>
                  <button type="button" className="text-xs font-medium underline underline-offset-2" onClick={() => markFull(section.lines)} data-testid={`button-progress-mark-section-${section.name}`}>
                    {t("projectBilling.updateProgress.markSection")}
                  </button>
                </div>
                <ul className="divide-y">
                  {section.lines.map(line => {
                    const row = byId.get(line.id)!;
                    const lump = isLumpSumLine(line);
                    const qty = Number(line.quantity) || 0;
                    return (
                      <li key={line.id} className="grid grid-cols-1 gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_auto_7rem]" data-testid={`progress-row-${line.id}`}>
                        <div className="min-w-0">
                          <div className="text-sm font-medium">{line.name}</div>
                          <div className="text-xs text-muted-foreground" data-testid={`text-progress-estimate-${line.id}`}>
                            {t("projectBilling.updateProgress.estimateFigure", {
                              qty: formatQtyNumber(qty, lang), unit: line.unit, rate: money(line.rateCents), amount: money(line.amountCents),
                            })}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            max={inputMax(line)}
                            step="any"
                            className="h-8 w-28 text-right tabular-nums"
                            value={inputs[line.id] ?? ""}
                            onChange={e => setLine(line, e.target.value)}
                            aria-label={t(lump ? "projectBilling.updateProgress.percentAria" : "projectBilling.updateProgress.qtyAria", { name: line.name })}
                            data-testid={`input-progress-${line.id}`}
                          />
                          <span className="text-xs text-muted-foreground">
                            {lump ? "%" : t("projectBilling.updateProgress.ofQty", { qty: formatQtyNumber(qty, lang), unit: line.unit })}
                          </span>
                          <button type="button" className="text-xs font-medium underline underline-offset-2" onClick={() => markFull([line])} data-testid={`button-progress-mark-${line.id}`}>
                            {t("projectBilling.updateProgress.markLine")}
                          </button>
                        </div>
                        <div className="text-right text-sm font-semibold tabular-nums sm:self-center" data-testid={`text-progress-row-value-${line.id}`}>
                          {money(row.valueCents)}
                        </div>
                        {row.belowBilled && (
                          <p className="pp-warn pp-warn-box flex items-start gap-1.5 rounded-md px-2 py-1 text-xs sm:col-span-3" role="status" data-testid={`warning-below-billed-${line.id}`}>
                            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            {t("projectBilling.updateProgress.belowBilled", { pct: formatPct(line.doneToDate) })}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}

            <div className="space-y-1">
              <Label htmlFor="progress-note">{t("projectBilling.updateProgress.noteLabel")}</Label>
              <Textarea
                id="progress-note"
                value={note}
                maxLength={NOTE_MAX}
                rows={2}
                placeholder={t("projectBilling.updateProgress.notePlaceholder")}
                onChange={e => setNote(e.target.value.slice(0, NOTE_MAX))}
                data-testid="input-progress-note"
              />
            </div>
          </div>
        )}

        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert" data-testid="alert-progress-error">
            {error}
          </p>
        )}

        <div className="border-t pt-3 text-sm" data-testid="text-progress-footer">
          {t("projectBilling.updateProgress.footerWork")} <b>{money(workCents)}</b> ({formatPct(estimateNetCents > 0 ? workCents / estimateNetCents : 0)})
          {" · "}{t("projectBilling.updateProgress.footerBilled", { amount: money(billedCents) })}
          {draftCents > 0 && <>{" · "}{t("projectBilling.updateProgress.footerDraft", { amount: money(draftCents) })}</>}
          {" · "}<span className="pp-footer-needs">{t("projectBilling.updateProgress.footerNeeds", { amount: money(needsCents) })}</span>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving} data-testid="button-progress-cancel">
            {t("projectBilling.updateProgress.cancel")}
          </Button>
          <Button onClick={save} disabled={!canSave} data-testid="button-progress-save">
            {saving ? t("projectBilling.updateProgress.saving") : t("projectBilling.updateProgress.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
