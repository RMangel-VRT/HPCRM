import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { AlertCircle, Check, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { canViewBilling } from "@/lib/billing";
import { formatCents } from "@/lib/hardscapeCatalog";
import {
  INVOICES_API,
  formatDenver,
  invoiceEditorPath,
  noteInvoiceError,
  useInvoiceCenterFeature,
} from "@/lib/invoices";
import {
  computeStageLabelMap,
  formatDoneLabel,
  formatPct,
  formatQtyNumber,
  useEstimateProjectLedger,
  useTicketProjectLedger,
} from "@/lib/projectBilling";
import { DocumentPdfPreviewDialog } from "@/components/estimates/PdfPreviewDialog";
import { BillDepositDialog } from "./BillDepositDialog";
import { BillWorkDialog } from "./BillWorkDialog";
import { RevenueBreakdownCard } from "./RevenueBreakdownCard";
import { cn } from "@/lib/utils";
import type { ProjectLedgerDto, ProjectLedgerInvoiceDto, ProjectLedgerLineDto } from "@shared/schema";

type DisplayMode = "dollars" | "percent" | "done";

export interface ProjectBillingPanelProps {
  estimateId?: string | null;
  ticketId?: string | null;
  title?: string;
  autoOpenDialog?: "work" | null;
  onOpenDialogConsumed?: () => void;
}

export function ProjectBillingPanel({
  estimateId,
  ticketId,
  title,
  autoOpenDialog = null,
  onOpenDialogConsumed,
}: ProjectBillingPanelProps) {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId ?? "";
  const userId = user?.id ?? "";
  const allowed = !!user && canViewBilling(user);
  const feature = useInvoiceCenterFeature(companyId, userId, allowed);

  if (!allowed || !feature.enabled || !companyId || !userId || (!estimateId && !ticketId)) {
    return null;
  }

  return (
    <ProjectBillingPanelBody
      key={`${companyId}:${userId}:${estimateId ?? ticketId ?? ""}`}
      estimateId={estimateId ?? null}
      ticketId={ticketId ?? null}
      companyId={companyId}
      userId={userId}
      title={title}
      autoOpenDialog={autoOpenDialog}
      onOpenDialogConsumed={onOpenDialogConsumed}
    />
  );
}

function ProjectBillingPanelBody({
  estimateId,
  ticketId,
  companyId,
  userId,
  title,
  autoOpenDialog,
  onOpenDialogConsumed,
}: {
  estimateId: string | null;
  ticketId: string | null;
  companyId: string;
  userId: string;
  title?: string;
  autoOpenDialog: "work" | null;
  onOpenDialogConsumed?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;

  const estQuery = useEstimateProjectLedger(companyId, userId, estimateId, !!estimateId);
  const ticketQuery = useTicketProjectLedger(companyId, userId, ticketId, !estimateId && !!ticketId);
  const query = estimateId ? estQuery : ticketQuery;
  const ledger = query.data;

  const [mode, setMode] = useState<DisplayMode>("dollars");
  const [depositOpen, setDepositOpen] = useState(false);
  const [workMode, setWorkMode] = useState<"work" | "remaining" | null>(null);
  const [previewInv, setPreviewInv] = useState<ProjectLedgerInvoiceDto | null>(null);

  useEffect(() => {
    if (autoOpenDialog === "work" && ledger) {
      setWorkMode("work");
      onOpenDialogConsumed?.();
    }
  }, [autoOpenDialog, ledger, onOpenDialogConsumed]);

  if (query.isLoading) {
    return (
      <section
        id="project-billing"
        className="rounded-xl border bg-card p-4 space-y-3"
        role="status"
        data-testid="panel-project-billing-loading"
      >
        <div className="h-5 w-48 animate-pulse rounded bg-muted" />
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-lg bg-muted" />
          ))}
        </div>
      </section>
    );
  }

  // Silently hide when no accepted estimate exists (e.g. 404 NO_ACCEPTED_ESTIMATE).
  if (query.isError || !ledger) {
    return null;
  }

  return (
    <ProjectBillingPanelLoaded
      ledger={ledger}
      companyId={companyId}
      userId={userId}
      title={title ?? t("projectBilling.title")}
      mode={mode}
      setMode={setMode}
      depositOpen={depositOpen}
      setDepositOpen={setDepositOpen}
      workMode={workMode}
      setWorkMode={setWorkMode}
      previewInv={previewInv}
      setPreviewInv={setPreviewInv}
      lang={lang}
    />
  );
}

function ProjectBillingPanelLoaded({
  ledger,
  companyId,
  userId,
  title,
  mode,
  setMode,
  depositOpen,
  setDepositOpen,
  workMode,
  setWorkMode,
  previewInv,
  setPreviewInv,
  lang,
}: {
  ledger: ProjectLedgerDto;
  companyId: string;
  userId: string;
  title: string;
  mode: DisplayMode;
  setMode: (m: DisplayMode) => void;
  depositOpen: boolean;
  setDepositOpen: (open: boolean) => void;
  workMode: "work" | "remaining" | null;
  setWorkMode: (m: "work" | "remaining" | null) => void;
  previewInv: ProjectLedgerInvoiceDto | null;
  setPreviewInv: (inv: ProjectLedgerInvoiceDto | null) => void;
  lang: string;
}) {
  const { t } = useTranslation();

  const stageLabels = useMemo(() => computeStageLabelMap(ledger.invoices, t), [ledger.invoices, t]);
  const draftInv = useMemo(() => ledger.invoices.find((i) => i.status === "draft") ?? null, [ledger.invoices]);
  const sentCount = useMemo(() => ledger.invoices.filter((i) => i.status === "issued").length, [ledger.invoices]);

  const acceptedLines = useMemo(() => ledger.lines.filter((l) => !l.removed), [ledger.lines]);
  const removedLines = useMemo(() => ledger.lines.filter((l) => l.removed), [ledger.lines]);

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

  const { estimateNetCents, billedCents, paidCents, draftCents, leftToBillCents } = ledger.totals;
  const totalEstDiscount = ledger.estimate.laborDiscountCents + ledger.estimate.totalDiscountCents;

  const paidWidth = estimateNetCents > 0 ? Math.min(100, (paidCents / estimateNetCents) * 100) : 0;
  const unpaidSentCents = Math.max(0, billedCents - paidCents);
  const sentWidth = estimateNetCents > 0 ? Math.min(100 - paidWidth, (unpaidSentCents / estimateNetCents) * 100) : 0;
  const draftWidth = estimateNetCents > 0 ? Math.min(100 - paidWidth - sentWidth, (draftCents / estimateNetCents) * 100) : 0;

  const billedDiscountCents = ledger.invoices
    .filter((i) => i.status === "issued")
    .reduce((sum, i) => sum + (i.estimateGrossCents - i.estimateNetCents), 0);
  const allInvoicesDiscountCents = ledger.invoices.reduce(
    (sum, i) => sum + (i.estimateGrossCents - i.estimateNetCents),
    0,
  );
  const remainingDiscountCents = totalEstDiscount - allInvoicesDiscountCents;

  function renderCell(line: ProjectLedgerLineDto, inv: ProjectLedgerInvoiceDto) {
    const cell = line.cells[inv.id];
    if (!cell || cell.amountCents === 0) {
      return <span className="text-muted-foreground/50">—</span>;
    }
    if (mode === "dollars") {
      return formatCents(cell.amountCents, lang);
    }
    if (mode === "percent") {
      const frac = cell.fraction ?? (line.amountCents > 0 ? cell.amountCents / line.amountCents : 0);
      return formatPct(frac);
    }
    // Complete to date mode
    if (inv.stage === "deposit") {
      const frac = cell.fraction ?? (line.amountCents > 0 ? cell.amountCents / line.amountCents : 0);
      return (
        <span className="inline-flex flex-col items-end leading-tight">
          <span className="text-[10px] text-muted-foreground">{t("projectBilling.advance")}</span>
          <span>{formatPct(frac)}</span>
        </span>
      );
    }
    const doneFrac = cell.doneToDate ?? cell.fraction ?? (line.amountCents > 0 ? cell.amountCents / line.amountCents : 0);
    return formatDoneLabel(line, doneFrac, lang, t("projectBilling.of"));
  }

  function formatInvDate(isoDate: string | null) {
    if (!isoDate) return "";
    const normalized = isoDate.length === 10 ? `${isoDate}T12:00:00Z` : isoDate;
    return formatDenver(normalized, lang, false);
  }

  function renderStatusPill(inv: ProjectLedgerInvoiceDto) {
    if (inv.status === "draft") {
      return (
        <span className="mt-0.5 inline-block rounded-full bg-amber-100 px-2 py-px text-[10.5px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
          {t("projectBilling.pill.draft")}
        </span>
      );
    }
    if (inv.paymentState === "paid") {
      const paidDate = inv.paidAt ? formatDenver(inv.paidAt, lang, false) : "";
      return (
        <span className="mt-0.5 inline-block rounded-full bg-emerald-100 px-2 py-px text-[10.5px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
          {paidDate ? t("projectBilling.pill.paidDate", { date: paidDate }) : t("projectBilling.pill.paid")}
        </span>
      );
    }
    return (
      <span className="mt-0.5 inline-block rounded-full bg-blue-100 px-2 py-px text-[10.5px] font-semibold text-blue-800 dark:bg-blue-950/60 dark:text-blue-200">
        {t("projectBilling.pill.sentUnpaid")}
      </span>
    );
  }

  return (
    <>
    <section
      id="project-billing"
      className="overflow-hidden rounded-xl border bg-card shadow-xs"
      data-testid="panel-project-billing"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold" data-testid="text-project-billing-title">
            {title}
          </h2>
          {ledger.depositPaid && (
            <span
              data-testid="badge-deposit-paid"
              className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
            >
              <Check className="h-3 w-3" />
              {t("projectBilling.depositPaid")}
            </span>
          )}
        </div>
        <div
          role="group"
          aria-label={t("projectBilling.mode.aria")}
          className="inline-flex overflow-hidden rounded-md border bg-background text-xs"
          data-testid="switch-project-billing-mode"
        >
          {(
            [
              ["dollars", t("projectBilling.mode.dollars")],
              ["percent", t("projectBilling.mode.percent")],
              ["done", t("projectBilling.mode.done")],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              data-testid={`button-mode-${m}`}
              className={cn(
                "px-2.5 py-1 font-medium transition-colors",
                mode === m ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Tiles, stacked bar, actions */}
      <div className="space-y-3.5 px-4 py-3.5">
        {/* Five tiles */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5" data-testid="project-billing-tiles">
          <div className="rounded-lg border border-t-[3px] border-t-foreground/60 bg-background px-3 py-2" data-testid="tile-pb-estimate">
            <div className="text-xs text-muted-foreground">{t("projectBilling.tiles.estimate")}</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums">{formatCents(estimateNetCents, lang)}</div>
            <div className="text-xs text-muted-foreground">{t("projectBilling.tiles.afterDiscount")}</div>
          </div>
          <div className="rounded-lg border border-t-[3px] border-t-[#2f6cad] bg-background px-3 py-2" data-testid="tile-pb-billed">
            <div className="text-xs text-muted-foreground">{t("projectBilling.tiles.billed")}</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums">{formatCents(billedCents, lang)}</div>
            <div className="text-xs text-muted-foreground">
              {t("projectBilling.tiles.billedSub", {
                pct: formatPct(estimateNetCents > 0 ? billedCents / estimateNetCents : 0),
                count: sentCount,
              })}
            </div>
          </div>
          <div className="rounded-lg border border-t-[3px] border-t-[#4f8524] bg-background px-3 py-2" data-testid="tile-pb-paid">
            <div className="text-xs text-muted-foreground">{t("projectBilling.tiles.paid")}</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums">{formatCents(paidCents, lang)}</div>
            <div className="text-xs text-muted-foreground">
              {t("projectBilling.tiles.paidSub", {
                pct: formatPct(estimateNetCents > 0 ? paidCents / estimateNetCents : 0),
              })}
            </div>
          </div>
          <div className="rounded-lg border border-t-[3px] border-t-[color:var(--money-draft)] bg-background px-3 py-2" data-testid="tile-pb-draft">
            <div className="text-xs text-muted-foreground">{t("projectBilling.tiles.draft")}</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums">{formatCents(draftCents, lang)}</div>
            <div className="text-xs text-muted-foreground">
              {draftInv
                ? t("projectBilling.tiles.draftSub", { number: draftInv.number })
                : t("projectBilling.tiles.draftNone")}
            </div>
          </div>
          <div className="rounded-lg border border-t-[3px] border-t-muted-foreground/60 bg-background px-3 py-2" data-testid="tile-pb-left">
            <div className="text-xs text-muted-foreground">{t("projectBilling.tiles.leftToBill")}</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums">{formatCents(leftToBillCents, lang)}</div>
            <div className="text-xs text-muted-foreground">
              {t("projectBilling.tiles.ofEstimate", {
                pct: formatPct(estimateNetCents > 0 ? leftToBillCents / estimateNetCents : 0),
              })}
            </div>
          </div>
        </div>

        {/* Stacked progress bar */}
        <div>
          <div
            className="flex h-3.5 overflow-hidden rounded-full bg-muted"
            data-testid="bar-project-billing"
          >
            {paidWidth > 0 && (
              <i
                style={{ width: `${paidWidth}%` }}
                className="block h-full bg-[#4f8524]"
                data-testid="bar-seg-paid"
              />
            )}
            {sentWidth > 0 && (
              <i
                style={{ width: `${sentWidth}%` }}
                className="block h-full bg-[#2f6cad]"
                data-testid="bar-seg-sent"
              />
            )}
            {draftWidth > 0 && (
              <i
                style={{
                  width: `${draftWidth}%`,
                  background: "repeating-linear-gradient(45deg, var(--money-draft) 0 4px, var(--money-draft-2) 4px 8px)",
                }}
                className="block h-full"
                data-testid="bar-seg-draft"
              />
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2.5 w-2.5 rounded-sm bg-[#4f8524]" />
              {t("projectBilling.legend.paid")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2.5 w-2.5 rounded-sm bg-[#2f6cad]" />
              {t("projectBilling.legend.billedUnpaid")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ background: "repeating-linear-gradient(45deg, var(--money-draft) 0 3px, var(--money-draft-2) 3px 6px)" }}
              />
              {t("projectBilling.legend.draft")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2.5 w-2.5 rounded-sm bg-muted" />
              {t("projectBilling.legend.notBilled")}
            </span>
          </div>
        </div>

        {/* Action buttons & help text */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDepositOpen(true)}
            data-testid="button-bill-deposit"
          >
            {t("projectBilling.actions.billDeposit")}
          </Button>
          <Button
            size="sm"
            onClick={() => setWorkMode("work")}
            data-testid="button-bill-work"
          >
            {draftInv
              ? t("projectBilling.actions.billWorkUpdatesDraft", { number: draftInv.number })
              : t("projectBilling.actions.billWork")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={leftToBillCents <= 0}
            onClick={() => setWorkMode("remaining")}
            data-testid="button-bill-remaining"
          >
            {t("projectBilling.actions.billRemaining")}
          </Button>
          <span className="text-xs text-muted-foreground">{t("projectBilling.helpLine")}</span>
        </div>
      </div>

      {/* Scrollable ledger table */}
      <div className="overflow-x-auto border-t">
        <table
          className="w-full border-separate border-spacing-0 text-[13px] tabular-nums"
          data-testid="table-project-billing"
        >
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-20 min-w-[230px] max-w-[290px] border-b border-r bg-muted/80 px-3 py-2 text-left text-xs font-semibold align-bottom">
                {t("projectBilling.table.colLine")}
              </th>
              <th className="sticky top-0 z-10 whitespace-nowrap border-b bg-muted/80 px-3 py-2 text-right text-xs font-semibold align-bottom">
                {t("projectBilling.table.colEstimate")}
              </th>
              {ledger.invoices.map((inv) => {
                const isDraft = inv.status === "draft";
                return (
                  <th
                    key={inv.id}
                    data-testid={`col-invoice-${inv.id}`}
                    className={cn(
                      "sticky top-0 z-10 min-w-[122px] whitespace-nowrap border-b px-3 py-2 text-right text-xs font-semibold align-bottom",
                      isDraft ? "bg-amber-50/90 dark:bg-amber-950/40" : "bg-muted/80",
                    )}
                  >
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPreviewInv(inv)}
                        data-testid={`button-preview-invoice-${inv.id}`}
                        className="font-mono font-bold text-primary underline hover:no-underline"
                      >
                        {inv.number}
                      </button>
                      <Link
                        href={invoiceEditorPath(inv.id)}
                        data-testid={`link-open-invoice-${inv.id}`}
                        className="text-[11px] font-normal text-primary underline hover:no-underline"
                      >
                        {t("projectBilling.table.openLink")} ↗
                      </Link>
                    </div>
                    <div className="text-[11px] font-normal text-muted-foreground">
                      {stageLabels.get(inv.id) ?? inv.stage}
                    </div>
                    {inv.invoiceDate && (
                      <div className="text-[11px] font-normal text-muted-foreground">
                        {formatInvDate(inv.invoiceDate)}
                      </div>
                    )}
                    <div>{renderStatusPill(inv)}</div>
                  </th>
                );
              })}
              <th className="sticky top-0 z-10 whitespace-nowrap border-b bg-muted/80 px-3 py-2 text-right text-xs font-semibold align-bottom">
                {t("projectBilling.table.colBilledSent")}
              </th>
              <th className="sticky top-0 z-10 whitespace-nowrap border-b bg-muted/80 px-3 py-2 text-right text-xs font-semibold align-bottom">
                <div>{t("projectBilling.table.colLeftToBill")}</div>
                {draftInv && (
                  <div className="text-[11px] font-normal text-muted-foreground">
                    {t("projectBilling.table.afterDraft")}
                  </div>
                )}
              </th>
            </tr>
          </thead>

          <tbody>
            {sections.map((sec) => {
              const secEst = sec.lines.reduce((s, l) => s + l.amountCents, 0);
              const secBilled = sec.lines.reduce((s, l) => s + l.billedCents, 0);
              const secLeft = sec.lines.reduce((s, l) => s + l.leftCents, 0);
              return [
                <tr key={`sec-${sec.name}`} className="font-semibold" data-testid={`pb-section-${sec.name}`}>
                  <td className="sticky left-0 z-10 border-b border-r bg-blue-50/80 px-3 py-1.5 text-left text-xs dark:bg-blue-950/35">
                    {sec.name}
                  </td>
                  <td className="whitespace-nowrap border-b bg-blue-50/80 px-3 py-1.5 text-right text-xs dark:bg-blue-950/35">
                    {formatCents(secEst, lang)}
                  </td>
                  {ledger.invoices.map((inv) => {
                    const secInvSum = sec.lines.reduce((s, l) => s + (l.cells[inv.id]?.amountCents ?? 0), 0);
                    return (
                      <td
                        key={inv.id}
                        className={cn(
                          "whitespace-nowrap border-b px-3 py-1.5 text-right text-xs",
                          inv.status === "draft"
                            ? "bg-amber-50/70 dark:bg-amber-950/25"
                            : "bg-blue-50/80 dark:bg-blue-950/35",
                        )}
                      >
                        {secInvSum > 0 ? formatCents(secInvSum, lang) : <span className="text-muted-foreground/50">—</span>}
                      </td>
                    );
                  })}
                  <td className="whitespace-nowrap border-b bg-blue-50/80 px-3 py-1.5 text-right text-xs dark:bg-blue-950/35">
                    {formatCents(secBilled, lang)}
                  </td>
                  <td className="whitespace-nowrap border-b bg-blue-50/80 px-3 py-1.5 text-right text-xs dark:bg-blue-950/35">
                    {formatCents(secLeft, lang)}
                  </td>
                </tr>,
                ...sec.lines.map((line) => {
                  const billedPct = line.amountCents > 0 ? Math.min(100, (line.billedCents / line.amountCents) * 100) : 0;
                  const overBy = line.overBilled ? line.billedCents + line.draftCents - line.amountCents : 0;
                  return (
                    <tr key={line.id} data-testid={`pb-line-${line.id}`}>
                      <td className="sticky left-0 z-10 border-b border-r bg-card px-3 py-2 text-left">
                        <div className="font-medium leading-snug">{line.name}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {formatQtyNumber(Number(line.quantity) || 0, lang)} {line.unit} × {formatCents(line.rateCents, lang)}
                          {line.doneToDate > 0 && (
                            <> · {t("projectBilling.table.doneToDatePrefix")}{" "}
                              {formatDoneLabel(line, line.doneToDate, lang, t("projectBilling.of"))}
                            </>
                          )}
                        </div>
                        {line.overBilled && (
                          <div
                            data-testid={`text-overbilled-${line.id}`}
                            className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-destructive"
                          >
                            <AlertCircle className="h-3 w-3" />
                            {t("projectBilling.table.overBilledBy", { amount: formatCents(overBy, lang) })}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap border-b bg-card px-3 py-2 text-right">
                        {formatCents(line.amountCents, lang)}
                      </td>
                      {ledger.invoices.map((inv) => (
                        <td
                          key={inv.id}
                          data-testid={`pb-cell-${line.id}-${inv.id}`}
                          className={cn(
                            "whitespace-nowrap border-b px-3 py-2 text-right",
                            inv.status === "draft" ? "bg-amber-50/50 dark:bg-amber-950/20" : "bg-card",
                          )}
                        >
                          {renderCell(line, inv)}
                        </td>
                      ))}
                      <td className="whitespace-nowrap border-b bg-card px-3 py-2 text-right">
                        <span>{formatCents(line.billedCents, lang)}</span>
                        <span className="ml-1.5 inline-block h-1.5 w-11 overflow-hidden rounded-full bg-muted align-middle">
                          <i style={{ width: `${billedPct}%` }} className="block h-full bg-[#4f8524]" />
                        </span>
                      </td>
                      <td
                        className={cn(
                          "whitespace-nowrap border-b bg-card px-3 py-2 text-right font-semibold",
                          line.overBilled
                            ? "text-destructive"
                            : line.leftCents === 0
                              ? "text-emerald-700 dark:text-emerald-400"
                              : "",
                        )}
                      >
                        {line.overBilled
                          ? t("projectBilling.table.overBilledBy", { amount: formatCents(overBy, lang) })
                          : line.leftCents === 0
                            ? `✓ ${t("projectBilling.table.billedCheck")}`
                            : formatCents(line.leftCents, lang)}
                      </td>
                    </tr>
                  );
                }),
              ];
            })}

            {/* Removed lines */}
            {removedLines.map((line) => {
              const overBy = line.billedCents + line.draftCents;
              return (
                <tr key={line.id} data-testid={`pb-line-removed-${line.id}`} className="bg-muted/20">
                  <td className="sticky left-0 z-10 border-b border-r bg-muted/30 px-3 py-2 text-left">
                    <div className="font-medium text-muted-foreground line-through">{line.name}</div>
                    <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                      {t("projectBilling.table.removedInVersion", { n: ledger.estimate.versionNumber })}
                    </div>
                    {line.overBilled && (
                      <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-destructive">
                        <AlertCircle className="h-3 w-3" />
                        {t("projectBilling.table.overBilledBy", { amount: formatCents(overBy, lang) })}
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap border-b px-3 py-2 text-right text-muted-foreground">
                    {formatCents(0, lang)}
                  </td>
                  {ledger.invoices.map((inv) => (
                    <td
                      key={inv.id}
                      className={cn(
                        "whitespace-nowrap border-b px-3 py-2 text-right",
                        inv.status === "draft" ? "bg-amber-50/50 dark:bg-amber-950/20" : "",
                      )}
                    >
                      {renderCell(line, inv)}
                    </td>
                  ))}
                  <td className="whitespace-nowrap border-b px-3 py-2 text-right">
                    {formatCents(line.billedCents, lang)}
                  </td>
                  <td className="whitespace-nowrap border-b px-3 py-2 text-right font-semibold text-destructive">
                    {line.overBilled
                      ? t("projectBilling.table.overBilledBy", { amount: formatCents(overBy, lang) })
                      : formatCents(line.leftCents, lang)}
                  </td>
                </tr>
              );
            })}

            {/* Extra (not on estimate) lines */}
            {ledger.extras.map((extra) => (
              <tr key={extra.id} data-testid={`pb-line-extra-${extra.id}`} className="bg-muted/15">
                <td className="sticky left-0 z-10 border-b border-r bg-muted/25 px-3 py-2 text-left">
                  <div className="font-medium">{extra.description}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {t("projectBilling.table.extraNotOnEstimate")}
                  </div>
                </td>
                <td className="whitespace-nowrap border-b px-3 py-2 text-right text-muted-foreground">—</td>
                {ledger.invoices.map((inv) => (
                  <td
                    key={inv.id}
                    className={cn(
                      "whitespace-nowrap border-b px-3 py-2 text-right",
                      inv.status === "draft" ? "bg-amber-50/50 dark:bg-amber-950/20" : "",
                    )}
                  >
                    {inv.id === extra.invoiceId ? (
                      formatCents(extra.amountCents, lang)
                    ) : (
                      <span className="text-muted-foreground/50">—</span>
                    )}
                  </td>
                ))}
                <td className="whitespace-nowrap border-b px-3 py-2 text-right text-muted-foreground">—</td>
                <td className="whitespace-nowrap border-b px-3 py-2 text-right text-muted-foreground">—</td>
              </tr>
            ))}

            {/* Estimate discount row */}
            <tr className="italic text-muted-foreground" data-testid="pb-row-discount">
              <td className="sticky left-0 z-10 border-b border-r bg-card px-3 py-2 text-left">
                <div>{t("projectBilling.table.estimateDiscount")}</div>
                <div className="text-[11px] not-italic text-muted-foreground">
                  {t("projectBilling.table.discountSub")}
                </div>
              </td>
              <td className="whitespace-nowrap border-b bg-card px-3 py-2 text-right">
                {formatCents(-totalEstDiscount, lang)}
              </td>
              {ledger.invoices.map((inv) => {
                const invDisc = inv.estimateGrossCents - inv.estimateNetCents;
                return (
                  <td
                    key={inv.id}
                    className={cn(
                      "whitespace-nowrap border-b px-3 py-2 text-right",
                      inv.status === "draft" ? "bg-amber-50/50 dark:bg-amber-950/20" : "bg-card",
                    )}
                  >
                    {formatCents(-invDisc, lang)}
                  </td>
                );
              })}
              <td className="whitespace-nowrap border-b bg-card px-3 py-2 text-right">
                {formatCents(-billedDiscountCents, lang)}
              </td>
              <td className="whitespace-nowrap border-b bg-card px-3 py-2 text-right">
                {formatCents(-remainingDiscountCents, lang)}
              </td>
            </tr>

            {/* Total row */}
            <tr className="font-bold" data-testid="pb-row-total">
              <td className="sticky left-0 z-10 border-t-2 border-t-foreground border-r bg-muted/60 px-3 py-2 text-left">
                {t("projectBilling.table.total")}
              </td>
              <td className="whitespace-nowrap border-t-2 border-t-foreground bg-muted/60 px-3 py-2 text-right">
                {formatCents(estimateNetCents, lang)}
              </td>
              {ledger.invoices.map((inv) => (
                <td
                  key={inv.id}
                  data-testid={`pb-total-invoice-${inv.id}`}
                  className={cn(
                    "whitespace-nowrap border-t-2 border-t-foreground px-3 py-2 text-right",
                    inv.status === "draft" ? "bg-amber-50/80 dark:bg-amber-950/35" : "bg-muted/60",
                  )}
                >
                  {formatCents(inv.estimateNetCents, lang)}
                </td>
              ))}
              <td className="whitespace-nowrap border-t-2 border-t-foreground bg-muted/60 px-3 py-2 text-right">
                {formatCents(billedCents, lang)}
              </td>
              <td className="whitespace-nowrap border-t-2 border-t-foreground bg-muted/60 px-3 py-2 text-right">
                {formatCents(leftToBillCents, lang)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Bottom status bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-4 py-2.5 text-xs"
        data-testid="bar-project-billing-status"
      >
        <span className="text-muted-foreground">
          {leftToBillCents <= 0 && !draftInv
            ? t("projectBilling.statusBar.fullyBilled")
            : t("projectBilling.statusBar.inProgress", {
                sentCount,
                draftPart: draftInv ? ` · ${t("projectBilling.statusBar.oneDraft")}` : "",
                left: formatCents(leftToBillCents, lang),
              })}
        </span>
        {draftInv && (
          <Button size="sm" variant="outline" asChild data-testid="button-open-draft">
            <Link href={invoiceEditorPath(draftInv.id)}>
              {t("projectBilling.actions.openDraft", { number: draftInv.number })}
              <ExternalLink className="ml-1 h-3.5 w-3.5" />
            </Link>
          </Button>
        )}
      </div>

      {/* Dialogs */}
      <BillDepositDialog
        open={depositOpen}
        onOpenChange={setDepositOpen}
        ledger={ledger}
        companyId={companyId}
        userId={userId}
      />

      {workMode && (
        <BillWorkDialog
          open
          onOpenChange={(o) => { if (!o) setWorkMode(null); }}
          mode={workMode}
          ledger={ledger}
          companyId={companyId}
          userId={userId}
        />
      )}

      {/* PDF preview dialog */}
      {previewInv && (
        <DocumentPdfPreviewDialog
          open
          onClose={() => setPreviewInv(null)}
          companyId={companyId}
          url={
            previewInv.status === "issued" && previewInv.pdfObjectKey
              ? `${INVOICES_API}/${encodeURIComponent(previewInv.id)}/pdf/issued`
              : `${INVOICES_API}/${encodeURIComponent(previewInv.id)}/pdf`
          }
          fallbackFilename={`${previewInv.number}.pdf`}
          reloadKey={previewInv.pdfObjectKey ?? previewInv.id}
          onError={(err) => noteInvoiceError(err, companyId)}
          title={() => (
            <span className="inline-flex items-center gap-2">
              <span>{previewInv.number}</span>
              <span className="text-xs font-normal text-muted-foreground">
                {stageLabels.get(previewInv.id) ?? previewInv.stage}
              </span>
              <Link
                href={invoiceEditorPath(previewInv.id)}
                className="text-xs font-medium text-primary underline hover:no-underline"
              >
                {t("projectBilling.actions.openInvoice")}
              </Link>
            </span>
          )}
          description={t("invoiceCenter.pdf.desc")}
          frameTitle={t("invoiceCenter.pdf.frame", { number: previewInv.number })}
        />
      )}
    </section>
    <RevenueBreakdownCard ledger={ledger} companyId={companyId} />
    </>
  );
}
