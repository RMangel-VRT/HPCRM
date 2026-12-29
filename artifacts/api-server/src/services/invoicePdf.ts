import { invoiceSurchargeLabel } from "./invoiceSurcharge";
import { and, eq } from "drizzle-orm";
import { customers, invoices, settings } from "@workspace/db";
import { invoiceBillTo } from "./invoiceBillTo";
import { invoiceWorkLocation } from "./invoiceWorkLocation";
import type { InvoiceBillingStage, InvoiceDetailDto, InvoiceLineDto, ProjectLedgerDto, ProjectLedgerInvoiceDto, ProjectLedgerLineDto } from "@workspace/db/invoice-contracts";
import { documentSettingsModel, type DocumentSettings } from "@workspace/db/document-contracts";
import { db, type AppTransaction } from "../db";
import { requireInvoice, InvoiceError } from "./invoiceErrors";
import { invoicePayload } from "./invoiceReads";
import { projectLedger } from "./projectBilling";
import { readDocumentSettings } from "./documentSettings";
import { coloradoDate } from "./estimatePdf";
import { customerSafeDetail } from "./documents/customerSafeDetail";
import { categoryLabel } from "./documents/categories";
import { invoiceDocumentHtml } from "./documents/invoice";
import { displayDate, money } from "./documents/layout";
import { renderDocumentPdf } from "./documents/render";
import { chromiumPdf } from "./documents/browser";
import { stampDocument } from "./documents/stamp";
import { PDFDocument } from "pdf-lib";
import { isCalendarDate } from "@workspace/db/estimate-contracts";
import { basisPointsToPercentString } from "@workspace/db/estimate-math";
import { propertyAddress } from "./invoiceReads";
import { readInvoicePhotoImage, readInvoicePhotoRows, type InvoicePhotoDeps } from "./invoicePhotos";
import type { DocumentPhotoItem } from "./documents/photoPages";

interface InvoiceDisplay {
  companyName: string; customerName: string; customerAddress: string;
  workLocation?: string | null; companyDocument?: Partial<DocumentSettings>;
}
export interface InvoiceDocumentProgress {
  stage: InvoiceBillingStage;
  estimateLabel: string;
  projectTitle: string;
  stageLabel: string;
  estimateTotalCents: number;
  previouslyBilledCents: number;
  previousNumbers: string[];
  thisInvoiceCents: number;
  remainingAfterCents: number;
  estimateLaborDiscountCents?: number;
  estimateTotalDiscountCents?: number;
}
export interface InvoiceDocumentModel {
  companyName: string; companyDocument: DocumentSettings; customerName: string; customerAddress: string; workLocation: string | null;
  number: string; revision: number; draft: boolean; documentDate: string; dueDate: string | null; termsLabel: string | null;
  poNumber: string | null; title: string; memo: string | null; subtotalCents: number;
  preTaxTotalCents?: number;
  fuelSurcharge?: { label: string; cents: number };
  discounts?: { kind: "labor" | "total"; label: string; displayValue: string | null; cents: number; estimateDiscountCents?: number }[];
  taxCents: number | null; totalCents: number | null; balanceCents: number | null;
  groups: { label: string; lines: { description: string; detail?: string; progress?: string; quantity: string | null; unit: string; rateCents: number | null; amountCents: number | null }[] }[];
  sectioned?: boolean;
  progress?: InvoiceDocumentProgress;
  memoPhoto?: DocumentPhotoItem | null;
  pagePhotos?: DocumentPhotoItem[];
}
function snapshot(value: unknown): { name: string; address: string } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const text = (key: string) => typeof v[key] === "string" ? v[key] as string : "";
  const name = text("name");
  const address = text("address") || [text("addressLine1") || text("street"), text("addressLine2"), [text("city"), text("state"), text("postalCode") || text("zip")].filter(Boolean).join(" ")].filter(Boolean).join("\n");
  return name || address ? { name, address } : null;
}
function parseInvoiceNumber(num: string): { prefix: string; seq: number } {
  const match = /^([A-Za-z]+)-(\d+)$/.exec(num.trim());
  return match ? { prefix: match[1], seq: Number(match[2]) } : { prefix: num, seq: 0 };
}
function compareInvoiceOrder(a: { date: string; number: string }, b: { date: string; number: string }): number {
  const dateCmp = a.date.localeCompare(b.date);
  if (dateCmp !== 0) return dateCmp;
  const pa = parseInvoiceNumber(a.number);
  const pb = parseInvoiceNumber(b.number);
  const prefixCmp = pa.prefix.localeCompare(pb.prefix);
  if (prefixCmp !== 0) return prefixCmp;
  if (pa.seq !== pb.seq) return pa.seq - pb.seq;
  return a.number.localeCompare(b.number);
}
function priorIssuedInvoices(
  ledger: ProjectLedgerDto,
  detail: InvoiceDetailDto,
  documentDate: string,
  today: string,
): ProjectLedgerInvoiceDto[] {
  const current = { date: documentDate, number: detail.number };
  return ledger.invoices
    .filter(inv =>
      inv.status === "issued"
      && inv.id !== detail.id
      && inv.number !== detail.number
      && compareInvoiceOrder({ date: inv.invoiceDate ?? today, number: inv.number }, current) < 0,
    )
    .sort((a, b) => compareInvoiceOrder(
      { date: a.invoiceDate ?? today, number: a.number },
      { date: b.invoiceDate ?? today, number: b.number },
    ));
}
function isLumpSumLine(line: { unit: string; quantity: string }): boolean {
  const unit = (line.unit ?? "").trim().toLowerCase();
  if (unit === "lot" || unit === "ls" || unit === "job") return true;
  const qty = Number(line.quantity);
  return Number.isFinite(qty) && qty === 1;
}
function formatPct(fraction: number): string {
  if (!Number.isFinite(fraction)) return "0%";
  const rounded = Math.round(fraction * 1000) / 10;
  return `${String(rounded).replace(/\.0$/, "")}%`;
}
function formatQtyNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function formatDoneLabel(line: { unit: string; quantity: string }, fraction: number): string {
  if (isLumpSumLine(line)) return formatPct(fraction);
  const totalQty = Number(line.quantity) || 0;
  const doneQty = totalQty * fraction;
  return `${formatQtyNumber(doneQty)} of ${formatQtyNumber(totalQty)} ${line.unit}`;
}
function buildProgressLineDetail(
  stage: InvoiceBillingStage,
  line: InvoiceLineDto,
  ledgerLine: ProjectLedgerLineDto | undefined,
  priorIds: Set<string>,
): string | undefined {
  if (line.sourceType !== "estimate_line" || !line.sourceId) return undefined;
  if (stage === "deposit") {
    const frac = line.progressFraction != null
      ? Number(line.progressFraction)
      : ledgerLine && ledgerLine.amountCents > 0 && line.amountCents != null
        ? line.amountCents / ledgerLine.amountCents
        : null;
    return frac != null ? `Deposit: ${formatPct(frac)} of this line` : undefined;
  }
  let billedBefore = 0;
  if (ledgerLine) {
    for (const [invId, cell] of Object.entries(ledgerLine.cells)) {
      if (priorIds.has(invId)) billedBefore += cell.amountCents;
    }
  }
  const doneFrac = line.progressDoneToDate != null
    ? Number(line.progressDoneToDate)
    : ledgerLine && ledgerLine.amountCents > 0 && line.amountCents != null
      ? Math.min(1, (billedBefore + line.amountCents) / ledgerLine.amountCents)
      : 1;
  const doneSpec = ledgerLine
    ? { unit: ledgerLine.unit, quantity: ledgerLine.quantity }
    : { unit: line.unit, quantity: line.quantity ?? "1" };
  return `Complete to date: ${formatDoneLabel(doneSpec, doneFrac)} · previously billed ${money(billedBefore, true)}`;
}
function buildInvoiceProgress(
  detail: InvoiceDetailDto,
  ledger: ProjectLedgerDto,
  documentDate: string,
  today: string,
): { progress: InvoiceDocumentProgress; priorIds: Set<string>; ledgerLineById: Map<string, ProjectLedgerLineDto> } {
  const stage = detail.billingStage!;
  const prior = priorIssuedInvoices(ledger, detail, documentDate, today);
  const priorIds = new Set(prior.map(inv => inv.id));
  const previouslyBilledCents = prior.reduce((sum, inv) => sum + inv.totalCents, 0);
  const previousNumbers = prior.map(inv => inv.number);
  const thisInvoiceCents = detail.preTaxTotalCents ?? detail.subtotalCents;
  const estimateTotalCents = ledger.estimate.netCents;
  const remainingAfterCents = estimateTotalCents - previouslyBilledCents - thisInvoiceCents;

  let stageLabel: string;
  if (stage === "deposit") {
    const estLines = detail.lines.filter(l => l.sourceType === "estimate_line" && l.progressFraction != null);
    const fracs = estLines.map(l => Number(l.progressFraction));
    const uniform = fracs.length > 0 && fracs.every(f => Math.abs(f - fracs[0]) < 1e-4);
    const estGross = detail.lines
      .filter(l => l.sourceType === "estimate_line")
      .reduce((sum, l) => sum + (l.amountCents ?? 0), 0);
    const depositFrac = uniform
      ? fracs[0]
      : ledger.estimate.grossCents > 0
        ? estGross / ledger.estimate.grossCents
        : estimateTotalCents > 0
          ? thisInvoiceCents / estimateTotalCents
          : 0;
    stageLabel = `Deposit – ${formatPct(depositFrac)} of the accepted estimate`;
  } else if (stage === "progress") {
    const progressOrdinal = prior.filter(inv => inv.rawBillingStage === "progress").length + 1;
    stageLabel = `Progress ${progressOrdinal} – work completed through ${displayDate(documentDate)}`;
  } else {
    stageLabel = `Final – work completed through ${displayDate(documentDate)}`;
  }

  return {
    progress: {
      stage,
      estimateLabel: `Estimate ${ledger.estimate.estimateNumber} v${ledger.estimate.versionNumber}`,
      projectTitle: detail.sourceJob?.title || ledger.estimate.title || detail.title,
      stageLabel,
      estimateTotalCents,
      previouslyBilledCents,
      previousNumbers,
      thisInvoiceCents,
      remainingAfterCents,
      estimateLaborDiscountCents: ledger.estimate.laborDiscountCents,
      estimateTotalDiscountCents: ledger.estimate.totalDiscountCents,
    },
    priorIds,
    ledgerLineById: new Map(ledger.lines.map(l => [l.id, l])),
  };
}
export async function loadInvoiceProgressLedger(
  tx: AppTransaction | typeof db,
  companyId: string,
  detail: InvoiceDetailDto,
): Promise<ProjectLedgerDto | null> {
  if (!detail.billingStage) return null;
  const estimateId = detail.progressEstimateId ?? detail.acceptedEstimate?.id;
  if (!estimateId) return null;
  try {
    return await projectLedger(tx, companyId, estimateId);
  } catch (error) {
    if (error instanceof InvoiceError && error.error === "NO_ACCEPTED_ESTIMATE") return null;
    throw error;
  }
}
/** Customer-facing allowlist. Captured invoice amounts are never recomputed or written. */
export function buildInvoiceDocumentModel(
  detail: InvoiceDetailDto,
  display: InvoiceDisplay,
  today: string,
  ledger?: ProjectLedgerDto | null,
): InvoiceDocumentModel {
  const draft = detail.status === "draft";
  if (!isCalendarDate(today)) throw new Error("INVALID_DOCUMENT_DATE");
  const documentDate = detail.txnDate ?? today;
  const bill = !draft ? snapshot(detail.billToSnapshot) : null;
  const work = !draft ? snapshot(detail.workLocationSnapshot) : null;
  const live = invoiceWorkLocation(detail, detail.billsThrough ? detail.customerName : null, display.workLocation ?? "");
  const progressCtx = detail.billingStage && ledger
    ? buildInvoiceProgress(detail, ledger, documentDate, today)
    : null;
  const groups: InvoiceDocumentModel["groups"] = [];
  const sectioned = detail.lines.some(l => !!l.sectionLabel);
  for (const line of detail.lines) {
    const label = sectioned ? line.sectionLabel || "Additional work" : categoryLabel(line.category);
    let group = groups.find(g => g.label === label);
    if (!group) { group = { label, lines: [] }; groups.push(group); }
    // Lines without a customer-safe detail keep the exact pre-IC12 model shape.
    const safeDetail = customerSafeDetail(line.detail ?? null, line.lineType ?? undefined);
    let lineProgress: string | undefined;
    if (progressCtx && detail.billingStage) {
      const ledgerLine = line.sourceId ? progressCtx.ledgerLineById.get(line.sourceId) : undefined;
      lineProgress = buildProgressLineDetail(detail.billingStage, line, ledgerLine, progressCtx.priorIds);
    }
    group.lines.push({
      description: line.description,
      ...(safeDetail ? { detail: safeDetail } : {}),
      ...(lineProgress ? { progress: lineProgress } : {}),
      quantity: line.quantity,
      unit: line.unit,
      rateCents: line.rateCents,
      amountCents: line.amountCents,
    });
  }
  return {
    companyName: display.companyName, companyDocument: documentSettingsModel(display.companyDocument),
    customerName: bill?.name ?? display.customerName, customerAddress: bill?.address ?? display.customerAddress,
    workLocation: work ? [work.name, work.address].filter(Boolean).join("\n")
      : [live.name, live.address].filter(Boolean).join("\n") || null,
    number: detail.number, revision: detail.revision, draft, documentDate,
    dueDate: detail.dueDate, termsLabel: detail.termsLabel, poNumber: detail.poNumber, title: detail.title, memo: detail.memo,
    subtotalCents: detail.subtotalCents, preTaxTotalCents: detail.preTaxTotalCents ?? detail.subtotalCents,
    ...(detail.fuelSurchargeCents > 0 ? { fuelSurcharge: { label: invoiceSurchargeLabel(detail), cents: detail.fuelSurchargeCents } } : {}),
    discounts: (["labor", "total"] as const).flatMap(kind => {
      const cents = kind === "labor" ? detail.laborDiscountCents : detail.totalDiscountCents;
      const setting = kind === "labor" ? detail.laborDiscountKind : detail.totalDiscountKind;
      const value = kind === "labor" ? detail.laborDiscountValue : detail.totalDiscountValue;
      const label = kind === "labor" ? detail.laborDiscountLabel : detail.totalDiscountLabel;
      const estimateDiscountCents = progressCtx
        ? (kind === "labor" ? progressCtx.progress.estimateLaborDiscountCents : progressCtx.progress.estimateTotalDiscountCents)
        : undefined;
      return cents > 0 ? [{ kind, label: label || (kind === "labor" ? "Labor discount" : "Discount"),
        displayValue: setting === "percent" && value != null ? `${basisPointsToPercentString(value)}%` : null, cents,
        ...(estimateDiscountCents && estimateDiscountCents > 0 ? { estimateDiscountCents } : {}) }] : [];
    }),
    ...(sectioned ? { sectioned: true } : {}),
    ...(progressCtx ? { progress: progressCtx.progress } : {}),
    taxCents: draft ? null : detail.taxCents,
    totalCents: draft ? null : detail.totalCents, balanceCents: draft ? null : detail.balanceCents, groups,
  };
}
export async function loadInvoiceDocumentPhotos(
  companyId: string,
  invoiceId: string,
  deps: InvoicePhotoDeps = {},
  tx: Parameters<typeof readInvoicePhotoRows>[0] = db,
): Promise<{ memoPhoto: DocumentPhotoItem | null; pagePhotos: DocumentPhotoItem[]; missingPhotoCount: number }> {
  const rows = await readInvoicePhotoRows(tx, companyId, invoiceId);
  if (!rows.length) return { memoPhoto: null, pagePhotos: [], missingPhotoCount: 0 };
  let memoPhoto: DocumentPhotoItem | null = null;
  const pagePhotos: DocumentPhotoItem[] = [];
  let missingPhotoCount = 0;
  for (const row of rows) {
    const img = await readInvoicePhotoImage(row, { mode: "pdf", deps, tx });
    if (!img) {
      missingPhotoCount++;
      continue;
    }
    const item: DocumentPhotoItem = {
      caption: row.caption,
      dataUri: `data:${img.contentType};base64,${img.bytes.toString("base64")}`,
    };
    if (row.placement === "memo" && !memoPhoto) memoPhoto = item;
    else pagePhotos.push(item);
  }
  return { memoPhoto, pagePhotos, missingPhotoCount };
}

export async function renderInvoiceDocument(model: InvoiceDocumentModel): Promise<Buffer> {
  const number = `${model.number}${model.revision > 0 ? ` · Rev ${model.revision}` : ""}`;
  const stamp = {
    shortHeaderNumber: number,
    draft: model.draft,
    footerLabel: `Invoice ${model.number} · ${model.customerName} · ${model.companyDocument.invoiceFooterNote || "Thank you for your business"}`,
  };
  if (!model.pagePhotos?.length) {
    return renderDocumentPdf({ ...stamp, html: invoiceDocumentHtml(model) });
  }
  const prefix = await chromiumPdf(invoiceDocumentHtml(model, false));
  const endOfDocumentPage = (await PDFDocument.load(prefix)).getPageCount() - 1;
  return chromiumPdf(invoiceDocumentHtml(model, true), bytes => stampDocument(bytes, { ...stamp, endOfDocumentPage }));
}

export async function renderInvoicePdf(
  companyId: string,
  invoiceId: string,
  deps: InvoicePhotoDeps = {},
): Promise<{ buffer: Buffer; filename: string; missingPhotoCount: number }> {
  const model = await db.transaction(async tx => {
    const invoice = requireInvoice((await tx.select().from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId))))[0]);
    // This endpoint is a draft preview, not an issued-document regeneration mechanism.
    if (invoice.status !== "draft") throw new InvoiceError(409, "INVOICE_NOT_DRAFT");
    const detail = await invoicePayload(tx, companyId, invoice);
    const customer = requireInvoice((await tx.select().from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.id, invoice.customerId))))[0]);
    const billTo = await invoiceBillTo(tx, companyId, customer);
    const [company] = await tx.select({ name: settings.companyName }).from(settings).where(eq(settings.companyId, companyId));
    const progressLedger = await loadInvoiceProgressLedger(tx, companyId, detail);
    return buildInvoiceDocumentModel(detail, { companyName: company?.name || "High Plains Property Maintenance",
      customerName: billTo.name, customerAddress: billTo.address,
      workLocation: propertyAddress(customer),
      companyDocument: await readDocumentSettings(companyId, tx) }, coloradoDate(new Date()), progressLedger);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  const { memoPhoto, pagePhotos, missingPhotoCount } = await loadInvoiceDocumentPhotos(companyId, invoiceId, deps);
  if (memoPhoto) model.memoPhoto = memoPhoto;
  if (pagePhotos.length) model.pagePhotos = pagePhotos;
  return {
    buffer: await renderInvoiceDocument(model),
    filename: `${model.number}${model.revision > 0 ? `-rev${model.revision}` : ""}.pdf`,
    missingPhotoCount,
  };
}
