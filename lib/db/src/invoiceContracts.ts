/** Driver-free IC1 contracts. No database/Drizzle imports. */
import { z } from "zod/v4";
import { estimateQuantitySchema, estimateDiscountInputSchema, createEstimateLineSchema, replaceEstimateLineSchema,
  ESTIMATE_UMBRELLAS, type EstimateDiscountKind, type CreateEstimateLineInput, type ESTIMATE_LINE_TYPES } from "./estimateContracts";
import { ESTIMATE_POSTING_KEYS, INVOICE_ONLY_POSTING_KEYS, POSTING_KEYS, type PostingKey, type RevenueTrade, type RevenueType } from "./revenueGrid";
import { isCalendarDate } from "./schema/calendarDate";
export { isCalendarDate } from "./schema/calendarDate";
export * from "./invoiceEmailContracts";
export * from "./invoiceMonthlyContracts";

export const INVOICE_PREFIXES = ["MA", "SN", "PR"] as const;
export const INVOICE_KINDS = ["standalone", "monthly"] as const;
export const INVOICE_STATUSES = ["draft", "issued", "void", "superseded", "cancelled"] as const;
export const INVOICE_BILLING_STAGES = ["deposit", "progress", "final"] as const;
export type InvoiceBillingStage = typeof INVOICE_BILLING_STAGES[number];
export const INVOICE_CATEGORIES = POSTING_KEYS;
export const INVOICE_SOURCE_TYPES = ["estimate_line", "term_billing_month", "ticket", "ticket_work_line", "campaign_item", "snow_impact", "snow_billing_line", "manual"] as const;
export const INVOICE_MARK_SENT_METHODS = ["ariba_or_portal", "on_statement", "handed_or_mailed", "other"] as const;
export type InvoiceMarkSentMethod = typeof INVOICE_MARK_SENT_METHODS[number];
export const markInvoiceSentSchema = z.object({
  method: z.enum(INVOICE_MARK_SENT_METHODS),
  note: z.string().trim().min(1).max(10000),
}).strict();
export type MarkInvoiceSentInput = z.infer<typeof markInvoiceSentSchema>;
/** IC12: the estimate price sources joined the original invoice rate sources. */
export const INVOICE_RATE_SOURCES = ["contract", "rate_card", "quoted", "estimate", "catalog", "quick_list", "manual"] as const;
export type InvoiceRateSource = typeof INVOICE_RATE_SOURCES[number];
export const SNOW_CATEGORIES = ["snow_contract", "snow_services"] as const;
export type InvoicePrefix = typeof INVOICE_PREFIXES[number];
export type InvoiceStatus = typeof INVOICE_STATUSES[number];
export type InvoiceCategory = typeof INVOICE_CATEGORIES[number];
export const INVOICE_CATEGORIES_BY_PREFIX: Record<InvoicePrefix, readonly InvoiceCategory[]> = {
  PR: [...ESTIMATE_POSTING_KEYS],
  MA: ["grounds_contract", "chemical_contract", "fees_surcharges"],
  SN: ["snow_contract", "snow_services", "snow_materials", "snow_equipment", "fees_surcharges"],
};
export const categoryAllowedOnPrefix = (prefix: InvoicePrefix, category: InvoiceCategory): boolean =>
  INVOICE_CATEGORIES_BY_PREFIX[prefix].includes(category);
export const formatInvoiceNumber = (prefix: InvoicePrefix, seq: number): string => `${prefix}-${seq}`;
export const invoiceIdSchema = z.string().trim().min(1).max(200);
const name = z.string().trim().min(1).max(500);
const nullableText = z.string().max(10000).nullable();
const calendar = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate);
const cents = z.number().int().min(0).max(2147483647);
const nonempty = (v: Record<string, unknown>) => Object.values(v).some(value => value !== undefined);
export const createInvoiceSchema = z.object({
  customerId: invoiceIdSchema, prefix: z.enum(INVOICE_PREFIXES).default("PR"),
  kind: z.literal("standalone"), title: name, memo: nullableText.optional(),
  poNumber: nullableText.optional(), txnDate: calendar.nullable().optional(),
}).strict();
export const patchInvoiceSchema = z.object({
  title: name.optional(), memo: nullableText.optional(), poNumber: nullableText.optional(),
  txnDate: calendar.nullable().optional(), customerId: invoiceIdSchema.optional(),
  laborDiscount: estimateDiscountInputSchema.nullable().optional(),
  totalDiscount: estimateDiscountInputSchema.nullable().optional(),
  fuelSurcharge: estimateDiscountInputSchema.nullable().optional(),
  workLocationLabel: nullableText.optional(), workLocationDescription: nullableText.optional(),
}).strict().refine(nonempty, "Empty PATCH");
export const createInvoiceLineSchema = z.object({
  sectionLabel: z.string().trim().min(1).max(500).nullable().optional(),
  category: z.enum(INVOICE_CATEGORIES).optional(), description: z.string().trim().max(500).optional(), unit: name.optional(),
  rateKey: invoiceIdSchema.optional(),
  quantity: estimateQuantitySchema.nullable().optional(), rateCents: cents.nullable().optional(),
}).strict().superRefine((v, ctx) => {
  if (v.rateKey && v.rateCents !== undefined) ctx.addIssue({ code: "custom", message: "rateKey and rateCents are mutually exclusive" });
  if (!v.rateKey && (!v.category || v.description === undefined || !v.unit))
    ctx.addIssue({ code: "custom", message: "Manual lines require category, description and unit" });
});
/** IC12: the estimate create shapes without sectionId, plus the invoice's optional section label. */
const INVOICE_LINE_PLACEHOLDER_SECTION = "invoice";
/** Invoice categories with no estimate umbrella (MA/SN contract & snow categories): allowed on one-off Custom lines only. */
export const INVOICE_ONLY_CATEGORIES: readonly InvoiceCategory[] = INVOICE_ONLY_POSTING_KEYS;
/** `invoiceCategory` is set when a Custom line posts to an invoice-only category; the estimate snapshot then carries a stand-in umbrella. */
export type CreateInvoiceCatalogLineInput = { sectionLabel?: string | null; line: CreateEstimateLineInput; invoiceCategory?: InvoiceCategory };
export function parseCreateInvoiceCatalogLine(raw: unknown): CreateInvoiceCatalogLineInput {
  const body = z.object({ sectionLabel: z.string().trim().min(1).max(500).nullable().optional() }).passthrough()
    .refine(b => !("sectionId" in b), "Invoices use sectionLabel").parse(raw);
  const { sectionLabel, ...rest } = body;
  const invoiceCategory = rest.lineType === "custom" && (INVOICE_ONLY_CATEGORIES as readonly unknown[]).includes(rest.umbrellaKey)
    ? rest.umbrellaKey as InvoiceCategory : undefined;
  // Catalogs hold estimate umbrellas only, so an invoice-only category can never be saved to one.
  if (invoiceCategory) z.object({ saveToCatalog: z.undefined({ error: "Invoice-only categories cannot be saved to a catalog" }) }).parse(rest);
  const line = createEstimateLineSchema.parse({ ...rest, ...(invoiceCategory ? { umbrellaKey: "fees_surcharges" } : {}), sectionId: INVOICE_LINE_PLACEHOLDER_SECTION });
  return { sectionLabel, line, ...(invoiceCategory ? { invoiceCategory } : {}) };
}
/** Bodies with a lineType are estimate shapes; others keep the original rateKey/manual contract. */
export const isInvoiceCatalogLineBody = (raw: unknown): boolean =>
  !!raw && typeof raw === "object" && !Array.isArray(raw) && "lineType" in raw;
export const replaceInvoiceLineSchema = replaceEstimateLineSchema;
export const patchInvoiceLineSchema = z.object({
  sectionLabel: z.string().trim().min(1).max(500).nullable().optional(),
  category: z.enum(INVOICE_CATEGORIES).optional(), description: z.string().trim().max(500).optional(), unit: name.optional(),
  detail: z.string().max(10000).nullable().optional(),
  quantity: estimateQuantitySchema.nullable().optional(), rateCents: cents.nullable().optional(),
}).strict().refine(nonempty, "Empty PATCH");
export const reorderInvoiceLinesSchema = z.object({ lineIds: z.array(invoiceIdSchema) }).strict();
export const cancelInvoiceSchema = z.object({ reason: z.string().trim().min(1).max(10000) }).strict();
export const pushInvoiceSchema = z.object({ acknowledgeWarnings: z.boolean().default(false) }).strict();
export const voidInvoiceSchema = cancelInvoiceSchema;
export const acknowledgeInvoiceDriftSchema = z.object({ note: z.string().trim().min(1).max(10000) }).strict();
export const refreshInvoicePaymentsSchema = z.object({ force: z.boolean().default(false) }).strict();
export interface InvoicePaymentPullDto { lastCheckedAt: string | null; running: boolean; skipped?: boolean }
export const invoiceListQuerySchema = z.object({
  status: z.enum(INVOICE_STATUSES).optional(), customerId: invoiceIdSchema.optional(),
  prefix: z.enum(INVOICE_PREFIXES).optional(), search: z.string().max(500).optional(),
}).strict();
export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;
export type PatchInvoiceInput = z.infer<typeof patchInvoiceSchema>;
export type CreateInvoiceLineInput = z.infer<typeof createInvoiceLineSchema>;
export type PatchInvoiceLineInput = z.infer<typeof patchInvoiceLineSchema>;
export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>;
export interface InvoiceDto {
  paidAt?: string | null; qboObservedSyncToken?: string | null;
  lastSentAt?: string | null; lastSentTo?: string[];
  id: string; companyId: string; customerId: string; invoicePrefix: InvoicePrefix; invoiceSeq: number;
  revision: number; kind: typeof INVOICE_KINDS[number]; periodMonth: string | null; title: string;
  status: InvoiceStatus; qboState: "not_pushed" | "pushed" | "reconciled" | "mismatch" | "drift" | "error";
  deliveryState: "not_sent" | "sent" | "failed"; paymentState: "unpaid" | "partial" | "paid" | "voided_in_qbo";
  txnDate: string | null; dueDate: string | null; termsLabel: string | null; poNumber: string | null; memo: string | null;
  billToSnapshot: unknown; workLocationSnapshot: unknown; subtotalCents: number;
  workLocationLabel: string | null; workLocationDescription: string | null;
  laborDiscountKind: EstimateDiscountKind | null; laborDiscountValue: number | null; laborDiscountLabel: string | null;
  totalDiscountKind: EstimateDiscountKind | null; totalDiscountValue: number | null; totalDiscountLabel: string | null;
  laborDiscountCents: number; totalDiscountCents: number; preTaxTotalCents: number;
  fuelSurchargeKind: EstimateDiscountKind | null; fuelSurchargeValue: number | null; fuelSurchargeLabel: string | null;
  fuelSurchargeCents: number;
  taxCents: number | null; totalCents: number | null; balanceCents: number | null;
  qboInvoiceId: string | null; qboSyncToken: string | null; qboDocNumber: string | null; qboLastSyncedAt: string | null;
  supersedesInvoiceId: string | null; pdfObjectKey: string | null; sourceSummary: string;
  supplementsInvoiceId?: string | null;
  billingStage?: InvoiceBillingStage | null;
  progressEstimateId?: string | null;
  progressExpectedCents?: number | null;
  createdById: string | null; issuedById: string | null; issuedAt: string | null;
  cancelledAt: string | null; cancelReason: string | null; createdAt: string; updatedAt: string;
}
export interface InvoiceLineDto {
  sectionLabel?: string | null;
  /** RC4: frozen source-catalog category; NULL displays the posting key's label. */
  reportCategory?: string | null;
  id: string; companyId: string; invoiceId: string; displayOrder: number; category: InvoiceCategory;
  description: string; quantity: string | null; unit: string; rateCents: number | null; amountCents: number | null;
  sourceType: typeof INVOICE_SOURCE_TYPES[number]; sourceId: string | null; sourceLabel: string | null;
  rateKey: string | null; termId: string | null; rateSource: InvoiceRateSource | null;
  resolvedRateCents: number | null;
  /** IC12 estimate line identity. NULL lineType is a legacy line, edited like custom. */
  lineType?: typeof ESTIMATE_LINE_TYPES[number] | null; detail?: string | null;
  plantCatalogItemId?: string | null; hardscapeCatalogItemId?: string | null; irrigationCatalogItemId?: string | null;
  quickItemId?: string | null; unitCostCents?: number | null;
  progressFraction?: string | null;
  progressDoneToDate?: string | null;
  progressLaborDiscountCents?: number | null;
  progressTotalDiscountCents?: number | null;
  live: boolean; addedById: string | null; createdAt: string; updatedAt: string;
}
export type InvoiceReadinessProblem =
  | { code: "ESTIMATE_TOTAL_MISMATCH" | "SUPPLEMENT_TOTAL_MISMATCH"; expectedCents: number; actualCents: number }
  | { code: "NO_LINES" | "CUSTOMER_NOT_LINKED" | "ZERO_TOTAL" | "QBO_NOT_CONNECTED" | "QBO_WRITE_OFF" | "CUSTOMER_NOT_SYNCED" }
  | { code: "CATEGORY_NOT_LINKED"; categories: InvoiceCategory[] }
  | { code: "UNPRICED_LINE"; lineIds: string[] };
export type InvoiceReadinessWarning = { code: "RATE_DIFFERS_FROM_CONTRACT"; lineIds: string[] }
  | { code: "LABOR_DISCOUNT_NO_LABOR_LINES" | "DISCOUNT_CAPPED" | "NO_BILLING_EMAIL" };
export interface InvoicePushReadiness { ready: boolean; problems: InvoiceReadinessProblem[]; warnings: InvoiceReadinessWarning[] }
export interface InvoiceProgressBadgeDto {
  stage: InvoiceBillingStage;
  progressNumber: number | null;
  estimateId: string;
  estimateNumber: string;
  ticketId: string | null;
}
export interface InvoiceListItemDto extends InvoiceDto {
  number: string;
  customerName: string;
  lineCount: number;
  unpricedCount: number;
  pushReadiness: InvoicePushReadiness;
  progressBadge?: InvoiceProgressBadgeDto | null;
}
export interface InvoiceDetailDto extends InvoiceListItemDto {
  /** The QuickBooks owner, only when it is not the invoice's own customer. */
  billsThrough?: { customerId: string; name: string } | null;
  supplementalContext?: { original: InvoiceSourceLinkDto; estimateId: string; estimateNumber: string; version: number };
  supplementalInvoices?: InvoiceSourceLinkDto[];
  revisions?: Array<{ id: string; revision: number; status: InvoiceStatus; issuedAt: string | null; pdfObjectKey: string | null }>;
  revisionChanges?: { added: number; removed: number; changed: number; beforeCents: number; afterCents: number };
  revisionSends?: Array<{ id: string; revision: number; sentAt: string | null; to: string[] }>;
  sourceJob?: InvoiceSourceJobDto;
  acceptedEstimate?: { id: string; number: string; version: number; totalCents: number };
  builtFromRecordedWork?: boolean;
  workChangedSinceDraft?: boolean;
  markedSent?: { method: InvoiceMarkSentMethod; note: string; at: string } | null;
  lines: InvoiceLineDto[]; propertyAddress: string; lastPushError?: { code: string; message: string } | null;
  monthlyContext?: {
    contractName: string; contracts: Array<{ seasonLabel: string; form: string; billingType: string }>;
    recipientCount: number; termsLabel: string | null;
  };
}
export interface InvoiceSourceJobDto {
  id: string; title: string; typeName: string; statusName: string;
  completedAt: string | null; workCompletedDate: string | null;
  quotedPriceCents: number | null; quotedBy: string | null; quotedAt: string | null;
  quoteChanged: boolean;
  notes: Array<{ id: string; body: string; author: string | null; createdAt: string }>;
}
export interface InvoiceSourceLinkDto {
  id: string; number: string; status: InvoiceStatus; preTaxTotalCents: number;
  fuelSurchargeCents?: number;
  deliveryState?: "not_sent" | "sent" | "failed";
}
export interface InvoiceSourcePanelDto {
  changeOrder?: InvoiceChangeOrderDto | null;
  invoicedTotalCents?: number;
  invoices: InvoiceSourceLinkDto[];
  acceptedTotalCents: number | null; differenceCents: number | null;
  acceptedEstimate: { id: string; number: string } | null;
}
export interface InvoiceChangeOrderDto {
  estimateId: string; estimateNumber: string; versionId: string; version: number;
  differenceCents: number;
  originals: InvoiceSourceLinkDto[];
  reviseInvoice: { id: string; number: string } | null;
}
export interface WaitingInvoiceJobDto {
  id: string; title: string; customerName: string; typeName: string;
}
export interface InvoiceEventDto {
  id: string; companyId: string; invoiceId: string; revision: number; kind: string;
  detail: unknown; actorId: string | null; createdAt: string;
}

export const INVOICE_PHOTO_SOURCE_TYPES = ["upload", "ticket_photo", "campaign_item_photo", "snow_storm_photo"] as const;
export type InvoicePhotoSourceType = typeof INVOICE_PHOTO_SOURCE_TYPES[number];
export const INVOICE_PHOTO_PLACEMENTS = ["memo", "pages"] as const;
export type InvoicePhotoPlacement = typeof INVOICE_PHOTO_PLACEMENTS[number];
export const INVOICE_PHOTO_MAX_BYTES = 25 * 1024 * 1024;
export const INVOICE_PHOTO_CAPTION_MAX = 240;

export const invoicePhotoUploadUrlSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().max(200).optional().default("application/octet-stream"),
  fileSize: z.number().int().min(1).max(INVOICE_PHOTO_MAX_BYTES),
}).strict();

export const registerInvoicePhotoSchema = z.object({
  uploadToken: z.string().trim().min(1).max(4096),
  caption: z.string().trim().max(INVOICE_PHOTO_CAPTION_MAX).nullable().optional(),
  placement: z.enum(INVOICE_PHOTO_PLACEMENTS).optional(),
}).strict();

export const attachInvoicePhotoSchema = z.object({
  sourceType: z.enum(["ticket_photo", "campaign_item_photo", "snow_storm_photo"]),
  sourceRef: z.string().trim().min(1).max(1000),
  caption: z.string().trim().max(INVOICE_PHOTO_CAPTION_MAX).nullable().optional(),
  placement: z.enum(INVOICE_PHOTO_PLACEMENTS).optional(),
}).strict();

export const patchInvoicePhotoSchema = z.object({
  caption: z.string().trim().max(INVOICE_PHOTO_CAPTION_MAX).nullable().optional(),
  placement: z.enum(INVOICE_PHOTO_PLACEMENTS).optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
}).strict().refine(nonempty, "Empty PATCH");

export const reorderInvoicePhotosSchema = z.object({
  photoIds: z.array(invoiceIdSchema),
}).strict();

export type InvoicePhotoUploadUrlInput = z.infer<typeof invoicePhotoUploadUrlSchema>;
export type RegisterInvoicePhotoInput = z.infer<typeof registerInvoicePhotoSchema>;
export type AttachInvoicePhotoInput = z.infer<typeof attachInvoicePhotoSchema>;
export type PatchInvoicePhotoInput = z.infer<typeof patchInvoicePhotoSchema>;

export interface InvoicePhotoDto {
  id: string;
  companyId: string;
  invoiceId: string;
  sourceType: InvoicePhotoSourceType;
  sourceRef: string;
  placement: InvoicePhotoPlacement;
  caption: string | null;
  sortOrder: number;
  takenAt: string | null;
  addedById: string | null;
  createdAt: string;
  url: string;
  available: boolean;
}

export interface InvoiceAvailablePhotoDto {
  sourceType: Exclude<InvoicePhotoSourceType, "upload">;
  sourceRef: string;
  label: string;
  takenAt: string | null;
  url: string;
}

export interface InvoicePhotosResponseDto {
  photos: InvoicePhotoDto[];
  available: InvoiceAvailablePhotoDto[];
  missingCount: number;
}

/** Commercial goods only: accepted estimates never contain invoice-owned surcharges. */
export function invoiceGoodsTotalCents(invoice: { preTaxTotalCents: number; fuelSurchargeCents?: number }): number {
  return invoice.preTaxTotalCents - (invoice.fuelSurchargeCents ?? 0);
}

export const progressDepositInputSchema = z.object({
  percent: z.number().finite().min(1).max(100),
}).strict();
export type ProgressDepositInput = z.infer<typeof progressDepositInputSchema>;

export const progressBillLineInputSchema = z.object({
  estimateLineId: invoiceIdSchema,
  doneQuantity: z.union([z.number().finite().min(0), z.string().trim().regex(/^\d{1,10}(?:\.\d{1,2})?$/)]).optional(),
  donePercent: z.number().finite().min(0).max(100).optional(),
}).strict().superRefine((v, ctx) => {
  const hasQty = v.doneQuantity !== undefined;
  const hasPct = v.donePercent !== undefined;
  if (hasQty === hasPct) {
    ctx.addIssue({ code: "custom", message: "Provide exactly one of doneQuantity or donePercent" });
  }
});
export const progressBillInputSchema = z.object({
  lines: z.array(progressBillLineInputSchema).min(1),
}).strict();
export type ProgressBillLineInput = z.infer<typeof progressBillLineInputSchema>;
export type ProgressBillInput = z.infer<typeof progressBillInputSchema>;

export interface ProjectLedgerCellDto {
  invoiceId: string;
  amountCents: number;
  fraction: number | null;
  doneToDate: number | null;
  laborDiscountCents: number;
  totalDiscountCents: number;
}
export interface ProjectLedgerLineDto {
  id: string;
  sectionId: string | null;
  section: string;
  name: string;
  unit: string;
  quantity: string;
  rateCents: number;
  amountCents: number;
  lineType: typeof ESTIMATE_LINE_TYPES[number];
  /** RC4: posting key, and the frozen report category (the key's label on legacy lines). */
  category: PostingKey;
  reportCategory: string;
  laborDiscountShareCents: number;
  totalDiscountShareCents: number;
  billedCents: number;
  draftCents: number;
  leftCents: number;
  doneToDate: number;
  removed: boolean;
  overBilled: boolean;
  cells: Record<string, ProjectLedgerCellDto>;
  /** PC1: newest progress record, else 1.0 for a finished job with no records, else billed doneToDate (0–1). */
  completeToDate: number;
  /** PC1: round((amount − labor share − total share) × completeToDate). Removed lines are 0. */
  valueCompleteCents: number;
}
export interface ProjectLedgerInvoiceDto {
  id: string;
  number: string;
  title: string;
  stage: InvoiceBillingStage;
  rawBillingStage: InvoiceBillingStage | null;
  status: "draft" | "issued";
  deliveryState: "not_sent" | "sent" | "failed";
  paymentState: "unpaid" | "partial" | "paid" | "voided_in_qbo";
  invoiceDate: string | null;
  paidAt?: string | null;
  pdfObjectKey?: string | null;
  estimateGrossCents: number;
  laborDiscountCents: number;
  totalDiscountCents: number;
  totalCents: number;
  estimateNetCents: number;
}
export interface ProjectLedgerExtraLineDto {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  sectionLabel: string | null;
  category: InvoiceCategory;
  description: string;
  unit: string;
  quantity: string | null;
  rateCents: number | null;
  amountCents: number;
  label: "Extra (not on estimate)";
}
export interface ProjectLedgerTotalsDto {
  estimateNetCents: number;
  billedCents: number;
  paidCents: number;
  draftCents: number;
  leftToBillCents: number;
}
export interface ProjectLedgerEstimateFiguresDto {
  estimateId: string;
  estimateNumber: string;
  title: string;
  ticketId: string | null;
  versionId: string;
  versionNumber: number;
  grossCents: number;
  laborDiscountCents: number;
  totalDiscountCents: number;
  netCents: number;
}
export const PROJECT_STEPS = ["ready_to_schedule", "scheduled", "in_progress", "needs_billing", "closed"] as const;
export type ProjectStep = typeof PROJECT_STEPS[number];
export const PROJECT_PROGRESS_SOURCES = ["update", "invoice"] as const;
export type ProjectProgressSource = typeof PROJECT_PROGRESS_SOURCES[number];
export interface ProjectNextVisitDto {
  visitId: string;
  date: string;
  crewName: string | null;
  status: "planned" | "in_progress";
}
export interface ProjectProgressHistoryEntryDto {
  id: string;
  at: string;
  byName: string | null;
  source: ProjectProgressSource;
  invoiceNumber: string | null;
  note: string | null;
  /** The project's work complete as of this update. */
  workCompleteCents: number;
}
export interface ProjectProgressDto {
  workCompleteCents: number;
  /** max(0, workComplete − (billed + draft)) */
  needsBillingCents: number;
  /** max(0, (billed + draft) − workComplete) */
  billedAheadCents: number;
  step: ProjectStep;
  nextVisit: ProjectNextVisitDto | null;
  lastUpdate: { at: string; byName: string | null; source: ProjectProgressSource; invoiceNumber: string | null } | null;
  /** Newest first, at most 20. */
  history: ProjectProgressHistoryEntryDto[];
}
export interface ProjectLedgerDto {
  estimate: ProjectLedgerEstimateFiguresDto;
  hasProgressInvoices: boolean;
  depositPaid: boolean;
  invoices: ProjectLedgerInvoiceDto[];
  lines: ProjectLedgerLineDto[];
  extras: ProjectLedgerExtraLineDto[];
  totals: ProjectLedgerTotalsDto;
  progress: ProjectProgressDto;
}

/** PC1 "Update progress": exactly one of completeQuantity / completePercent per line. */
export const projectProgressLineInputSchema = z.object({
  estimateLineId: invoiceIdSchema,
  completeQuantity: z.union([
    z.number().finite().min(0).refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "At most 2 decimals"),
    z.string().trim().regex(/^\d{1,10}(?:\.\d{1,2})?$/),
  ]).optional(),
  completePercent: z.number().finite().min(0).max(100).optional(),
}).strict().superRefine((v, ctx) => {
  if ((v.completeQuantity !== undefined) === (v.completePercent !== undefined)) {
    ctx.addIssue({ code: "custom", message: "Provide exactly one of completeQuantity or completePercent" });
  }
});
export const recordProjectProgressInputSchema = z.object({
  lines: z.array(projectProgressLineInputSchema).min(1),
  note: z.string().trim().max(500).optional(),
}).strict();
export type RecordProjectProgressInput = z.infer<typeof recordProjectProgressInputSchema>;

export const projectListQuerySchema = z.object({
  customerId: invoiceIdSchema.optional(),
  includeClosed: z.enum(["true", "false"]).optional().transform(v => v !== "false"),
}).strict();
export type ProjectListQuery = z.infer<typeof projectListQuerySchema>;

export interface ProjectListItemDto {
  estimateId: string;
  estimateNumber: string;
  estimateTitle: string;
  versionNumber: number;
  customerId: string;
  customerName: string;
  ticketId: string | null;
  ticketTitle: string | null;
  /** The linked ticket's assignee, else null. */
  managerName: string | null;
  acceptedAt: string | null;
  valueCents: number;
  workCompleteCents: number;
  billedCents: number;
  paidCents: number;
  draftCents: number;
  leftToBillCents: number;
  needsBillingCents: number;
  billedAheadCents: number;
  step: ProjectStep;
  /** weekStart is the Monday of date, for /dashboard/scheduling?week=. */
  nextVisit: { date: string; crewName: string | null; weekStart: string } | null;
  lastUpdate: { at: string; byName: string | null; source: ProjectProgressSource } | null;
  lastInvoice: {
    id: string;
    number: string;
    stage: InvoiceBillingStage;
    status: "draft" | "issued";
    paymentState: ProjectLedgerInvoiceDto["paymentState"];
    invoiceDate: string | null;
  } | null;
  draft: { id: string; number: string; totalCents: number } | null;
  deposit: "none" | "unpaid" | "paid";
}
export interface ProjectCountsDto {
  all: number;
  readyToSchedule: number;
  scheduled: number;
  inProgress: number;
  needsBilling: number;
  closed: number;
}
export interface ProjectListTotalsDto {
  valueCents: number;
  workCompleteCents: number;
  billedCents: number;
  paidCents: number;
  needsBillingCents: number;
  leftToBillCents: number;
}
export interface ProjectListDto {
  items: ProjectListItemDto[];
  /** Counts and totals cover projects that aren't closed; `closed` counts the closed ones. */
  counts: ProjectCountsDto;
  totals: ProjectListTotalsDto;
}
export interface ProjectRailCountsDto extends ProjectCountsDto {
  /** Estimate Request tickets in board stage `new`. */
  requests: number;
  /** Estimate Request tickets in board stages estimating · proposal · sent · decision. */
  estimates: number;
}

/** RC5: one line of a report drill-down. */
export type ReportDrillLineDto = Pick<RevenueByTradeLineDto,
  "id" | "invoiceId" | "invoiceNumber" | "customerName" | "description" | "reportCategory" | "amountCents">;
/** RC5: an invoice in a tie-out amount whose QuickBooks state is not reconciled. */
export interface TieOutInvoiceDto {
  invoiceId: string;
  invoiceNumber: string;
  customerName: string;
  qboState: InvoiceDetailDto["qboState"];
  voidedInQuickBooks: boolean;
}
export interface TieOutAccountDto {
  accountId: string;
  name: string;
  crmCents: number;
  /** null while the year has not been loaded from QuickBooks. */
  qboCents: number | null;
  lines: ReportDrillLineDto[];
  unreconciled: TieOutInvoiceDto[];
}
export interface TieOutReportDto {
  month: string;
  connected: boolean;
  /** When the year's QuickBooks income was last loaded; null if never. */
  loadedAt: string | null;
  /** Whether the loaded year has any income in this month. */
  hasQboIncome: boolean;
  accounts: TieOutAccountDto[];
  /** QuickBooks income with no CRM invoices this month. */
  outside: { accountId: string; name: string; qboCents: number }[];
  /** CRM amounts that cannot be placed: the item has no account ID yet, or the invoice has no frozen item. */
  unknown: { reason: "no_account" | "no_item"; crmCents: number; items: string[]; lines: ReportDrillLineDto[] }[];
  /** Total discounts, as a negative amount. */
  discount: {
    crmCents: number;
    status: "compared" | "not_compared" | "in_account";
    accountId: string | null;
    name: string | null;
    qboCents: number | null;
    unreconciled: TieOutInvoiceDto[];
  };
}

/** RC4 Invoicing > Reports > Revenue by trade: issued CRM invoices only. */
export interface RevenueByTradeLineDto {
  /** Invoice line id, or a synthetic id for a labor-discount or fuel-surcharge row. */
  id: string;
  kind: "line" | "labor_discount" | "fuel_surcharge";
  invoiceId: string;
  invoiceNumber: string;
  customerName: string;
  description: string;
  reportCategory: string;
  category: PostingKey;
  amountCents: number;
}
export interface RevenueByTradeCellDto {
  trade: RevenueTrade;
  type: RevenueType;
  amountCents: number;
  lines: RevenueByTradeLineDto[];
}
export interface RevenueByTradeReportDto {
  /** YYYY-MM, Colorado calendar month of the invoice transaction date. */
  month: string;
  cells: RevenueByTradeCellDto[];
  /** Sum of total discounts (not part of any trade cell). */
  discountCents: number;
  invoiceCount: number;
  /** Included invoices with no successful QuickBooks push (not pushed or errored). */
  notInQuickBooksCount: number;
  /** Included invoices QuickBooks holds with different figures (mismatch, edited or voided there). */
  differsInQuickBooksCount: number;
}
