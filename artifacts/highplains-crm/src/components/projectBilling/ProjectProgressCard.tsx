import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { CalendarDays, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCents } from "@/lib/hardscapeCatalog";
import { invoiceEditorPath } from "@/lib/invoices";
import { formatDoneLabel, formatPct, groupLinesBySection } from "@/lib/projectBilling";
import { SCHEDULING_PATH, formatShortDate, unrecordedProgressKey } from "@/lib/projectCenter";
import { mondayOf } from "@/lib/scheduling";
import { cn } from "@/lib/utils";
import type { ProjectLedgerDto } from "@shared/schema";
import { UpdateProgressDialog } from "./UpdateProgressDialog";
import { useProjectLedgerGate } from "./useProjectLedgerGate";
import "./ProjectProgress.css";

const LINES_COLLAPSED = 8;
const HISTORY_COLLAPSED = 5;

export interface ProjectProgressCardProps {
  estimateId: string;
  /** On the ticket page progress is recorded through the ticket route. */
  ticketId?: string | null;
  onBillWork: () => void;
}

/** PC4: the project's Progress card, directly above ProjectBillingPanel. */
export function ProjectProgressCard({ estimateId, ticketId, onBillWork }: ProjectProgressCardProps) {
  const gate = useProjectLedgerGate(estimateId);
  if (!gate.enabled || !gate.ledger) return null;
  return (
    <ProjectProgressCardLoaded
      key={`${gate.companyId}:${gate.userId}:${estimateId}`}
      ledger={gate.ledger}
      estimateId={estimateId}
      ticketId={ticketId ?? null}
      companyId={gate.companyId}
      userId={gate.userId}
      canUpdate={gate.isOffice}
      onBillWork={onBillWork}
    />
  );
}

const firstName = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] || null;
const pctOf = (part: number, whole: number) => formatPct(whole > 0 ? part / whole : 0);
const widthOf = (part: number, whole: number) => (whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0);

function ProjectProgressCardLoaded({
  ledger, estimateId, ticketId, companyId, userId, canUpdate, onBillWork,
}: {
  ledger: ProjectLedgerDto;
  estimateId: string;
  ticketId: string | null;
  companyId: string;
  userId: string;
  canUpdate: boolean;
  onBillWork: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [allLines, setAllLines] = useState(false);
  const [allHistory, setAllHistory] = useState(false);

  const { progress, totals } = ledger;
  const value = totals.estimateNetCents;
  const money = (c: number) => formatCents(c, lang);
  const sections = useMemo(() => groupLinesBySection(ledger.lines), [ledger.lines]);
  const lineCount = sections.reduce((n, s) => n + s.lines.length, 0);
  const invoiceIdByNumber = useMemo(() => new Map(ledger.invoices.map(i => [i.number, i.id])), [ledger.invoices]);

  // Collapse after 8 lines; section headers follow the lines they introduce.
  const visibleSections = useMemo(() => {
    if (allLines || lineCount <= LINES_COLLAPSED) return sections;
    let budget = LINES_COLLAPSED;
    const out: typeof sections = [];
    for (const s of sections) {
      if (budget <= 0) break;
      out.push({ name: s.name, lines: s.lines.slice(0, budget) });
      budget -= s.lines.length;
    }
    return out;
  }, [sections, allLines, lineCount]);

  const history = allHistory ? progress.history : progress.history.slice(0, HISTORY_COLLAPSED);
  const unpaidSent = Math.max(0, totals.billedCents - totals.paidCents);
  const lastName = firstName(progress.lastUpdate?.byName);

  return (
    <section id="project-progress" className="pp overflow-hidden rounded-xl border bg-card shadow-xs" data-testid="card-project-progress">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold" data-testid="text-progress-title">{t("projectBilling.progressCard.title")}</h2>
          <p className="text-xs text-muted-foreground" data-testid="text-progress-last-updated">
            {progress.lastUpdate
              ? lastName
                ? t("projectBilling.progressCard.lastUpdated", { date: formatShortDate(progress.lastUpdate.at, lang), name: lastName })
                : t("projectBilling.progressCard.lastUpdatedNoName", { date: formatShortDate(progress.lastUpdate.at, lang) })
              : t(`projectBilling.progressCard.${unrecordedProgressKey(progress.workCompleteCents, value)}`)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canUpdate && (
            <Button size="sm" variant="outline" onClick={() => setDialogOpen(true)} data-testid="button-update-progress">
              {t("projectBilling.progressCard.updateProgress")}
            </Button>
          )}
          <Button size="sm" className="pp-bill-btn" onClick={onBillWork} data-testid="button-progress-create-invoice">
            {t("projectBilling.progressCard.createInvoice")}
          </Button>
        </div>
      </div>

      <div className="space-y-3.5 px-4 py-3.5">
        {progress.needsBillingCents > 0 ? (
          <div className="pp-callout" data-testid="callout-needs-billing">
            <div className="min-w-0 flex-1">
              <b>{t("projectBilling.progressCard.calloutNeeds", { amount: money(progress.needsBillingCents) })}</b>
              <small>
                {t("projectBilling.progressCard.calloutNeedsSub", {
                  work: money(progress.workCompleteCents),
                  pct: pctOf(progress.workCompleteCents, value),
                  billed: money(totals.billedCents + totals.draftCents),
                })}
              </small>
            </div>
            <Button size="sm" className="pp-bill-btn" onClick={onBillWork} data-testid="button-callout-create-invoice">
              {t("projectBilling.progressCard.createInvoice")}
            </Button>
          </div>
        ) : progress.billedAheadCents > 0 && progress.step !== "closed" ? (
          <div className="pp-callout pp-callout--ahead" data-testid="callout-billed-ahead">
            <b>{t("projectBilling.progressCard.calloutAhead", { amount: money(progress.billedAheadCents) })}</b>
          </div>
        ) : null}

        <div data-testid="progress-bars">
          <div className="pp-bar-label">
            <b>{t("projectBilling.progressCard.workBar")}</b>
            <span data-testid="text-progress-work">
              {t("projectBilling.progressCard.workBarValue", {
                amount: money(progress.workCompleteCents),
                pct: pctOf(progress.workCompleteCents, value),
                value: money(value),
              })}
            </span>
          </div>
          <div className="pp-stack" data-testid="bar-progress-work">
            <i className="pp-seg-work" style={{ width: `${widthOf(progress.workCompleteCents, value)}%` }} />
          </div>
          <div className="pp-bar-label">
            <b>{t("projectBilling.progressCard.billedBar")}</b>
            <span data-testid="text-progress-billed">
              {t("projectBilling.progressCard.billedBarValue", { amount: money(totals.billedCents), pct: pctOf(totals.billedCents, value) })}
            </span>
          </div>
          <div className="pp-stack" data-testid="bar-progress-billed">
            <i className="pp-seg-paid" style={{ width: `${widthOf(totals.paidCents, value)}%` }} data-testid="progress-seg-paid" />
            <i className="pp-seg-sent" style={{ width: `${widthOf(unpaidSent, value)}%` }} data-testid="progress-seg-sent" />
            <i className="pp-seg-draft" style={{ width: `${widthOf(totals.draftCents, value)}%` }} data-testid="progress-seg-draft" />
          </div>
          <div className="pp-legend">
            <span><i className="pp-seg-work" />{t("projectBilling.progressCard.workBar")}</span>
            <span><i className="pp-seg-paid" />{t("projectBilling.legend.paid")}</span>
            <span><i className="pp-seg-sent" />{t("projectBilling.legend.billedUnpaid")}</span>
            <span><i className="pp-seg-draft" />{t("projectBilling.legend.draft")}</span>
          </div>
          <p className="pp-needs mt-2 text-sm" data-testid="text-progress-needs-left">
            <b>{t("projectBilling.progressCard.needsBilling")}</b> {money(progress.needsBillingCents)}
            {" · "}
            {t("projectBilling.progressCard.leftToBill")} {money(totals.leftToBillCents)}
          </p>
          <NextVisitLine ledger={ledger} lang={lang} />
        </div>

        {lineCount > 0 && (
          <div>
            <table className="pp-table w-full text-sm" data-testid="table-progress-lines">
              <thead>
                <tr className="border-b text-xs">
                  <th className="py-1.5 text-left">{t("projectBilling.progressCard.colLine")}</th>
                  <th className="py-1.5 text-right">{t("projectBilling.progressCard.colComplete")}</th>
                  <th className="py-1.5 text-right">{t("projectBilling.progressCard.colValue")}</th>
                </tr>
              </thead>
              <tbody>
                {visibleSections.map(section => (
                  <SectionRows key={section.name} name={section.name} lines={section.lines} lang={lang} />
                ))}
              </tbody>
            </table>
            {lineCount > LINES_COLLAPSED && (
              <button type="button" className="mt-1.5 text-xs font-medium underline underline-offset-2" onClick={() => setAllLines(v => !v)} data-testid="button-progress-show-lines">
                {allLines ? t("projectBilling.progressCard.showFewerLines") : t("projectBilling.progressCard.showAllLines", { count: lineCount })}
              </button>
            )}
          </div>
        )}

        <div data-testid="progress-history">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("projectBilling.progressCard.historyTitle")}</h3>
          {progress.history.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="text-progress-history-empty">{t("projectBilling.progressCard.noProgress")}</p>
          ) : (
            <ul className="divide-y text-sm">
              {history.map(h => {
                const invoiceId = h.invoiceNumber ? invoiceIdByNumber.get(h.invoiceNumber) : undefined;
                return (
                  <li key={h.id} className="py-1.5" data-testid={`progress-history-${h.id}`}>
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="tabular-nums text-muted-foreground">{formatShortDate(h.at, lang)}</span>
                      <span className="font-medium">{h.byName ?? t("projectBilling.progressCard.someone")}</span>
                      <span>
                        {h.source === "invoice" && h.invoiceNumber ? (
                          <>
                            {t("projectBilling.progressCard.historyBilledOn")}{" "}
                            {invoiceId ? (
                              <Link href={invoiceEditorPath(invoiceId)} className="underline underline-offset-2" data-testid={`link-progress-history-invoice-${h.id}`}>
                                {h.invoiceNumber}
                              </Link>
                            ) : h.invoiceNumber}
                          </>
                        ) : t("projectBilling.progressCard.historyUpdated")}
                      </span>
                      <span className="ml-auto tabular-nums text-muted-foreground">
                        {t("projectBilling.progressCard.historyWork", { amount: money(h.workCompleteCents) })}
                      </span>
                    </div>
                    {h.note && <p className="text-xs text-muted-foreground" data-testid={`text-progress-history-note-${h.id}`}>{h.note}</p>}
                  </li>
                );
              })}
            </ul>
          )}
          {progress.history.length > HISTORY_COLLAPSED && (
            <button type="button" className="mt-1 text-xs font-medium underline underline-offset-2" onClick={() => setAllHistory(v => !v)} data-testid="button-progress-show-history">
              {allHistory ? t("projectBilling.progressCard.historyShowFewer") : t("projectBilling.progressCard.historyShowAll")}
            </button>
          )}
        </div>
      </div>

      {canUpdate && (
        <UpdateProgressDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          ledger={ledger}
          companyId={companyId}
          userId={userId}
          estimateId={estimateId}
          ticketId={ticketId}
        />
      )}
    </section>
  );
}

function SectionRows({ name, lines, lang }: { name: string; lines: ProjectDtoLine[]; lang: string }) {
  const { t } = useTranslation();
  return (
    <>
      <tr className="pp-section-row"><td colSpan={3}>{name}</td></tr>
      {lines.map(line => {
        const full = line.completeToDate >= 1;
        return (
          <tr key={line.id} className="border-b border-border/60 last:border-0" data-testid={`progress-line-${line.id}`}>
            <td className="py-1.5 pr-2">
              <span className="inline-flex items-center gap-1.5">
                {line.name}
                {full && <Check className="pp-check h-3.5 w-3.5" aria-label={t("projectBilling.progressCard.fullyComplete")} data-testid={`icon-progress-complete-${line.id}`} />}
              </span>
            </td>
            <td className="py-1.5 text-right tabular-nums" data-testid={`text-progress-complete-${line.id}`}>
              {formatDoneLabel(line, line.completeToDate, lang, t("projectBilling.of"))}
            </td>
            <td className="py-1.5 text-right tabular-nums" data-testid={`text-progress-value-${line.id}`}>
              {formatCents(line.valueCompleteCents, lang)}
            </td>
          </tr>
        );
      })}
    </>
  );
}
type ProjectDtoLine = ProjectLedgerDto["lines"][number];

/** No At a glance panel on the ticket page, so the Next visit line lives in the card. */
function NextVisitLine({ ledger, lang }: { ledger: ProjectLedgerDto; lang: string }) {
  const { t } = useTranslation();
  const { step, nextVisit } = ledger.progress;
  if (step === "closed") return null;
  if (nextVisit) {
    const parts = [formatShortDate(nextVisit.date, lang, true), nextVisit.crewName].filter(Boolean).join(" · ");
    return (
      <p className="pp-visit mt-1" data-testid="text-next-visit">
        <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="font-medium">{t("projectBilling.progressCard.nextVisit")}:</span> {parts} ·{" "}
        <Link href={`${SCHEDULING_PATH}?week=${encodeURIComponent(mondayOf(nextVisit.date))}`} data-testid="link-next-visit-scheduling">
          {t("projectBilling.progressCard.openInScheduling")}
        </Link>
      </p>
    );
  }
  return (
    <p className={cn("pp-visit pp-visit--unscheduled mt-1")} data-testid="text-next-visit">
      <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="font-medium">{t("projectBilling.progressCard.nextVisit")}:</span> {t("projectCenter.visit.notScheduled")} ·{" "}
      <Link href={SCHEDULING_PATH} data-testid="link-next-visit-schedule-it">{t("projectCenter.visit.scheduleIt")}</Link>
    </p>
  );
}
