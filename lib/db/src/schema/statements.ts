import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { companies, customers, users, communications } from "./schema";
import { invoices } from "./invoices";

// Selection and delivery identity only. Invoice owners supply all money live.
export const statements = pgTable("statements", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  customerId: varchar("customer_id").notNull(),
  periodMonth: date("period_month", { mode: "string" }).notNull(),
  number: text("number").notNull(),
  // QBO IDs are realm-local. This source binding is identity, not copied money.
  qboRealmId: text("qbo_realm_id").notNull(), qboEnvironment: text("qbo_environment").notNull(),
  qboCustomerId: text("qbo_customer_id").notNull(),
  status: text("status").notNull().default("draft").$type<"draft" | "sent">(),
  sentAt: timestamp("sent_at"), sentById: varchar("sent_by_id"),
  pdfObjectKey: text("pdf_object_key"),
  // A hidden Gmail reservation also locks selection before transport.
  communicationId: varchar("communication_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, t => [
  foreignKey({ name: "statements_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "statements_sent_by_id_fkey", columns: [t.sentById], foreignColumns: [users.id] }).onDelete("set null"),
  foreignKey({ name: "statements_communication_id_fkey", columns: [t.communicationId], foreignColumns: [communications.id] }).onDelete("restrict"),
  unique("statements_company_id_id_key").on(t.companyId, t.id),
  unique("statements_customer_month_key").on(t.companyId, t.customerId, t.periodMonth),
  foreignKey({ name: "statements_company_customer_fkey", columns: [t.companyId, t.customerId],
    foreignColumns: [customers.companyId, customers.id] }).onDelete("restrict"),
  check("statements_month_check", sql`EXTRACT(DAY FROM ${t.periodMonth}) = 1`),
  check("statements_number_check", sql`${t.number} = 'ST-' || to_char(${t.periodMonth}, 'YYYY-MM')`),
  check("statements_status_check", sql`${t.status} IN ('draft','sent')`),
  check("statements_qbo_environment_check", sql`${t.qboEnvironment} IN ('sandbox','production')`),
  check("statements_sent_check", sql`${t.status} <> 'sent' OR (${t.sentAt} IS NOT NULL AND ${t.pdfObjectKey} IS NOT NULL AND ${t.communicationId} IS NOT NULL)`),
]);
export const statementItems = pgTable("statement_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  statementId: varchar("statement_id").notNull(),
  invoiceId: varchar("invoice_id"),
  qboInvoiceId: text("qbo_invoice_id"), qboDocNumber: text("qbo_doc_number"),
  included: boolean("included").notNull().default(true), sortOrder: integer("sort_order").notNull().default(0),
}, t => [
  foreignKey({ name: "statement_items_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "statement_items_company_statement_fkey", columns: [t.companyId, t.statementId],
    foreignColumns: [statements.companyId, statements.id] }).onDelete("cascade"),
  foreignKey({ name: "statement_items_company_invoice_fkey", columns: [t.companyId, t.invoiceId],
    foreignColumns: [invoices.companyId, invoices.id] }).onDelete("restrict"),
  check("statement_items_identity_check", sql`(${t.invoiceId} IS NOT NULL AND ${t.qboInvoiceId} IS NULL AND ${t.qboDocNumber} IS NULL)
    OR (${t.invoiceId} IS NULL AND ${t.qboInvoiceId} IS NOT NULL AND length(trim(${t.qboInvoiceId})) > 0
      AND ${t.qboDocNumber} IS NOT NULL AND length(trim(${t.qboDocNumber})) > 0)`),
  uniqueIndex("statement_items_crm_unique").on(t.statementId, t.invoiceId).where(sql`${t.invoiceId} IS NOT NULL`),
  uniqueIndex("statement_items_qbo_unique").on(t.statementId, t.qboInvoiceId).where(sql`${t.qboInvoiceId} IS NOT NULL`),
  index("statement_items_order_idx").on(t.companyId, t.statementId, t.sortOrder),
]);
export type Statement = typeof statements.$inferSelect;
export type StatementItem = typeof statementItems.$inferSelect;
