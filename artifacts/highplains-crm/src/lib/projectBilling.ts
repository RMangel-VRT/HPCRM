import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import {
  invoiceGet,
  invoiceKeys,
  invoiceSend,
  parseInvoiceError,
  invoiceErrorMessage,
  type InvoiceDetailDto,
} from "@/lib/invoices";
import { invalidateInvoiceSources } from "@/lib/invoiceSources";
import { PROJECT_COUNTS_API, PROJECTS_API } from "@/lib/projectCenter";
import { projectCenterJobHref, validateProjectCenterReturnUrl } from "@/lib/ticketListReturn";
import type {
  ProgressBillLineInput,
  RecordProjectProgressInput,
  ProjectLedgerDto,
  ProjectLedgerInvoiceDto,
  ProjectLedgerLineDto,
} from "@shared/schema";

export const projectBillingKeys = {
  all: (companyId: string, userId: string) => ["project-billing", companyId, userId] as const,
  byEstimate: (companyId: string, userId: string, estimateId: string) =>
    ["project-billing", companyId, userId, "estimate", estimateId] as const,
  byTicket: (companyId: string, userId: string, ticketId: string) =>
    ["project-billing", companyId, userId, "ticket", ticketId] as const,
};

export function useEstimateProjectLedger(
  companyId: string,
  userId: string,
  estimateId: string | null | undefined,
  enabled = true,
) {
  return useQuery<ProjectLedgerDto>({
    queryKey: projectBillingKeys.byEstimate(companyId, userId, estimateId ?? ""),
    queryFn: ({ signal }) =>
      invoiceGet<ProjectLedgerDto>(`/api/estimates/${encodeURIComponent(estimateId!)}/billing`, companyId, signal),
    enabled: enabled && !!companyId && !!userId && !!estimateId,
    retry: false,
    staleTime: 10_000,
    refetchOnMount: true,
  });
}

export function useTicketProjectLedger(
  companyId: string,
  userId: string,
  ticketId: string | null | undefined,
  enabled = true,
) {
  return useQuery<ProjectLedgerDto>({
    queryKey: projectBillingKeys.byTicket(companyId, userId, ticketId ?? ""),
    queryFn: ({ signal }) =>
      invoiceGet<ProjectLedgerDto>(`/api/tickets/${encodeURIComponent(ticketId!)}/project-billing`, companyId, signal),
    enabled: enabled && !!companyId && !!userId && !!ticketId,
    retry: false,
    staleTime: 10_000,
    refetchOnMount: true,
  });
}

export function billProjectDeposit(companyId: string, estimateId: string, percent: number) {
  return invoiceSend<InvoiceDetailDto>(
    "POST",
    `/api/estimates/${encodeURIComponent(estimateId)}/billing/deposit`,
    companyId,
    { percent },
  );
}

export function billProjectProgress(companyId: string, estimateId: string, lines: ProgressBillLineInput[]) {
  return invoiceSend<InvoiceDetailDto>(
    "POST",
    `/api/estimates/${encodeURIComponent(estimateId)}/billing/progress`,
    companyId,
    { lines },
  );
}

export function billProjectRemaining(companyId: string, estimateId: string) {
  return invoiceSend<InvoiceDetailDto>(
    "POST",
    `/api/estimates/${encodeURIComponent(estimateId)}/billing/remaining`,
    companyId,
    {},
  );
}

export function invalidateProjectBilling(
  companyId: string,
  userId: string,
  estimateId?: string | null,
  ticketId?: string | null,
) {
  void queryClient.invalidateQueries({ queryKey: projectBillingKeys.all(companyId, userId) });
  void queryClient.invalidateQueries({ queryKey: invoiceKeys.list(companyId, userId) });
  invalidateInvoiceSources(companyId, userId);
  if (estimateId) {
    void queryClient.invalidateQueries({ queryKey: projectBillingKeys.byEstimate(companyId, userId, estimateId) });
  }
  if (ticketId) {
    void queryClient.invalidateQueries({ queryKey: projectBillingKeys.byTicket(companyId, userId, ticketId) });
    void queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId] });
    void queryClient.invalidateQueries({ queryKey: ["/api/tickets", ticketId, "details"] });
  }
}

/** PC4 "Update progress": records complete to date without billing (admin and office only). */
export function recordProjectProgress(
  companyId: string,
  target: { ticketId: string } | { estimateId: string },
  body: RecordProjectProgressInput,
) {
  const url = "ticketId" in target
    ? `/api/tickets/${encodeURIComponent(target.ticketId)}/progress`
    : `/api/estimates/${encodeURIComponent(target.estimateId)}/progress`;
  return invoiceSend<ProjectLedgerDto>("POST", url, companyId, body);
}

/** After recording progress: the ledgers plus the Project Center list and rail counts. */
export function invalidateProjectProgress(
  companyId: string,
  userId: string,
  estimateId?: string | null,
  ticketId?: string | null,
) {
  invalidateProjectBilling(companyId, userId, estimateId, ticketId);
  void queryClient.invalidateQueries({ queryKey: [PROJECTS_API] });
  void queryClient.invalidateQueries({ queryKey: [PROJECT_COUNTS_API] });
}

/** Line net after discount shares (rules: amount − labor share − total share). */
export const lineNetCents = (line: Pick<ProjectLedgerLineDto, "amountCents" | "laborDiscountShareCents" | "totalDiscountShareCents">) =>
  line.amountCents - line.laborDiscountShareCents - line.totalDiscountShareCents;

/** Rules: value complete = round(line net × complete to date). */
export const valueCompleteCents = (line: Parameters<typeof lineNetCents>[0], fraction: number) =>
  Math.round(lineNetCents(line) * Math.max(0, Math.min(1, fraction)));

/** Accepted (non-removed) lines grouped by section, in ledger order. */
export function groupLinesBySection(lines: ProjectLedgerLineDto[]): Array<{ name: string; lines: ProjectLedgerLineDto[] }> {
  const groups = new Map<string, ProjectLedgerLineDto[]>();
  for (const line of lines) {
    if (line.removed) continue;
    const list = groups.get(line.section);
    if (list) list.push(line);
    else groups.set(line.section, [line]);
  }
  return [...groups].map(([name, sectionLines]) => ({ name, lines: sectionLines }));
}

export function projectBillingPanelHref(
  ticketId: string | null | undefined,
  estimateId: string,
  billWork = false,
  opts?: { projectCenter?: boolean; returnUrl?: string | null },
): string {
  if (opts?.projectCenter) {
    if (ticketId) {
      return projectCenterJobHref(ticketId, opts.returnUrl, { billWork, hash: "project-billing" });
    }
    const params = new URLSearchParams();
    if (billWork) params.set("bill", "work");
    const safeReturn = validateProjectCenterReturnUrl(opts.returnUrl);
    if (safeReturn) params.set("return", safeReturn);
    const qs = params.toString();
    return `/dashboard/estimates/builder/${encodeURIComponent(estimateId)}${qs ? `?${qs}` : ""}#project-billing`;
  }
  if (ticketId) {
    return `/dashboard/tickets/${encodeURIComponent(ticketId)}${billWork ? "?bill=work" : ""}#project-billing`;
  }
  return `/dashboard/estimates/${encodeURIComponent(estimateId)}${billWork ? "?bill=work" : ""}#project-billing`;
}

const LUMP_SUM_UNITS = new Set(["lot", "ls", "l.s.", "job", "lump sum"]);

/** Only lump-sum units (lot / ls / l.s. / job / lump sum, case-insensitive) are entered as %. */
export function isLumpSumLine(line: Pick<ProjectLedgerLineDto, "unit" | "quantity">): boolean {
  const unit = (line.unit ?? "").trim().toLowerCase();
  return LUMP_SUM_UNITS.has(unit);
}

export function formatPct(fraction: number): string {
  if (!Number.isFinite(fraction)) return "0%";
  const rounded = Math.round(fraction * 1000) / 10;
  return `${String(rounded).replace(/\.0$/, "")}%`;
}

export function formatQtyNumber(value: number, lang = "en"): string {
  const rounded = Math.round(value * 100) / 100;
  return rounded.toLocaleString(lang === "es" ? "es-US" : "en-US", { maximumFractionDigits: 2 });
}

export function formatDoneLabel(
  line: Pick<ProjectLedgerLineDto, "unit" | "quantity">,
  fraction: number,
  lang = "en",
  ofWord = "of",
): string {
  if (isLumpSumLine(line)) return formatPct(fraction);
  const totalQty = Number(line.quantity) || 0;
  const doneQty = totalQty * fraction;
  return `${formatQtyNumber(doneQty, lang)} ${ofWord} ${formatQtyNumber(totalQty, lang)} ${line.unit}`;
}

type T = (key: string, opts?: Record<string, unknown>) => string;

/** Computes stage labels for each invoice in sequence ("Deposit", "Progress 1", "Progress 2", "Final"). */
export function computeStageLabelMap(invoices: ProjectLedgerInvoiceDto[], t: T): Map<string, string> {
  const map = new Map<string, string>();
  let progressCount = 0;
  for (const inv of invoices) {
    if (inv.stage === "deposit") {
      map.set(inv.id, t("projectBilling.stage.deposit"));
    } else if (inv.stage === "final") {
      map.set(inv.id, t("projectBilling.stage.final"));
    } else {
      progressCount += 1;
      map.set(inv.id, t("projectBilling.stage.progress", { n: progressCount }));
    }
  }
  return map;
}

export interface PriorLineState {
  billedBefore: number;
  priorLaborShare: number;
  priorTotalShare: number;
  doneBefore: number;
  priorInvoices: Array<{ id: string; number: string; amountCents: number }>;
}

/** Extracts per-line prior billed amounts, discount shares, and done-to-date excluding any standalone draft. */
export function computePriorLineStates(ledger: ProjectLedgerDto, draftId: string | null): Map<string, PriorLineState> {
  const invById = new Map(ledger.invoices.map(i => [i.id, i]));
  const result = new Map<string, PriorLineState>();
  for (const line of ledger.lines) {
    if (line.removed) continue;
    let billedBefore = 0;
    let priorLaborShare = 0;
    let priorTotalShare = 0;
    let doneBefore = 0;
    const priorInvoices: Array<{ id: string; number: string; amountCents: number }> = [];
    for (const inv of ledger.invoices) {
      if (draftId && inv.id === draftId) continue;
      const cell = line.cells[inv.id];
      if (!cell || cell.amountCents <= 0) continue;
      billedBefore += cell.amountCents;
      priorInvoices.push({ id: inv.id, number: inv.number, amountCents: cell.amountCents });
      const cellInv = invById.get(inv.id);
      if (cellInv?.rawBillingStage != null) {
        priorLaborShare += cell.laborDiscountCents;
        priorTotalShare += cell.totalDiscountCents;
      } else if (line.amountCents > 0) {
        priorLaborShare += Math.round((line.laborDiscountShareCents * cell.amountCents) / line.amountCents);
        priorTotalShare += Math.round((line.totalDiscountShareCents * cell.amountCents) / line.amountCents);
      }
      if (cellInv?.rawBillingStage !== "deposit" && cell.doneToDate != null) {
        doneBefore = Math.max(doneBefore, cell.doneToDate);
      }
    }
    if (line.amountCents > 0 && billedBefore >= line.amountCents) {
      doneBefore = 1;
    }
    result.set(line.id, { billedBefore, priorLaborShare, priorTotalShare, doneBefore, priorInvoices });
  }
  return result;
}

export interface WorkLinePreview {
  target: number;
  valDone: number;
  billedBefore: number;
  thisInvoice: number;
  leftAfter: number;
  laborShareNow: number;
  totalShareNow: number;
  fullyBilledBefore: boolean;
}

export interface WorkPreviewResult {
  byLine: Map<string, WorkLinePreview>;
  grossCents: number;
  discountCents: number;
  thisNetCents: number;
  billedNetBeforeCents: number;
  remBeforeCents: number;
  remAfterCents: number;
  openCount: number;
  totalCount: number;
  priorInvoiceCount: number;
}

/** Browser live preview matching PB1's exact per-line rounding and discount share rules. */
export function computeWorkPreview(
  ledger: ProjectLedgerDto,
  targetByLineId: Record<string, number>,
  draftId: string | null,
): WorkPreviewResult {
  const prior = computePriorLineStates(ledger, draftId);
  const byLine = new Map<string, WorkLinePreview>();
  let grossCents = 0;
  let laborDisc = 0;
  let totalDisc = 0;
  let openCount = 0;
  let totalCount = 0;

  for (const line of ledger.lines) {
    if (line.removed) continue;
    totalCount += 1;
    const p = prior.get(line.id) ?? {
      billedBefore: 0,
      priorLaborShare: 0,
      priorTotalShare: 0,
      doneBefore: 0,
      priorInvoices: [],
    };
    const fullyBilledBefore = line.amountCents > 0 && p.billedBefore >= line.amountCents;
    if (!fullyBilledBefore) openCount += 1;

    const target = Math.max(p.doneBefore, Math.min(1, targetByLineId[line.id] ?? p.doneBefore));
    const valDone = target >= 1 ? line.amountCents : Math.round(line.amountCents * target);
    const thisInvoice = Math.max(0, valDone - p.billedBefore);
    const takesToFull = line.amountCents > 0 && p.billedBefore + thisInvoice >= line.amountCents;

    const laborShareNow = thisInvoice <= 0
      ? 0
      : takesToFull
        ? Math.max(0, line.laborDiscountShareCents - p.priorLaborShare)
        : Math.round((line.laborDiscountShareCents * thisInvoice) / line.amountCents);
    const totalShareNow = thisInvoice <= 0
      ? 0
      : takesToFull
        ? Math.max(0, line.totalDiscountShareCents - p.priorTotalShare)
        : Math.round((line.totalDiscountShareCents * thisInvoice) / line.amountCents);

    grossCents += thisInvoice;
    laborDisc += laborShareNow;
    totalDisc += totalShareNow;

    byLine.set(line.id, {
      target,
      valDone,
      billedBefore: p.billedBefore,
      thisInvoice,
      leftAfter: Math.max(0, line.amountCents - p.billedBefore - thisInvoice),
      laborShareNow,
      totalShareNow,
      fullyBilledBefore,
    });
  }

  const discountCents = laborDisc + totalDisc;
  const thisNetCents = Math.max(0, grossCents - discountCents);
  const priorInvoices = ledger.invoices.filter(i => !draftId || i.id !== draftId);
  const billedNetBeforeCents = priorInvoices.reduce((sum, i) => sum + i.estimateNetCents, 0);
  const remBeforeCents = ledger.totals.estimateNetCents - billedNetBeforeCents;
  const remAfterCents = remBeforeCents - thisNetCents;

  return {
    byLine,
    grossCents,
    discountCents,
    thisNetCents,
    billedNetBeforeCents,
    remBeforeCents,
    remAfterCents,
    openCount,
    totalCount,
    priorInvoiceCount: priorInvoices.length,
  };
}

export interface DepositSectionPreview {
  section: string;
  estimateCents: number;
  depositCents: number;
}

export interface DepositPreviewResult {
  sections: DepositSectionPreview[];
  grossCents: number;
  discountCents: number;
  netCents: number;
}

export function computeDepositPreview(
  ledger: ProjectLedgerDto,
  percent: number,
  draftId: string | null,
): DepositPreviewResult {
  const clampedPct = Math.max(1, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const target = clampedPct / 100;
  const prior = computePriorLineStates(ledger, draftId);
  const secOrder: string[] = [];
  const secMap = new Map<string, DepositSectionPreview>();
  let grossCents = 0;
  let laborDisc = 0;
  let totalDisc = 0;

  for (const line of ledger.lines) {
    if (line.removed) continue;
    if (!secMap.has(line.section)) {
      secOrder.push(line.section);
      secMap.set(line.section, { section: line.section, estimateCents: 0, depositCents: 0 });
    }
    const sec = secMap.get(line.section)!;
    sec.estimateCents += line.amountCents;

    const p = prior.get(line.id);
    const billedBefore = p?.billedBefore ?? 0;
    const targetCents = target >= 1 ? line.amountCents : Math.round(line.amountCents * target);
    const billNow = Math.max(0, targetCents - billedBefore);
    sec.depositCents += billNow;
    grossCents += billNow;

    if (billNow > 0 && line.amountCents > 0) {
      const takesToFull = billedBefore + billNow >= line.amountCents;
      laborDisc += takesToFull
        ? Math.max(0, line.laborDiscountShareCents - (p?.priorLaborShare ?? 0))
        : Math.round((line.laborDiscountShareCents * billNow) / line.amountCents);
      totalDisc += takesToFull
        ? Math.max(0, line.totalDiscountShareCents - (p?.priorTotalShare ?? 0))
        : Math.round((line.totalDiscountShareCents * billNow) / line.amountCents);
    }
  }

  const discountCents = laborDisc + totalDisc;
  return {
    sections: secOrder.map(s => secMap.get(s)!),
    grossCents,
    discountCents,
    netCents: Math.max(0, grossCents - discountCents),
  };
}

/** Parses PB1 409/error responses into user-facing text, honoring server `message` when present. */
export function projectBillingErrorMessage(error: unknown, t: T): string {
  if (error instanceof Error) {
    const m = /^(\d{3}): ([\s\S]*)$/.exec(error.message);
    if (m) {
      try {
        const body = JSON.parse(m[2]) as { error?: string; message?: string };
        if (typeof body.message === "string" && body.message.trim()) {
          return body.message.trim();
        }
        if (
          body.error === "DONE_TO_DATE_DECREASE" ||
          body.error === "LINE_OVER_BILLED" ||
          body.error === "NOTHING_TO_BILL" ||
          body.error === "JOB_CLOSED" ||
          body.error === "ESTIMATE_VOIDED" ||
          body.error === "NO_ACCEPTED_ESTIMATE" ||
          body.error === "LINE_NOT_ON_ESTIMATE" ||
          body.error === "QUANTITY_OVER_LINE"
        ) {
          return t(`projectBilling.errors.${body.error}`);
        }
      } catch {
        /* fall through */
      }
    }
  }
  const parsed = parseInvoiceError(error);
  if (parsed.code && ["DONE_TO_DATE_DECREASE", "LINE_OVER_BILLED", "NOTHING_TO_BILL", "JOB_CLOSED"].includes(parsed.code)) {
    return t(`projectBilling.errors.${parsed.code}`);
  }
  return invoiceErrorMessage(error, t);
}
