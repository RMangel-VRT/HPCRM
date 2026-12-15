import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import {
  INVOICES_API,
  invoiceGet,
  invoiceKeys,
  invoiceSend,
  parseInvoiceError,
  invoiceErrorMessage,
  type InvoiceDetailDto,
} from "@/lib/invoices";
import { invalidateInvoiceSources } from "@/lib/invoiceSources";
import type {
  ProgressBillLineInput,
  ProjectInProgressItemDto,
  ProjectLedgerDto,
  ProjectLedgerInvoiceDto,
  ProjectLedgerLineDto,
} from "@shared/schema";

export const PROJECTS_IN_PROGRESS_API = `${INVOICES_API}/projects-in-progress`;

export const projectBillingKeys = {
  all: (companyId: string, userId: string) => ["project-billing", companyId, userId] as const,
  byEstimate: (companyId: string, userId: string, estimateId: string) =>
    ["project-billing", companyId, userId, "estimate", estimateId] as const,
  byTicket: (companyId: string, userId: string, ticketId: string) =>
    ["project-billing", companyId, userId, "ticket", ticketId] as const,
  projectsInProgress: (companyId: string, userId: string, includeFinished: boolean) =>
    ["project-billing", companyId, userId, "projects-in-progress", includeFinished ? "all" : "active"] as const,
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

export function useProjectsInProgress(
  companyId: string,
  userId: string,
  includeFinished: boolean,
  enabled = true,
) {
  return useQuery<ProjectInProgressItemDto[]>({
    queryKey: projectBillingKeys.projectsInProgress(companyId, userId, includeFinished),
    queryFn: ({ signal }) =>
      invoiceGet<ProjectInProgressItemDto[]>(
        `${PROJECTS_IN_PROGRESS_API}${includeFinished ? "?includeFinished=true" : ""}`,
        companyId,
        signal,
      ),
    enabled: enabled && !!companyId && !!userId,
    staleTime: 15_000,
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

export function projectBillingPanelHref(ticketId: string | null | undefined, estimateId: string, billWork = false): string {
  if (ticketId) {
    return `/dashboard/tickets/${encodeURIComponent(ticketId)}${billWork ? "?bill=work" : ""}#project-billing`;
  }
  return `/dashboard/estimates/${encodeURIComponent(estimateId)}${billWork ? "?bill=work" : ""}#project-billing`;
}

/** Lines whose unit is lot / ls / job or whose quantity is 1 are entered as %. */
export function isLumpSumLine(line: Pick<ProjectLedgerLineDto, "unit" | "quantity">): boolean {
  const unit = (line.unit ?? "").trim().toLowerCase();
  if (unit === "lot" || unit === "ls" || unit === "job") return true;
  const qty = Number(line.quantity);
  return Number.isFinite(qty) && qty === 1;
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
          body.error === "NO_ACCEPTED_ESTIMATE"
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
