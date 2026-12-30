import { sql } from "drizzle-orm";
import { pgTable, varchar, text, integer, numeric, boolean, timestamp, date, jsonb, unique, uniqueIndex, index, check, type AnyPgColumn, primaryKey, foreignKey } from "drizzle-orm/pg-core";
import { companies, customers, users, emailLogs, agreementTerms, communications, plantCatalogItems, hardscapeCatalogItems } from "./schema";
import { irrigationCatalogItems } from "./irrigation";
import { estimateQuickItems } from "./estimateSetup";
import { estimates } from "./estimates";
import type { ESTIMATE_LINE_TYPES } from "../estimateContracts";
import type { EstimateDiscountKind } from "../estimateContracts";
import { type InvoicePrefix, type InvoiceStatus, type InvoiceCategory, type InvoiceBillingStage, type INVOICE_KINDS, type INVOICE_SOURCE_TYPES, type InvoiceRateSource, type InvoicePhotoSourceType, type InvoicePhotoPlacement } from "../invoiceContracts";
export * from "../invoiceContracts";

/** Frozen per-invoice item map (RC2). */
export type InvoiceQboItemMap = Partial<Record<InvoiceCategory, string>>;
const id = () => varchar("id").notNull().default(sql`gen_random_uuid()`);
const company = () => varchar("company_id").notNull();
const user = (column: string) => varchar(column);
const created = () => timestamp("created_at").notNull().defaultNow();
const times = () => ({ createdAt: created(), updatedAt: timestamp("updated_at").notNull().defaultNow() });
export const invoices = pgTable("invoices", {
  id: id(), companyId: company(),
  customerId: varchar("customer_id").notNull(),
  invoicePrefix: text("invoice_prefix").notNull().$type<InvoicePrefix>(),
  invoiceSeq: integer("invoice_seq").notNull(), revision: integer("revision").notNull().default(0),
  kind: text("kind").notNull().$type<typeof INVOICE_KINDS[number]>(), periodMonth: date("period_month", { mode: "string" }),
  title: text("title").notNull(), status: text("status").notNull().default("draft").$type<InvoiceStatus>(),
  qboState: text("qbo_state").notNull().default("not_pushed").$type<"not_pushed" | "pushed" | "reconciled" | "mismatch" | "drift" | "error">(),
  deliveryState: text("delivery_state").notNull().default("not_sent").$type<"not_sent" | "sent" | "failed">(),
  // QBO mirror, written only by pushInvoice/pullPayments
  paymentState: text("payment_state").notNull().default("unpaid").$type<"unpaid" | "partial" | "paid" | "voided_in_qbo">(),
  txnDate: date("txn_date", { mode: "string" }),
  // QBO mirror, written only by pushInvoice/pullPayments
  dueDate: date("due_date", { mode: "string" }), termsLabel: text("terms_label"),
  poNumber: text("po_number"), memo: text("memo"),
  // Frozen snapshot, written at issue by IC3
  billToSnapshot: jsonb("bill_to_snapshot"), workLocationSnapshot: jsonb("work_location_snapshot"),
  subtotalCents: integer("subtotal_cents").notNull().default(0),
  workLocationLabel: text("work_location_label"), workLocationDescription: text("work_location_description"),
  laborDiscountKind: text("labor_discount_kind").$type<EstimateDiscountKind>(), laborDiscountValue: integer("labor_discount_value"), laborDiscountLabel: text("labor_discount_label"),
  totalDiscountKind: text("total_discount_kind").$type<EstimateDiscountKind>(), totalDiscountValue: integer("total_discount_value"), totalDiscountLabel: text("total_discount_label"),
  laborDiscountCents: integer("labor_discount_cents").notNull().default(0),
  totalDiscountCents: integer("total_discount_cents").notNull().default(0),
  fuelSurchargeKind: text("fuel_surcharge_kind").$type<EstimateDiscountKind>(),
  fuelSurchargeValue: integer("fuel_surcharge_value"), fuelSurchargeLabel: text("fuel_surcharge_label"),
  fuelSurchargeCents: integer("fuel_surcharge_cents").notNull().default(0),
  preTaxTotalCents: integer("pre_tax_total_cents").notNull().default(0),
  // QBO mirror, written only by pushInvoice/pullPayments
  taxCents: integer("tax_cents"), totalCents: integer("total_cents"), balanceCents: integer("balance_cents"),
  // QBO mirror, written only by pushInvoice/pullPayments
  qboInvoiceId: text("qbo_invoice_id"), qboSyncToken: text("qbo_sync_token"),
  qboDocNumber: text("qbo_doc_number"), qboLastSyncedAt: timestamp("qbo_last_synced_at"),
  qboObservedSyncToken: text("qbo_observed_sync_token"),
  // RC2: posting key -> QuickBooks item id this invoice posted to. Written at
  // issue and after each successful update; reused by revisions and drift repair.
  qboItemMap: jsonb("qbo_item_map").$type<InvoiceQboItemMap>(),
  paidAt: timestamp("paid_at"),
  supersedesInvoiceId: varchar("supersedes_invoice_id"),
  supplementsInvoiceId: varchar("supplements_invoice_id"),
  billingStage: text("billing_stage").$type<InvoiceBillingStage>(),
  progressEstimateId: varchar("progress_estimate_id"),
  progressExpectedCents: integer("progress_expected_cents"),
  pdfObjectKey: text("pdf_object_key"), sourceSummary: text("source_summary").notNull().default("Manual"),
  createdById: user("created_by_id"), issuedById: user("issued_by_id"), issuedAt: timestamp("issued_at"),
  cancelledAt: timestamp("cancelled_at"), cancelReason: text("cancel_reason"), ...times(),
}, (t) => [
  uniqueIndex("invoices_issued_number_idx").on(t.companyId, t.invoicePrefix, t.invoiceSeq).where(sql`${t.status} IN ('issued','void')`),
  uniqueIndex("invoices_draft_number_idx").on(t.companyId, t.invoicePrefix, t.invoiceSeq).where(sql`${t.status} = 'draft'`),
  index("invoices_company_customer_idx").on(t.companyId, t.customerId),
  index("invoices_company_status_idx").on(t.companyId, t.status),
  index("invoices_company_period_idx").on(t.companyId, t.periodMonth),
  index("invoices_company_progress_estimate_idx").on(t.companyId, t.progressEstimateId).where(sql`${t.progressEstimateId} IS NOT NULL`),
  check("invoices_invoice_prefix_v2_check", sql`${t.invoicePrefix} IN ('MA','SN','PR')`),
  check("invoices_billing_stage_check", sql`${t.billingStage} IS NULL OR ${t.billingStage} IN ('deposit','progress','final')`),
  check("invoices_progress_expected_cents_check", sql`${t.progressExpectedCents} IS NULL OR ${t.progressExpectedCents} >= 0`),
  check("invoices_labor_discount_check", sql`(${t.laborDiscountKind} IS NULL AND ${t.laborDiscountValue} IS NULL AND ${t.laborDiscountLabel} IS NULL) OR (${t.laborDiscountKind} IS NOT NULL AND ${t.laborDiscountValue} IS NOT NULL AND ((${t.laborDiscountKind} = 'percent' AND ${t.laborDiscountValue} BETWEEN 1 AND 10000) OR (${t.laborDiscountKind} = 'amount' AND ${t.laborDiscountValue} >= 1)))`),
  check("invoices_total_discount_check", sql`(${t.totalDiscountKind} IS NULL AND ${t.totalDiscountValue} IS NULL AND ${t.totalDiscountLabel} IS NULL) OR (${t.totalDiscountKind} IS NOT NULL AND ${t.totalDiscountValue} IS NOT NULL AND ((${t.totalDiscountKind} = 'percent' AND ${t.totalDiscountValue} BETWEEN 1 AND 10000) OR (${t.totalDiscountKind} = 'amount' AND ${t.totalDiscountValue} >= 1)))`),
  check("invoices_discount_amounts_check", sql`${t.laborDiscountCents} >= 0 AND ${t.totalDiscountCents} >= 0 AND ${t.preTaxTotalCents} >= 0`),
  check("invoices_fuel_surcharge_check", sql`(${t.fuelSurchargeKind} IS NULL AND ${t.fuelSurchargeValue} IS NULL AND ${t.fuelSurchargeLabel} IS NULL) OR (${t.fuelSurchargeKind} IS NOT NULL AND ${t.fuelSurchargeValue} IS NOT NULL AND ((${t.fuelSurchargeKind} = 'percent' AND ${t.fuelSurchargeValue} BETWEEN 1 AND 10000) OR (${t.fuelSurchargeKind} = 'amount' AND ${t.fuelSurchargeValue} >= 1)))`),
  check("invoices_fuel_surcharge_amount_check", sql`${t.fuelSurchargeCents} >= 0`),
  check("invoices_invoice_seq_check", sql`${t.invoiceSeq} > 0`),
  check("invoices_revision_check", sql`${t.revision} >= 0`),
  check("invoices_kind_check", sql`${t.kind} IN ('standalone','monthly')`),
  check("invoices_check", sql`(${t.kind} <> 'monthly' OR ${t.periodMonth} IS NOT NULL) AND (${t.periodMonth} IS NULL OR EXTRACT(DAY FROM ${t.periodMonth}) = 1)`),
  check("invoices_status_check", sql`${t.status} IN ('draft','issued','void','superseded','cancelled')`),
  check("invoices_qbo_state_check", sql`${t.qboState} IN ('not_pushed','pushed','reconciled','mismatch','drift','error')`),
  check("invoices_delivery_state_check", sql`${t.deliveryState} IN ('not_sent','sent','failed')`),
  check("invoices_payment_state_check", sql`${t.paymentState} IN ('unpaid','partial','paid','voided_in_qbo')`),
  unique("invoices_company_id_invoice_prefix_invoice_seq_revision_key").on(t.companyId, t.invoicePrefix, t.invoiceSeq, t.revision),
  unique("invoices_company_id_id_key").on(t.companyId, t.id),
  primaryKey({ name: "invoices_pkey", columns: [t.id] }),
  foreignKey({ name: "invoices_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "invoices_created_by_id_fkey", columns: [t.createdById], foreignColumns: [users.id] }).onDelete("set null"),
  foreignKey({ name: "invoices_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers.id] }).onDelete("restrict"),
  foreignKey({ name: "invoices_issued_by_id_fkey", columns: [t.issuedById], foreignColumns: [users.id] }).onDelete("set null"),
  foreignKey({ name: "invoices_supersedes_invoice_id_fkey", columns: [t.supersedesInvoiceId], foreignColumns: [t.id] }).onDelete("set null"),
  foreignKey({ name: "invoices_supplements_invoice_id_fkey", columns: [t.supplementsInvoiceId], foreignColumns: [t.id] }).onDelete("set null"),
  foreignKey({ name: "invoices_progress_estimate_id_fkey", columns: [t.progressEstimateId], foreignColumns: [estimates.id] }).onDelete("set null"),
]);
const invoiceRef = () => varchar("invoice_id").notNull();
export const invoiceLines = pgTable("invoice_lines", {
  id: id(), companyId: company(), invoiceId: invoiceRef(), displayOrder: integer("display_order").notNull().default(0),
  category: text("category").notNull().$type<InvoiceCategory>(), description: text("description").notNull(),
  sectionLabel: text("section_label"),
  // RC4: frozen source-catalog category, written at line creation. NULL (legacy) displays the key's label.
  reportCategory: text("report_category"),
  quantity: numeric("quantity", { precision: 12, scale: 2 }), unit: text("unit").notNull(), rateCents: integer("rate_cents"),
  // Captured billed value; calculateExtendedCents is the sole calculated writer.
  amountCents: integer("amount_cents"),
  rateKey: text("rate_key"), termId: varchar("term_id"),
  rateSource: text("rate_source").$type<InvoiceRateSource>(),
  resolvedRateCents: integer("resolved_rate_cents"),
  // IC12: estimate line identity. NULL line_type = legacy line, edited like custom.
  lineType: text("line_type").$type<typeof ESTIMATE_LINE_TYPES[number]>(), detail: text("detail"),
  plantCatalogItemId: varchar("plant_catalog_item_id"), hardscapeCatalogItemId: varchar("hardscape_catalog_item_id"),
  irrigationCatalogItemId: varchar("irrigation_catalog_item_id"), quickItemId: varchar("quick_item_id"),
  unitCostCents: integer("unit_cost_cents"),
  sourceType: text("source_type").notNull().default("manual").$type<typeof INVOICE_SOURCE_TYPES[number]>(),
  sourceId: varchar("source_id"), sourceLabel: text("source_label"), live: boolean("live").notNull().default(true),
  progressFraction: numeric("progress_fraction", { precision: 9, scale: 6 }),
  progressDoneToDate: numeric("progress_done_to_date", { precision: 9, scale: 6 }),
  progressLaborDiscountCents: integer("progress_labor_discount_cents"),
  progressTotalDiscountCents: integer("progress_total_discount_cents"),
  addedById: user("added_by_id"), ...times(),
}, (t) => [
  uniqueIndex("invoice_lines_live_source_v2_idx").on(t.companyId, t.sourceType, t.sourceId).where(sql`${t.live} AND ${t.sourceId} IS NOT NULL AND ${t.sourceType} <> 'estimate_line'`),
  uniqueIndex("invoice_lines_estimate_line_once_per_invoice_idx").on(t.invoiceId, t.sourceId).where(sql`${t.live} AND ${t.sourceType} = 'estimate_line'`),
  index("invoice_lines_invoice_order_idx").on(t.invoiceId, t.displayOrder),
  check("invoice_lines_category_check", sql`${t.category} IN ('plants','landscape_materials','irrigation_materials','landscape_labor','irrigation_labor','fees_surcharges','grounds_contract','chemical_contract','snow_contract','snow_services','maintenance_labor','maintenance_materials','maintenance_equipment','chemical_labor','chemical_materials','snow_materials','snow_equipment','landscape_equipment','irrigation_equipment','landscape_all_in')`),
  check("invoice_lines_quantity_check", sql`${t.quantity} IS NULL OR ${t.quantity} > 0`),
  check("invoice_lines_rate_cents_check", sql`${t.rateCents} IS NULL OR ${t.rateCents} >= 0`),
  check("invoice_lines_progress_fraction_check", sql`${t.progressFraction} IS NULL OR (${t.progressFraction} > 0 AND ${t.progressFraction} <= 1)`),
  check("invoice_lines_progress_done_to_date_check", sql`${t.progressDoneToDate} IS NULL OR (${t.progressDoneToDate} >= 0 AND ${t.progressDoneToDate} <= 1)`),
  check("invoice_lines_progress_labor_discount_cents_check", sql`${t.progressLaborDiscountCents} IS NULL OR ${t.progressLaborDiscountCents} >= 0`),
  check("invoice_lines_progress_total_discount_cents_check", sql`${t.progressTotalDiscountCents} IS NULL OR ${t.progressTotalDiscountCents} >= 0`),
  check("invoice_lines_rate_source_v2_check", sql`${t.rateSource} IS NULL OR ${t.rateSource} IN ('contract','rate_card','quoted','estimate','catalog','quick_list','manual')`),
  check("invoice_lines_line_type_check", sql`${t.lineType} IS NULL OR ${t.lineType} IN ('plant','hardscape','irrigation','labor','service','equipment','fee','custom')`),
  check("invoice_lines_unit_cost_check", sql`${t.unitCostCents} IS NULL OR ${t.unitCostCents} >= 0`),
  foreignKey({ name: "invoice_lines_plant_catalog_item_id_fkey", columns: [t.plantCatalogItemId], foreignColumns: [plantCatalogItems.id] }).onDelete("set null"),
  foreignKey({ name: "invoice_lines_hardscape_catalog_item_id_fkey", columns: [t.hardscapeCatalogItemId], foreignColumns: [hardscapeCatalogItems.id] }).onDelete("set null"),
  foreignKey({ name: "invoice_lines_irrigation_catalog_item_id_fkey", columns: [t.irrigationCatalogItemId], foreignColumns: [irrigationCatalogItems.id] }).onDelete("set null"),
  foreignKey({ name: "invoice_lines_quick_item_id_fkey", columns: [t.quickItemId], foreignColumns: [estimateQuickItems.id] }).onDelete("set null"),
  check("invoice_lines_resolved_rate_check", sql`${t.resolvedRateCents} IS NULL OR ${t.resolvedRateCents} >= 0`),
  foreignKey({ name: "invoice_lines_term_id_fkey", columns: [t.termId], foreignColumns: [agreementTerms.id] }).onDelete("set null"),
  check("invoice_lines_check", sql`(${t.amountCents} IS NULL) = (${t.quantity} IS NULL OR ${t.rateCents} IS NULL)`),
  check("invoice_lines_source_type_v3_check", sql`${t.sourceType} IN ('estimate_line','term_billing_month','ticket','ticket_work_line','campaign_item','snow_impact','snow_billing_line','manual')`),
  check("invoice_lines_check1", sql`(${t.sourceId} IS NULL) = (${t.sourceType} = 'manual')`),
  primaryKey({ name: "invoice_lines_pkey", columns: [t.id] }),
  foreignKey({ name: "invoice_lines_added_by_id_fkey", columns: [t.addedById], foreignColumns: [users.id] }).onDelete("set null"),
  foreignKey({ name: "invoice_lines_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "invoice_lines_invoice_id_fkey", columns: [t.invoiceId], foreignColumns: [invoices.id] }).onDelete("cascade"),
]);
export const invoiceNumberSequences = pgTable("invoice_number_sequences", {
  companyId: company(), prefix: text("prefix").notNull().$type<InvoicePrefix>(), nextValue: integer("next_value").notNull().default(1001),
}, (t) => [
  uniqueIndex("invoice_number_sequences_company_prefix_idx").on(t.companyId, t.prefix),
  check("invoice_number_sequences_prefix_v2_check", sql`${t.prefix} IN ('MA','SN','PR')`),
  foreignKey({ name: "invoice_number_sequences_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
]);
// Reserved for IC3; IC1 never writes push attempts.
export const invoiceQboPushes = pgTable("invoice_qbo_pushes", {
  id: id(), companyId: company(), invoiceId: invoiceRef(), revision: integer("revision").notNull(),
  operation: text("operation").notNull(), idempotencyKey: text("idempotency_key").notNull(),
  status: text("status").notNull(), errorCode: text("error_code"), errorMessage: text("error_message"), ...times(),
  // Durable recovery evidence, committed before any external invoice write.
  requestSnapshot: jsonb("request_snapshot"), qboRealmId: text("qbo_realm_id"), qboEnvironment: text("qbo_environment"),
}, (t) => [
  check("invoice_qbo_pushes_operation_check", sql`${t.operation} IN ('create','update','void')`),
  check("invoice_qbo_pushes_status_check", sql`${t.status} IN ('pending','succeeded','failed')`),
  unique("invoice_qbo_pushes_idempotency_key_key").on(t.idempotencyKey),
  primaryKey({ name: "invoice_qbo_pushes_pkey", columns: [t.id] }),
  foreignKey({ name: "invoice_qbo_pushes_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "invoice_qbo_pushes_invoice_id_fkey", columns: [t.invoiceId], foreignColumns: [invoices.id] }).onDelete("cascade"),
]);
// Reserved for IC5; IC1 never sends mail.
export const invoiceSends = pgTable("invoice_sends", {
  id: id(), companyId: company(), invoiceId: invoiceRef(), revision: integer("revision").notNull(),
  toAddresses: text("to_addresses").array().notNull(), subject: text("subject"),
  emailLogId: varchar("email_log_id"),
  communicationId: varchar("communication_id"),
  pdfObjectKey: text("pdf_object_key"), status: text("status").notNull(),
  sentById: user("sent_by_id"), sentAt: timestamp("sent_at"), createdAt: created(),
}, (t) => [
  check("invoice_sends_status_v2_check", sql`${t.status} IN ('pending','uncertain','sent','failed')`),
  uniqueIndex("invoice_sends_pending_idx").on(t.companyId, t.invoiceId).where(sql`${t.status} IN ('pending','uncertain')`),
  primaryKey({ name: "invoice_sends_pkey", columns: [t.id] }),
  foreignKey({ name: "invoice_sends_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "invoice_sends_email_log_id_fkey", columns: [t.emailLogId], foreignColumns: [emailLogs.id] }).onDelete("set null"),
  foreignKey({ name: "invoice_sends_communication_id_fkey", columns: [t.communicationId], foreignColumns: [communications.id] }).onDelete("set null"),
  foreignKey({ name: "invoice_sends_invoice_id_fkey", columns: [t.invoiceId], foreignColumns: [invoices.id] }).onDelete("cascade"),
  foreignKey({ name: "invoice_sends_sent_by_id_fkey", columns: [t.sentById], foreignColumns: [users.id] }).onDelete("set null"),
]);
export const invoiceEvents = pgTable("invoice_events", {
  id: id(), companyId: company(), invoiceId: invoiceRef(), revision: integer("revision").notNull(),
  kind: text("kind").notNull(), detail: jsonb("detail"), actorId: user("actor_id"), createdAt: created(),
}, (t) => [
  index("invoice_events_invoice_created_idx").on(t.invoiceId, t.createdAt),
  primaryKey({ name: "invoice_events_pkey", columns: [t.id] }),
  foreignKey({ name: "invoice_events_actor_id_fkey", columns: [t.actorId], foreignColumns: [users.id] }).onDelete("set null"),
  foreignKey({ name: "invoice_events_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "invoice_events_invoice_id_fkey", columns: [t.invoiceId], foreignColumns: [invoices.id] }).onDelete("cascade"),
]);
export const invoicePhotos = pgTable("invoice_photos", {
  id: id(),
  companyId: company(),
  invoiceId: invoiceRef(),
  sourceType: text("source_type").notNull().$type<InvoicePhotoSourceType>(),
  sourceRef: text("source_ref").notNull(),
  placement: text("placement").notNull().default("pages").$type<InvoicePhotoPlacement>(),
  caption: text("caption"),
  sortOrder: integer("sort_order").notNull().default(0),
  takenAt: timestamp("taken_at", { withTimezone: true }),
  addedById: user("added_by_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ name: "invoice_photos_pkey", columns: [t.id] }),
  unique("invoice_photos_invoice_source_unique").on(t.invoiceId, t.sourceType, t.sourceRef),
  uniqueIndex("invoice_photos_one_memo_per_invoice_idx").on(t.invoiceId).where(sql`${t.placement} = 'memo'`),
  index("invoice_photos_company_invoice_order_idx").on(t.companyId, t.invoiceId, t.sortOrder, t.createdAt, t.id),
  check("invoice_photos_source_type_check", sql`${t.sourceType} IN ('upload', 'ticket_photo', 'campaign_item_photo', 'snow_storm_photo')`),
  check("invoice_photos_placement_check", sql`${t.placement} IN ('memo', 'pages')`),
  check("invoice_photos_sort_order_check", sql`${t.sortOrder} >= 0`),
  foreignKey({ name: "invoice_photos_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "invoice_photos_invoice_id_fkey", columns: [t.invoiceId], foreignColumns: [invoices.id] }).onDelete("cascade"),
  foreignKey({ name: "invoice_photos_added_by_id_fkey", columns: [t.addedById], foreignColumns: [users.id] }).onDelete("set null"),
]);
export type Invoice = typeof invoices.$inferSelect;
export type InvoiceLine = typeof invoiceLines.$inferSelect;
export type InvoicePhoto = typeof invoicePhotos.$inferSelect;
/** Sole owner of successful company payment-pull timing. */
export const invoicePaymentPulls = pgTable("invoice_payment_pulls", {
  companyId: company().primaryKey(),
  lastCheckedAt: timestamp("last_checked_at").notNull(),
}, t => [
  foreignKey({ name: "invoice_payment_pulls_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
]);
