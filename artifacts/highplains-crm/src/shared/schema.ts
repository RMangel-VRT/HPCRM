export * from "../../../../lib/db/src/documentContracts";
export { snowNeedInput, snowNeedsInput, snowSitePatch } from "../../../../lib/db/src/snowPlanContracts";

export const snowSiteSettings = pgTable("snow_site_settings", {
  companyId: varchar("company_id").notNull(), customerId: varchar("customer_id").notNull(),
  priorityTag: text("priority_tag"),
  mapRequestedOn: date("map_requested_on"), notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  primaryKey({ columns: [t.companyId, t.customerId], name: "snow_site_settings_pkey" }),
  check("snow_site_settings_priority_check", sql`${t.priorityTag} IN ('open_by_7am','daytime_traffic')`),
  foreignKey({ name: "snow_site_settings_company_fk", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_site_settings_customer_fk", columns: [t.companyId, t.customerId], foreignColumns: [customers.companyId, customers.id] }).onDelete("cascade"),
]);
export const snowPlanNeeds = pgTable("snow_plan_needs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  seasonId: varchar("season_id").notNull(), customerId: varchar("customer_id").notNull(),
  method: text("method").notNull(),
  teamId: varchar("team_id"),
  triggerOverrideInches: numeric("trigger_override_inches", { precision: 4, scale: 1, mode: "number" }),
  overrideReason: text("override_reason"), scopeNote: text("scope_note"),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  uniqueIndex("snow_plan_needs_assigned_key").on(t.seasonId, t.customerId, t.method, t.teamId).where(sql`${t.teamId} IS NOT NULL`),
  uniqueIndex("snow_plan_needs_unassigned_key").on(t.seasonId, t.customerId, t.method).where(sql`${t.teamId} IS NULL`),
  index("snow_plan_needs_company_season_idx").on(t.companyId, t.seasonId),
  check("snow_plan_needs_method_check", sql`${t.method} IN ('hand','snowblower','atv','plow','skid','ice_melt')`),
  check("snow_plan_needs_override_check", sql`(${t.triggerOverrideInches} IS NULL AND ${t.overrideReason} IS NULL) OR (${t.triggerOverrideInches} IS NOT NULL AND ${t.overrideReason} IS NOT NULL AND length(trim(${t.overrideReason})) > 0)`),
  check("snow_plan_needs_depth_check", sql`${t.triggerOverrideInches} >= 0 AND (${t.method} <> 'ice_melt' OR ${t.triggerOverrideInches} IS NULL)`),
  foreignKey({ name: "snow_plan_needs_company_fk", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_plan_needs_season_fk", columns: [t.companyId, t.seasonId], foreignColumns: [seasons.companyId, seasons.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_plan_needs_customer_fk", columns: [t.companyId, t.customerId], foreignColumns: [customers.companyId, customers.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_plan_needs_team_id_fkey", columns: [t.teamId], foreignColumns: [snowTeams.id] }).onDelete("set null"),
]);
export const snowTeamStops = pgTable("snow_team_stops", {
  companyId: varchar("company_id").notNull(), teamId: varchar("team_id").notNull(),
  customerId: varchar("customer_id").notNull(), sortOrder: integer("sort_order").notNull(),
}, (t: any) => [
  primaryKey({ columns: [t.teamId, t.customerId], name: "snow_team_stops_pkey" }),
  index("snow_team_stops_company_team_order_idx").on(t.companyId, t.teamId, t.sortOrder),
  check("snow_team_stops_order_check", sql`${t.sortOrder} >= 0`),
  foreignKey({ name: "snow_team_stops_company_fk", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_team_stops_team_fk", columns: [t.companyId, t.teamId], foreignColumns: [snowTeams.companyId, snowTeams.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_team_stops_customer_fk", columns: [t.companyId, t.customerId], foreignColumns: [customers.companyId, customers.id] }).onDelete("cascade"),
]);
// Driver-free, explicit Estimate Builder validation shared with the API.
export * from "../../../../lib/db/src/estimateContracts";
export * from "../../../../lib/db/src/invoiceContracts";
export * from "../../../../lib/db/src/statementContracts";
export { subcontractorFields as insertSubcontractorSchema, snowPersonFields as insertSnowPersonSchema, snowTeamFields as insertSnowTeamSchema } from "../../../../lib/db/src/snowRosterContracts";
export { routeStopBody, routeStopFields } from "../../../../lib/db/src/routeContracts";
import { z } from "zod";
import { ESTIMATE_UNITS } from "../../../../lib/db/src/estimateUnits";
import { NON_RENEWAL_REASONS } from "../../../../lib/db/src/contractNonRenewal";
import { INCOME_ACCOUNT_STREAMS, REVENUE_STREAMS } from "../../../../lib/db/src/revenueStreams";
export { REVENUE_STREAMS, INCOME_ACCOUNT_STREAMS, type RevenueStream, type IncomeAccountStream } from "../../../../lib/db/src/revenueStreams";

// Real zod object, independent of the frontend's non-inferencing drizzle stub.
export const hardscapeCatalogFields = {
  sku: z.string().trim().transform(value => value || null).nullable().optional(),
  category: z.string().trim().min(1),
  name: z.string().trim().min(1),
  description: z.string().transform(value => value === "" ? null : value).nullable().optional(),
  unit: z.enum(ESTIMATE_UNITS),
  wholesaleCostCents: z.number().int().min(0).max(2147483647).nullable().optional(),
  retailPriceCents: z.number().int().min(0).max(2147483647).nullable().optional(),
  isActive: z.boolean(),
};
export const insertHardscapeCatalogItemSchema = z.object({
  ...hardscapeCatalogFields,
  companyId: z.string().min(1),
  category: hardscapeCatalogFields.category.default("General"),
  unit: hardscapeCatalogFields.unit.default("EA"),
  isActive: hardscapeCatalogFields.isActive.default(true),
});
export type InsertHardscapeCatalogItem = z.infer<typeof insertHardscapeCatalogItemSchema>;
export interface HardscapeCatalogItem {
  id: string;
  companyId: string;
  sku: string | null;
  category: string;
  name: string;
  description: string | null;
  unit: string;
  wholesaleCostCents: number | null;
  retailPriceCents: number | null;
  umbrellaKey: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Calendar validation mirrors the server without timestamp/time-zone conversion. */
function isCalendarDate(value: string): boolean {
  const [year, month, day] = value.split("-").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}
import { sql, pgTable, text, char, varchar, timestamp, unique, primaryKey, integer, smallint, foreignKey, jsonb, real, boolean, date, index, uniqueIndex, numeric, bigint, AnyPgColumn, createInsertSchema, check } from "./drizzle-stub";
export { serviceCalendarReplacementSchema, summarizeServiceUsage, CAMPAIGN_TERM_STATUSES } from "../../../../lib/db/src/serviceCalendarContracts";
import { campaignIdentityCheckName, campaignIdentityCheckSql } from "../../../../lib/db/src/campaignSql";
import { serviceCalendarCheckSql } from "../../../../lib/db/src/serviceCalendarSql";

export const subcontractors = pgTable("subcontractors", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  name: text("name").notNull(), contactName: text("contact_name"), phone: text("phone"), email: text("email"),
  handles: text("handles").array().notNull().default(sql`'{}'::text[]`),
  hasAppLogin: boolean("has_app_login").notNull().default(false), userId: varchar("user_id"),
  coiExpiresOn: date("coi_expires_on"), coiFilePath: text("coi_file_path"), isActive: boolean("is_active").notNull().default(true), notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  unique("subcontractors_company_id_id_key").on(t.companyId, t.id),
  check("subcontractors_name_check", sql`length(trim(${t.name})) > 0`),
  foreignKey({ name: "subcontractors_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "subcontractors_user_id_fkey", columns: [t.userId], foreignColumns: [users.id] }),
]);
export const snowPeople = pgTable("snow_people", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  name: text("name").notNull(), phone: text("phone"), roles: text("roles").array().notNull().default(sql`'{}'::text[]`),
  userId: varchar("user_id"), isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  unique("snow_people_company_id_id_key").on(t.companyId, t.id),
  unique("snow_people_company_user_key").on(t.companyId, t.userId),
  check("snow_people_name_check", sql`length(trim(${t.name})) > 0`),
  check("snow_people_roles_check", sql`${t.roles} <@ ARRAY['shoveler','truck_driver','skid_driver','atv_driver']::text[]`),
  foreignKey({ name: "snow_people_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_people_user_id_fkey", columns: [t.userId], foreignColumns: [users.id] }),
]);
export const snowTeams = pgTable("snow_teams", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(), seasonId: varchar("season_id").notNull(),
  name: text("name").notNull(), color: text("color"), kind: text("kind").notNull(),
  leaderPersonId: varchar("leader_person_id"), subcontractorId: varchar("subcontractor_id"),
  methods: text("methods").array().notNull().default(sql`'{}'::text[]`), sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  unique("snow_teams_company_id_id_key").on(t.companyId, t.id),
  index("snow_teams_company_season_idx").on(t.companyId, t.seasonId),
  check("snow_teams_name_check", sql`length(trim(${t.name})) > 0`),
  check("snow_teams_kind_check", sql`(${t.kind} = 'crew' AND ${t.leaderPersonId} IS NOT NULL AND ${t.subcontractorId} IS NULL) OR (${t.kind} = 'subcontractor' AND ${t.subcontractorId} IS NOT NULL AND ${t.leaderPersonId} IS NULL)`),
  check("snow_teams_methods_check", sql`${t.methods} <@ ARRAY['hand','snowblower','atv','plow','skid','ice_melt']::text[]`),
  foreignKey({ name: "snow_teams_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_teams_company_season_fkey", columns: [t.companyId, t.seasonId], foreignColumns: [seasons.companyId, seasons.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_teams_company_leader_fkey", columns: [t.companyId, t.leaderPersonId], foreignColumns: [snowPeople.companyId, snowPeople.id] }),
  foreignKey({ name: "snow_teams_company_subcontractor_fkey", columns: [t.companyId, t.subcontractorId], foreignColumns: [subcontractors.companyId, subcontractors.id] }),
]);
export const snowTeamMembers = pgTable("snow_team_members", {
  companyId: varchar("company_id").notNull(), teamId: varchar("team_id").notNull(), personId: varchar("person_id").notNull(),
}, (t: any) => [
  primaryKey({ columns: [t.teamId, t.personId], name: "snow_team_members_pkey" }),
  index("snow_team_members_company_person_idx").on(t.companyId, t.personId),
  foreignKey({ name: "snow_team_members_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_team_members_company_team_fkey", columns: [t.companyId, t.teamId], foreignColumns: [snowTeams.companyId, snowTeams.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_team_members_company_person_fkey", columns: [t.companyId, t.personId], foreignColumns: [snowPeople.companyId, snowPeople.id] }),
]);
export const snowTeamEquipment = pgTable("snow_team_equipment", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(), teamId: varchar("team_id").notNull(),
  equipmentId: varchar("equipment_id"), seasonEquipmentId: varchar("season_equipment_id"),
}, (t: any) => [
  index("snow_team_equipment_company_team_idx").on(t.companyId, t.teamId),
  check("snow_team_equipment_one_item_check", sql`(${t.equipmentId} IS NOT NULL) <> (${t.seasonEquipmentId} IS NOT NULL)`),
  foreignKey({ name: "snow_team_equipment_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_team_equipment_company_team_fkey", columns: [t.companyId, t.teamId], foreignColumns: [snowTeams.companyId, snowTeams.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_team_equipment_equipment_id_fkey", columns: [t.equipmentId], foreignColumns: [equipment.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_team_equipment_season_equipment_id_fkey", columns: [t.seasonEquipmentId], foreignColumns: [snowSeasonEquipment.id] }).onDelete("cascade"),
]);
export type Subcontractor = typeof subcontractors.$inferSelect;
export type SnowPerson = typeof snowPeople.$inferSelect;
export type SnowTeam = typeof snowTeams.$inferSelect;

export const companyDocuments = pgTable("company_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(), category: text("category").notNull(), role: text("role"), expiresOn: date("expires_on"),
  visibility: text("visibility").notNull().default("office"), pinned: boolean("pinned").notNull().default(false),
  currentFileId: varchar("current_file_id").references((): AnyPgColumn => companyDocumentFiles.id, { onDelete: "set null" }),
  createdById: varchar("created_by_id").references(() => users.id, { onDelete: "set null" }),
  updatedById: varchar("updated_by_id").references(() => users.id, { onDelete: "set null" }),
  archivedAt: timestamp("archived_at"), createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export const companyDocumentFiles = pgTable("company_document_files", {
  id: varchar("id").primaryKey(), companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  documentId: varchar("document_id").notNull().references((): AnyPgColumn => companyDocuments.id, { onDelete: "cascade" }),
  fileName: text("file_name").notNull(), filePath: text("file_path").notNull(), fileType: text("file_type"),
  mimeType: text("mime_type"), fileSize: integer("file_size"),
  uploadedById: varchar("uploaded_by_id").references(() => users.id, { onDelete: "set null" }),
  uploadedAt: timestamp("uploaded_at").notNull().defaultNow(),
});
export type CompanyDocument = typeof companyDocuments.$inferSelect;
export type CompanyDocumentFile = typeof companyDocumentFiles.$inferSelect;

export const visitFields = {
  companyId: z.string().min(1),
  crewId: z.string().min(1).nullable().optional(),
  visitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "Invalid calendar date"),
  sourceType: z.enum(["ticket", "internal", "route", "campaign_item"]).default("ticket"),
  routeStopId: z.string().min(1).nullable().optional(),
  routeOccurrenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "Invalid calendar date").nullable().optional(),
  ticketId: z.string().min(1).nullable().optional(),
  campaignItemId: z.string().min(1).nullable().optional(),
  customerId: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(1).nullable().optional(),
  routeOrder: z.number().int().nullable().optional(),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  estimatedHours: z.number().min(0).max(24).nullable().optional(),
  status: z.enum(["planned", "in_progress", "done", "skipped", "cancelled"]).default("planned"),
  actualStartAt: z.date().nullable().optional(),
  actualEndAt: z.date().nullable().optional(),
  notes: z.string().nullable().optional(),
  serviceKey: z.string().nullable().optional(),
  createdById: z.string().nullable().optional(),
};
// Use a real object, not the stub's no-op superRefine.
export const insertVisitSchema = z.object(visitFields).superRefine((value, ctx) => {
  if (value.sourceType === "ticket" && !value.ticketId) ctx.addIssue({ code: "custom", path: ["ticketId"], message: "Ticket required" });
  if (value.sourceType === "internal" && !value.title) ctx.addIssue({ code: "custom", path: ["title"], message: "Title required" });
  if (value.sourceType === "route" && (!value.routeStopId || !value.routeOccurrenceDate)) ctx.addIssue({ code: "custom", path: ["routeStopId"], message: "Route stop and occurrence date required" });
  if ((value.sourceType === "campaign_item") !== !!value.campaignItemId)
    ctx.addIssue({ code: "custom", path: ["campaignItemId"], message: "Campaign item link is required exactly for campaign-item visits" });
});
export type InsertVisit = z.infer<typeof insertVisitSchema>;
export const visits = pgTable("visits", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  crewId: varchar("crew_id").references(() => crews.id, { onDelete: "set null" }),
  visitDate: date("visit_date").notNull(),
  sourceType: text("source_type").notNull().default("ticket"),
  ticketId: varchar("ticket_id").references(() => tickets.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").references(() => customers.id, { onDelete: "set null" }),
  title: text("title"),
  routeStopId: varchar("route_stop_id").references(() => routeStops.id, { onDelete: "no action" }),
  routeOccurrenceDate: date("route_occurrence_date"),
  campaignItemId: varchar("campaign_item_id").references((): AnyPgColumn => campaignItems.id, { onDelete: "no action" }),
  routeOrder: integer("route_order"),
  startTime: text("start_time"),
  estimatedHours: real("estimated_hours"),
  status: text("status").notNull().default("planned"),
  actualStartAt: timestamp("actual_start_at"),
  actualEndAt: timestamp("actual_end_at"),
  notes: text("notes"),
  serviceKey: text("service_key"),
  createdById: varchar("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table: any) => ({
  companyServiceDate: index("visits_company_service_date_idx").on(table.companyId, table.serviceKey, table.visitDate),
  routeOccurrenceUnique: uniqueIndex("visits_route_occurrence_unique").on(table.routeStopId, table.routeOccurrenceDate).where(sql`${table.routeStopId} IS NOT NULL`),
  routeIdentity: check("visits_route_identity_check", sql`${table.sourceType} <> 'route' OR (${table.routeStopId} IS NOT NULL AND ${table.routeOccurrenceDate} IS NOT NULL)`),
  campaignItem: index("visits_campaign_item_idx").on(table.campaignItemId),
  campaignDone: uniqueIndex("visits_campaign_item_done_unique").on(table.campaignItemId).where(sql`${table.campaignItemId} IS NOT NULL AND ${table.status} = 'done'`),
  campaignIdentity: check("visits_campaign_identity_check", sql`(${table.sourceType} = 'campaign_item') = (${table.campaignItemId} IS NOT NULL)`),
  // Approved Publish stage one: restore the composite company FK after the
  // prerequisite unique keys reach production. Existing item/company FKs stay.
  // See docs/scheduling/reports/publish-foreign-key-stage-one.md.
  companyDateCrew: index("visits_company_date_crew_idx").on(table.companyId, table.visitDate, table.crewId),
  ticket: index("visits_ticket_idx").on(table.ticketId),
  companyCustomerDate: index("visits_company_customer_date_idx").on(table.companyId, table.customerId, table.visitDate),
}));
export type Visit = typeof visits.$inferSelect;

export const standingCrewFormSchema = z.object({
  name: z.string().min(1, "Name is required").max(120),
  supervisorUserId: z.string().min(1, "Supervisor is required"),
  isActive: z.boolean().default(true),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  defaultHoursPerDay: z.number().min(0).max(24).nullable().optional(),
  displayOrder: z.number().int().nullable().optional(),
});

export const crews = pgTable("crews", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  supervisorUserId: varchar("supervisor_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  isActive: boolean("is_active").notNull().default(true),
  color: text("color"),
  defaultHoursPerDay: real("default_hours_per_day"),
  displayOrder: integer("display_order"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table: any) => ({
  crewsCompanyNameUnique: unique("crews_company_name_unique").on(table.companyId, table.name),
  crewsCompanySupervisorIdx: index("crews_company_supervisor_idx").on(table.companyId, table.supervisorUserId),
}));
export const insertCrewSchema = standingCrewFormSchema.extend({ companyId: z.string() });
export type InsertCrew = z.infer<typeof insertCrewSchema>;
export type Crew = typeof crews.$inferSelect;

export const companies = pgTable("companies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  subscriptionPlan: text("subscription_plan").$type<"free" | "basic" | "pro" | "enterprise">().default("free"),
  subscriptionStatus: text("subscription_status").$type<"active" | "canceled" | "past_due" | "trialing">().default("active"),
  billingEmail: text("billing_email"),
  phone: text("phone"),
  pesticideLicenseNumber: text("pesticide_license_number"),
  crewLinksInitializedAt: timestamp("crew_links_initialized_at"),
  routesLastFilledOn: date("routes_last_filled_on"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertCompanySchema = createInsertSchema(companies).omit({
  id: true,
  crewLinksInitializedAt: true,
  routesLastFilledOn: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  subscriptionPlan: z.enum(["free", "basic", "pro", "enterprise"]).default("free"),
  subscriptionStatus: z.enum(["active", "canceled", "past_due", "trialing"]).default("active"),
});

export type InsertCompany = z.infer<typeof insertCompanySchema>;
export type Company = typeof companies.$inferSelect;

export const revenueIncomeAccounts = pgTable("revenue_income_accounts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  qboAccountId: text("qbo_account_id").notNull(),
  accountName: text("account_name").notNull(),
  stream: text("stream"),
  updatedBy: varchar("updated_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  unique("revenue_income_accounts_company_id_qbo_account_id_key").on(t.companyId, t.qboAccountId),
  check("revenue_income_accounts_stream_check", sql`${t.stream} IS NULL OR ${t.stream} IN (${INCOME_ACCOUNT_STREAMS.map(s => `'${s}'`).join(", ")})`),
  foreignKey({ name: "revenue_income_accounts_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "revenue_income_accounts_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [users.id] }).onDelete("set null"),
]);

export const revenueQboIncomeMonths = pgTable("revenue_qbo_income_months", {
  companyId: varchar("company_id").notNull(),
  qboAccountId: text("qbo_account_id").notNull(),
  month: date("month", { mode: "string" }).notNull(),
  amountCents: integer("amount_cents").notNull(),
  fetchedAt: timestamp("fetched_at").notNull(),
}, (t: any) => [
  unique("revenue_qbo_income_months_company_id_qbo_account_id_month_key").on(t.companyId, t.qboAccountId, t.month),
  index("revenue_qbo_income_months_company_month_idx").on(t.companyId, t.month),
  foreignKey({ name: "revenue_qbo_income_months_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
]);

export const revenueQboIncomeYears = pgTable("revenue_qbo_income_years", {
  companyId: varchar("company_id").notNull(),
  year: integer("year").notNull(),
  fetchedAt: timestamp("fetched_at").notNull(),
  basis: text("basis").notNull().default("accrual"),
}, (t: any) => [
  unique("revenue_qbo_income_years_company_id_year_key").on(t.companyId, t.year),
  foreignKey({ name: "revenue_qbo_income_years_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
]);

export const revenuePlans = pgTable("revenue_plans", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  year: integer("year").notNull(),
  renewalIncreasePct: numeric("renewal_increase_pct", { precision: 5, scale: 2, mode: "number" }).notNull().default(3),
  keptPct: integer("kept_pct").notNull().default(90),
  snowYears: integer("snow_years").notNull().default(3),
  irrigationGrowthPct: numeric("irrigation_growth_pct", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
  projectsGrowthPct: numeric("projects_growth_pct", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
  extraGrowthPct: numeric("extra_growth_pct", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
  goalCents: bigint("goal_cents", { mode: "number" }),
  updatedBy: varchar("updated_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  unique("revenue_plans_company_id_year_key").on(t.companyId, t.year),
  foreignKey({ name: "revenue_plans_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "revenue_plans_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [users.id] }).onDelete("set null"),
  check("revenue_plans_year_check", sql`${t.year} BETWEEN 2015 AND 2100`),
  check("revenue_plans_renewal_increase_pct_check", sql`${t.renewalIncreasePct} BETWEEN -10 AND 20`),
  check("revenue_plans_kept_pct_check", sql`${t.keptPct} BETWEEN 0 AND 100`),
  check("revenue_plans_snow_years_check", sql`${t.snowYears} BETWEEN 1 AND 5`),
  check("revenue_plans_irrigation_growth_pct_check", sql`${t.irrigationGrowthPct} BETWEEN -50 AND 100`),
  check("revenue_plans_projects_growth_pct_check", sql`${t.projectsGrowthPct} BETWEEN -50 AND 100`),
  check("revenue_plans_extra_growth_pct_check", sql`${t.extraGrowthPct} BETWEEN -50 AND 100`),
  check("revenue_plans_goal_cents_check", sql`${t.goalCents} >= 0`),
]);

export const revenueTargets = pgTable("revenue_targets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  stream: text("stream").notNull(),
  month: date("month", { mode: "string" }).notNull(),
  amountCents: integer("amount_cents").notNull(),
  updatedBy: varchar("updated_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  unique("revenue_targets_company_id_stream_month_key").on(t.companyId, t.stream, t.month),
  foreignKey({ name: "revenue_targets_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  check("revenue_targets_stream_check", sql`${t.stream} IN (${sql.raw(REVENUE_STREAMS.map(s => `'${s}'`).join(", "))})`),
  check("revenue_targets_month_check", sql`(EXTRACT(DAY FROM ${t.month}) = 1) IS TRUE`),
  check("revenue_targets_amount_cents_check", sql`${t.amountCents} >= 0`),
]);

// Recurrence owner; generated occurrences are dated snapshots in visits.
export const routeStops = pgTable("route_stops", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").references(() => customers.id, { onDelete: "set null" }),
  serviceKey: text("service_key").notNull(),
  crewId: varchar("crew_id").notNull().references(() => crews.id, { onDelete: "restrict" }),
  weekday: integer("weekday").notNull(),
  everyWeeks: integer("every_weeks").notNull().default(1),
  anchorDate: date("anchor_date").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  minutes: integer("minutes").notNull(),
  seasonStart: date("season_start"), seasonEnd: date("season_end"), pausedUntil: date("paused_until"),
  isActive: boolean("is_active").notNull().default(true),
  notes: text("notes"),
  createdById: varchar("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table: any) => ({
  companyCrewDay: index("route_stops_company_crew_day_idx").on(table.companyId, table.crewId, table.weekday, table.sortOrder),
  uniqueActive: uniqueIndex("route_stops_unique_active").on(table.companyId, table.customerId, table.serviceKey).where(sql`${table.isActive}`),
  activeCustomer: check("route_stops_active_customer_check", sql`NOT ${table.isActive} OR ${table.customerId} IS NOT NULL`),
  weekdayCheck: check("route_stops_weekday_check", sql`${table.weekday} BETWEEN 1 AND 6`),
  cadenceCheck: check("route_stops_cadence_check", sql`${table.everyWeeks} IN (1,2)`),
  minutesCheck: check("route_stops_minutes_check", sql`${table.minutes} BETWEEN 5 AND 720`),
  seasonCheck: check("route_stops_season_check", sql`(${table.seasonStart} IS NULL AND ${table.seasonEnd} IS NULL) OR (${table.seasonStart} IS NOT NULL AND ${table.seasonEnd} IS NOT NULL AND ${table.seasonStart} <= ${table.seasonEnd})`),
}));
export type RouteStop = typeof routeStops.$inferSelect;
export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: text("email").unique(),
  phone: text("phone").unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  isSuperAdmin: text("is_super_admin").notNull().default("false").$type<"true" | "false">(),
  defaultCompanyId: varchar("default_company_id").references(() => companies.id, { onDelete: "set null" }),
  language: text("language").notNull().default("en").$type<"en" | "es">(),
  applicatorLicenseNumber: text("applicator_license_number"),
  applicatorLicenseState: text("applicator_license_state"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
  createdAt: true,
}).extend({
  isSuperAdmin: z.enum(["true", "false"]).default("false"),
  defaultCompanyId: z.string().optional(),
  language: z.enum(["en", "es"]).default("en"),
  email: z.string().email().optional().nullable(),
  phone: z.string().optional().nullable(),
  applicatorLicenseNumber: z.string().nullable().optional(),
  applicatorLicenseState: z.string().nullable().optional(),
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;

export const companyUsers = pgTable("company_users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  role: text("role").notNull().$type<"admin" | "account_manager" | "office" | "field_manager" | "chemical_manager" | "field" | "irrigation_manager" | "shop_manager" | "mapping" | "landscape_supervisor" | "crew_supervisor">(),
  status: text("status").notNull().$type<"active" | "invited" | "suspended">().default("active"),
  tags: text("tags").array().default(sql`'{}'::text[]`),
  invitedAt: timestamp("invited_at"),
  joinedAt: timestamp("joined_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  userCompanyUnique: unique().on(table.userId, table.companyId),
  companyUsersUserIdIdx: index("company_users_user_id_idx").on(table.userId),
  companyUsersCompanyIdIdx: index("company_users_company_id_idx").on(table.companyId),
}));

export const insertCompanyUserSchema = createInsertSchema(companyUsers).omit({
  id: true,
  createdAt: true,
}).extend({
  role: z.enum(["admin", "account_manager", "office", "field_manager", "chemical_manager", "field", "irrigation_manager", "shop_manager", "mapping", "landscape_supervisor", "crew_supervisor"]),
  status: z.enum(["active", "invited", "suspended"]).default("active"),
  tags: z.array(z.string()).default([]),
});

export type InsertCompanyUser = z.infer<typeof insertCompanyUserSchema>;
export type CompanyUser = typeof companyUsers.$inferSelect;

export const customers = pgTable("customers", {
  id: varchar("id").default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  customerNumber: text("customer_number"),
  street: text("street").notNull(),
  city: text("city").notNull(),
  state: text("state").notNull(),
  zip: text("zip").notNull(),
  status: text("status").notNull().$type<"active" | "prospect" | "inactive">().default("active"),
  tags: text("tags").array().default(sql`ARRAY[]::text[]`),
  acres: text("acres"),
  complexityScore: text("complexity_score").$type<"1" | "2" | "3" | "4" | "5">(),
  managementCompany: text("management_company"),
  propertyManagementCompanyId: varchar("property_management_company_id"),
  propertyManagerId: varchar("property_manager_id"),
  parentCustomerId: varchar("parent_customer_id"),
  accountManagerId: varchar("account_manager_id").references(() => users.id, { onDelete: "set null" }),
  isParent: text("is_parent").notNull().default("false").$type<"true" | "false">(),
  active: text("active").notNull().default("true").$type<"true" | "false">(),
  customerType: text("customer_type").$type<"commercial" | "hoa">().notNull().default("commercial"),
  snowEnabled: boolean("snow_enabled").notNull().default(false),
  includeInRoute: boolean("include_in_route").notNull().default(false),
  locationLat: real("location_lat"),
  locationLng: real("location_lng"),
  ranking: text("ranking").$type<"standard" | "preferred" | "key_account">().notNull().default("standard"),
  // Owner: customer billing facts. Management-company addresses are read live, never copied.
  billingName: text("billing_name"),
  billingCompanyName: text("billing_company_name"),
  billingContactName: text("billing_contact_name"),
  billingEmails: text("billing_emails").array().notNull().default(sql`'{}'::text[]`),
  billingPhone: text("billing_phone"),
  billingMobile: text("billing_mobile"),
  billToMode: text("bill_to_mode").notNull().default("property"),
  billStreet: text("bill_street"),
  billStreet2: text("bill_street2"),
  billCity: text("bill_city"),
  billState: text("bill_state"),
  billZip: text("bill_zip"),
  qboTermId: text("qbo_term_id"),
  branchBillingMode: text("branch_billing_mode").notNull().default("master"),
  sendMonthlyStatement: boolean("send_monthly_statement").notNull().default(false),
  // Server-owned sync metadata; baseline is an agreed-value snapshot.
  qboSyncToken: text("qbo_sync_token"),
  qboBaseline: jsonb("qbo_baseline"),
  qboSyncState: text("qbo_sync_state").notNull().default("not_linked"),
  qboLastError: text("qbo_last_error"),
  qboPushedAt: timestamp("qbo_pushed_at"),
  // QBO binding; qboDisplayName remains an automatic QuickBooks mirror.
  qboCustomerId: varchar("qbo_customer_id"),
  qboDisplayName: text("qbo_display_name"),
  qboSyncedAt: timestamp("qbo_synced_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  customersCompanyIdIdx: index("customers_company_id_idx").on(table.companyId),
  customersAccountManagerIdx: index("customers_company_account_manager_idx").on(table.companyId, table.accountManagerId),
  // Trigram index for fast customer-name substring search (requires pg_trgm extension)
  customersNameTrgmIdx: index("customers_name_trgm_idx").using("gin", sql`lower(name) gin_trgm_ops`),
  // Partial unique index: one CRM customer per QBO customer ID (NULLs excluded)
  customersQboCustomerIdUniq: uniqueIndex("customers_qbo_customer_id_uniq")
    .on(table.companyId, table.qboCustomerId)
    .where(sql`qbo_customer_id IS NOT NULL`),
  billToModeCheck: check("customers_bill_to_mode_check", sql`${table.billToMode} IN ('property', 'management_company', 'custom')`),
  branchBillingModeCheck: check("customers_branch_billing_mode_check", sql`${table.branchBillingMode} IN ('master', 'separate')`),
  qboSyncStateCheck: check("customers_qbo_sync_state_check", sql`${table.qboSyncState} IN ('not_linked', 'in_sync', 'pending_push', 'error', 'via_parent')`),
}));

export const insertCustomerSchema = createInsertSchema(customers).omit({
  sendMonthlyStatement: true,
  snowEnabled: true,
  id: true,
  createdAt: true,
  updatedAt: true,
  qboCustomerId: true,
  qboDisplayName: true,
  qboSyncedAt: true,
  qboSyncToken: true,
  qboBaseline: true,
  qboSyncState: true,
  qboLastError: true,
  qboPushedAt: true,
}).extend({
  street: z.string().optional(),
  sendMonthlyStatement: z.never().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  billingName: z.string().nullable().optional(),
  billingCompanyName: z.string().nullable().optional(),
  billingContactName: z.string().nullable().optional(),
  // Leave omitted billing fields omitted in legacy edit forms. The API and DB
  // apply create defaults; client defaults here would reset existing billing.
  billingEmails: z.array(z.string().trim().email()).optional(),
  billingPhone: z.string().nullable().optional(),
  billingMobile: z.string().nullable().optional(),
  billToMode: z.enum(["property", "management_company", "custom"]).optional(),
  billStreet: z.string().nullable().optional(),
  billStreet2: z.string().nullable().optional(),
  billCity: z.string().nullable().optional(),
  billState: z.string().nullable().optional(),
  billZip: z.string().nullable().optional(),
  qboTermId: z.string().nullable().optional(),
  branchBillingMode: z.enum(["master", "separate"]).optional(),
  // The stub's omit is deliberately a no-op. Explicit never fields keep its
  // passthrough behavior for legacy form fields without accepting sync writes.
  qboCustomerId: z.never().optional(),
  qboDisplayName: z.never().optional(),
  qboSyncedAt: z.never().optional(),
  qboSyncToken: z.never().optional(),
  qboBaseline: z.never().optional(),
  qboSyncState: z.never().optional(),
  qboLastError: z.never().optional(),
  qboPushedAt: z.never().optional(),
  status: z.enum(["active", "prospect", "inactive"]).default("active"),
  tags: z.array(z.string()).default([]),
  // Forms submit "" for an unselected optional Select; coerce empty/null to undefined
  // so the optional enum validates instead of returning a 400.
  complexityScore: z.preprocess(
    (v) => (v === "" || v === null ? undefined : v),
    z.enum(["1", "2", "3", "4", "5"]).optional(),
  ),
  parentCustomerId: z.string().nullable().optional(),
  accountManagerId: z.string().min(1).nullable().optional(),
  isParent: z.enum(["true", "false"]).default("false"),
  active: z.enum(["true", "false"]).default("true"),
  locationLat: z.number().nullable().optional(),
  locationLng: z.number().nullable().optional(),
  ranking: z.enum(["standard", "preferred", "key_account"]).default("standard"),
});

export type InsertCustomer = z.infer<typeof insertCustomerSchema>;
export type Customer = typeof customers.$inferSelect;

export const contacts = pgTable("contacts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  propertyManagerId: varchar("property_manager_id"),
  name: text("name").notNull(),
  phones: text("phones").array().default(sql`ARRAY[]::text[]`),
  emails: text("emails").array().default(sql`ARRAY[]::text[]`),
  role: text("role"),
  isPrimary: text("is_primary").notNull().default("false").$type<"true" | "false">(),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  contactsCompanyIdIdx: index("contacts_company_id_idx").on(table.companyId),
  contactsCustomerIdIdx: index("contacts_customer_id_idx").on(table.customerId),
}));

export const insertContactSchema = createInsertSchema(contacts).omit({
  id: true,
  createdAt: true,
}).extend({
  isPrimary: z.enum(["true", "false"]).default("false"),
  phones: z.array(z.string()).default([]),
  emails: z.array(z.string()).default([]),
});

export type InsertContact = z.infer<typeof insertContactSchema>;
export type Contact = typeof contacts.$inferSelect;

export const notes = pgTable("notes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  authorId: varchar("author_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  /** CP4: server-owned pin instant; null = unpinned. */
  pinnedAt: timestamp("pinned_at"),
}, (table) => ({
  notesCompanyIdIdx: index("notes_company_id_idx").on(table.companyId),
  notesCustomerIdIdx: index("notes_customer_id_idx").on(table.customerId),
}));

export const insertNoteSchema = createInsertSchema(notes).omit({
  id: true,
  createdAt: true,
  pinnedAt: true,
}).extend({
  body: z.string().min(1).max(5000),
});

export type InsertNote = z.infer<typeof insertNoteSchema>;
export type Note = typeof notes.$inferSelect;

export const contracts = pgTable("contracts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  serviceType: text("service_type").notNull().$type<"Maintenance" | "Chemical" | "Snow" | "Irrigation" | "Other">(),
  billingPattern: text("billing_pattern").notNull().$type<"monthly" | "seasonal" | "12-of-12">(),
  startDate: timestamp("start_date").notNull(),
  endDate: timestamp("end_date"),
  status: text("status").notNull().$type<"active" | "paused" | "ended">().default("active"),
  po: text("po"),
  notes: text("notes"),
  hasMobilizationFee: boolean("has_mobilization_fee").notNull().default(false),
  mobilizationFeeAmount: integer("mobilization_fee_amount").notNull().default(0),
  autoPopulateServicePlans: boolean("auto_populate_service_plans").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  contractsCompanyIdIdx: index("contracts_company_id_idx").on(table.companyId),
  contractsCustomerIdIdx: index("contracts_customer_id_idx").on(table.customerId),
}));

export const insertContractSchema = createInsertSchema(contracts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  serviceType: z.enum(["Maintenance", "Chemical", "Snow", "Irrigation", "Other"]),
  billingPattern: z.enum(["monthly", "seasonal", "12-of-12"]),
  status: z.enum(["active", "paused", "ended"]).default("active"),
  hasMobilizationFee: z.boolean().default(false),
  mobilizationFeeAmount: z.number().int().min(0).default(0),
  autoPopulateServicePlans: z.boolean().default(true),
});

export type InsertContract = z.infer<typeof insertContractSchema>;
export type Contract = typeof contracts.$inferSelect;

export const contractStatusHistory = pgTable("contract_status_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  contractId: varchar("contract_id").notNull().references(() => contracts.id, { onDelete: "cascade" }),
  oldStatus: text("old_status").$type<"active" | "paused" | "ended">(),
  newStatus: text("new_status").notNull().$type<"active" | "paused" | "ended">(),
  changedBy: varchar("changed_by").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  contractStatusHistoryContractIdIdx: index("contract_status_history_contract_id_idx").on(table.contractId),
}));

export const insertContractStatusHistorySchema = createInsertSchema(contractStatusHistory).omit({
  id: true,
  createdAt: true,
}).extend({
  oldStatus: z.enum(["active", "paused", "ended"]).optional(),
  newStatus: z.enum(["active", "paused", "ended"]),
});

export type InsertContractStatusHistory = z.infer<typeof insertContractStatusHistorySchema>;
export type ContractStatusHistory = typeof contractStatusHistory.$inferSelect;

export type RoleName = import("../../../../lib/db/src/accessRole").Role;

export type MailboxVisibilityConfig = {
  shared: RoleName[];
  perRole?: Partial<Record<RoleName, "own" | "all" | "shared_only">>;
};

export const DEFAULT_MAILBOX_VISIBILITY: MailboxVisibilityConfig = {
  shared: ["admin", "office"],
  perRole: { field: "own" },
};

export const settings = pgTable("settings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }).unique(),
  companyName: text("company_name").notNull(),
  mowingSeasonMonths: text("mowing_season_months").array().notNull().default(sql`ARRAY[]::text[]`),
  cleanupSeasonMonths: text("cleanup_season_months").array().notNull().default(sql`ARRAY[]::text[]`),
  hourlyRateBenchmarks: text("hourly_rate_benchmarks").notNull().default('{}'),
  featureFlags: text("feature_flags").notNull().default('{}'),
  defaultMailboxVisibility: jsonb("default_mailbox_visibility").$type<MailboxVisibilityConfig>().default(sql`'{}'::jsonb`),
  defaultSyncIntervalMinutes: integer("default_sync_interval_minutes").default(2),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertSettingsSchema = createInsertSchema(settings).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  mowingSeasonMonths: z.array(z.string()).default([]),
  cleanupSeasonMonths: z.array(z.string()).default([]),
  hourlyRateBenchmarks: z.string().default('{}'),
  featureFlags: z.string().default('{}'),
  defaultMailboxVisibility: z.object({
    shared: z.array(z.string()).default([]),
    perRole: z.record(z.enum(["own", "all", "shared_only"])).optional(),
  }).optional(),
  defaultSyncIntervalMinutes: z.number().int().min(1).max(60).optional(),
});

export type InsertSettings = z.infer<typeof insertSettingsSchema>;
export type Settings = typeof settings.$inferSelect;

export const contractDocuments = pgTable("contract_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  contractId: varchar("contract_id").notNull().references(() => contracts.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  filename: text("filename").notNull(),
  uploadedBy: varchar("uploaded_by").notNull().references(() => users.id),
  uploadedAt: timestamp("uploaded_at").notNull().defaultNow(),
  fileSize: integer("file_size").notNull(),
  storageObjectPath: text("storage_object_path").notNull(),
  mimeType: text("mime_type").notNull().default("application/pdf"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertContractDocumentSchema = createInsertSchema(contractDocuments).omit({
  id: true,
  uploadedAt: true,
  createdAt: true,
});

export type InsertContractDocument = z.infer<typeof insertContractDocumentSchema>;
export type ContractDocument = typeof contractDocuments.$inferSelect;

export const contractMonthlyAmounts = pgTable("contract_monthly_amounts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  contractId: varchar("contract_id").notNull().references(() => contracts.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  month: integer("month").notNull(),
  amount: integer("amount").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  contractMonthUnique: unique().on(table.contractId, table.month),
}));

export const insertContractMonthlyAmountSchema = createInsertSchema(contractMonthlyAmounts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  month: z.number().int().min(1).max(12),
  amount: z.number().int().min(0),
});

export type InsertContractMonthlyAmount = z.infer<typeof insertContractMonthlyAmountSchema>;
export type ContractMonthlyAmount = typeof contractMonthlyAmounts.$inferSelect;

export const customerRateSheets = pgTable("customer_rate_sheets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }).unique(),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  
  // Maintenance & Emergency Labor (per hour, in cents)
  generalLabor: integer("general_labor"),
  operatorLabor: integer("operator_labor"),
  irrigationLabor: integer("irrigation_labor"),
  emergencyGeneralLabor: integer("emergency_general_labor"),
  emergencyIrrigationLabor: integer("emergency_irrigation_labor"),
  
  // Snow & Ice Services (in cents)
  handShovelLabor: integer("hand_shovel_labor"),
  plowTruck: integer("plow_truck"),
  atv: integer("atv"),
  skidSteer: integer("skid_steer"),
  snowBlower: integer("snow_blower"),
  iceMeltMaterial: integer("ice_melt_material"),
  iceMeltApplicationLabor: integer("ice_melt_application_labor"),
  
  // Metadata
  notes: text("notes"),
  lastUpdatedBy: varchar("last_updated_by").references(() => users.id),
  lastUpdatedAt: timestamp("last_updated_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertCustomerRateSheetSchema = createInsertSchema(customerRateSheets).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  // All rate fields are optional (nullable) and must be non-negative integers if provided
  generalLabor: z.number().int().min(0).optional().nullable(),
  operatorLabor: z.number().int().min(0).optional().nullable(),
  irrigationLabor: z.number().int().min(0).optional().nullable(),
  emergencyGeneralLabor: z.number().int().min(0).optional().nullable(),
  emergencyIrrigationLabor: z.number().int().min(0).optional().nullable(),
  handShovelLabor: z.number().int().min(0).optional().nullable(),
  plowTruck: z.number().int().min(0).optional().nullable(),
  atv: z.number().int().min(0).optional().nullable(),
  skidSteer: z.number().int().min(0).optional().nullable(),
  snowBlower: z.number().int().min(0).optional().nullable(),
  iceMeltMaterial: z.number().int().min(0).optional().nullable(),
  iceMeltApplicationLabor: z.number().int().min(0).optional().nullable(),
  notes: z.string().optional().nullable(),
  lastUpdatedBy: z.string().optional().nullable(),
  lastUpdatedAt: z.date().optional().nullable(),
});

export type InsertCustomerRateSheet = z.infer<typeof insertCustomerRateSheetSchema>;
export type CustomerRateSheet = typeof customerRateSheets.$inferSelect;

export const contractServices = pgTable("contract_services", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  contractId: varchar("contract_id").notNull().references(() => contracts.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  serviceType: text("service_type").notNull().$type<
    "mowing" | "pet_station" | "chemical" | "shrub_trimming" | 
    "ornamental_grass" | "aeration" | "cleanups" | "tree_pruning"
  >(),
  annualCount: integer("annual_count").notNull(),
  monthlyDistribution: integer("monthly_distribution").array().notNull(),
  serviceParameters: jsonb("service_parameters").$type<{
    organic?: boolean;
    stationCount?: number;
    visitsPerWeek?: number;
  }>().default(sql`'{}'::jsonb`),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertContractServiceSchema = createInsertSchema(contractServices).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  serviceType: z.enum(["mowing", "pet_station", "chemical", "shrub_trimming", "ornamental_grass", "aeration", "cleanups", "tree_pruning"]),
  annualCount: z.number().int().min(0),
  monthlyDistribution: z.array(z.number().int().min(0)).length(12),
  serviceParameters: z.object({
    organic: z.boolean().optional(),
    stationCount: z.number().int().min(0).optional(),
    visitsPerWeek: z.number().int().min(0).optional(),
  }).optional(),
});

export type InsertContractService = z.infer<typeof insertContractServiceSchema>;
export type ContractService = typeof contractServices.$inferSelect;

// Contract Builder Tables
export const contractTemplates = pgTable("contract_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sectionKey: text("section_key").notNull().unique(),
  sectionTitle: text("section_title").notNull(),
  sectionNumber: text("section_number"),
  defaultContent: text("default_content").notNull(),
  displayOrder: integer("display_order").notNull(),
  isOptional: text("is_optional").notNull().default("true").$type<"true" | "false">(),
  category: text("category").notNull().$type<"header" | "terms" | "maintenance" | "irrigation" | "snow" | "payments" | "acceptance">(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertContractTemplateSchema = createInsertSchema(contractTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  isOptional: z.enum(["true", "false"]).default("true"),
  category: z.enum(["header", "terms", "maintenance", "irrigation", "snow", "payments", "acceptance"]),
});

export type InsertContractTemplate = z.infer<typeof insertContractTemplateSchema>;
export type ContractTemplate = typeof contractTemplates.$inferSelect;

export const contractBuilderDocuments = pgTable("contract_builder_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  contractId: varchar("contract_id").references(() => contracts.id, { onDelete: "set null" }),
  documentTitle: text("document_title").notNull(),
  status: text("status").notNull().$type<"draft" | "published">().default("draft"),
  version: integer("version").notNull().default(1),
  createdBy: varchar("created_by").notNull().references(() => users.id),
  updatedBy: varchar("updated_by").notNull().references(() => users.id),
  publishedAt: timestamp("published_at"),
  pdfStorageObjectPath: text("pdf_storage_object_path"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertContractBuilderDocumentSchema = createInsertSchema(contractBuilderDocuments).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  status: z.enum(["draft", "published"]).default("draft"),
  version: z.number().int().min(1).default(1),
});

export type InsertContractBuilderDocument = z.infer<typeof insertContractBuilderDocumentSchema>;
export type ContractBuilderDocument = typeof contractBuilderDocuments.$inferSelect;

export const contractBuilderSections = pgTable("contract_builder_sections", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentId: varchar("document_id").notNull().references(() => contractBuilderDocuments.id, { onDelete: "cascade" }),
  templateId: varchar("template_id").notNull().references(() => contractTemplates.id, { onDelete: "cascade" }),
  customContent: text("custom_content"),
  isIncluded: text("is_included").notNull().default("true").$type<"true" | "false">(),
  displayOrder: integer("display_order").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  docTemplateUnique: unique().on(table.documentId, table.templateId),
}));

export const insertContractBuilderSectionSchema = createInsertSchema(contractBuilderSections).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  isIncluded: z.enum(["true", "false"]).default("true"),
});

export type InsertContractBuilderSection = z.infer<typeof insertContractBuilderSectionSchema>;
export type ContractBuilderSection = typeof contractBuilderSections.$inferSelect;

export const contractBuilderVariables = pgTable("contract_builder_variables", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  documentId: varchar("document_id").notNull().references(() => contractBuilderDocuments.id, { onDelete: "cascade" }),
  variableKey: text("variable_key").notNull(),
  variableValue: text("variable_value").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  docVarUnique: unique().on(table.documentId, table.variableKey),
}));

export const insertContractBuilderVariableSchema = createInsertSchema(contractBuilderVariables).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertContractBuilderVariable = z.infer<typeof insertContractBuilderVariableSchema>;
export type ContractBuilderVariable = typeof contractBuilderVariables.$inferSelect;

// Contract Center: additive, season-specific records; legacy contracts stay unchanged.
export const AGREEMENT_LINES = ["landscape", "snow", "both"] as const;
export const SNOW_PRICING = ["time_and_materials", "flat_rate"] as const;
export type SnowPricing = typeof SNOW_PRICING[number];
export const AGREEMENT_FORMS = ["ours", "theirs"] as const;
export const TERM_STATUSES = ["draft", "sent", "signed", "active", "up_for_renewal", "renewed", "lost", "cancelled"] as const;
export const BILLING_TYPES = ["equal_monthly", "monthly_variable", "seasonal", "time_and_materials"] as const;
export const SCOPE_LINES = ["landscape", "irrigation", "snow"] as const;
export const RATE_LINES = ["landscape", "irrigation", "snow", "general"] as const;
export const TERM_DOCUMENT_KINDS = ["review", "clean", "signed", "their_form", "clarifications", "other"] as const;
export type AgreementLine = typeof AGREEMENT_LINES[number];
export type AgreementForm = typeof AGREEMENT_FORMS[number];
export type TermStatus = typeof TERM_STATUSES[number];
export type BillingType = typeof BILLING_TYPES[number];
export type ScopeLine = typeof SCOPE_LINES[number];
export type RateLine = typeof RATE_LINES[number];
export type TermDocumentKind = typeof TERM_DOCUMENT_KINDS[number];

const contractCalendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "Invalid calendar date");
const contractOptionalCents = z.number().int().min(0).max(2147483647).nullable().optional();
const contractMonthSpread = z.array(z.number().int().min(0)).length(12).nullable().optional();

// Type only this block's enum builders; the shared runtime stub remains unchanged.
type ContractCenterTextColumn = {
  notNull(): ContractCenterTextColumn;
  default(value: string): ContractCenterTextColumn;
  $type<T>(): ReturnType<typeof text>;
};
const contractCenterText = (name: string): ContractCenterTextColumn => text(name);

export const agreements = pgTable("agreements", {
  importRef: text("import_ref"),
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  propertyManagementCompanyId: varchar("property_management_company_id").references(() => propertyManagementCompanies.id, { onDelete: "set null" }),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({
  companyIdx: index("agreements_company_idx").on(t.companyId),
  companyImportRefUnique: unique("agreements_company_import_ref_unique").on(t.companyId, t.importRef),
  customerIdx: index("agreements_customer_idx").on(t.customerId),
}));
export const insertAgreementSchema = createInsertSchema(agreements).omit({ id: true, createdAt: true, updatedAt: true }).extend({
  importRef: z.string().nullable().optional(),
  companyId: z.string(), customerId: z.string(),
  propertyManagementCompanyId: z.string().nullable().optional(), notes: z.string().nullable().optional(),
});
export type Agreement = typeof agreements.$inferSelect;
export type InsertAgreement = z.infer<typeof insertAgreementSchema>;

export const contractMasters = pgTable("contract_masters", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  filename: text("filename").notNull(),
  storageObjectPath: text("storage_object_path").notNull(),
  notes: text("notes"),
  isCurrent: boolean("is_current").notNull().default(false),
  uploadedBy: varchar("uploaded_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({
  companyVersionUnique: unique("contract_masters_company_version_unique").on(t.companyId, t.version),
}));
export const insertContractMasterSchema = createInsertSchema(contractMasters).omit({ id: true, createdAt: true }).extend({
  companyId: z.string(), version: z.number().int(), filename: z.string(), storageObjectPath: z.string(),
  notes: z.string().nullable().optional(), isCurrent: z.boolean().default(false),
  uploadedBy: z.string().nullable().optional(),
});
export type ContractMaster = typeof contractMasters.$inferSelect;
export type InsertContractMaster = z.infer<typeof insertContractMasterSchema>;

export type AgreementTermPaymentPattern = Array<{ component: string; fee?: boolean; months: Array<{ month: number; amountCents: number }> }>;
export const agreementTerms = pgTable("agreement_terms", {
  nonRenewalOn: date("non_renewal_on", { mode: "string" }),
  nonRenewalReason: text("non_renewal_reason"),
  nonRenewalCompetitor: text("non_renewal_competitor"),
  nonRenewalNote: text("non_renewal_note"),
  nonRenewalBy: varchar("non_renewal_by").references(() => users.id, { onDelete: "set null" }),
  deactivateCustomerOnEnd: boolean("deactivate_customer_on_end").notNull().default(false),
  /** CI1: last service date when a worked season ended early; paired with endedEarlyReason. */
  endedEarlyOn: date("ended_early_on", { mode: "string" }),
  endedEarlyReason: text("ended_early_reason"),
  /** CI1: the full 12-month pattern, kept so clipped short seasons still annualize correctly. */
  paymentPattern: jsonb("payment_pattern"), // AgreementTermPaymentPattern
  bidTicketId: varchar("bid_ticket_id").references(() => tickets.id, { onDelete: "set null" }),
  line: contractCenterText("line").notNull().$type<AgreementLine>(),
  form: contractCenterText("form").notNull().default("ours").$type<AgreementForm>(),
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  agreementId: varchar("agreement_id").notNull().references(() => agreements.id, { onDelete: "cascade" }),
  seasonLabel: text("season_label").notNull(),
  startDate: date("start_date", { mode: "string" }).notNull(),
  endDate: date("end_date", { mode: "string" }).notNull(),
  status: contractCenterText("status").notNull().default("draft").$type<TermStatus>(),
  billingType: contractCenterText("billing_type").notNull().$type<BillingType>(),
  annualPriceCents: integer("annual_price_cents"),
  paymentSchedule: text("payment_schedule").notNull().default("pattern"),
  snowPricing: text("snow_pricing").$type<SnowPricing>(),
  snowFlatPriceCents: integer("snow_flat_price_cents"),
  renewalIncreasePct: numeric("renewal_increase_pct", { precision: 5, scale: 2 }),
  renewedFromTermId: varchar("renewed_from_term_id").references((): AnyPgColumn => agreementTerms.id, { onDelete: "set null" }),
  legalName: text("legal_name"),
  managingAgentName: text("managing_agent_name"),
  projectContact: text("project_contact"),
  contactPhone: text("contact_phone"),
  contactEmail: text("contact_email"),
  projectAddress: text("project_address"),
  snowTriggers: text("snow_triggers"),
  snowWalksInches: numeric("snow_walks_inches", { precision: 4, scale: 1, mode: "number" }),
  snowDrivesInches: numeric("snow_drives_inches", { precision: 4, scale: 1, mode: "number" }),
  po: text("po"),
  sentAt: timestamp("sent_at"),
  signedAt: timestamp("signed_at"),
  masterId: varchar("master_id").references(() => contractMasters.id, { onDelete: "set null" }),
  needsReview: boolean("needs_review").notNull().default(false),
  reviewNote: text("review_note"),
  notes: text("notes"),
  createdBy: varchar("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({
  companyIdx: index("agreement_terms_company_idx").on(t.companyId),
  snowWalksInchesCheck: check("agreement_terms_snow_walks_inches_check", sql`${t.snowWalksInches} IS NULL OR (${t.snowWalksInches} >= 0 AND ${t.snowWalksInches} <= 48)`),
  snowDrivesInchesCheck: check("agreement_terms_snow_drives_inches_check", sql`${t.snowDrivesInches} IS NULL OR (${t.snowDrivesInches} >= 0 AND ${t.snowDrivesInches} <= 48)`),
  paymentScheduleCheck: check("agreement_terms_payment_schedule_check", sql`${t.paymentSchedule} IN ('pattern', 'explicit')`),
  bidTicketIdx: index("agreement_terms_bid_ticket_idx").on(t.bidTicketId),
  agreementIdx: index("agreement_terms_agreement_idx").on(t.agreementId),
  companyStatusIdx: index("agreement_terms_company_status_idx").on(t.companyId, t.status),
  companyEndIdx: index("agreement_terms_company_end_idx").on(t.companyId, t.endDate),
  endedEarlyPairCheck: check("agreement_terms_ended_early_pair_v1_check", sql`(${t.endedEarlyOn} IS NULL AND ${t.endedEarlyReason} IS NULL) OR (${t.endedEarlyOn} IS NOT NULL AND ${t.endedEarlyReason} IS NOT NULL)`),
}));
export const insertAgreementTermSchema = createInsertSchema(agreementTerms).omit({ id: true, createdAt: true, updatedAt: true }).extend({
  nonRenewalOn: contractCalendarDate.nullable().optional(),
  nonRenewalReason: z.enum(NON_RENEWAL_REASONS).nullable().optional(),
  nonRenewalCompetitor: z.string().max(120).nullable().optional(),
  nonRenewalNote: z.string().max(1000).nullable().optional(),
  nonRenewalBy: z.string().nullable().optional(),
  deactivateCustomerOnEnd: z.boolean().default(false),
  endedEarlyOn: contractCalendarDate.nullable().optional(),
  endedEarlyReason: z.enum(NON_RENEWAL_REASONS).nullable().optional(),
  paymentPattern: z.array(z.object({ component: z.string(), fee: z.boolean().optional(),
    months: z.array(z.object({ month: z.number().int().min(1).max(12), amountCents: z.number().int() })) })).nullable().optional(),
  bidTicketId: z.string().min(1).nullable().optional(),
  line: z.enum(AGREEMENT_LINES), form: z.enum(AGREEMENT_FORMS).default("ours"),
  companyId: z.string(), agreementId: z.string(), seasonLabel: z.string(),
  startDate: contractCalendarDate, endDate: contractCalendarDate,
  status: z.enum(TERM_STATUSES).default("draft"), billingType: z.enum(BILLING_TYPES),
  annualPriceCents: contractOptionalCents, renewalIncreasePct: z.string().nullable().optional(),
  snowPricing: z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(SNOW_PRICING).optional()),
  snowFlatPriceCents: contractOptionalCents,
  renewedFromTermId: z.string().nullable().optional(), legalName: z.string().nullable().optional(),
  managingAgentName: z.string().nullable().optional(), projectContact: z.string().nullable().optional(),
  contactPhone: z.string().nullable().optional(), contactEmail: z.string().nullable().optional(),
  projectAddress: z.string().nullable().optional(), snowTriggers: z.string().nullable().optional(),
  snowWalksInches: z.preprocess(v => v === "" ? null : v, z.number().min(0).max(48).nullable().optional()),
  snowDrivesInches: z.preprocess(v => v === "" ? null : v, z.number().min(0).max(48).nullable().optional()),
  po: z.string().nullable().optional(), sentAt: z.date().nullable().optional(), signedAt: z.date().nullable().optional(),
  masterId: z.string().nullable().optional(), needsReview: z.boolean().default(false),
  reviewNote: z.string().nullable().optional(), notes: z.string().nullable().optional(),
  createdBy: z.string().nullable().optional(),
}).refine((v: { startDate: string; endDate: string }) => v.endDate >= v.startDate, { message: "End date must be on or after start date", path: ["endDate"] });
export type AgreementTerm = typeof agreementTerms.$inferSelect;
export type InsertAgreementTerm = z.infer<typeof insertAgreementTermSchema>;

export const termScopeLines = pgTable("term_scope_lines", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  termId: varchar("term_id").notNull().references(() => agreementTerms.id, { onDelete: "cascade" }),
  serviceKey: text("service_key").notNull(),
  line: contractCenterText("line").notNull().$type<ScopeLine>(),
  included: boolean("included").notNull().default(true),
  quantity: integer("quantity"),
  unit: text("unit"),
  monthSpread: integer("month_spread").array(),
  details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
  priceCents: integer("price_cents"),
  notes: text("notes"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({ termIdx: index("term_scope_lines_term_idx").on(t.termId) }));
export const insertTermScopeLineSchema = createInsertSchema(termScopeLines).omit({ id: true, createdAt: true, updatedAt: true }).extend({
  companyId: z.string(), termId: z.string(), serviceKey: z.string(), line: z.enum(SCOPE_LINES),
  included: z.boolean().default(true), quantity: z.number().int().nullable().optional(),
  unit: z.string().nullable().optional(), monthSpread: contractMonthSpread,
  details: z.record(z.string(), z.unknown()).default({}), priceCents: contractOptionalCents,
  notes: z.string().nullable().optional(), sortOrder: z.number().int().default(0),
});
export type TermScopeLine = typeof termScopeLines.$inferSelect;
export type InsertTermScopeLine = z.infer<typeof insertTermScopeLineSchema>;

export const rateCardItems = pgTable("rate_card_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  rateKey: text("rate_key").notNull(),
  line: contractCenterText("line").notNull().$type<RateLine>(),
  category: text("category").notNull(),
  label: text("label").notNull(),
  priceCents: integer("price_cents"),
  priceText: text("price_text"),
  unit: text("unit").notNull(),
  minimum: text("minimum"),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({ companyKeyUnique: unique("rate_card_items_company_key_unique").on(t.companyId, t.rateKey) }));
export const insertRateCardItemSchema = createInsertSchema(rateCardItems).omit({ id: true, createdAt: true, updatedAt: true }).extend({
  companyId: z.string(), rateKey: z.string(), line: z.enum(RATE_LINES), category: z.string(), label: z.string(),
  priceCents: contractOptionalCents, priceText: z.string().nullable().optional(), unit: z.string(),
  minimum: z.string().nullable().optional(), sortOrder: z.number().int().default(0), active: z.boolean().default(true),
});
export type RateCardItem = typeof rateCardItems.$inferSelect;
export type InsertRateCardItem = z.infer<typeof insertRateCardItemSchema>;

export const termRates = pgTable("term_rates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  termId: varchar("term_id").notNull().references(() => agreementTerms.id, { onDelete: "cascade" }),
  rateKey: text("rate_key").notNull(),
  line: contractCenterText("line").notNull().$type<RateLine>(),
  category: text("category").notNull(),
  label: text("label").notNull(),
  priceCents: integer("price_cents"),
  priceText: text("price_text"),
  unit: text("unit").notNull(),
  minimum: text("minimum"),
  cardPriceCents: integer("card_price_cents"),
  cardPriceText: text("card_price_text"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({ termKeyUnique: unique("term_rates_term_key_unique").on(t.termId, t.rateKey) }));
export const insertTermRateSchema = createInsertSchema(termRates).omit({ id: true, createdAt: true, updatedAt: true }).extend({
  companyId: z.string(), termId: z.string(), rateKey: z.string(), line: z.enum(RATE_LINES),
  category: z.string(), label: z.string(), priceCents: contractOptionalCents, priceText: z.string().nullable().optional(),
  unit: z.string(), minimum: z.string().nullable().optional(), cardPriceCents: contractOptionalCents,
  cardPriceText: z.string().nullable().optional(), sortOrder: z.number().int().default(0),
});
export type TermRate = typeof termRates.$inferSelect;
export type InsertTermRate = z.infer<typeof insertTermRateSchema>;

export const termBillingMonths = pgTable("term_billing_months", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  termId: varchar("term_id").notNull().references(() => agreementTerms.id, { onDelete: "cascade" }),
  component: text("component").notNull().default("Contract"),
  month: date("month", { mode: "string" }).notNull(),
  amountCents: integer("amount_cents").notNull(),
  isFee: boolean("is_fee").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({ termComponentMonthUnique: unique("term_billing_months_term_component_month_unique").on(t.termId, t.component, t.month) }));
export const insertTermBillingMonthSchema = createInsertSchema(termBillingMonths).omit({ id: true, createdAt: true, updatedAt: true }).extend({
  component: z.string().trim().min(1).default("Contract"),
  companyId: z.string(), termId: z.string(), month: contractCalendarDate, amountCents: z.number().int().min(0).max(2147483647),
});
export type TermBillingMonth = typeof termBillingMonths.$inferSelect;
export type InsertTermBillingMonth = z.infer<typeof insertTermBillingMonthSchema>;

export const termDocuments = pgTable("term_documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  termId: varchar("term_id").notNull().references(() => agreementTerms.id, { onDelete: "cascade" }),
  coversThroughTermId: varchar("covers_through_term_id").references(() => agreementTerms.id, { onDelete: "set null" }),
  kind: contractCenterText("kind").notNull().$type<TermDocumentKind>(),
  version: integer("version").notNull().default(1),
  filename: text("filename").notNull(),
  storageObjectPath: text("storage_object_path").notNull(),
  mimeType: text("mime_type").notNull(),
  fileSize: integer("file_size"),
  masterId: varchar("master_id").references(() => contractMasters.id, { onDelete: "set null" }),
  uploadedBy: varchar("uploaded_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({ termIdx: index("term_documents_term_idx").on(t.termId) }));
export const insertTermDocumentSchema = createInsertSchema(termDocuments).omit({ id: true, createdAt: true }).extend({
  coversThroughTermId: z.string().min(1).nullable().optional(),
  companyId: z.string(), termId: z.string(), kind: z.enum(TERM_DOCUMENT_KINDS), version: z.number().int().default(1),
  filename: z.string(), storageObjectPath: z.string(), mimeType: z.string(), fileSize: z.number().int().nullable().optional(),
  masterId: z.string().nullable().optional(), uploadedBy: z.string().nullable().optional(),
});
export type TermDocument = typeof termDocuments.$inferSelect;
export type InsertTermDocument = z.infer<typeof insertTermDocumentSchema>;

export const termStatusHistory = pgTable("term_status_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  termId: varchar("term_id").notNull().references(() => agreementTerms.id, { onDelete: "cascade" }),
  oldStatus: contractCenterText("old_status").$type<TermStatus>(),
  newStatus: contractCenterText("new_status").notNull().$type<TermStatus>(),
  changedBy: varchar("changed_by").references(() => users.id, { onDelete: "set null" }),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({ termIdx: index("term_status_history_term_idx").on(t.termId) }));
export const insertTermStatusHistorySchema = createInsertSchema(termStatusHistory).omit({ id: true, createdAt: true }).extend({
  companyId: z.string(), termId: z.string(),
  oldStatus: z.preprocess((v) => v === "" || v === null ? undefined : v, z.enum(TERM_STATUSES).optional()),
  newStatus: z.enum(TERM_STATUSES), changedBy: z.string().nullable().optional(), note: z.string().nullable().optional(),
});
export type TermStatusHistory = typeof termStatusHistory.$inferSelect;
export type InsertTermStatusHistory = z.infer<typeof insertTermStatusHistorySchema>;

export const scopePresets = pgTable("scope_presets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  line: contractCenterText("line").notNull().$type<AgreementLine>(),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export const insertScopePresetSchema = createInsertSchema(scopePresets).omit({ id: true, createdAt: true, updatedAt: true }).extend({
  companyId: z.string(), name: z.string(), line: z.enum(AGREEMENT_LINES),
  active: z.boolean().default(true), sortOrder: z.number().int().default(0),
});
export type ScopePreset = typeof scopePresets.$inferSelect;
export type InsertScopePreset = z.infer<typeof insertScopePresetSchema>;

export const scopePresetLines = pgTable("scope_preset_lines", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  presetId: varchar("preset_id").notNull().references(() => scopePresets.id, { onDelete: "cascade" }),
  serviceKey: text("service_key").notNull(),
  quantity: integer("quantity"),
  monthSpread: integer("month_spread").array(),
  details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
  sortOrder: integer("sort_order").notNull().default(0),
});
export const insertScopePresetLineSchema = createInsertSchema(scopePresetLines).omit({ id: true }).extend({
  presetId: z.string(), serviceKey: z.string(), quantity: z.number().int().nullable().optional(),
  monthSpread: contractMonthSpread, details: z.record(z.string(), z.unknown()).default({}),
  sortOrder: z.number().int().default(0),
});
export type ScopePresetLine = typeof scopePresetLines.$inferSelect;
export type InsertScopePresetLine = z.infer<typeof insertScopePresetLineSchema>;

export const termLegacySources = pgTable("term_legacy_sources", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  termId: varchar("term_id").notNull().references(() => agreementTerms.id, { onDelete: "cascade" }),
  // No legacy FK: the old contracts table can be retired independently.
  legacyContractId: varchar("legacy_contract_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t: Record<string, any>) => ({ legacyUnique: unique("term_legacy_sources_legacy_unique").on(t.legacyContractId) }));
export const insertTermLegacySourceSchema = createInsertSchema(termLegacySources).omit({ id: true, createdAt: true }).extend({
  companyId: z.string(), termId: z.string(), legacyContractId: z.string(),
});
export type TermLegacySource = typeof termLegacySources.$inferSelect;
export type InsertTermLegacySource = z.infer<typeof insertTermLegacySourceSchema>;

// Ticketing System Tables

// Ticket Type Categories - classifies the nature of ticket types
export type TicketTypeCategory = "quick_task" | "project" | "service";
export type TicketTypeKey =
  | "todo" | "estimate_request" | "project" | "task" | "invoice" | "rfp_request";

// Ticket Types - configurable workflow definitions (e.g., "Quick Task", "Project", "Estimate Request")
export const ticketTypes = pgTable("ticket_types", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  typeKey: (text("type_key") as { $type<T>(): any }).$type<TicketTypeKey>(),
  description: text("description"),
  category: text("category").notNull().$type<TicketTypeCategory>().default("quick_task"),
  icon: text("icon").default("clipboard-list"),
  color: text("color").default("#2563eb"),
  isActive: text("is_active").notNull().default("true").$type<"true" | "false">(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertTicketTypeSchema = createInsertSchema(ticketTypes).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  category: z.enum(["quick_task", "project", "service"]).default("quick_task"),
  isActive: z.enum(["true", "false"]).default("true"),
});

export type InsertTicketType = z.infer<typeof insertTicketTypeSchema>;
export type TicketType = typeof ticketTypes.$inferSelect;

// Ticket Type Statuses - workflow steps for each ticket type (ordered)
export const ticketTypeStatuses = pgTable("ticket_type_statuses", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  ticketTypeId: varchar("ticket_type_id").notNull().references(() => ticketTypes.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  statusKey: text("status_key"),
  description: text("description"),
  displayOrder: integer("display_order").notNull(),
  color: text("color").default("#6b7280"),
  isFinal: text("is_final").notNull().default("false").$type<"true" | "false">(),
  actionType: text("action_type").notNull().default("needs_action").$type<"needs_action" | "waiting">(),
  waitingCategory: text("waiting_category").$type<"customer" | "vendor" | "internal" | "other">(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  ticketTypeStatusesTypeIdIdx: index("ticket_type_statuses_ticket_type_id_idx").on(table.ticketTypeId),
}));

export const insertTicketTypeStatusSchema = createInsertSchema(ticketTypeStatuses).omit({
  id: true,
  createdAt: true,
}).extend({
  displayOrder: z.number().int().min(0),
  isFinal: z.enum(["true", "false"]).default("false"),
  actionType: z.enum(["needs_action", "waiting"]).default("needs_action"),
  waitingCategory: z.enum(["customer", "vendor", "internal", "other"]).nullable().optional(),
}).superRefine((data, ctx) => {
  if (data.actionType === "waiting" && !data.waitingCategory) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "waitingCategory is required when actionType is 'waiting'",
      path: ["waitingCategory"],
    });
  }
  if (data.actionType === "needs_action" && data.waitingCategory) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "waitingCategory must be null when actionType is 'needs_action'",
      path: ["waitingCategory"],
    });
  }
});

export type InsertTicketTypeStatus = z.infer<typeof insertTicketTypeStatusSchema>;
export type TicketTypeStatus = typeof ticketTypeStatuses.$inferSelect;

// Ticket Type Fields - custom fields that can be captured at specific statuses
export const ticketTypeFields = pgTable("ticket_type_fields", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  ticketTypeId: varchar("ticket_type_id").notNull().references(() => ticketTypes.id, { onDelete: "cascade" }),
  statusId: varchar("status_id").references(() => ticketTypeStatuses.id, { onDelete: "cascade" }),
  fieldKey: text("field_key").notNull(),
  fieldLabel: text("field_label").notNull(),
  fieldType: text("field_type").notNull().$type<"text" | "number" | "date" | "currency" | "select" | "textarea">(),
  isRequired: text("is_required").notNull().default("false").$type<"true" | "false">(),
  options: text("options").array().default(sql`ARRAY[]::text[]`),
  displayOrder: integer("display_order").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  ticketTypeFieldsStatusIdIdx: index("ticket_type_fields_status_id_idx").on(table.statusId),
}));

export const insertTicketTypeFieldSchema = createInsertSchema(ticketTypeFields).omit({
  id: true,
  createdAt: true,
}).extend({
  fieldType: z.enum(["text", "number", "date", "currency", "select", "textarea"]),
  isRequired: z.enum(["true", "false"]).default("false"),
  options: z.array(z.string()).optional().default([]),
  displayOrder: z.number().int().min(0),
});

export type InsertTicketTypeField = z.infer<typeof insertTicketTypeFieldSchema>;
export type TicketTypeField = typeof ticketTypeFields.$inferSelect;

// Ticket Source Types - where the ticket originated from
export type TicketSourceType = "manual" | "contract_service";

// Service type for ticket tagging (imported from serviceCatalog)
export type TicketServiceType = "mowing" | "pet_station" | "chemical" | "shrub_trimming" | "ornamental_grass" | "aeration" | "cleanups" | "tree_pruning";

// Work Type - classifies what kind of work the ticket represents (billing-driven)
export type WorkType = "contract" | "extra_work" | "admin" | "estimate_request" | "shop_todo" | "rfp_request" | "invoice";

// Billing Behavior - determines how the ticket affects invoicing
export type BillingBehavior = "no_invoice" | "invoice_required" | "internal";

// Tickets - actual work items
export const tickets = pgTable("tickets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").references(() => customers.id, { onDelete: "cascade" }), // Optional for shop_todo tickets
  contractId: varchar("contract_id").references(() => contracts.id, { onDelete: "set null" }),
  serviceType: text("service_type").$type<TicketServiceType>(), // Optional service type tagging
  workType: text("work_type").notNull().$type<WorkType>().default("contract"), // Required work classification
  billingBehavior: text("billing_behavior").notNull().$type<BillingBehavior>().default("no_invoice"), // Billing flag
  ticketTypeId: varchar("ticket_type_id").notNull().references(() => ticketTypes.id, { onDelete: "restrict" }),
  currentStatusId: varchar("current_status_id").notNull().references(() => ticketTypeStatuses.id, { onDelete: "restrict" }),
  title: text("title").notNull(),
  description: text("description"),
  priority: text("priority").notNull().$type<"low" | "normal" | "high" | "urgent">().default("normal"),
  // Location fields for GPS/map functionality
  locationLat: real("location_lat"), // Latitude coordinate
  locationLng: real("location_lng"), // Longitude coordinate
  locationLabel: text("location_label"), // User-friendly name like "Near the pool"
  locationDescription: text("location_description"), // Additional location notes
  // Photos - array of object storage paths
  photos: text("photos").array(), // Array of photo paths in object storage
  // Documents - array of object storage paths for PDF attachments (Estimate Request only)
  documents: text("documents").array(),
  documentNames: text("document_names").array(),
  assignedToId: varchar("assigned_to_id").references(() => users.id, { onDelete: "set null" }),
  delegatedById: varchar("delegated_by_id").references(() => users.id, { onDelete: "set null" }),
  dueDate: timestamp("due_date"),
  scheduleBy: date("schedule_by", { mode: "string" }),
  acceptedAt: timestamp("accepted_at"),
  acceptedById: varchar("accepted_by_id").references(() => users.id, { onDelete: "set null" }),
  followUpDate: date("follow_up_date", { mode: "string" }),
  followUpNote: text("follow_up_note"),
  completedAt: timestamp("completed_at"),
  // Invoice/External reference fields
  invoiceNumber: text("invoice_number"), // QuickBooks invoice number
  // IC8 optional Quoted price; the server records who and when on save.
  quotedPriceCents: integer("quoted_price_cents"),
  quotedById: varchar("quoted_by_id").references(() => users.id, { onDelete: "set null" }),
  quotedAt: timestamp("quoted_at"),
  estimateNumber: text("estimate_number"), // QuickBooks estimate number
  workCompletedDate: timestamp("work_completed_date"), // Date work was completed (for billing reference)
  workLaborHours: numeric("work_labor_hours", { precision: 7, scale: 2 }), // TJ2: total labor hours recorded for the job
  workLaborRateKey: text("work_labor_rate_key"), // TJ2: rate card / season rate key for recorded labor
  invoiceCategory: text("invoice_category").$type<"general_maintenance" | "snow">(), // Category for invoice tickets to determine which rates to display
  equipmentId: varchar("equipment_id"), // Optional link to equipment for Shop to-do tickets (FK added via migration)
  // Work completion fields (added via migration)
  completedByUserId: varchar("completed_by_id").references(() => users.id, { onDelete: "set null" }),
  actualStartTime: timestamp("actual_start_time"),
  actualEndTime: timestamp("actual_end_time"),
  leadTechUserId: varchar("lead_tech_user_id").references(() => users.id, { onDelete: "set null" }),
  crewMemberUserIds: text("crew_member_user_ids").array().notNull().default(sql`'{}'::text[]`),
  workSummaryForCustomer: text("work_summary_for_customer"),
  materialsUsed: text("materials_used"),
  areasWorked: text("areas_worked"),
  recommendations: text("recommendations"),
  internalCompletionNotes: text("internal_completion_notes"),
  completionPhotoStorageKeys: text("completion_photo_storage_keys").array().notNull().default(sql`'{}'::text[]`),
  completionEmailSentAt: timestamp("completion_email_sent_at"),
  followUpTicketId: varchar("follow_up_ticket_id").references((): AnyPgColumn => tickets.id, { onDelete: "set null" }),
  // Mobile / crew routing fields
  crewId: varchar("crew_id"),
  routeOrder: integer("route_order"),
  startedAt: timestamp("started_at"),
  mobileStatus: text("mobile_status").$type<"not_started" | "in_progress" | "complete" | "skipped" | "flagged">().default("not_started"),
  createdById: varchar("created_by_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  ticketsCompanyIdIdx: index("tickets_company_id_idx").on(table.companyId),
  ticketsCustomerIdIdx: index("tickets_customer_id_idx").on(table.customerId),
  ticketsAssignedToIdIdx: index("tickets_assigned_to_id_idx").on(table.assignedToId),
  ticketsContractIdIdx: index("tickets_contract_id_idx").on(table.contractId),
  ticketsCompanyCreatedAtIdx: index("tickets_company_created_at_idx").on(table.companyId, table.createdAt),
  ticketsCompanyScheduleByIdx: index("tickets_company_schedule_by_idx").on(table.companyId, table.scheduleBy),
  ticketsEquipmentIdIdx: index("tickets_equipment_id_idx").on(table.equipmentId),
}));

export const insertTicketSchema = createInsertSchema(tickets).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  customerId: z.string().nullable().optional(), // Optional for shop_todo tickets
  contractId: z.string().nullable().optional(),
  serviceType: z.enum(["mowing", "pet_station", "chemical", "shrub_trimming", "ornamental_grass", "aeration", "cleanups", "tree_pruning"]).nullable().optional(),
  workType: z.enum(["contract", "extra_work", "admin", "estimate_request", "shop_todo"]).default("contract"),
  billingBehavior: z.enum(["no_invoice", "invoice_required", "internal"]).default("no_invoice"),
  locationLat: z.number().nullable().optional(),
  locationLng: z.number().nullable().optional(),
  locationLabel: z.string().nullable().optional(),
  locationDescription: z.string().nullable().optional(),
  photos: z.array(z.string()).nullable().optional(),
  documents: z.array(z.string()).nullable().optional(),
  documentNames: z.array(z.string()).nullable().optional(),
  assignedToId: z.string().nullable().optional(), // Optional - Invoice tickets can be unassigned
  delegatedById: z.string().nullable().optional(), // Tracks who delegated the ticket for return-on-completion
  dueDate: z.coerce.date().nullable().optional(), // Coerce ISO string to Date
  scheduleBy: z.preprocess(v => v === "" ? undefined : v, z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "Invalid calendar date").nullable().optional()),
  followUpDate: z.preprocess(v => v === "" ? undefined : v, z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "Invalid calendar date").nullable().optional()),
  followUpNote: z.string().nullable().optional(),
  completedAt: z.coerce.date().nullable().optional(), // Coerce ISO string to Date
  invoiceNumber: z.string().nullable().optional(), // QuickBooks invoice number
  estimateNumber: z.string().nullable().optional(), // QuickBooks estimate number
  workCompletedDate: z.coerce.date().nullable().optional(), // Date work was completed (for billing reference)
  invoiceCategory: z.enum(["general_maintenance", "snow"]).nullable().optional(), // Category for invoice tickets
  equipmentId: z.string().nullable().optional(), // Optional link to equipment for Shop to-do tickets
  // Work completion fields
  completedByUserId: z.string().nullable().optional(),
  actualStartTime: z.coerce.date().nullable().optional(),
  actualEndTime: z.coerce.date().nullable().optional(),
  leadTechUserId: z.string().nullable().optional(),
  crewMemberUserIds: z.array(z.string()).optional(),
  workSummaryForCustomer: z.string().nullable().optional(),
  materialsUsed: z.string().nullable().optional(),
  areasWorked: z.string().nullable().optional(),
  recommendations: z.string().nullable().optional(),
  internalCompletionNotes: z.string().nullable().optional(),
  completionPhotoStorageKeys: z.array(z.string()).optional(),
  completionEmailSentAt: z.coerce.date().nullable().optional(),
  followUpTicketId: z.string().nullable().optional(),
});

export type InsertTicket = z.infer<typeof insertTicketSchema>;
export type Ticket = typeof tickets.$inferSelect;

// Ticket Field Values - captured data for custom fields
export const ticketFieldValues = pgTable("ticket_field_values", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  ticketId: varchar("ticket_id").notNull().references(() => tickets.id, { onDelete: "cascade" }),
  fieldId: varchar("field_id").notNull().references(() => ticketTypeFields.id, { onDelete: "cascade" }),
  value: text("value").notNull(),
  capturedAt: timestamp("captured_at").notNull().defaultNow(),
  capturedById: varchar("captured_by_id").notNull().references(() => users.id, { onDelete: "cascade" }),
}, (table) => ({
  ticketFieldUnique: unique().on(table.ticketId, table.fieldId),
  ticketFieldValuesTicketIdIdx: index("ticket_field_values_ticket_id_idx").on(table.ticketId),
}));

export const insertTicketFieldValueSchema = createInsertSchema(ticketFieldValues).omit({
  id: true,
  capturedAt: true,
});

export type InsertTicketFieldValue = z.infer<typeof insertTicketFieldValueSchema>;
export type TicketFieldValue = typeof ticketFieldValues.$inferSelect;

// Ticket Status History - audit trail of status changes
export const ticketStatusHistory = pgTable("ticket_status_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  ticketId: varchar("ticket_id").notNull().references(() => tickets.id, { onDelete: "cascade" }),
  fromStatusId: varchar("from_status_id").references(() => ticketTypeStatuses.id, { onDelete: "set null" }),
  toStatusId: varchar("to_status_id").notNull().references(() => ticketTypeStatuses.id, { onDelete: "cascade" }),
  changedById: varchar("changed_by_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  ticketStatusHistoryTicketIdIdx: index("ticket_status_history_ticket_id_idx").on(table.ticketId),
}));

export const insertTicketStatusHistorySchema = createInsertSchema(ticketStatusHistory).omit({
  id: true,
  createdAt: true,
});

export type InsertTicketStatusHistory = z.infer<typeof insertTicketStatusHistorySchema>;
export type TicketStatusHistory = typeof ticketStatusHistory.$inferSelect;

// Ticket Comments
export const ticketComments = pgTable("ticket_comments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  ticketId: varchar("ticket_id").notNull().references(() => tickets.id, { onDelete: "cascade" }),
  authorId: varchar("author_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  parentCommentId: varchar("parent_comment_id"),
  body: text("body").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  ticketCommentsTicketIdIdx: index("ticket_comments_ticket_id_idx").on(table.ticketId),
}));

export const insertTicketCommentSchema = createInsertSchema(ticketComments).omit({
  id: true,
  createdAt: true,
}).extend({
  body: z.string().min(1).max(5000),
  parentCommentId: z.string().nullable().optional(),
});

export type InsertTicketComment = z.infer<typeof insertTicketCommentSchema>;
export type TicketComment = typeof ticketComments.$inferSelect;
export type TicketCommentWithAuthor = TicketComment & { authorName: string };

// Ticket Comment Mentions - tracks @mentions in comments
export const ticketCommentMentions = pgTable("ticket_comment_mentions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  commentId: varchar("comment_id").notNull().references(() => ticketComments.id, { onDelete: "cascade" }),
  mentionedUserId: varchar("mentioned_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  ticketCommentMentionsCommentIdIdx: index("ticket_comment_mentions_comment_id_idx").on(table.commentId),
}));

export const insertTicketCommentMentionSchema = createInsertSchema(ticketCommentMentions).omit({
  id: true,
  createdAt: true,
});

export type InsertTicketCommentMention = z.infer<typeof insertTicketCommentMentionSchema>;
export type TicketCommentMention = typeof ticketCommentMentions.$inferSelect;

// Ticket Sources - tracks origin of tickets for future service occurrence linking
export const ticketSources = pgTable("ticket_sources", {
  id: varchar("id").primaryKey().default(sql`(gen_random_uuid())::character varying`),
  ticketId: varchar("ticket_id").notNull().references(() => tickets.id, { onDelete: "cascade" }),
  sourceType: text("source_type").notNull().$type<TicketSourceType>().default("manual"),
  sourceId: text("source_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertTicketSourceSchema = createInsertSchema(ticketSources).omit({
  id: true,
  createdAt: true,
}).extend({
  sourceType: z.enum(["manual", "contract_service"]).default("manual"),
});

export type InsertTicketSource = z.infer<typeof insertTicketSourceSchema>;
export type TicketSource = typeof ticketSources.$inferSelect;

// Ticket Links - connects related tickets (e.g., billable → invoice, estimate → project)
export type TicketLinkType = "source_of" | "invoice_for" | "project_for" | "execution_for";

export const ticketLinks = pgTable("ticket_links", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sourceTicketId: varchar("source_ticket_id").notNull().references(() => tickets.id, { onDelete: "cascade" }),
  targetTicketId: varchar("target_ticket_id").notNull().references(() => tickets.id, { onDelete: "cascade" }),
  linkType: text("link_type").notNull().$type<TicketLinkType>(), // "invoice_for" = target is invoice for source
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  uniqueLink: unique().on(table.sourceTicketId, table.targetTicketId, table.linkType),
  ticketLinksSourceIdIdx: index("ticket_links_source_ticket_id_idx").on(table.sourceTicketId),
  ticketLinksTargetIdIdx: index("ticket_links_target_ticket_id_idx").on(table.targetTicketId),
}));

export const insertTicketLinkSchema = createInsertSchema(ticketLinks).omit({
  id: true,
  createdAt: true,
}).extend({
  linkType: z.enum(["source_of", "invoice_for", "project_for", "execution_for"]),
});

export type InsertTicketLink = z.infer<typeof insertTicketLinkSchema>;
export type TicketLink = typeof ticketLinks.$inferSelect;

// Customer Map Layers - KML files for property mapping
// The only list of layer categories and catalog layer types (hand-synced with the other schema copy).
export const MAP_LAYER_CATEGORIES = ["base", "community", "snow", "custom"] as const;
export const MAP_LAYER_CATALOG = [
  { type: "community_outline", category: "base",      label: "Community Outline",  color: "#00FFFF" },
  { type: "mowing",            category: "community", label: "Mowing Zones",       color: "#00FF00" },
  { type: "native_grass",      category: "community", label: "Native Grass Areas", color: "#ADFF2F" },
  { type: "landscape_beds",    category: "community", label: "Landscape Beds",     color: "#FF6600" },
  { type: "pet_stations",      category: "community", label: "Pet Stations",       color: "#FF00FF" },
  { type: "atv_route",         category: "snow",      label: "ATV Routes",         color: "#FFD700" },
  { type: "truck_plow",        category: "snow",      label: "Truck Plow",         color: "#FFFF00" },
  { type: "hand_shovel",       category: "snow",      label: "Hand Shovel",        color: "#FF69B4" },
  { type: "ice_melt",          category: "snow",      label: "Ice Melt",           color: "#FF0000" },
  { type: "ice_melt_buckets",  category: "snow",      label: "Ice Melt Buckets",   color: "#00CED1" },
] as const;
export type MapLayerCategory = typeof MAP_LAYER_CATEGORIES[number];
export type MapLayerType = typeof MAP_LAYER_CATALOG[number]["type"] | "custom";
export const MAP_LAYER_TYPES: [MapLayerType, ...MapLayerType[]] = ["custom", ...MAP_LAYER_CATALOG.map(l => l.type)];
/** Custom layers pair only with the custom category; catalog types must sit in their own category. */
export function mapLayerTypeMatchesCategory(category: string, layerType: string): boolean {
  if (category === "custom" || layerType === "custom") return category === layerType;
  return MAP_LAYER_CATALOG.some(l => l.type === layerType && l.category === category);
}

// Preset colors optimized for satellite map visibility - high contrast, vibrant colors
export const MAP_LAYER_PRESET_COLORS = [
  { hex: "#FF0000", name: "Red" },           // Bright red
  { hex: "#00FF00", name: "Lime" },          // Bright lime green
  { hex: "#FFFF00", name: "Yellow" },        // Bright yellow
  { hex: "#FF00FF", name: "Magenta" },       // Magenta/fuchsia
  { hex: "#00FFFF", name: "Cyan" },          // Bright cyan
  { hex: "#FF6600", name: "Orange" },        // Bright orange
  { hex: "#FF69B4", name: "Hot Pink" },      // Hot pink
  { hex: "#ADFF2F", name: "Green Yellow" },  // Green-yellow
  { hex: "#FFD700", name: "Gold" },          // Gold
  { hex: "#7FFF00", name: "Chartreuse" },    // Chartreuse
  { hex: "#FF1493", name: "Deep Pink" },     // Deep pink
  { hex: "#00FF7F", name: "Spring Green" },  // Spring green
  { hex: "#FF4500", name: "Orange Red" },    // Orange red
  { hex: "#1E90FF", name: "Dodger Blue" },   // Dodger blue (still visible on satellite)
  { hex: "#FFFFFF", name: "White" },         // White for outlines
] as const;

/** Colors reserved for custom layers: the presets minus every catalog color (standard layers always use their catalog color). */
export const CUSTOM_LAYER_COLORS = MAP_LAYER_PRESET_COLORS.filter(
  c => !MAP_LAYER_CATALOG.some(l => l.color.toUpperCase() === c.hex.toUpperCase()),
);

export const customerMapLayers = pgTable("customer_map_layers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  category: text("category").notNull().$type<MapLayerCategory>(), // community or snow
  layerType: text("layer_type").notNull().$type<MapLayerType>(), // specific layer type
  name: text("name").notNull(), // Custom display name
  kmlPath: text("kml_path").notNull(), // Object storage path
  color: text("color").notNull().default("#3B82F6"), // Hex color for display
  isActive: text("is_active").notNull().default("true").$type<"true" | "false">(),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertCustomerMapLayerSchema = createInsertSchema(customerMapLayers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  category: z.enum(MAP_LAYER_CATEGORIES),
  layerType: z.enum(MAP_LAYER_TYPES),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#3B82F6"),
  isActive: z.enum(["true", "false"]).default("true"),
  displayOrder: z.number().int().default(0),
}).refine((layer: { category: string; layerType: string }) => mapLayerTypeMatchesCategory(layer.category, layer.layerType), {
  message: "Layer type does not belong to this category", path: ["layerType"],
});

export type InsertCustomerMapLayer = z.infer<typeof insertCustomerMapLayerSchema>;
export type CustomerMapLayer = typeof customerMapLayers.$inferSelect;

// Same customer-uploaded file owner as the server; contract files stay term-owned.
export const customerDocuments = pgTable("customer_documents", {
  id: varchar("id").default(sql`gen_random_uuid()`),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(), // Custom display name
  filePath: text("file_path").notNull(), // Object storage path
  fileType: text("file_type").notNull().default("pdf"), // pdf, image, etc.
  fileSize: integer("file_size"), // Size in bytes
  category: text("category").notNull().default("map"),
  mimeType: text("mime_type"),
  note: text("note"),
  uploadedBy: varchar("uploaded_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table: any) => ({
  companyCustomerCategory: index("customer_documents_company_customer_category_idx").on(table.companyId, table.customerId, table.category),
  noteLength: check("customer_documents_note_check", sql`length(${table.note}) <= 500`),
  categoryCheck: check("customer_documents_category_check_v2", sql`${table.category} IN ('map', 'site_plan', 'irrigation', 'photo', 'other', 'snow_map')`),
}));

export const insertCustomerDocumentSchema = createInsertSchema(customerDocuments).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  fileType: z.string().default("pdf"),
  fileSize: z.number().int().optional(),
  note: z.string().max(500).nullable().optional(),
  category: z.enum(["map", "site_plan", "irrigation", "photo", "other", "snow_map"]).default("map"),
});

export type InsertCustomerDocument = z.infer<typeof insertCustomerDocumentSchema>;
export type CustomerDocument = typeof customerDocuments.$inferSelect;
export const customerMapDocuments = customerDocuments;
export const insertCustomerMapDocumentSchema = insertCustomerDocumentSchema;
export type InsertCustomerMapDocument = InsertCustomerDocument;
export type CustomerMapDocument = CustomerDocument;

// -------------------- SCHEDULING SYSTEM --------------------

// Preset crew colors for visual differentiation
export const CREW_COLORS = [
  "#2563eb", // blue
  "#16a34a", // green
  "#ea580c", // orange
  "#7c3aed", // violet
  "#0891b2", // cyan
  "#dc2626", // red
  "#ca8a04", // yellow
  "#db2777", // pink
  "#059669", // emerald
  "#6366f1", // indigo
] as const;

// Notification types for the ticket notification system
export type NotificationType = "assigned" | "completed" | "due_tomorrow" | "due_today" | "overdue" | "mentioned";

// Ticket notifications table
export const ticketNotifications = pgTable("ticket_notifications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  recipientId: varchar("recipient_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  ticketId: varchar("ticket_id").notNull().references(() => tickets.id, { onDelete: "cascade" }),
  commentId: varchar("comment_id").references(() => ticketComments.id, { onDelete: "set null" }),
  type: text("type").notNull().$type<NotificationType>(),
  message: text("message").notNull(),
  isRead: boolean("is_read").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  ticketNotificationsRecipientCompanyIdx: index("ticket_notifications_recipient_company_idx").on(table.recipientId, table.companyId),
}));

export const insertTicketNotificationSchema = createInsertSchema(ticketNotifications).omit({
  id: true,
  createdAt: true,
  isRead: true,
}).extend({
  type: z.enum(["assigned", "completed", "due_tomorrow", "due_today", "overdue", "mentioned"]),
  isRead: z.boolean().optional().default(false),
});

export type InsertTicketNotification = z.infer<typeof insertTicketNotificationSchema>;
export type TicketNotification = typeof ticketNotifications.$inferSelect;

// Property Management Companies - companies that manage multiple properties
export const propertyManagementCompanies = pgTable("property_management_companies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  status: text("status").notNull().$type<"active" | "inactive">().default("active"),
  phone: text("phone"),
  email: text("email"),
  street: text("street"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  website: text("website"),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertPropertyManagementCompanySchema = createInsertSchema(propertyManagementCompanies).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  status: z.enum(["active", "inactive"]).default("active"),
});

export type InsertPropertyManagementCompany = z.infer<typeof insertPropertyManagementCompanySchema>;
export type PropertyManagementCompany = typeof propertyManagementCompanies.$inferSelect;

// Property Managers - individuals who work for property management companies
export const propertyManagers = pgTable("property_managers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  propertyManagementCompanyId: varchar("property_management_company_id").notNull().references(() => propertyManagementCompanies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  title: text("title"),
  phone: text("phone"),
  email: text("email"),
  isPrimary: text("is_primary").notNull().default("false").$type<"true" | "false">(),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertPropertyManagerSchema = createInsertSchema(propertyManagers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  isPrimary: z.enum(["true", "false"]).default("false"),
});

export type InsertPropertyManager = z.infer<typeof insertPropertyManagerSchema>;
export type PropertyManager = typeof propertyManagers.$inferSelect;

// Property Manager Emails - multiple emails per manager
export const propertyManagerEmails = pgTable("property_manager_emails", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  propertyManagerId: varchar("property_manager_id").notNull().references(() => propertyManagers.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  isPrimary: text("is_primary").notNull().default("false").$type<"true" | "false">(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertPropertyManagerEmailSchema = createInsertSchema(propertyManagerEmails).omit({
  id: true,
  createdAt: true,
}).extend({
  isPrimary: z.enum(["true", "false"]).default("false"),
});

export type InsertPropertyManagerEmail = z.infer<typeof insertPropertyManagerEmailSchema>;
export type PropertyManagerEmail = typeof propertyManagerEmails.$inferSelect;

// Property Manager Phones - multiple phones per manager with type (personal/company)
export const propertyManagerPhones = pgTable("property_manager_phones", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  propertyManagerId: varchar("property_manager_id").notNull().references(() => propertyManagers.id, { onDelete: "cascade" }),
  phone: text("phone").notNull(),
  phoneType: text("phone_type").notNull().default("company").$type<"personal" | "company">(),
  isPrimary: text("is_primary").notNull().default("false").$type<"true" | "false">(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertPropertyManagerPhoneSchema = createInsertSchema(propertyManagerPhones).omit({
  id: true,
  createdAt: true,
}).extend({
  phoneType: z.enum(["personal", "company"]).default("company"),
  isPrimary: z.enum(["true", "false"]).default("false"),
});

export type InsertPropertyManagerPhone = z.infer<typeof insertPropertyManagerPhoneSchema>;
export type PropertyManagerPhone = typeof propertyManagerPhones.$inferSelect;

// Extended type for property manager with emails and phones
export type PropertyManagerWithContacts = PropertyManager & {
  emails: PropertyManagerEmail[];
  phones: PropertyManagerPhone[];
};

// -------------------- EQUIPMENT TRACKING MODULE --------------------

// Equipment types for categorization
export type EquipmentType = "truck" | "mower" | "trailer" | "skid_steer" | "atv_utv" | "specialty" | "other_vehicle";

// Equipment status for lifecycle tracking
export type EquipmentStatus = "active" | "in_repair" | "out_of_service" | "retired";

// Equipment table - core equipment assets
export const SNOW_ROLES = ["plow_truck", "shovel_truck", "skid_loader", "atv", "snowblower", "spreader"] as const;
export type SnowRole = typeof SNOW_ROLES[number];
export const snowRoleSchema = z.preprocess(
  value => value === "" || value === null ? undefined : value,
  z.enum(SNOW_ROLES).optional(),
).transform(value => value ?? null);

export const equipment = pgTable("equipment", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  snowRole: text("snow_role"),
  equipmentType: text("equipment_type").notNull().$type<EquipmentType>(),
  name: text("name").notNull(), // e.g., "Truck 12", "Wright Stand-On #3"
  status: text("status").notNull().$type<EquipmentStatus>().default("active"),
  assignedToId: varchar("assigned_to_id").references(() => users.id, { onDelete: "set null" }),
  location: text("location"), // Shop, Yard, In-field, etc.
  make: text("make"), // Manufacturer/brand
  model: text("model"),
  year: integer("year"),
  serialNumber: text("serial_number"), // VIN for vehicles
  licensePlate: text("license_plate"),
  registrationExpiration: timestamp("registration_expiration"),
  insuranceExpiration: timestamp("insurance_expiration"),
  purchaseDate: timestamp("purchase_date"),
  warrantyExpiration: timestamp("warranty_expiration"),
  // For vehicles - mileage tracking
  // Automatic mirror of the newest equipment_readings value (recordReading).
  currentMileage: integer("current_mileage"),
  serviceMileageInterval: integer("service_mileage_interval"), // e.g., 5000 for oil change
  // For equipment with hours - engine hours tracking
  // Automatic mirror of the newest equipment_readings value (recordReading).
  currentHours: real("current_hours"),
  serviceHoursInterval: real("service_hours_interval"), // e.g., 250 for mower service
  // Mower-specific
  deckSize: text("deck_size"),
  // Trailer-specific
  axleCount: integer("axle_count"),
  loadRating: text("load_rating"),
  tireSize: text("tire_size"),
  // General
  fuelType: text("fuel_type"),
  notes: text("notes"),
  lastServiceDate: timestamp("last_service_date"),
  // Specialty equipment - custom key/value specifications
  customSpecs: jsonb("custom_specs").$type<Record<string, string>>(),
  // Profile photo
  profilePhotoPath: text("profile_photo_path"),
  // EQ1 shop and fleet record. `meterType` is an override; NULL uses the type default.
  meterType: text("meter_type"),
  gvwrLbs: integer("gvwr_lbs"),
  fuelCard: text("fuel_card"),
  registrationState: text("registration_state"),
  titleHolder: text("title_holder"),
  lienHolder: text("lien_holder"),
  tollOnAccount: boolean("toll_on_account").notNull().default(false),
  tollTransponder: text("toll_transponder"),
  purchasedFrom: text("purchased_from"),
  purchasePriceCents: integer("purchase_price_cents"),
  currentValueCents: integer("current_value_cents"),
  currentValueAsOf: date("current_value_as_of"),
  retiredOn: date("retired_on"),
  salePriceCents: integer("sale_price_cents"),
  retiredNote: text("retired_note"),
  shopOpinion: text("shop_opinion"),
  shopOpinionAt: timestamp("shop_opinion_at"),
  shopOpinionById: varchar("shop_opinion_by_id"),
  replacementDecision: text("replacement_decision"),
  replacementDecisionAt: timestamp("replacement_decision_at"),
  replacementDecisionById: varchar("replacement_decision_by_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  equipmentCompanyIdIdx: index("equipment_company_id_idx").on(table.companyId),
  equipmentSnowRoleCheck: check("equipment_snow_role_check", sql`${table.snowRole} IS NULL OR ${table.snowRole} IN ('plow_truck','shovel_truck','skid_loader','atv','snowblower','spreader')`),
  eq10: check("equipment_meter_type_check", sql`${table.meterType} IS NULL OR ${table.meterType} IN ('miles','hours','none')`),
  eq11: check("equipment_purchase_price_check", sql`${table.purchasePriceCents} IS NULL OR ${table.purchasePriceCents} >= 0`),
  eq12: check("equipment_current_value_check", sql`${table.currentValueCents} IS NULL OR ${table.currentValueCents} >= 0`),
  eq13: check("equipment_sale_price_check", sql`${table.salePriceCents} IS NULL OR ${table.salePriceCents} >= 0`),
  eq14: check("equipment_shop_opinion_check", sql`${table.shopOpinion} IS NULL OR ${table.shopOpinion} IN ('keep','one_more_season','replace')`),
  eq15: check("equipment_replacement_decision_check", sql`${table.replacementDecision} IS NULL OR ${table.replacementDecision} IN ('keep','one_more_season','replace')`),
  eq16: foreignKey({ name: "equipment_shop_opinion_by_id_fkey", columns: [table.shopOpinionById], foreignColumns: [users.id] }).onDelete("set null"),
  eq17: foreignKey({ name: "equipment_replacement_decision_by_id_fkey", columns: [table.replacementDecisionById], foreignColumns: [users.id] }).onDelete("set null"),
}));

export const insertEquipmentSchema = createInsertSchema(equipment).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  // EQ1 columns are written only through /api/shop, never the legacy equipment routes.
  meterType: true,
  gvwrLbs: true,
  fuelCard: true,
  registrationState: true,
  titleHolder: true,
  lienHolder: true,
  tollOnAccount: true,
  tollTransponder: true,
  purchasedFrom: true,
  purchasePriceCents: true,
  currentValueCents: true,
  currentValueAsOf: true,
  retiredOn: true,
  salePriceCents: true,
  retiredNote: true,
  shopOpinion: true,
  shopOpinionAt: true,
  shopOpinionById: true,
  replacementDecision: true,
  replacementDecisionAt: true,
  replacementDecisionById: true,
}).extend({
  snowRole: snowRoleSchema.optional(),
  equipmentType: z.enum(["truck", "mower", "trailer", "skid_steer", "atv_utv", "specialty", "other_vehicle"]),
  status: z.enum(["active", "in_repair", "out_of_service", "retired"]).default("active"),
  year: z.number().int().min(1900).max(2100).optional().nullable(),
  currentMileage: z.number().int().min(0).optional().nullable(),
  serviceMileageInterval: z.number().int().min(0).optional().nullable(),
  currentHours: z.number().min(0).optional().nullable(),
  serviceHoursInterval: z.number().min(0).optional().nullable(),
  axleCount: z.number().int().min(1).optional().nullable(),
  registrationExpiration: z.coerce.date().optional().nullable(),
  insuranceExpiration: z.coerce.date().optional().nullable(),
  purchaseDate: z.coerce.date().optional().nullable(),
  warrantyExpiration: z.coerce.date().optional().nullable(),
  lastServiceDate: z.coerce.date().optional().nullable(),
  customSpecs: z.record(z.string(), z.string()).optional().nullable(),
});

export type InsertEquipment = z.infer<typeof insertEquipmentSchema>;
export type Equipment = typeof equipment.$inferSelect;

// ==================== EQ1: SHOP SERVICE FOUNDATION ====================

export const equipmentMeterChecks = pgTable("equipment_meter_checks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  doneOn: date("done_on").notNull(), doneById: varchar("done_by_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t: any) => [
  index("equipment_meter_checks_company_done_idx").on(t.companyId, t.doneOn),
  foreignKey({ name: "equipment_meter_checks_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "equipment_meter_checks_done_by_id_fkey", columns: [t.doneById], foreignColumns: [users.id] }).onDelete("set null"),
]);

// Owner of every odometer and hour-meter reading. equipment.current_mileage and
// current_hours are its automatic mirror, both written only by recordReading().
export const equipmentReadings = pgTable("equipment_readings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  equipmentId: varchar("equipment_id").notNull(),
  meterType: text("meter_type").notNull(),
  value: numeric("value", { precision: 10, scale: 1, mode: "number" }).notNull(),
  readOn: date("read_on").notNull(),
  source: text("source").notNull(),
  note: text("note"), meterCheckId: varchar("meter_check_id"),
  jobId: varchar("job_id"),
  createdById: varchar("created_by_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t: any) => [
  index("equipment_readings_company_equipment_read_idx").on(t.companyId, t.equipmentId, t.readOn.desc().nullsFirst()),
  check("equipment_readings_meter_type_check", sql`${t.meterType} IN ('miles','hours')`),
  check("equipment_readings_value_check", sql`${t.value} >= 0`),
  check("equipment_readings_source_check", sql`${t.source} IN ('check','job','correction')`),
  foreignKey({ name: "equipment_readings_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "equipment_readings_equipment_id_fkey", columns: [t.equipmentId], foreignColumns: [equipment.id] }).onDelete("cascade"),
  foreignKey({ name: "equipment_readings_meter_check_id_fkey", columns: [t.meterCheckId], foreignColumns: [equipmentMeterChecks.id] }).onDelete("set null"),
  foreignKey({ name: "equipment_readings_created_by_id_fkey", columns: [t.createdById], foreignColumns: [users.id] }).onDelete("set null"),
  foreignKey({ name: "equipment_readings_job_id_fkey", columns: [t.jobId], foreignColumns: [shopJobs.id] }).onDelete("set null"),
]);

export const equipmentServiceTasks = pgTable("equipment_service_tasks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  equipmentType: text("equipment_type").notNull(),
  defaultKey: text("default_key"), name: text("name").notNull(),
  everyMeter: integer("every_meter"), everyMonths: integer("every_months"),
  position: integer("position").notNull().default(0), archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  uniqueIndex("equipment_service_tasks_default_key").on(t.companyId, t.equipmentType, t.defaultKey).where(sql`${t.defaultKey} IS NOT NULL`),
  index("equipment_service_tasks_company_idx").on(t.companyId),
  check("equipment_service_tasks_limit_check", sql`${t.everyMeter} IS NOT NULL OR ${t.everyMonths} IS NOT NULL`),
  check("equipment_service_tasks_every_meter_check", sql`${t.everyMeter} IS NULL OR ${t.everyMeter} > 0`),
  check("equipment_service_tasks_every_months_check", sql`${t.everyMonths} IS NULL OR ${t.everyMonths} > 0`),
  foreignKey({ name: "equipment_service_tasks_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
]);

// Owner of "when was this last done".
export const equipmentServiceRecords = pgTable("equipment_service_records", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  equipmentId: varchar("equipment_id").notNull(), taskId: varchar("task_id").notNull(),
  doneOn: date("done_on").notNull(),
  meterValue: numeric("meter_value", { precision: 10, scale: 1, mode: "number" }),
  source: text("source").notNull(),
  jobId: varchar("job_id"), createdById: varchar("created_by_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t: any) => [
  index("equipment_service_records_company_equipment_idx").on(t.companyId, t.equipmentId, t.taskId),
  check("equipment_service_records_source_check", sql`${t.source} IN ('job','baseline')`),
  check("equipment_service_records_meter_value_check", sql`${t.meterValue} IS NULL OR ${t.meterValue} >= 0`),
  foreignKey({ name: "equipment_service_records_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "equipment_service_records_equipment_id_fkey", columns: [t.equipmentId], foreignColumns: [equipment.id] }).onDelete("cascade"),
  foreignKey({ name: "equipment_service_records_task_id_fkey", columns: [t.taskId], foreignColumns: [equipmentServiceTasks.id] }).onDelete("cascade"),
  foreignKey({ name: "equipment_service_records_created_by_id_fkey", columns: [t.createdById], foreignColumns: [users.id] }).onDelete("set null"),
  foreignKey({ name: "equipment_service_records_job_id_fkey", columns: [t.jobId], foreignColumns: [shopJobs.id] }).onDelete("set null"),
]);

// One row per company. The auto policy expiration stays on the linked company document.
export const equipmentSettings = pgTable("equipment_settings", {
  companyId: varchar("company_id").primaryKey(),
  shopRateCents: integer("shop_rate_cents").notNull().default(4500),
  meterCheckDays: integer("meter_check_days").notNull().default(14),
  tollAccountNumber: text("toll_account_number"),
  autoPolicyCarrier: text("auto_policy_carrier"), autoPolicyNumber: text("auto_policy_number"),
  autoPolicyDocumentId: varchar("auto_policy_document_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  check("equipment_settings_shop_rate_check", sql`${t.shopRateCents} >= 0`),
  check("equipment_settings_meter_check_days_check", sql`${t.meterCheckDays} > 0`),
  foreignKey({ name: "equipment_settings_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "equipment_settings_auto_policy_document_id_fkey", columns: [t.autoPolicyDocumentId], foreignColumns: [companyDocuments.id] }).onDelete("set null"),
]);

// ==================== EQ2: SHOP JOBS ====================
// Shop jobs are separate from customer tickets.

export const shopJobs = pgTable("shop_jobs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  jobNumber: integer("job_number").notNull(), equipmentId: varchar("equipment_id").notNull(),
  kind: text("kind").notNull(), title: text("title").notNull(),
  status: text("status").notNull(), system: text("system"),
  note: text("note").notNull().default(""), reportedByName: text("reported_by_name"),
  openedOn: date("opened_on").notNull(), startedOn: date("started_on"), finishedOn: date("finished_on"), downFrom: date("down_from"),
  hours: numeric("hours", { precision: 6, scale: 2, mode: "number" }),
  // Snapshot of the shop rate, taken at finish.
  laborRateCents: integer("labor_rate_cents"),
  vendorName: text("vendor_name"), vendorCostCents: integer("vendor_cost_cents"),
  // Only for totals carried over from old equipment tickets.
  otherCostCents: integer("other_cost_cents"),
  foundInJobId: varchar("found_in_job_id"), legacyEquipmentTicketId: varchar("legacy_equipment_ticket_id"),
  createdById: varchar("created_by_id"), finishedById: varchar("finished_by_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(), updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  unique("shop_jobs_company_job_number_key").on(t.companyId, t.jobNumber),
  unique("shop_jobs_legacy_equipment_ticket_id_key").on(t.legacyEquipmentTicketId),
  uniqueIndex("shop_jobs_open_service_key").on(t.equipmentId).where(sql`${t.kind} = 'service' AND ${t.status} NOT IN ('done','canceled')`),
  index("shop_jobs_company_status_idx").on(t.companyId, t.status),
  index("shop_jobs_equipment_idx").on(t.equipmentId),
  foreignKey({ name: "shop_jobs_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  // NO ACTION: a unit with history cannot be deleted, a whole company still can.
  foreignKey({ name: "shop_jobs_equipment_id_fkey", columns: [t.equipmentId], foreignColumns: [equipment.id] }).onDelete("no action"),
  foreignKey({ name: "shop_jobs_found_in_job_id_fkey", columns: [t.foundInJobId], foreignColumns: [t.id] }).onDelete("set null"),
  foreignKey({ name: "shop_jobs_created_by_id_fkey", columns: [t.createdById], foreignColumns: [users.id] }).onDelete("set null"),
  foreignKey({ name: "shop_jobs_finished_by_id_fkey", columns: [t.finishedById], foreignColumns: [users.id] }).onDelete("set null"),
  check("shop_jobs_kind_check", sql`${t.kind} IN ('service','repair')`),
  check("shop_jobs_status_check", sql`${t.status} IN ('next','in_shop','waiting_parts','done','canceled')`),
  check("shop_jobs_system_check", sql`${t.system} IS NULL OR ${t.system} IN ('engine','cooling','transmission','brakes','electrical','drivetrain','hydraulics','steering_suspension','tires','deck','body','other')`),
  check("shop_jobs_hours_check", sql`${t.hours} IS NULL OR ${t.hours} >= 0`),
  check("shop_jobs_labor_rate_check", sql`${t.laborRateCents} IS NULL OR ${t.laborRateCents} >= 0`),
  check("shop_jobs_vendor_cost_check", sql`${t.vendorCostCents} IS NULL OR ${t.vendorCostCents} >= 0`),
  check("shop_jobs_other_cost_check", sql`${t.otherCostCents} IS NULL OR ${t.otherCostCents} >= 0`),
]);

export const shopJobItems = pgTable("shop_job_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  jobId: varchar("job_id").notNull(), kind: text("kind").notNull(),
  taskId: varchar("task_id"),
  // Snapshot of the task or look-over name when the job was created.
  label: text("label").notNull(),
  position: integer("position").notNull().default(0), result: text("result"),
}, (t: any) => [
  index("shop_job_items_job_idx").on(t.jobId),
  foreignKey({ name: "shop_job_items_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "shop_job_items_job_id_fkey", columns: [t.jobId], foreignColumns: [shopJobs.id] }).onDelete("cascade"),
  foreignKey({ name: "shop_job_items_task_id_fkey", columns: [t.taskId], foreignColumns: [equipmentServiceTasks.id] }).onDelete("set null"),
  check("shop_job_items_kind_check", sql`${t.kind} IN ('service','check')`),
  check("shop_job_items_result_check", sql`${t.result} IS NULL OR (${t.kind} = 'service' AND ${t.result} IN ('done','skipped')) OR (${t.kind} = 'check' AND ${t.result} IN ('good','needs_work'))`),
]);

export const shopJobParts = pgTable("shop_job_parts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  jobId: varchar("job_id").notNull(), name: text("name").notNull(),
  quantity: numeric("quantity", { precision: 8, scale: 2, mode: "number" }).notNull(),
  unitCostCents: integer("unit_cost_cents"), state: text("state").notNull(),
  position: integer("position").notNull().default(0),
}, (t: any) => [
  index("shop_job_parts_job_idx").on(t.jobId),
  foreignKey({ name: "shop_job_parts_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "shop_job_parts_job_id_fkey", columns: [t.jobId], foreignColumns: [shopJobs.id] }).onDelete("cascade"),
  check("shop_job_parts_quantity_check", sql`${t.quantity} > 0`),
  check("shop_job_parts_unit_cost_check", sql`${t.unitCostCents} IS NULL OR ${t.unitCostCents} >= 0`),
  check("shop_job_parts_state_check", sql`${t.state} IN ('need','ordered','here')`),
]);

export const shopJobEvents = pgTable("shop_job_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  jobId: varchar("job_id").notNull(),
  fromStatus: text("from_status"), toStatus: text("to_status").notNull(),
  byId: varchar("by_id"), note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t: any) => [
  index("shop_job_events_job_idx").on(t.jobId),
  foreignKey({ name: "shop_job_events_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "shop_job_events_job_id_fkey", columns: [t.jobId], foreignColumns: [shopJobs.id] }).onDelete("cascade"),
  foreignKey({ name: "shop_job_events_by_id_fkey", columns: [t.byId], foreignColumns: [users.id] }).onDelete("set null"),
  check("shop_job_events_from_status_check", sql`${t.fromStatus} IS NULL OR ${t.fromStatus} IN ('next','in_shop','waiting_parts','done','canceled')`),
  check("shop_job_events_to_status_check", sql`${t.toStatus} IN ('next','in_shop','waiting_parts','done','canceled')`),
]);

// Equipment Files - attachments like photos, manuals, registrations
export const equipmentFiles = pgTable("equipment_files", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  equipmentId: varchar("equipment_id").notNull().references(() => equipment.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  fileName: text("file_name").notNull(),
  fileType: text("file_type").notNull(), // pdf, image, etc.
  fileSize: integer("file_size"),
  storagePath: text("storage_path").notNull(), // Object storage path
  uploadedById: varchar("uploaded_by_id").notNull().references(() => users.id),
  // Job photos and invoices are equipment files with a job.
  jobId: varchar("job_id"),
  documentKind: text("document_kind"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t: any) => [
  foreignKey({ name: "equipment_files_job_id_fkey", columns: [t.jobId], foreignColumns: [shopJobs.id] }).onDelete("set null"),
  check("equipment_files_document_kind_check", sql`${t.documentKind} IS NULL OR ${t.documentKind} IN ('registration','title','insurance','manual','photo','invoice','other')`),
]);

export const insertEquipmentFileSchema = createInsertSchema(equipmentFiles).omit({
  id: true,
  createdAt: true,
  // Not writable through the legacy equipment file route.
  jobId: true,
  documentKind: true,
}).extend({
  fileSize: z.number().int().optional().nullable(),
});

export type InsertEquipmentFile = z.infer<typeof insertEquipmentFileSchema>;
export type EquipmentFile = typeof equipmentFiles.$inferSelect;

// Equipment Ticket Categories
export type EquipmentTicketCategory = "preventative_maintenance" | "repair" | "inspection" | "safety" | "breakdown";

// Equipment Ticket Status
export type EquipmentTicketStatus = "new" | "diagnosing" | "waiting_on_parts" | "in_repair" | "completed" | "closed";

// Equipment Tickets - maintenance/repair tickets linked to equipment
export const equipmentTickets = pgTable("equipment_tickets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  equipmentId: varchar("equipment_id").notNull().references(() => equipment.id, { onDelete: "cascade" }),
  category: text("category").notNull().$type<EquipmentTicketCategory>(),
  priority: text("priority").notNull().$type<"low" | "normal" | "high" | "urgent">().default("normal"),
  status: text("status").notNull().$type<EquipmentTicketStatus>().default("new"),
  title: text("title").notNull(),
  description: text("description").notNull(),
  reportedById: varchar("reported_by_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  assignedToId: varchar("assigned_to_id").references(() => users.id, { onDelete: "set null" }),
  dueDate: timestamp("due_date"),
  // Photos - array of object storage paths
  photos: text("photos").array(),
  // Completion fields
  workPerformedNotes: text("work_performed_notes"),
  laborTime: real("labor_time"), // Hours
  partsUsed: text("parts_used"),
  vendorUsed: text("vendor_used"),
  totalCost: integer("total_cost"), // In cents
  completedAt: timestamp("completed_at"),
  closedAt: timestamp("closed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  equipmentTicketsCompanyIdIdx: index("equipment_tickets_company_id_idx").on(table.companyId),
  equipmentTicketsEquipmentIdIdx: index("equipment_tickets_equipment_id_idx").on(table.equipmentId),
}));

export const insertEquipmentTicketSchema = createInsertSchema(equipmentTickets).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  category: z.enum(["preventative_maintenance", "repair", "inspection", "safety", "breakdown"]),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  status: z.enum(["new", "diagnosing", "waiting_on_parts", "in_repair", "completed", "closed"]).default("new"),
  dueDate: z.coerce.date().optional().nullable(),
  photos: z.array(z.string()).optional().nullable(),
  laborTime: z.number().min(0).optional().nullable(),
  totalCost: z.number().int().min(0).optional().nullable(),
  completedAt: z.coerce.date().optional().nullable(),
  closedAt: z.coerce.date().optional().nullable(),
});

export type InsertEquipmentTicket = z.infer<typeof insertEquipmentTicketSchema>;
export type EquipmentTicket = typeof equipmentTickets.$inferSelect;

// Equipment Ticket Status History - audit trail
export const equipmentTicketStatusHistory = pgTable("equipment_ticket_status_history", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  ticketId: varchar("ticket_id").notNull().references(() => equipmentTickets.id, { onDelete: "cascade" }),
  fromStatus: text("from_status").$type<EquipmentTicketStatus>(),
  toStatus: text("to_status").notNull().$type<EquipmentTicketStatus>(),
  changedById: varchar("changed_by_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertEquipmentTicketStatusHistorySchema = createInsertSchema(equipmentTicketStatusHistory).omit({
  id: true,
  createdAt: true,
}).extend({
  fromStatus: z.enum(["new", "diagnosing", "waiting_on_parts", "in_repair", "completed", "closed"]).optional().nullable(),
  toStatus: z.enum(["new", "diagnosing", "waiting_on_parts", "in_repair", "completed", "closed"]),
});

export type InsertEquipmentTicketStatusHistory = z.infer<typeof insertEquipmentTicketStatusHistorySchema>;
export type EquipmentTicketStatusHistory = typeof equipmentTicketStatusHistory.$inferSelect;

// Extended type for equipment with ticket count
export type EquipmentWithTicketCount = Equipment & {
  openJobCount: number;
};

// ── Snow Storm Tracking ──────────────────────────────────────────────

export const SNOW_RANGES = ["1-2\"", "2-4\"", "5-6\"", "6-8\"", "8-10\"", "10+\""] as const;
export type SnowRange = typeof SNOW_RANGES[number];

export const SNOW_SERVICE_TYPES = ["Plow", "ATV", "Hand Shovel", "Ice Melt", "Slicer / De-icer", "Haul Off / Storage", "Skid Loader", "Snowblower"] as const;
export type SnowServiceType = typeof SNOW_SERVICE_TYPES[number];

export const snowEvents = pgTable("snow_events", {
  timing: text("timing").notNull().default("overnight"),
  entryMode: text("entry_mode").notNull().default("run_sheets"),
  triggerInches: numeric("trigger_inches", { precision: 4, scale: 1, mode: "number" }),
  seasonId: varchar("season_id"),
  accumulationCheckEnabled: boolean("accumulation_check_enabled").notNull().default(false),
  accumulationCheckCents: integer("accumulation_check_cents"),
  accumulationCheckScope: text("accumulation_check_scope").notNull().default("unserviced").$type<"unserviced" | "all">(),
  weatherStatus: text("weather_status").notNull().default("idle").$type<"idle" | "running" | "done" | "failed">(),
  weatherStatusAt: timestamp("weather_status_at", { withTimezone: true }),
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  eventName: text("event_name"),
  eventStartDateTime: timestamp("event_start_date_time").notNull(),
  eventEndDateTime: timestamp("event_end_date_time"),
  snowRange: text("snow_range").notNull().$type<SnowRange>(),
  reportedTotalInches: text("reported_total_inches"),
  measurementNotes: text("measurement_notes"),
  eventNotes: text("event_notes"),
  status: text("status").notNull().$type<"draft" | "ready" | "locked">().default("draft"),
  createdByUserId: varchar("created_by_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => [
  unique("snow_events_company_id_id_key").on(t.companyId, t.id),
  check("snow_events_timing_check", sql`${t.timing} IN ('overnight','daytime','weekend')`),
  check("snow_events_entry_mode_check", sql`${t.entryMode} IN ('run_sheets','log')`),
  check("snow_events_depth_check", sql`${t.triggerInches} >= 0`),
  check("snow_events_accumulation_check_cents_check", sql`${t.accumulationCheckCents} >= 0`),
  check("snow_events_accumulation_check_scope_check", sql`${t.accumulationCheckScope} IN ('unserviced','all')`),
  check("snow_events_weather_status_check", sql`${t.weatherStatus} IN ('idle','running','done','failed')`),
  foreignKey({ name: "snow_events_company_season_fk", columns: [t.companyId, t.seasonId], foreignColumns: [seasons.companyId, seasons.id] }),
]);

export const snowRunStops = pgTable("snow_run_stops", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  snowEventId: varchar("snow_event_id").notNull(), teamId: varchar("team_id"), customerId: varchar("customer_id").notNull(),
  methods: text("methods").array().notNull(), sortOrder: integer("sort_order").notNull(),
  status: text("status").notNull().default("waiting"),
  arrivedAt: timestamp("arrived_at", { withTimezone: true }), leftAt: timestamp("left_at", { withTimezone: true }),
  enteredByOffice: boolean("entered_by_office").notNull().default(false), skipReason: text("skip_reason"),
  movedFromTeamId: varchar("moved_from_team_id"), oneOff: boolean("one_off").notNull().default(false), oneOffReason: text("one_off_reason"),
  iceMeltLbs: numeric("ice_melt_lbs"), unclearTrigger: boolean("unclear_trigger").notNull().default(false),
  scopeNotes: jsonb("scope_notes").notNull().default(sql`'{}'::jsonb`), priorityTag: text("priority_tag"), siteNotes: text("site_notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t: any) => [
  unique("snow_run_stops_event_team_customer_key").on(t.snowEventId, t.teamId, t.customerId),
  uniqueIndex("snow_run_stops_event_our_crew_customer_key").on(t.snowEventId, t.customerId).where(sql`${t.teamId} IS NULL`),
  uniqueIndex("snow_run_stops_one_on_site_idx").on(t.companyId, t.snowEventId, t.teamId).where(sql`${t.status} = 'on_site'`),
  check("snow_run_stops_status_check", sql`${t.status} IN ('waiting','on_site','done','skipped')`),
  check("snow_run_stops_methods_check", sql`cardinality(${t.methods}) > 0 AND ${t.methods} <@ ARRAY['hand','snowblower','atv','plow','skid','ice_melt']::text[]`),
  check("snow_run_stops_order_check", sql`${t.sortOrder} >= 0`),
  check("snow_run_stops_ice_check", sql`${t.iceMeltLbs} >= 0`),
  check("snow_run_stops_times_v2_check", sql`(${t.status} <> 'on_site' OR (${t.arrivedAt} IS NOT NULL AND ${t.leftAt} IS NULL)) AND (${t.status} <> 'done' OR ${t.enteredByOffice} OR (${t.arrivedAt} IS NOT NULL AND ${t.leftAt} IS NOT NULL)) AND (${t.leftAt} IS NULL OR (${t.arrivedAt} IS NOT NULL AND ${t.leftAt} >= ${t.arrivedAt}))`),
  check("snow_run_stops_reasons_check", sql`(${t.status} <> 'skipped' OR (${t.skipReason} IS NOT NULL AND length(trim(${t.skipReason})) > 0)) AND (NOT ${t.oneOff} OR (${t.oneOffReason} IS NOT NULL AND length(trim(${t.oneOffReason})) > 0))`),
  foreignKey({ name: "snow_run_stops_company_fk", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_run_stops_event_fk", columns: [t.companyId, t.snowEventId], foreignColumns: [snowEvents.companyId, snowEvents.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_run_stops_team_fk", columns: [t.companyId, t.teamId], foreignColumns: [snowTeams.companyId, snowTeams.id] }),
  foreignKey({ name: "snow_run_stops_from_team_fk", columns: [t.companyId, t.movedFromTeamId], foreignColumns: [snowTeams.companyId, snowTeams.id] }),
  foreignKey({ name: "snow_run_stops_customer_fk", columns: [t.companyId, t.customerId], foreignColumns: [customers.companyId, customers.id] }),
]);
export const snowStopWork = pgTable("snow_stop_work", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  stopId: varchar("stop_id").notNull(),
  method: text("method").notNull(),
  people: integer("people").notNull().default(1),
  hours: numeric("hours", { precision: 6, scale: 2, mode: "number" }).notNull(),
  createdById: varchar("created_by_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t: any) => [
  unique("snow_stop_work_stop_method_key").on(t.stopId, t.method),
  index("snow_stop_work_company_stop_idx").on(t.companyId, t.stopId),
  check("snow_stop_work_method_check", sql`${t.method} IN ('hand','snowblower','atv','plow','skid','ice_melt')`),
  check("snow_stop_work_people_check", sql`${t.people} >= 1`),
  check("snow_stop_work_hours_check", sql`${t.hours} >= 0 AND ${t.hours} <= 99`),
  foreignKey({ name: "snow_stop_work_company_fk", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_stop_work_stop_fk", columns: [t.stopId], foreignColumns: [snowRunStops.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_stop_work_created_by_fk", columns: [t.createdById], foreignColumns: [users.id] }).onDelete("set null"),
]);
export type SnowStopWork = typeof snowStopWork.$inferSelect;
export const snowBillingLines = pgTable("snow_billing_lines", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  snowEventId: varchar("snow_event_id").notNull(),
  customerId: varchar("customer_id").notNull(),
  termId: varchar("term_id"),
  kind: text("kind").notNull(),
  stopWorkId: varchar("stop_work_id"),
  stopId: varchar("stop_id"),
  method: text("method"),
  rateKey: text("rate_key"),
  description: text("description").notNull(),
  detail: text("detail"),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unit: text("unit").notNull(),
  rateCents: integer("rate_cents"),
  computedQuantity: numeric("computed_quantity", { precision: 12, scale: 2 }),
  computedRateCents: integer("computed_rate_cents"),
  edited: boolean("edited").notNull().default(false),
  included: boolean("included").notNull().default(true),
  flags: text("flags").array().notNull().default(sql`'{}'::text[]`),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t: any) => [
  index("snow_billing_lines_event_customer_order_idx").on(t.snowEventId, t.customerId, t.sortOrder),
  check("snow_billing_lines_kind_check", sql`${t.kind} IN ('service','ice_melt','check','added')`),
  check("snow_billing_lines_method_check", sql`${t.method} IS NULL OR ${t.method} IN ('hand','snowblower','atv','plow','skid','ice_melt')`),
  check("snow_billing_lines_quantity_check", sql`${t.quantity} >= 0`),
  check("snow_billing_lines_rate_cents_check", sql`${t.rateCents} >= 0`),
  check("snow_billing_lines_computed_rate_cents_check", sql`${t.computedRateCents} >= 0`),
  foreignKey({ name: "snow_billing_lines_company_fk", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_billing_lines_event_fk", columns: [t.snowEventId], foreignColumns: [snowEvents.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_billing_lines_customer_fk", columns: [t.customerId], foreignColumns: [customers.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_billing_lines_term_fk", columns: [t.termId], foreignColumns: [agreementTerms.id] }).onDelete("set null"),
  foreignKey({ name: "snow_billing_lines_stop_work_fk", columns: [t.stopWorkId], foreignColumns: [snowStopWork.id] }).onDelete("set null"),
  foreignKey({ name: "snow_billing_lines_stop_fk", columns: [t.stopId], foreignColumns: [snowRunStops.id] }).onDelete("set null"),
]);
export type SnowBillingLine = typeof snowBillingLines.$inferSelect;
export const snowBillingSettings = pgTable("snow_billing_settings", {
  companyId: varchar("company_id").primaryKey(),
  accumulationCheckCents: integer("accumulation_check_cents").notNull().default(7500),
  accumulationCheckDetail: text("accumulation_check_detail").notNull().default("Storm near the trigger depth; property checked and measured, no service needed"),
  accumulationCheckMemo: text("accumulation_check_memo").notNull().default("Accumulation check: our crew visited and measured the property during this storm. Snow depth was not confirmed to meet your contract's trigger at the time of the visit, so no plowing or shoveling was performed."),
  guideTolerancePct: integer("guide_tolerance_pct").notNull().default(20),
  updatedById: varchar("updated_by_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t: any) => [
  check("snow_billing_settings_guide_tolerance_check", sql`${t.guideTolerancePct} BETWEEN 5 AND 50`),
  check("snow_billing_settings_cents_check", sql`${t.accumulationCheckCents} >= 0`),
  foreignKey({ name: "snow_billing_settings_company_fk", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_billing_settings_updated_by_fk", columns: [t.updatedById], foreignColumns: [users.id] }).onDelete("set null"),
]);
export type SnowBillingSettings = typeof snowBillingSettings.$inferSelect;
export const weatherStationCache = pgTable("weather_station_cache", {
  lat4: numeric("lat4", { precision: 8, scale: 4 }).notNull(),
  lng4: numeric("lng4", { precision: 9, scale: 4 }).notNull(),
  stations: jsonb("stations").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
}, (t: any) => [
  primaryKey({ columns: [t.lat4, t.lng4], name: "weather_station_cache_pkey" }),
]);
export const snowStormWeather = pgTable("snow_storm_weather", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  snowEventId: varchar("snow_event_id").notNull(),
  customerId: varchar("customer_id").notNull(),
  lat: real("lat"),
  lng: real("lng"),
  obsStationId: text("obs_station_id"),
  obsStationName: text("obs_station_name"),
  obsDistanceMi: numeric("obs_distance_mi", { precision: 5, scale: 1, mode: "number" }),
  snowStationId: text("snow_station_id"),
  snowStationName: text("snow_station_name"),
  snowDistanceMi: numeric("snow_distance_mi", { precision: 5, scale: 1, mode: "number" }),
  snowfallIn: numeric("snowfall_in", { precision: 5, scale: 1, mode: "number" }),
  snowfallLowIn: numeric("snowfall_low_in", { precision: 5, scale: 1, mode: "number" }),
  snowfallHighIn: numeric("snowfall_high_in", { precision: 5, scale: 1, mode: "number" }),
  snowfallObserverCount: integer("snowfall_observer_count"),
  snowfallFlags: text("snowfall_flags").array().notNull().default(sql`'{}'::text[]`),
  snowfallStatus: text("snowfall_status").notNull().default("none_nearby"),
  snowStartedAt: timestamp("snow_started_at", { withTimezone: true }),
  snowEndedAt: timestamp("snow_ended_at", { withTimezone: true }),
  lowTempF: integer("low_temp_f"),
  peakGustMph: integer("peak_gust_mph"),
  refreeze: boolean("refreeze"),
  facts: jsonb("facts"),
  summaryText: text("summary_text"),
  generatedSummaryText: text("generated_summary_text"),
  summaryEdited: boolean("summary_edited").notNull().default(false),
  weatherUpdatedAfterEdit: boolean("weather_updated_after_edit").notNull().default(false),
  pendingSummaryText: text("pending_summary_text"),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t: any) => [
  unique("snow_storm_weather_event_customer_key").on(t.snowEventId, t.customerId),
  index("snow_storm_weather_company_event_idx").on(t.companyId, t.snowEventId),
  check("snow_storm_weather_snowfall_status_check", sql`${t.snowfallStatus} IN ('reported','trace','waiting','none_nearby')`),
  check("snow_storm_weather_error_code_check", sql`${t.errorCode} IS NULL OR ${t.errorCode} IN ('no_location','weather_failed')`),
  foreignKey({ name: "snow_storm_weather_company_fk", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_storm_weather_event_fk", columns: [t.snowEventId], foreignColumns: [snowEvents.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_storm_weather_customer_fk", columns: [t.customerId], foreignColumns: [customers.id] }).onDelete("cascade"),
]);
export type SnowStormWeather = typeof snowStormWeather.$inferSelect;
export const snowStormPhotos = pgTable("snow_storm_photos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull(),
  snowEventId: varchar("snow_event_id").notNull(),
  customerId: varchar("customer_id").notNull(),
  storageObjectPath: text("storage_object_path").notNull(),
  mimeType: text("mime_type").notNull().default("image/jpeg"),
  fileSize: integer("file_size").notNull(),
  originalFileName: text("original_file_name"),
  caption: text("caption"),
  takenAt: timestamp("taken_at", { withTimezone: true }).notNull().defaultNow(),
  uploadedById: varchar("uploaded_by_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t: any) => [
  unique("snow_storm_photos_event_customer_key").on(t.snowEventId, t.customerId),
  index("snow_storm_photos_company_event_idx").on(t.companyId, t.snowEventId),
  check("snow_storm_photos_mime_type_check", sql`${t.mimeType} = 'image/jpeg'`),
  check("snow_storm_photos_file_size_check", sql`${t.fileSize} > 0`),
  foreignKey({ name: "snow_storm_photos_company_id_fkey", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_storm_photos_snow_event_id_fkey", columns: [t.snowEventId], foreignColumns: [snowEvents.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_storm_photos_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_storm_photos_uploaded_by_id_fkey", columns: [t.uploadedById], foreignColumns: [users.id] }).onDelete("set null"),
]);
export type SnowStormPhoto = typeof snowStormPhotos.$inferSelect;
export const snowEventLog = pgTable("snow_event_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`), companyId: varchar("company_id").notNull(),
  snowEventId: varchar("snow_event_id").notNull(), at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  userId: varchar("user_id").notNull(), text: text("text").notNull(),
}, (t: any) => [
  index("snow_event_log_event_at_idx").on(t.companyId, t.snowEventId, t.at),
  foreignKey({ name: "snow_event_log_company_fk", columns: [t.companyId], foreignColumns: [companies.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_event_log_event_fk", columns: [t.companyId, t.snowEventId], foreignColumns: [snowEvents.companyId, snowEvents.id] }).onDelete("cascade"),
  foreignKey({ name: "snow_event_log_user_fk", columns: [t.userId], foreignColumns: [users.id] }),
]);

export const insertSnowEventSchema = createInsertSchema(snowEvents).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  snowRange: z.enum(SNOW_RANGES),
  timing: z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(["overnight", "daytime", "weekend"]).optional()),
  entryMode: z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(["run_sheets", "log"]).optional()),
  accumulationCheckScope: z.preprocess(v => v === "" || v === null ? undefined : v, z.enum(["unserviced", "all"]).optional()),
  status: z.enum(["draft", "ready", "locked"]).default("draft"),
});

export type InsertSnowEvent = z.infer<typeof insertSnowEventSchema>;
export type SnowEvent = typeof snowEvents.$inferSelect;

export const snowEventAttachments = pgTable("snow_event_attachments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  snowEventId: varchar("snow_event_id").notNull().references(() => snowEvents.id, { onDelete: "cascade" }),
  fileName: text("file_name").notNull(),
  fileUrl: text("file_url").notNull(),
  fileType: text("file_type"),
  fileSize: integer("file_size"),
  uploadedByUserId: varchar("uploaded_by_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertSnowEventAttachmentSchema = createInsertSchema(snowEventAttachments).omit({
  id: true,
  createdAt: true,
});

export type InsertSnowEventAttachment = z.infer<typeof insertSnowEventAttachmentSchema>;
export type SnowEventAttachment = typeof snowEventAttachments.$inferSelect;

export const snowEventPropertyImpacts = pgTable("snow_event_property_impacts", {
  runSheetManaged: boolean("run_sheet_managed").notNull().default(false),
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  snowEventId: varchar("snow_event_id").notNull().references(() => snowEvents.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  serviceTypes: text("service_types").array().notNull().default(sql`'{}'::text[]`),
  siteNotes: text("site_notes"),
  laborHours: text("labor_hours"),
  materialUsed: text("material_used"),
  billingStatus: text("billing_status").notNull().$type<"not_created" | "ticket_created" | "invoiced" | "paid">().default("not_created"),
  ticketId: varchar("ticket_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertSnowEventPropertyImpactSchema = createInsertSchema(snowEventPropertyImpacts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  serviceTypes: z.array(z.enum(SNOW_SERVICE_TYPES)).default([]),
  billingStatus: z.enum(["not_created", "ticket_created", "invoiced", "paid"]).default("not_created"),
});

export type InsertSnowEventPropertyImpact = z.infer<typeof insertSnowEventPropertyImpactSchema>;
export type SnowEventPropertyImpact = typeof snowEventPropertyImpacts.$inferSelect;

export type SnowEventWithDetails = SnowEvent & {
  billed?: boolean;
  propertyCount: number;
  ticketCount: number;
  createdByName: string;
};

export type SnowEventPropertyImpactWithCustomer = SnowEventPropertyImpact & {
  customerName: string;
};

export const EMAIL_TEMPLATE_CATEGORIES = ["transactional", "marketing", "system"] as const;
export const EMAIL_LOG_STATUSES = ["pending", "sent", "delivered", "bounced", "failed", "dropped"] as const;

export const emailTemplates = pgTable("email_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  subject: text("subject").notNull(),
  htmlBody: text("html_body").notNull(),
  textBody: text("text_body"),
  category: text("category").notNull().$type<"transactional" | "marketing" | "system">().default("transactional"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertEmailTemplateSchema = createInsertSchema(emailTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertEmailTemplate = z.infer<typeof insertEmailTemplateSchema>;
export type EmailTemplate = typeof emailTemplates.$inferSelect;

export const emailRules = pgTable("email_rules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(),
  templateId: varchar("template_id").notNull().references(() => emailTemplates.id, { onDelete: "cascade" }),
  conditionsJson: jsonb("conditions_json"),
  isEnabled: boolean("is_enabled").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertEmailRuleSchema = createInsertSchema(emailRules).omit({
  id: true,
  createdAt: true,
});

export type InsertEmailRule = z.infer<typeof insertEmailRuleSchema>;
export type EmailRule = typeof emailRules.$inferSelect;

export const emailLogs = pgTable("email_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").references(() => customers.id, { onDelete: "set null" }),
  ticketId: varchar("ticket_id").references(() => tickets.id, { onDelete: "set null" }),
  templateId: varchar("template_id").references(() => emailTemplates.id, { onDelete: "set null" }),
  toEmail: text("to_email").notNull(),
  subject: text("subject").notNull(),
  htmlBody: text("html_body"),
  status: text("status").notNull().$type<"pending" | "sent" | "delivered" | "bounced" | "failed" | "dropped">().default("pending"),
  providerMessageId: text("provider_message_id"),
  errorJson: jsonb("error_json"),
  sentById: varchar("sent_by_id").references(() => users.id, { onDelete: "set null" }),
  sentAt: timestamp("sent_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  emailLogsCompanyIdIdx: index("email_logs_company_id_idx").on(table.companyId),
  emailLogsCustomerIdIdx: index("email_logs_customer_id_idx").on(table.customerId),
  emailLogsTicketIdIdx: index("email_logs_ticket_id_idx").on(table.ticketId),
  emailLogsCompanyCreatedAtIdx: index("email_logs_company_created_at_idx").on(table.companyId, table.createdAt),
}));

export const insertEmailLogSchema = createInsertSchema(emailLogs).omit({
  id: true,
  createdAt: true,
});

export type InsertEmailLog = z.infer<typeof insertEmailLogSchema>;
export type EmailLog = typeof emailLogs.$inferSelect;

export type EmailLogWithDetails = Omit<EmailLog, "htmlBody"> & {
  htmlBody?: string | null;
  customerName?: string;
  ticketTitle?: string;
  templateName?: string;
};

// -------------------- PROPOSAL MAKER --------------------

export const proposals = pgTable("proposals", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  estimateId: varchar("estimate_id"),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  createdById: varchar("created_by_id").references(() => users.id, { onDelete: "set null" }),
  ticketId: varchar("ticket_id").references(() => tickets.id, { onDelete: "set null" }),
  title: varchar("title").notNull().default("Proposal"),
  proposalDate: varchar("proposal_date").notNull(),
  estimateNumber: varchar("estimate_number"),
  proposalNumber: varchar("proposal_number").notNull().unique(),
  scopeOfWork: text("scope_of_work").notNull().default(""),
  status: varchar("status").notNull().default("draft"),
  visualScopeSheetId: varchar("visual_scope_sheet_id").references(() => visualScopeSheets.id, { onDelete: "set null" }),
  /** @deprecated Dormant since Slice 4.3. Drop in a dedicated, reviewed migration once no unlinked draft proposal references a palette. */
  plantPaletteId: varchar("plant_palette_id"),
  includePlantSchedule: boolean("include_plant_schedule").notNull().default(true),
  includePlantPalette: boolean("include_plant_palette").notNull().default(true),
  paletteIntroText: text("palette_intro_text"),
  vsIncludeBase: boolean("vs_include_base").notNull().default(false),
  vsIncludeOverlay: boolean("vs_include_overlay").notNull().default(false),
  photoLayout: varchar("photo_layout").notNull().default("large"),
  coverSource: text("cover_source").notNull().default("none"),
  coverPhotoFileId: varchar("cover_photo_file_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  proposalsCompanyIdIdx: index("proposals_company_id_idx").on(table.companyId),
  proposalsCompanyEstimateIdx: index("proposals_company_estimate_idx").on(table.companyId, table.estimateId),
  proposalsCustomerIdIdx: index("proposals_customer_id_idx").on(table.customerId),
}));

export const insertProposalSchema = createInsertSchema(proposals).omit({
  id: true,
  createdAt: true,
}).extend({
  proposalNumber: z.string().optional(),
  coverSource: z.enum(["none", "photo", "visual_scope"]).optional(),
  coverPhotoFileId: z.string().min(1).nullable().optional(),
  includePlantSchedule: z.boolean().optional(),
  includePlantPalette: z.boolean().optional(),
  paletteIntroText: z.string().max(10000).nullable().optional(),
});

export type InsertProposal = z.infer<typeof insertProposalSchema>;
export type Proposal = typeof proposals.$inferSelect;

export const proposalFiles = pgTable("proposal_files", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  proposalId: varchar("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  fileType: varchar("file_type").notNull(),
  storageObjectPath: varchar("storage_object_path").notNull(),
  filename: varchar("filename").notNull(),
  mimeType: varchar("mime_type").notNull(),
  fileSize: integer("file_size").notNull(),
  caption: text("caption"),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertProposalFileSchema = createInsertSchema(proposalFiles).omit({
  id: true,
  createdAt: true,
});

export type InsertProposalFile = z.infer<typeof insertProposalFileSchema>;
export type ProposalFile = typeof proposalFiles.$inferSelect;

export const proposalVersions = pgTable("proposal_versions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  estimateVersionId: varchar("estimate_version_id"),
  proposalId: varchar("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  versionNumber: integer("version_number").notNull(),
  title: varchar("title").notNull(),
  proposalDate: varchar("proposal_date").notNull(),
  estimateNumber: varchar("estimate_number"),
  finalizedById: varchar("finalized_by_id").references(() => users.id, { onDelete: "set null" }),
  finalizedAt: timestamp("finalized_at").notNull().defaultNow(),
  pdfStoragePath: varchar("pdf_storage_path").notNull(),
  visualScopeSheetId: varchar("visual_scope_sheet_id"),
  visualScopeTitle: varchar("visual_scope_title"),
  visualScopeDate: varchar("visual_scope_date"),
  vsExportWidth: integer("vs_export_width"),
  vsIncludedBase: boolean("vs_included_base").notNull().default(false),
  vsIncludedOverlay: boolean("vs_included_overlay").notNull().default(false),
  vsFrozenAt: timestamp("vs_frozen_at"),
  vsCombinedPath: varchar("vs_combined_path"),
  vsBasePath: varchar("vs_base_path"),
  vsOverlayPath: varchar("vs_overlay_path"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  uniqueProposalVersion: unique().on(table.proposalId, table.versionNumber),
}));

export const insertProposalVersionSchema = createInsertSchema(proposalVersions).omit({
  id: true,
  createdAt: true,
  finalizedAt: true,
});

export type InsertProposalVersion = z.infer<typeof insertProposalVersionSchema>;
export type ProposalVersion = typeof proposalVersions.$inferSelect;

export type ProposalVersionWithUser = ProposalVersion & {
  finalizedByName: string | null;
};

export type ProposalPlantItem = {
  id: string;
  proposalId: string;
  companyId: string;
  plantCatalogItemId: string | null;
  nameSnapshot: string;
  botanicalSnapshot: string | null;
  sizeSnapshot: string | null;
  imageUrlSnapshot: string | null;
  imageStoragePathSnapshot: string | null;
  quantity: number;
  wholesaleCostSnapshot: string | null;
  notes: string | null;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type ProposalWithDetails = Proposal & {
  estimate?: import("../../../../lib/db/src/proposalContracts").ProposalEstimateSummary | null;
  customerName: string;
  ticketTitle?: string | null;
  files: ProposalFile[];
  versions: ProposalVersionWithUser[];
  visualScopeSheet?: VisualScopeSheetWithCustomer | null;
  plantItems: ProposalPlantItem[];
  plantPalette?: PlantPaletteWithItems | null;
};

// -------------------- CREW WORKSHEETS --------------------

export interface EquipmentItem {
  id: string;
  label: string;
  checked: boolean;
}

export interface MaterialItem {
  id: string;
  label: string;
  quantity: string;
  checked: boolean;
}

export const crewWorksheets = pgTable("crew_worksheets", {
  crewId: varchar("crew_id").references(() => crews.id, { onDelete: "set null" }),
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  createdById: varchar("created_by_id").references(() => users.id, { onDelete: "set null" }),
  ticketId: varchar("ticket_id").references(() => tickets.id, { onDelete: "set null" }),
  sourceProposalId: varchar("source_proposal_id").references(() => proposals.id, { onDelete: "set null" }),
  sourceProposalNumberSnapshot: varchar("source_proposal_number_snapshot"),
  sourceProposalTitleSnapshot: varchar("source_proposal_title_snapshot"),
  sourceEstimateId: varchar("source_estimate_id"),
  sourceEstimateVersionId: varchar("source_estimate_version_id"),
  sourceEstimateLabelSnapshot: text("source_estimate_label_snapshot"),
  sourceEstimateVersionNumberSnapshot: integer("source_estimate_version_number_snapshot"),
  estimateLinesSnapshot: jsonb("estimate_lines_snapshot"),
  worksheetNumber: varchar("worksheet_number").notNull(),
  title: varchar("title").notNull().default("Crew Worksheet"),
  worksheetDate: varchar("worksheet_date").notNull(),
  scopeOfWork: text("scope_of_work").notNull().default(""),
  status: varchar("status").notNull().default("draft"),
  visualScopeSheetId: varchar("visual_scope_sheet_id").references(() => visualScopeSheets.id, { onDelete: "set null" }),
  assignedCrewLeadId: varchar("assigned_crew_lead_id").references(() => users.id, { onDelete: "set null" }),
  crewLabel: varchar("crew_label"),
  scheduledDate: varchar("scheduled_date"),
  scheduledStartTime: varchar("scheduled_start_time"),
  estimatedHours: numeric("estimated_hours", { precision: 6, scale: 2 }),
  equipmentChecklist: jsonb("equipment_checklist").$type<EquipmentItem[]>().notNull().default(sql`'[]'::jsonb`),
  materialsChecklist: jsonb("materials_checklist").$type<MaterialItem[]>().notNull().default(sql`'[]'::jsonb`),
  crewNotes: text("crew_notes").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  crewWorksheetsCompanyIdIdx: index("crew_worksheets_company_id_idx").on(table.companyId),
  crewWorksheetsCustomerIdIdx: index("crew_worksheets_customer_id_idx").on(table.customerId),
  crewWorksheetsTicketIdIdx: index("crew_worksheets_ticket_id_idx").on(table.ticketId),
  crewWorksheetsSourceProposalIdIdx: index("crew_worksheets_source_proposal_id_idx").on(table.sourceProposalId),
  crewWorksheetsSourceEstimateIdIdx: index("crew_worksheets_source_estimate_idx").on(table.sourceEstimateId),
  crewWorksheetsSourceEstimateVersionIdx: index("crew_worksheets_source_estimate_version_idx").on(table.sourceEstimateVersionId),
  crewWorksheetsCompanyNumberKey: uniqueIndex("crew_worksheets_company_id_worksheet_number_key").on(table.companyId, table.worksheetNumber),
}));

export const insertCrewWorksheetSchema = createInsertSchema(crewWorksheets).omit({
  id: true,
  sourceEstimateId: true,
  sourceEstimateVersionId: true,
  sourceEstimateLabelSnapshot: true,
  sourceEstimateVersionNumberSnapshot: true,
  estimateLinesSnapshot: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  worksheetNumber: z.string().optional(),
});

export type InsertCrewWorksheet = z.infer<typeof insertCrewWorksheetSchema>;
export type CrewWorksheet = typeof crewWorksheets.$inferSelect;

export const crewWorksheetPhotos = pgTable("crew_worksheet_photos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  crewWorksheetId: varchar("crew_worksheet_id").notNull().references(() => crewWorksheets.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  storageObjectPath: varchar("storage_object_path").notNull(),
  filename: varchar("filename").notNull(),
  mimeType: varchar("mime_type").notNull(),
  fileSize: integer("file_size").notNull(),
  caption: text("caption"),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  crewWorksheetPhotosWorksheetIdx: index("crew_worksheet_photos_worksheet_id_idx").on(table.crewWorksheetId),
}));

export const insertCrewWorksheetPhotoSchema = createInsertSchema(crewWorksheetPhotos).omit({
  id: true,
  createdAt: true,
});

export type InsertCrewWorksheetPhoto = z.infer<typeof insertCrewWorksheetPhotoSchema>;
export type CrewWorksheetPhoto = typeof crewWorksheetPhotos.$inferSelect;

export const crewWorksheetVersions = pgTable("crew_worksheet_versions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  crewWorksheetId: varchar("crew_worksheet_id").notNull().references(() => crewWorksheets.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  versionNumber: integer("version_number").notNull(),
  title: varchar("title").notNull(),
  worksheetDate: varchar("worksheet_date").notNull(),
  finalizedById: varchar("finalized_by_id").references(() => users.id, { onDelete: "set null" }),
  finalizedAt: timestamp("finalized_at").notNull().defaultNow(),
  pdfStoragePath: varchar("pdf_storage_path").notNull(),
  visualScopeSheetId: varchar("visual_scope_sheet_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  uniqueCrewWorksheetVersion: unique().on(table.crewWorksheetId, table.versionNumber),
}));

export const insertCrewWorksheetVersionSchema = createInsertSchema(crewWorksheetVersions).omit({
  id: true,
  createdAt: true,
  finalizedAt: true,
});

export type InsertCrewWorksheetVersion = z.infer<typeof insertCrewWorksheetVersionSchema>;
export type CrewWorksheetVersion = typeof crewWorksheetVersions.$inferSelect;

export type CrewWorksheetVersionWithUser = CrewWorksheetVersion & {
  finalizedByName: string | null;
};

export type CrewWorksheetWithDetails = CrewWorksheet & {
  customerName: string;
  customerStreet?: string | null;
  customerCity?: string | null;
  customerState?: string | null;
  photos: CrewWorksheetPhoto[];
  versions: CrewWorksheetVersionWithUser[];
  visualScopeSheet?: VisualScopeSheetWithCustomer | null;
  assignedCrewLeadName?: string | null;
  sourceProposalNumber?: string | null;
  sourceProposalTitle?: string | null;
  sourceProposalDeleted?: boolean;
};

export const crewWorksheetNumberCounters = pgTable("crew_worksheet_number_counters", {
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  lastNumber: integer("last_number").notNull().default(0),
}, (table) => ({
  crewWorksheetCountersPk: unique("crew_worksheet_counters_pk").on(table.companyId, table.year),
}));

// Visual Scope Sheets
export const visualScopeSheets = pgTable("visual_scope_sheets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  createdById: varchar("created_by_id").references(() => users.id, { onDelete: "set null" }),
  title: varchar("title").notNull().default("Visual Scope"),
  scopeDate: varchar("scope_date").notNull(),
  status: varchar("status").notNull().default("draft"),
  baseImagePath: varchar("base_image_path"),
  baseImageFilename: varchar("base_image_filename"),
  baseImageMimeType: varchar("base_image_mime_type"),
  baseImageSize: integer("base_image_size"),
  markupData: jsonb("markup_data").$type<MarkupObject[]>().default(sql`'[]'::jsonb`),
  layerDefs: jsonb("layer_defs").$type<LayerDefinition[]>(),
  captureParams: jsonb("capture_params").$type<CaptureParams>(),
  isScaled: boolean("is_scaled").notNull().default(false),
  scaleSource: varchar("scale_source").$type<"mapbox" | "manual">(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertVisualScopeSheetSchema = createInsertSchema(visualScopeSheets).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertVisualScopeSheet = z.infer<typeof insertVisualScopeSheetSchema>;
export type VisualScopeSheet = typeof visualScopeSheets.$inferSelect;
export type VisualScopeSheetWithCustomer = VisualScopeSheet & {
  customerName: string;
  customerStreet?: string | null;
  customerCity?: string | null;
  customerState?: string | null;
};

export interface CaptureParams {
  centerLat: number;
  centerLng: number;
  zoom: number;
  bearing: number;
  pitch: number;
  widthUsed: number;
  capturedAt: string;
}

export const seasons = pgTable("seasons", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  startDate: date("start_date"),
  endDate: date("end_date"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table: any) => [
  unique("seasons_company_id_id_key").on(table.companyId, table.id),
]);

export const insertSeasonSchema = createInsertSchema(seasons).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  name: z.string().min(1).max(200),
  description: z.string().nullable().optional(),
  startDate: z.string().nullable().optional(),
  endDate: z.string().nullable().optional(),
});

export type InsertSeason = z.infer<typeof insertSeasonSchema>;
export type Season = typeof seasons.$inferSelect;

export const snowSeasonEquipment = pgTable("snow_season_equipment", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  seasonId: varchar("season_id").notNull(),
  name: text("name").notNull(),
  makeModel: text("make_model"),
  snowRole: text("snow_role").notNull(),
  ownership: text("ownership").notNull(),
  rentalVendor: text("rental_vendor"),
  rentalRate: text("rental_rate"),
  rentalFrom: date("rental_from"),
  rentalTo: date("rental_to"),
  subcontractorId: varchar("subcontractor_id"),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table: any) => [
  index("snow_season_equipment_company_season_idx").on(table.companyId, table.seasonId),
  foreignKey({ name: "snow_season_equipment_company_subcontractor_fkey", columns: [table.companyId, table.subcontractorId], foreignColumns: [subcontractors.companyId, subcontractors.id] }),
  check("snow_season_equipment_name_check", sql`length(trim(${table.name})) > 0`),
  check("snow_season_equipment_role_check", sql`${table.snowRole} IN ('plow_truck','shovel_truck','skid_loader','atv','snowblower','spreader')`),
  check("snow_season_equipment_ownership_check", sql`${table.ownership} IN ('rental','subcontractor')`),
  check("snow_season_equipment_dates_check", sql`${table.rentalFrom} IS NULL OR ${table.rentalTo} IS NULL OR ${table.rentalFrom} <= ${table.rentalTo}`),
  foreignKey({ name: "snow_season_equipment_company_season_fkey", columns: [table.companyId, table.seasonId], foreignColumns: [seasons.companyId, seasons.id] }).onDelete("cascade"),
]);
export type SnowSeasonEquipment = {
  id: string; companyId: string; seasonId: string; name: string; makeModel: string | null;
  snowRole: SnowRole; ownership: "rental" | "subcontractor"; rentalVendor: string | null;
  rentalRate: string | null; rentalFrom: string | null; rentalTo: string | null;
  subcontractorId: string | null; notes: string | null; createdAt: string; updatedAt: string;
};

// ─────────────────────────────────────────────────────────────────────────────
// Chemical Products Catalog
// ─────────────────────────────────────────────────────────────────────────────

export const chemicalProducts = pgTable("chemical_products", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  epaRegistrationNumber: text("epa_registration_number"),
  activeIngredient: text("active_ingredient"),
  targetPest: text("target_pest"),
  applicationRate: text("application_rate"),
  reEntryInterval: text("re_entry_interval"),
  mowingRestriction: text("mowing_restriction"),
  labelPdfStorageKey: text("label_pdf_storage_key"),
  signalWord: text("signal_word").$type<"caution" | "warning" | "danger" | "none">(),
  isOrganic: boolean("is_organic").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  defaultPostApplicationExpectation: text("default_post_application_expectation"),
  defaultPostApplicationWatering: text("default_post_application_watering"),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  manufacturer: text("manufacturer"),
  category: text("category").default(sql`'other'::text`),
  reentryIntervalHours: real("reentry_interval_hours"),
  wateringInstructions: text("watering_instructions"),
  mowingInstructions: text("mowing_instructions"),
  purposeDescription: text("purpose_description"),
  labelStorageKey: text("label_storage_key"),
  labelFilename: text("label_filename"),
  deletedAt: timestamp("deleted_at"),
}, (table) => ({
  chemicalProductsCompanyIdIdx: index("chemical_products_company_id_idx").on(table.companyId),
  chemicalProductsCompanyNameUniq: uniqueIndex("chemical_products_company_name_uniq").on(table.companyId, table.name),
}));

export const insertChemicalProductSchema = createInsertSchema(chemicalProducts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  signalWord: z.enum(["caution", "warning", "danger", "none"]).optional().nullable(),
  isOrganic: z.boolean().default(false),
  isActive: z.boolean().default(true),
  defaultPostApplicationExpectation: z.string().optional().nullable(),
  defaultPostApplicationWatering: z.string().optional().nullable(),
});

export type InsertChemicalProduct = z.infer<typeof insertChemicalProductSchema>;
export type ChemicalProduct = typeof chemicalProducts.$inferSelect;

export const chemicalNotificationTemplates = pgTable("chemical_notification_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  serviceType: text("service_type").notNull().default(sql`'custom'::text`),
  isDefault: boolean("is_default").notNull().default(false),
  preVisitSubject: text("pre_visit_subject").notNull().default(sql`''::text`),
  preVisitHtml: text("pre_visit_html").notNull().default(sql`''::text`),
  postVisitSubject: text("post_visit_subject").notNull().default(sql`''::text`),
  postVisitHtml: text("post_visit_html").notNull().default(sql`''::text`),
  defaultLabelPdfStorageKey: text("default_label_pdf_storage_key"),
  defaultLabelPdfFilename: text("default_label_pdf_filename"),
  productName: text("product_name"),
  activeIngredient: text("active_ingredient"),
  epaRegNumber: text("epa_reg_number"),
  purposeText: text("purpose_text"),
  reentryInterval: text("reentry_interval"),
  wateringInstructions: text("watering_instructions"),
  mowingInstructions: text("mowing_instructions"),
  postApplicationExpectation: text("post_application_expectation"),
  createdBy: varchar("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  chemNotifTemplatesCompanyIdx: index("chem_notif_templates_company_id_idx").on(table.companyId),
  chemNotifTemplatesNameCompanyUnique: unique("chem_notif_templates_name_company_unique").on(table.name, table.companyId),
}));

export const insertChemicalNotificationTemplateSchema = createInsertSchema(chemicalNotificationTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  name: z.string().min(1).max(200),
  serviceType: z.string().min(1).max(100),
  preVisitSubject: z.string().min(1),
  preVisitHtml: z.string().min(1),
  postVisitSubject: z.string().min(1),
  postVisitHtml: z.string().min(1),
  isDefault: z.boolean().default(false),
  createdBy: z.string().nullable().optional(),
  productName: z.string().nullable().optional(),
  activeIngredient: z.string().nullable().optional(),
  epaRegNumber: z.string().nullable().optional(),
  purposeText: z.string().nullable().optional(),
  reentryInterval: z.string().nullable().optional(),
  wateringInstructions: z.string().nullable().optional(),
  mowingInstructions: z.string().nullable().optional(),
  postApplicationExpectation: z.string().nullable().optional(),
});

export type InsertChemicalNotificationTemplate = z.infer<typeof insertChemicalNotificationTemplateSchema>;
export type ChemicalNotificationTemplate = typeof chemicalNotificationTemplates.$inferSelect;

export const campaigns = pgTable("campaigns", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  source: text("source").notNull().default("manual"),
  serviceKey: text("service_key"),
  roundMonth: date("round_month", { mode: "string" }),
  roundSeq: smallint("round_seq"),
  calendarEntryId: varchar("calendar_entry_id").references(() => serviceCalendar.id, { onDelete: "restrict" }),
  roundYear: smallint("round_year"),
  startedAt: timestamp("started_at"),
  startedById: varchar("started_by_id").references(() => users.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  description: text("description"),
  assignedToId: varchar("assigned_to_id").references(() => users.id, { onDelete: "set null" }),
  assignedToId2: varchar("assigned_to_id2").references(() => users.id, { onDelete: "set null" }),
  windowStart: date("window_start").notNull(),
  windowEnd: date("window_end").notNull(),
  category: text("category").$type<"general" | "chemical" | "irrigation" | "extra_billable">().notNull().default("general"),
  subtype: text("subtype").$type<"spring_turn_on" | "winterization" | "custom">(),
  status: text("status").$type<"active" | "completed" | "archived">().notNull().default("active"),
  seasonId: varchar("season_id").references(() => seasons.id, { onDelete: "set null" }),
  notificationTemplateId: varchar("notification_template_id").references(() => chemicalNotificationTemplates.id, { onDelete: "set null" }),
  createdById: varchar("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  campaignsCompanyIdIdx: index("campaigns_company_id_idx").on(table.companyId),
  companyIdentity: unique("campaigns_id_company_unique").on(table.id, table.companyId),
  calendarRound: uniqueIndex("campaigns_calendar_round_unique").on(table.companyId, table.calendarEntryId, table.roundYear).where(sql`${table.source} = 'contract'`),
  generatedIdentity: check(campaignIdentityCheckName, campaignIdentityCheckSql),
}));

export const insertCampaignSchema = createInsertSchema(campaigns).omit({
  id: true,
  source: true, serviceKey: true, roundMonth: true, roundSeq: true, calendarEntryId: true, roundYear: true,
  startedAt: true, startedById: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  source: z.never().optional(), serviceKey: z.never().optional(),
  roundMonth: z.never().optional(), roundSeq: z.never().optional(),
  calendarEntryId: z.never().optional(), roundYear: z.never().optional(),
  seasonId: z.string().nullable().optional(),
  notificationTemplateId: z.string().nullable().optional(),
});

export type InsertCampaign = z.infer<typeof insertCampaignSchema>;
export type Campaign = typeof campaigns.$inferSelect;

export const campaignItems = pgTable("campaign_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  campaignId: varchar("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  propertyId: varchar("property_id").references(() => customers.id, { onDelete: "set null" }),
  customerName: text("customer_name").notNull(),
  customerCity: text("customer_city").default(""),
  status: text("status").$type<"pending" | "completed" | "skipped">().notNull().default("pending"),
  notes: text("notes"),
  skipReason: text("skip_reason"),
  photos: text("photos").array().default(sql`'{}'::text[]`),
  completedById: varchar("completed_by_id").references(() => users.id, { onDelete: "set null" }),
  completedAt: timestamp("completed_at"),
  workflowStep: text("chem_workflow_step").$type<"pre_communication" | "work_in_progress" | "work_completed" | "post_communication">(),
  preCommSentAt: timestamp("chem_pre_sent_at"),
  preCommSentById: varchar("chem_pre_sent_by_id"),
  workCompletedAt: timestamp("chem_work_completed_at"),
  workCompletedById: varchar("chem_work_completed_by_id"),
  postCommSentAt: timestamp("chem_post_sent_at"),
  postCommSentById: varchar("chem_post_sent_by_id"),
  preCommEmailLogId: varchar("chem_pre_email_log_id").references(() => emailLogs.id, { onDelete: "set null" }),
  postCommEmailLogId: varchar("chem_post_email_log_id").references(() => emailLogs.id, { onDelete: "set null" }),
  weatherTemp: real("weather_temp"),
  weatherWindSpeed: real("weather_wind_speed"),
  weatherWindDirection: text("weather_wind_direction"),
  weatherHumidity: real("weather_humidity"),
  weatherConditions: text("weather_conditions"),
  weatherRecordedAt: timestamp("weather_recorded_at"),
  finishedWithoutComms: text("finished_without_comms").$type<"true" | "false">().default("false"),
  exceptionType: text("exception_type").$type<"weather_delayed" | "customer_declined" | "inaccessible_area" | "moved_to_next_visit" | "partial_completion" | "waiting_on_approval">(),
  servicePlanCategory: text("service_plan_category"),
  // Chemical visit scheduling fields
  targetDate: date("target_date"),
  backupDate: date("backup_date"),
  timeWindowStart: text("time_window_start"),
  timeWindowEnd: text("time_window_end"),
  // Chemical product assignment
  chemicalProductId: varchar("chemical_product_id"),
  applicatorUserId: varchar("applicator_user_id").references(() => users.id, { onDelete: "set null" }),
  wasBumpedToBackup: text("was_bumped_to_backup").default(sql`'false'::text`),
  // Completion fields
  labelBatchNumber: text("label_batch_number"),
  labelMixRatio: text("label_mix_ratio"),
  labelPdfOverrideKey: text("label_pdf_override_key"),
  actualAreasTreated: text("actual_areas_treated"),
  actualConditions: text("actual_conditions"),
  completionPhotoStorageKeys: text("completion_photo_storage_keys").array().default(sql`'{}'::text[]`).notNull(),
  completionNotes: text("completion_notes"),
  postApplicationExpectationOverride: text("post_application_expectation_override"),
  postApplicationWateringOverride: text("post_application_watering_override"),
  reEntryIntervalOverride: text("re_entry_interval_override"),
  mowingRestrictionOverride: text("mowing_restriction_override"),
  completionEmailSentAt: timestamp("completion_email_sent_at"),
  customTemplateVars: jsonb("custom_template_vars").$type<Record<string, string>>(),
  // Extra Billable campaign columns (Slice 1)
  assignedCampaignCrewId: varchar("assigned_campaign_crew_id"),
  crewPosition: integer("crew_position"),
  billingStatus: text("billing_status").$type<"not_created" | "ticket_created" | "invoiced" | "paid">().notNull().default("not_created"),
  ticketId: varchar("ticket_id"),
  estimatedAmount: numeric("estimated_amount", { precision: 10, scale: 2 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  labelOverrideStorageKey: text("label_override_storage_key"),
  labelOverrideFilename: text("label_override_filename"),
  purposeOverride: text("purpose_override"),
  reentryIntervalOverride: real("reentry_interval_override"),
  wateringInstructionsOverride: text("watering_instructions_override"),
  mowingInstructionsOverride: text("mowing_instructions_override"),
}, (table) => ({
  campaignItemsCampaignIdIdx: index("campaign_items_campaign_id_idx").on(table.campaignId),
  campaignItemsCompanyIdIdx: index("campaign_items_company_id_idx").on(table.companyId),
  campaignItemsCustomerIdIdx: index("campaign_items_customer_id_idx").on(table.customerId),
  campaignItemsPropertyIdIdx: index("campaign_items_property_id_idx").on(table.propertyId),
  crewPriority: index("campaign_items_crew_priority_idx").on(table.companyId, table.campaignId, table.assignedCampaignCrewId, table.crewPosition).where(sql`${table.status} = 'pending'`),
  companyIdentity: unique("campaign_items_id_company_unique").on(table.id, table.companyId),
  // Approved Publish stage one: restore the composite company FK after the
  // prerequisite unique keys reach production. Existing campaign/company FKs stay.
  // See docs/scheduling/reports/publish-foreign-key-stage-one.md.
}));

export const serviceCalendar = pgTable("service_calendar", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  serviceKey: text("service_key").notNull(),
  kind: text("kind").notNull(),
  position: smallint("position").notNull(),
  name: text("name").notNull(),
  customerLabel: text("customer_label"),
  opensMd: char("opens_md", { length: 5 }).notNull(),
  dueMd: char("due_md", { length: 5 }).notNull(),
  inStandard: boolean("in_standard").notNull().default(false),
  pattern: text("pattern"),
  includes: text("includes"),
  updatedById: varchar("updated_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t: any) => ({
  identity: unique("service_calendar_position_unique").on(t.companyId, t.serviceKey, t.kind, t.position),
  checklist: uniqueIndex("service_calendar_one_checklist").on(t.companyId, t.serviceKey).where(sql`${t.kind} = 'checklist'`),
  valid: check("service_calendar_valid_check", serviceCalendarCheckSql),
}));
export type ServiceCalendar = typeof serviceCalendar.$inferSelect;

export const campaignGenerationYears = pgTable("campaign_generation_years", {
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  year: smallint("year").notNull(),
  enabledById: varchar("enabled_by_id").references(() => users.id, { onDelete: "set null" }),
  enabledAt: timestamp("enabled_at").notNull().defaultNow(),
}, t => ({ pk: primaryKey({ columns: [t.companyId, t.year] }) }));
export type CampaignGenerationYear = typeof campaignGenerationYears.$inferSelect;

export const insertCampaignItemSchema = createInsertSchema(campaignItems).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  status: z.enum(["pending", "completed", "skipped"]).optional(),
  workflowStep: z.enum(["pre_communication", "work_in_progress", "work_completed", "post_communication"]).nullable().optional(),
  finishedWithoutComms: z.enum(["true", "false"]).nullable().optional(),
  weatherTemp: z.number().nullable().optional(),
  weatherWindSpeed: z.number().nullable().optional(),
  weatherWindDirection: z.number().nullable().optional(),
  weatherHumidity: z.number().nullable().optional(),
  weatherConditions: z.string().nullable().optional(),
  weatherRecordedAt: z.coerce.date().nullable().optional(),
  exceptionType: z.enum(["weather_delayed", "customer_declined", "inaccessible_area", "moved_to_next_visit", "partial_completion", "waiting_on_approval"]).nullable().optional(),
  targetDate: z.string().nullable().optional(),
  backupDate: z.string().nullable().optional(),
  timeWindowStart: z.string().nullable().optional(),
  timeWindowEnd: z.string().nullable().optional(),
  wasBumpedToBackup: z.boolean().default(false),
  chemicalProductId: z.string().nullable().optional(),
  applicatorUserId: z.string().nullable().optional(),
  labelPdfOverrideKey: z.string().nullable().optional(),
  labelOverrideFilename: z.string().nullable().optional(),
  purposeOverride: z.string().nullable().optional(),
  reentryIntervalOverride: z.number().nullable().optional(),
  wateringInstructionsOverride: z.string().nullable().optional(),
  mowingInstructionsOverride: z.string().nullable().optional(),
});

export type InsertCampaignItem = z.infer<typeof insertCampaignItemSchema>;
export type CampaignItem = typeof campaignItems.$inferSelect;

export const campaignChecklistTasks = pgTable("campaign_checklist_tasks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  campaignId: varchar("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  order: integer("order").notNull().default(0),
  label: text("label").notNull(),
});

export const insertCampaignChecklistTaskSchema = createInsertSchema(campaignChecklistTasks).omit({
  id: true,
});

export type InsertCampaignChecklistTask = z.infer<typeof insertCampaignChecklistTaskSchema>;
export type CampaignChecklistTask = typeof campaignChecklistTasks.$inferSelect;

export const campaignItemTaskCompletions = pgTable("campaign_item_task_completions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  campaignItemId: varchar("campaign_item_id").notNull().references(() => campaignItems.id, { onDelete: "cascade" }),
  campaignChecklistTaskId: varchar("campaign_checklist_task_id").notNull().references(() => campaignChecklistTasks.id, { onDelete: "cascade" }),
  completedById: varchar("completed_by_id").references(() => users.id, { onDelete: "set null" }),
  completedAt: timestamp("completed_at").notNull().defaultNow(),
});

export const insertCampaignItemTaskCompletionSchema = createInsertSchema(campaignItemTaskCompletions).omit({
  id: true,
});

export type InsertCampaignItemTaskCompletion = z.infer<typeof insertCampaignItemTaskCompletionSchema>;
export type CampaignItemTaskCompletion = typeof campaignItemTaskCompletions.$inferSelect;

export const campaignChecklistAuditLog = pgTable("campaign_checklist_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  campaignItemId: varchar("campaign_item_id").notNull().references(() => campaignItems.id, { onDelete: "cascade" }),
  campaignChecklistTaskId: varchar("campaign_checklist_task_id").notNull().references(() => campaignChecklistTasks.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  action: text("action").notNull().$type<"completed" | "uncompleted">(),
  timestamp: timestamp("timestamp").notNull().defaultNow(),
});

export const insertCampaignChecklistAuditLogSchema = createInsertSchema(campaignChecklistAuditLog).omit({
  id: true,
  timestamp: true,
}).extend({
  action: z.enum(["completed", "uncompleted"]),
});

export type InsertCampaignChecklistAuditLog = z.infer<typeof insertCampaignChecklistAuditLogSchema>;
export type CampaignChecklistAuditLog = typeof campaignChecklistAuditLog.$inferSelect;

export type CampaignChecklistAuditLogWithUser = CampaignChecklistAuditLog & {
  userName?: string;
  taskLabel?: string;
};

// Extra Billable Campaign Crews (Slice 1)
export const campaignCrews = pgTable("campaign_crews", {
  crewId: varchar("crew_id").references((): AnyPgColumn => crews.id, { onDelete: "set null" }),
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  campaignId: varchar("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  color: text("color").notNull().default("#2563eb"),
  displayOrder: integer("display_order").notNull().default(0),
  leaderUserId: varchar("leader_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  campaignCrewsCampaignIdx: index("campaign_crews_campaign_id_idx").on(table.campaignId),
  campaignCrewsCompanyIdx: index("campaign_crews_company_id_idx").on(table.companyId),
  standingCrewIdx: index("campaign_crews_crew_id_idx").on(table.crewId),
  campaignStandingUnique: uniqueIndex("campaign_crews_campaign_crew_unique").on(table.campaignId, table.crewId).where(sql`${table.crewId} IS NOT NULL`),
  campaignCrewsCampaignNameUnique: uniqueIndex("campaign_crews_campaign_name_unique").on(table.campaignId, table.name),
}));

export const insertCampaignCrewSchema = createInsertSchema(campaignCrews).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  crewId: z.string().min(1).nullable().optional(),
  name: z.string().min(1, "Crew name is required"),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Color must be a hex code").default("#2563eb"),
  leaderUserId: z.string().min(1, "Leader is required"),
});

export type InsertCampaignCrew = z.infer<typeof insertCampaignCrewSchema>;
export type CampaignCrew = typeof campaignCrews.$inferSelect;

export const campaignCrewMembers = pgTable("campaign_crew_members", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  campaignCrewId: varchar("campaign_crew_id").notNull().references(() => campaignCrews.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  campaignCrewMembersUnique: uniqueIndex("campaign_crew_members_crew_user_unique").on(table.campaignCrewId, table.userId),
  campaignCrewMembersCrewIdx: index("campaign_crew_members_crew_id_idx").on(table.campaignCrewId),
  campaignCrewMembersUserIdx: index("campaign_crew_members_user_id_idx").on(table.userId),
}));

export const insertCampaignCrewMemberSchema = createInsertSchema(campaignCrewMembers).omit({
  id: true,
  createdAt: true,
});

export type InsertCampaignCrewMember = z.infer<typeof insertCampaignCrewMemberSchema>;
export type CampaignCrewMember = typeof campaignCrewMembers.$inferSelect;

export type CampaignCrewWithMembers = CampaignCrew & {
  leaderName?: string;
  members: { userId: string; userName: string }[];
  itemCount: number;
  completedCount: number;
  photoCount: number;
};

export type CampaignWithProgress = Campaign & {
  totalItems: number;
  completedItems: number;
  skippedItems: number;
  assignedToName?: string;
  assignedToName2?: string;
  createdByName?: string;
  seasonName?: string;
};

// Communication Center Tables

export type CommunicationTemplateCategory =
  | "proposal_follow_up"
  | "irrigation_approval_request"
  | "service_update"
  | "chemical_notice"
  | "snow_event_notice"
  | "winter_watering"
  | "billing_reminder"
  | "general_outreach";

export const COMMUNICATION_TEMPLATE_CATEGORIES: CommunicationTemplateCategory[] = [
  "proposal_follow_up",
  "irrigation_approval_request",
  "service_update",
  "chemical_notice",
  "snow_event_notice",
  "winter_watering",
  "billing_reminder",
  "general_outreach",
];

export const COMMUNICATION_TEMPLATE_CATEGORY_LABELS: Record<CommunicationTemplateCategory, string> = {
  proposal_follow_up: "Proposal Follow-Up",
  irrigation_approval_request: "Irrigation Approval Request",
  service_update: "Service Update",
  chemical_notice: "Chemical Notice",
  snow_event_notice: "Snow Event Notice",
  winter_watering: "Winter Watering",
  billing_reminder: "Billing Reminder",
  general_outreach: "General Outreach",
};

export const communicationTemplates = pgTable("communication_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  category: text("category").notNull().$type<CommunicationTemplateCategory>().default("general_outreach"),
  type: text("type").notNull().$type<"email" | "sms" | "note" | "letter">(),
  subject: text("subject"),
  body: text("body").notNull(),
  description: text("description"),
  isActive: boolean("is_active").notNull().default(true),
  isArchived: boolean("is_archived").notNull().default(false),
  defaultCommunicationType: text("default_communication_type").$type<"email" | "sms" | "note" | "letter">(),
  createdById: varchar("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertCommunicationTemplateSchema = createInsertSchema(communicationTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  category: z.enum([
    "proposal_follow_up",
    "irrigation_approval_request",
    "service_update",
    "chemical_notice",
    "snow_event_notice",
    "winter_watering",
    "billing_reminder",
    "general_outreach",
  ]).default("general_outreach"),
  type: z.enum(["email", "sms", "note", "letter"]),
  isActive: z.boolean().default(true),
  isArchived: z.boolean().default(false),
  description: z.string().nullable().optional(),
  defaultCommunicationType: z.enum(["email", "sms", "note", "letter"]).nullable().optional(),
  createdById: z.string().nullable().optional(),
});

export type InsertCommunicationTemplate = z.infer<typeof insertCommunicationTemplateSchema>;
export type CommunicationTemplate = typeof communicationTemplates.$inferSelect;

// Communication Audit Log
export const communicationAuditLog = pgTable("communication_audit_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  communicationId: varchar("communication_id").references(() => communications.id, { onDelete: "set null" }),
  templateId: varchar("template_id").references(() => communicationTemplates.id, { onDelete: "set null" }),
  actionType: text("action_type").notNull().$type<"template_created" | "template_edited" | "template_archived" | "communication_sent" | "communication_deleted" | "communication_seed_cleared" | "scheduled_send_cancelled" | "automation_edited" | "automation_toggled">(),
  actionByUserId: varchar("action_by_user_id").references(() => users.id, { onDelete: "set null" }),
  actionDetails: jsonb("action_details"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertCommunicationAuditLogSchema = createInsertSchema(communicationAuditLog).omit({
  id: true,
  createdAt: true,
}).extend({
  actionType: z.enum(["template_created", "template_edited", "template_archived", "communication_sent", "communication_deleted", "communication_seed_cleared", "scheduled_send_cancelled", "automation_edited", "automation_toggled"]),
});

export type InsertCommunicationAuditLog = z.infer<typeof insertCommunicationAuditLogSchema>;
export type CommunicationAuditLog = typeof communicationAuditLog.$inferSelect;

export type CommunicationAuditLogWithUser = CommunicationAuditLog & {
  actionByUserName?: string | null;
};

// Communication Automation Rules
export const communicationAutomationRules = pgTable("communication_automation_rules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  triggerType: text("trigger_type").notNull().$type<"time_after_event" | "time_before_event" | "recurring">(),
  eventKey: text("event_key").$type<"proposal_created" | "work_order_closed" | "invoice_due_date" | "service_date">(),
  delayDays: integer("delay_days"),
  recurringIntervalDays: integer("recurring_interval_days"),
  templateId: varchar("template_id"),
  recipientScope: text("recipient_scope").notNull().$type<"primary_contact" | "all_contacts">().default("primary_contact"),
  autoSend: boolean("auto_send").notNull().default(false),
  isEnabled: boolean("is_enabled").notNull().default(true),
  lastRunAt: timestamp("last_run_at"),
  createdById: varchar("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertCommunicationAutomationRuleSchema = createInsertSchema(communicationAutomationRules).omit({
  id: true,
  createdAt: true,
}).extend({
  triggerType: z.enum(["time_after_event", "time_before_event", "recurring"]),
  eventKey: z.enum(["proposal_created", "work_order_closed", "invoice_due_date", "service_date"]).nullable().optional(),
  delayDays: z.number().int().min(0).nullable().optional(),
  recurringIntervalDays: z.number().int().min(1).nullable().optional(),
  recipientScope: z.enum(["primary_contact", "all_contacts"]).default("primary_contact"),
  autoSend: z.boolean().default(false),
  isEnabled: z.boolean().default(true),
  lastRunAt: z.coerce.date().nullable().optional(),
});

export type InsertCommunicationAutomationRule = z.infer<typeof insertCommunicationAutomationRuleSchema>;
export type CommunicationAutomationRule = typeof communicationAutomationRules.$inferSelect;
export type MarkupPoint = [number, number];
export type SymbolType = "tree" | "plant" | "boulder";
export type MarkupObjectType = "polygon" | "polyline" | "symbol" | "text" | "callout";
export type FillType = "solid" | "texture";
export type TextureScale = "small" | "medium" | "large";
export type StylePresetType = "area" | "line" | "symbol";

export interface StylePresetConfig {
  strokeColor?: string;
  fillColor?: string;
  strokeWidth?: number;
  dashStyle?: "solid" | "dashed" | "dotted";
  fillType?: FillType;
  textureId?: string;
  textureScale?: TextureScale;
  textureOpacity?: number;
  materialLabel?: string;
  symbolTypeId?: string;
  scale?: number;
  opacity?: number;
}

export const stylePresets = pgTable("style_presets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").references(() => companies.id, { onDelete: "cascade" }),
  type: text("type").notNull().$type<StylePresetType>(),
  name: text("name").notNull(),
  category: text("category").notNull().default("general"),
  styleConfig: jsonb("style_config").notNull().$type<StylePresetConfig>(),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertStylePresetSchema = createInsertSchema(stylePresets).omit({
  id: true,
  createdAt: true,
}).extend({
  type: z.enum(["area", "line", "symbol"]),
  name: z.string().min(1).max(100),
  category: z.string().default("general"),
  styleConfig: z.record(z.any()),
  isDefault: z.boolean().default(false),
  companyId: z.string().nullable().optional(),
});

export type InsertStylePreset = z.infer<typeof insertStylePresetSchema>;
export type StylePreset = typeof stylePresets.$inferSelect;

export const sheetTemplates = pgTable("sheet_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  layerVisibility: jsonb("layer_visibility").$type<Record<string, boolean>>().default(sql`'{}'::jsonb`),
  legendConfig: jsonb("legend_config").$type<Record<string, unknown>>().default(sql`'{}'::jsonb`),
  titleBlockFormat: jsonb("title_block_format").$type<Record<string, unknown>>().default(sql`'{}'::jsonb`),
  notesLayout: jsonb("notes_layout").$type<Record<string, unknown>>().default(sql`'{}'::jsonb`),
  defaultPresetIds: text("default_preset_ids").array().default(sql`'{}'::text[]`),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertSheetTemplateSchema = createInsertSchema(sheetTemplates).omit({
  id: true,
  createdAt: true,
}).extend({
  name: z.string().min(1).max(100),
  layerVisibility: z.record(z.boolean()).optional(),
  legendConfig: z.record(z.any()).optional(),
  titleBlockFormat: z.record(z.any()).optional(),
  notesLayout: z.record(z.any()).optional(),
  defaultPresetIds: z.array(z.string()).default([]),
});

export type InsertSheetTemplate = z.infer<typeof insertSheetTemplateSchema>;
export type SheetTemplate = typeof sheetTemplates.$inferSelect;

export interface MarkupObject {
  id: string;
  type: MarkupObjectType;
  points: MarkupPoint[];
  symbolType?: SymbolType;
  symbolTypeId?: string;
  scale?: number;
  rotation?: number;
  label?: string;
  showLabel?: boolean;
  note?: string;
  strokeColor: string;
  fillColor: string;
  strokeWidth: number;
  opacity?: number;
  fillOpacity?: number;
  dashStyle?: "solid" | "dashed" | "dotted";
  closed?: boolean;
  fontSize?: number;
  symbolSize?: number;
  createdAt: string;
  zIndex?: number;
  locked?: boolean;
  fillType?: FillType;
  textureId?: string;
  textureScale?: TextureScale;
  textureOpacity?: number;
  materialLabel?: string;
  legendWorthy?: boolean;
  legendStyleId?: string;
  legendStyleLabel?: string;
  layerId?: string;
  name?: string;
  calloutNumber?: number;
  textAlign?: "left" | "center" | "right";
  areaSqFt?: number;
  lengthFt?: number;
  showMeasurementLabel?: boolean;
  presetId?: string;
  groupId?: string;
}

export interface SheetMetadata {
  sheetTitle?: string;
  propertyName?: string;
  sheetDate?: string;
  projectName?: string;
  companyName?: string;
  notesContent?: string;
  notesVisible?: boolean;
  layoutType?: "proposal_exhibit" | "scope_plan" | "internal_planning";
  titleBlockPosition?: MarkupPoint;
  titleBlockVisible?: boolean;
  notesBlockPosition?: MarkupPoint;
  notesBlockVisible?: boolean;
}

export interface MarkupLayer {
  id: string;
  name: string;
  locked: boolean;
  visible: boolean;
  objects: MarkupObject[];
}

export interface MarkupDocument {
  version: 2;
  layers: MarkupLayer[];
  sheetMeta?: SheetMetadata;
}

export type MarkupData = MarkupObject[] | MarkupDocument;

function normalizeMarkupObject(obj: unknown): MarkupObject {
  const o = (obj && typeof obj === "object" ? obj : {}) as Record<string, unknown>;
  const fillType: FillType = o.fillType === "texture" ? "texture" : "solid";
  return {
    id: typeof o.id === "string" && o.id.length > 0 ? o.id : Math.random().toString(36).slice(2, 10),
    type: (o.type as MarkupObject["type"]) ?? "polygon",
    points: Array.isArray(o.points) ? (o.points as MarkupPoint[]) : [],
    strokeColor: typeof o.strokeColor === "string" ? o.strokeColor : "#1a4d1a",
    fillColor: typeof o.fillColor === "string" ? o.fillColor : "none",
    strokeWidth: typeof o.strokeWidth === "number" ? o.strokeWidth : 2,
    createdAt: typeof o.createdAt === "string" ? o.createdAt : new Date().toISOString(),
    rotation: typeof o.rotation === "number" ? o.rotation : 0,
    zIndex: typeof o.zIndex === "number" ? o.zIndex : 0,
    locked: typeof o.locked === "boolean" ? o.locked : false,
    label: typeof o.label === "string" ? o.label : undefined,
    symbolType: typeof o.symbolType === "string" ? (o.symbolType as MarkupObject["symbolType"]) : undefined,
    fillType,
    textureId: typeof o.textureId === "string" ? o.textureId : undefined,
    textureScale: (o.textureScale === "small" || o.textureScale === "medium" || o.textureScale === "large")
      ? (o.textureScale as TextureScale)
      : "medium",
    textureOpacity: typeof o.textureOpacity === "number" ? o.textureOpacity : 0.85,
    materialLabel: typeof o.materialLabel === "string" ? o.materialLabel : undefined,
    layerId: typeof o.layerId === "string" ? o.layerId : undefined,
    name: typeof o.name === "string" ? o.name : undefined,
    calloutNumber: typeof o.calloutNumber === "number" ? o.calloutNumber : undefined,
    textAlign: (o.textAlign === "left" || o.textAlign === "center" || o.textAlign === "right") ? o.textAlign : undefined,
    fontSize: typeof o.fontSize === "number" ? o.fontSize : undefined,
    areaSqFt: typeof o.areaSqFt === "number" ? o.areaSqFt : undefined,
    lengthFt: typeof o.lengthFt === "number" ? o.lengthFt : undefined,
    showMeasurementLabel: typeof o.showMeasurementLabel === "boolean" ? o.showMeasurementLabel : undefined,
    groupId: typeof o.groupId === "string" ? o.groupId : undefined,
  };
}

function normalizeSheetMeta(meta: unknown): SheetMetadata {
  const m = (meta && typeof meta === "object" ? meta : {}) as Record<string, unknown>;
  return {
    sheetTitle: typeof m.sheetTitle === "string" ? m.sheetTitle : undefined,
    propertyName: typeof m.propertyName === "string" ? m.propertyName : undefined,
    sheetDate: typeof m.sheetDate === "string" ? m.sheetDate : undefined,
    projectName: typeof m.projectName === "string" ? m.projectName : undefined,
    companyName: typeof m.companyName === "string" ? m.companyName : undefined,
    notesContent: typeof m.notesContent === "string" ? m.notesContent : undefined,
    notesVisible: typeof m.notesVisible === "boolean" ? m.notesVisible : true,
    layoutType: (m.layoutType === "proposal_exhibit" || m.layoutType === "scope_plan" || m.layoutType === "internal_planning") ? m.layoutType : undefined,
    titleBlockPosition: Array.isArray(m.titleBlockPosition) ? m.titleBlockPosition as MarkupPoint : undefined,
    titleBlockVisible: typeof m.titleBlockVisible === "boolean" ? m.titleBlockVisible : true,
    notesBlockPosition: Array.isArray(m.notesBlockPosition) ? m.notesBlockPosition as MarkupPoint : undefined,
    notesBlockVisible: typeof m.notesBlockVisible === "boolean" ? m.notesBlockVisible : true,
  };
}

function normalizeMarkupLayer(layer: unknown, fallbackId: string): MarkupLayer {
  const l = (layer && typeof layer === "object" ? layer : {}) as Record<string, unknown>
  const rawObjs = Array.isArray(l.objects) ? l.objects : []
  return {
    id: typeof l.id === "string" ? l.id : fallbackId,
    name: typeof l.name === "string" ? l.name : "Annotations",
    locked: typeof l.locked === "boolean" ? l.locked : false,
    visible: typeof l.visible === "boolean" ? l.visible : true,
    objects: rawObjs.map(normalizeMarkupObject),
  };
}

export function parseMarkupData(data: unknown): MarkupDocument {
  const defaultLayer: MarkupLayer = { id: "annotations", name: "Annotations", locked: false, visible: true, objects: [] };
  if (!data) {
    return { version: 2, layers: [defaultLayer] };
  }
  if (typeof data === "object" && !Array.isArray(data)) {
    const d = data as Record<string, unknown>;
    if (d.version !== 2 && !Array.isArray(d.layers)) {
      return { version: 2, layers: [defaultLayer] };
    }
    const rawLayers = Array.isArray(d.layers) ? d.layers : [defaultLayer];
    return {
      version: 2,
      layers: rawLayers.length > 0
        ? rawLayers.map((l, i) => normalizeMarkupLayer(l, i === 0 ? "annotations" : `layer-${i}`))
        : [defaultLayer],
      sheetMeta: d.sheetMeta ? normalizeSheetMeta(d.sheetMeta) : undefined,
    };
  }
  if (Array.isArray(data)) {
    return {
      version: 2,
      layers: [{ ...defaultLayer, objects: (data as unknown[]).map(normalizeMarkupObject) }],
    };
  }
  return { version: 2, layers: [defaultLayer] };
}

export function flattenMarkupObjects(data: unknown): MarkupObject[] {
  const doc = parseMarkupData(data);
  return doc.layers
    .filter(l => l.visible)
    .flatMap(l => l.objects)
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
}

// Legend System (Slice 6)
export type LegendEntryKind = "material" | "symbol" | "line";
export type LegendPosition = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export type LegendMode = "compact" | "expanded";

export interface LegendEntry {
  id: string; // e.g. "material:bark_mulch", "symbol:tree", "line:style1"
  kind: LegendEntryKind;
  label: string;
  color?: string;
  textureId?: string;
  symbolType?: SymbolType;
  lineStyleId?: string;
  count?: number;
}

export interface LegendState {
  enabled: boolean;
  position: LegendPosition;
  mode: LegendMode;
  title: string;
  showMaterialsGroup: boolean;
  showSymbolsGroup: boolean;
  showLinesGroup: boolean;
  showSymbolCounts: boolean;
  hiddenEntryIds: string[];
  customLabels: Record<string, string>;
  entryOrder: string[];
}

export interface LayerDefinition {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  order: number;
}

export const SYSTEM_LAYERS: LayerDefinition[] = [
  { id: "base-image", name: "Base Image", visible: true, locked: true, order: 0 },
  { id: "areas", name: "Areas", visible: true, locked: false, order: 1 },
  { id: "lines", name: "Lines", visible: true, locked: false, order: 2 },
  { id: "symbols", name: "Symbols", visible: true, locked: false, order: 3 },
  { id: "text-callouts", name: "Text / Callouts", visible: true, locked: false, order: 4 },
  { id: "legend", name: "Legend", visible: true, locked: false, order: 5 },
  { id: "notes", name: "Notes", visible: true, locked: false, order: 6 },
];

export function getDefaultLayerForType(type: MarkupObjectType): string {
  switch (type) {
    case "polygon": return "areas";
    case "polyline": return "lines";
    case "symbol": return "symbols";
    case "text": return "text-callouts";
    default: return "areas";
  }
}
// ─────────────────────────────────────────────────────────────────────────────
// Email Tracking Tables (Slice 1)
// ─────────────────────────────────────────────────────────────────────────────

export const mailboxAccounts = pgTable("mailbox_accounts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  emailAddress: text("email_address").notNull(),
  displayName: text("display_name").notNull(),
  accountType: text("account_type").notNull().$type<"personal" | "shared">().default("personal"),
  ownerUserId: varchar("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  description: text("description"),
  isActive: boolean("is_active").notNull().default(true),
  syncStatus: text("sync_status").notNull().$type<"not_connected" | "connected" | "error">().default("not_connected"),
  syncEnabled: boolean("sync_enabled").notNull().default(false),
  lastSyncedAt: timestamp("last_synced_at"),
  oauthProvider: text("oauth_provider"),
  oauthTokenJson: jsonb("oauth_token_json"),
  gmailHistoryId: text("gmail_history_id"),
  gmailSentHistoryId: text("gmail_sent_history_id"),
  syncIntervalMinutes: integer("sync_interval_minutes").notNull().default(2),
  syncErrorCount: integer("sync_error_count").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  mailboxAccountsCompanyEmailUnique: unique().on(table.companyId, table.emailAddress),
}));

export const insertMailboxAccountSchema = createInsertSchema(mailboxAccounts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  accountType: z.enum(["personal", "shared"]).default("personal"),
  syncStatus: z.enum(["not_connected", "connected", "error"]).default("not_connected"),
  ownerUserId: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  syncEnabled: z.boolean().default(false),
  lastSyncedAt: z.coerce.date().nullable().optional(),
  oauthProvider: z.string().nullable().optional(),
  oauthTokenJson: z.any().optional(),
  gmailHistoryId: z.string().nullable().optional(),
  gmailSentHistoryId: z.string().nullable().optional(),
  syncIntervalMinutes: z.number().int().min(1).default(2),
  syncErrorCount: z.number().int().min(0).default(0),
});

export type InsertMailboxAccount = z.infer<typeof insertMailboxAccountSchema>;
export type MailboxAccount = typeof mailboxAccounts.$inferSelect;

// ─────────────────────────────────────────────────────────────────────────────
// Mailbox Sync Runs (Slice 3)
// ─────────────────────────────────────────────────────────────────────────────

export const mailboxSyncRuns = pgTable("mailbox_sync_runs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  mailboxAccountId: varchar("mailbox_account_id").notNull().references(() => mailboxAccounts.id, { onDelete: "cascade" }),
  startedAt: timestamp("started_at").notNull().defaultNow(),
  finishedAt: timestamp("finished_at"),
  status: text("status").notNull().$type<"running" | "success" | "partial" | "error">().default("running"),
  messagesFetched: integer("messages_fetched").notNull().default(0),
  messagesRouted: integer("messages_routed").notNull().default(0),
  messagesUnsorted: integer("messages_unsorted").notNull().default(0),
  messagesDiscarded: integer("messages_discarded").notNull().default(0),
  messagesDeduped: integer("messages_deduped").notNull().default(0),
  sentMessagesFetched: integer("sent_messages_fetched").notNull().default(0),
  sentMessagesRouted: integer("sent_messages_routed").notNull().default(0),
  sentMessagesDeduped: integer("sent_messages_deduped").notNull().default(0),
  sentMessagesUnsorted: integer("sent_messages_unsorted").notNull().default(0),
  sentMessagesDiscarded: integer("sent_messages_discarded").notNull().default(0),
  errorMessage: text("error_message"),
  syncMethod: text("sync_method").$type<"history" | "timestamp">(),
  historyIdBefore: text("history_id_before"),
  historyIdAfter: text("history_id_after"),
}, (table) => ({
  mailboxSyncRunsMailboxStartedIdx: index("mailbox_sync_runs_mailbox_started_idx").on(table.mailboxAccountId, table.startedAt),
}));

export const insertMailboxSyncRunSchema = createInsertSchema(mailboxSyncRuns).omit({
  id: true,
  startedAt: true,
}).extend({
  status: z.enum(["running", "success", "partial", "error"]).default("running"),
  syncMethod: z.enum(["history", "timestamp"]).nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  historyIdBefore: z.string().nullable().optional(),
  historyIdAfter: z.string().nullable().optional(),
});

export type InsertMailboxSyncRun = z.infer<typeof insertMailboxSyncRunSchema>;
export type MailboxSyncRun = typeof mailboxSyncRuns.$inferSelect;

export const unsortedEmails = pgTable("unsorted_emails", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  mailboxAccountId: varchar("mailbox_account_id").references(() => mailboxAccounts.id, { onDelete: "set null" }),
  fromAddress: text("from_address").notNull(),
  fromName: text("from_name"),
  toAddresses: text("to_addresses").array().default(sql`'{}'::text[]`),
  subject: text("subject").notNull(),
  bodyText: text("body_text"),
  bodyHtml: text("body_html"),
  receivedAt: timestamp("received_at").notNull(),
  providerMessageId: text("provider_message_id"),
  providerThreadId: text("provider_thread_id"),
  direction: text("direction").notNull().$type<"inbound" | "outbound">().default("inbound"),
  status: text("status").notNull().$type<"pending" | "routed" | "archived" | "spam">().default("pending"),
  assignedToUserId: varchar("assigned_to_user_id").references(() => users.id, { onDelete: "set null" }),
  resolvedToCommunicationId: varchar("resolved_to_communication_id"),
  resolvedByUserId: varchar("resolved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at"),
  candidateCustomerIds: text("candidate_customer_ids").array().default(sql`'{}'::text[]`),
  routingNotes: text("routing_notes"),
  attachmentsJson: jsonb("attachments_json").default(sql`'[]'::jsonb`),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  unsortedEmailsCompanyIdIdx: index("unsorted_emails_company_id_idx").on(table.companyId),
}));

export const insertUnsortedEmailSchema = createInsertSchema(unsortedEmails).omit({
  id: true,
  createdAt: true,
}).extend({
  direction: z.enum(["inbound", "outbound"]).default("inbound"),
  status: z.enum(["pending", "routed", "archived", "spam"]).default("pending"),
  toAddresses: z.array(z.string()).default([]),
  candidateCustomerIds: z.array(z.string()).default([]),
  mailboxAccountId: z.string().nullable().optional(),
  fromName: z.string().nullable().optional(),
  bodyText: z.string().nullable().optional(),
  bodyHtml: z.string().nullable().optional(),
  providerMessageId: z.string().nullable().optional(),
  providerThreadId: z.string().nullable().optional(),
  assignedToUserId: z.string().nullable().optional(),
  resolvedToCommunicationId: z.string().nullable().optional(),
  resolvedByUserId: z.string().nullable().optional(),
  resolvedAt: z.coerce.date().nullable().optional(),
  routingNotes: z.string().nullable().optional(),
});

export type InsertUnsortedEmail = z.infer<typeof insertUnsortedEmailSchema>;
export type UnsortedEmail = typeof unsortedEmails.$inferSelect;

// ─────────────────────────────────────────────────────────────────────────────
// Communication Center Tables
// ─────────────────────────────────────────────────────────────────────────────

export const communicationThreads = pgTable("communication_threads", {
  id: text("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: text("customer_id"),
  subjectRoot: text("subject_root").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertCommunicationThreadSchema = createInsertSchema(communicationThreads).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertCommunicationThread = z.infer<typeof insertCommunicationThreadSchema>;
export type CommunicationThread = typeof communicationThreads.$inferSelect;


export const communications = pgTable("communications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").references(() => customers.id, { onDelete: "set null" }),
  contactId: varchar("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  sentById: varchar("sent_by_id").references(() => users.id, { onDelete: "set null" }),
  templateId: varchar("template_id").references(() => communicationTemplates.id, { onDelete: "set null" }),
  threadId: varchar("thread_id").references(() => communicationThreads.id, { onDelete: "set null" }),
  inReplyTo: varchar("in_reply_to"),
  type: text("type").notNull().$type<"email" | "sms" | "note" | "letter">(),
  direction: text("direction").notNull().$type<"outbound" | "inbound">().default("outbound"),
  status: text("status").notNull().$type<"draft" | "sent" | "scheduled" | "failed">().default("draft"),
  subject: text("subject"),
  body: text("body").notNull(),
  internalNotes: text("internal_notes"),
  scheduledFor: timestamp("scheduled_for"),
  scheduledAt: timestamp("scheduled_at"),
  sentAt: timestamp("sent_at"),
  followUpDueAt: timestamp("follow_up_due_at"),
  followUpStatus: text("follow_up_status").$type<"none" | "open" | "done" | "snoozed">().default("none").notNull(),
  deliveryProvider: text("delivery_provider"),
  providerMessageId: text("provider_message_id"),
  deliveryStatus: text("delivery_status").$type<"pending" | "sent" | "failed">().notNull().default(sql`'pending'::text`),
  failureReason: text("failure_reason"),
  recipientEmail: text("recipient_email"),
  parentCommunicationId: varchar("parent_communication_id").references((): AnyPgColumn => communications.id, { onDelete: "set null" }),
  mailboxAccountId: varchar("mailbox_account_id").references(() => mailboxAccounts.id, { onDelete: "set null" }),
  bodyText: text("body_text"),
  bodyHtml: text("body_html"),
  fromAddress: text("from_address"),
  fromName: text("from_name"),
  toAddresses: text("to_addresses").array().default(sql`'{}'::text[]`),
  ccAddresses: text("cc_addresses").array().default(sql`'{}'::text[]`),
  bccAddresses: text("bcc_addresses").array().default(sql`'{}'::text[]`),
  receivedAt: timestamp("received_at"),
  providerThreadId: text("provider_thread_id"),
  routingMethod: text("routing_method").$type<"manual" | "email_match" | "thread_match" | "content_match" | "llm" | "company_documents" | "estimate_email" | "invoice_email" | "statement_email">(),
  routingConfidence: real("routing_confidence"),
  attachmentsJson: jsonb("attachments_json").default(sql`'[]'::jsonb`),
  automationRuleId: varchar("automation_rule_id"),
  automationRuleName: text("automation_rule_name"),
  automationSourceRecordType: text("automation_source_record_type"),
  automationSourceRecordId: varchar("automation_source_record_id"),
  deletedAt: timestamp("deleted_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  customerName: text("customer_name"),
  contactName: text("contact_name"),
  sentByName: text("sent_by_name"),
}, (table) => ({
  communicationsCompanyIdIdx: index("communications_company_id_idx").on(table.companyId),
  communicationsCustomerIdIdx: index("communications_customer_id_idx").on(table.customerId),
  communicationsStatusIdx: index("communications_status_idx").on(table.status),
  communicationsSentByIdIdx: index("communications_sent_by_id_idx").on(table.sentById),
  communicationsFollowUpStatusIdx: index("communications_follow_up_status_idx").on(table.followUpStatus),
  communicationsCompanyCreatedAtIdx: index("communications_company_created_at_idx").on(table.companyId, table.createdAt),
  communicationsDeletedAtIdx: index("communications_deleted_at_idx").on(table.deletedAt),
}));

export const insertCommunicationSchema = createInsertSchema(communications).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  type: z.enum(["email", "sms", "note", "letter"]).default("email"),
  direction: z.enum(["outbound", "inbound"]).default("outbound"),
  status: z.enum(["draft", "sent", "scheduled", "failed"]).default("draft"),
  subject: z.string().nullable().optional(),
  threadId: z.string().nullable().optional(),
  inReplyTo: z.string().nullable().optional(),
  parentCommunicationId: z.string().nullable().optional(),
  contactId: z.string().nullable().optional(),
  customerId: z.string().nullable().optional(),
  sentById: z.string().nullable().optional(),
  templateId: z.string().nullable().optional(),
  internalNotes: z.string().nullable().optional(),
  scheduledFor: z.coerce.date().nullable().optional(),
  scheduledAt: z.coerce.date().nullable().optional(),
  sentAt: z.coerce.date().nullable().optional(),
  followUpDueAt: z.coerce.date().nullable().optional(),
  followUpStatus: z.enum(["none", "open", "done", "snoozed"]).default("none"),
  deliveryProvider: z.string().nullable().optional(),
  providerMessageId: z.string().nullable().optional(),
  deliveryStatus: z.enum(["pending", "sent", "failed"]).nullable().optional(),
  failureReason: z.string().nullable().optional(),
  recipientEmail: z.string().nullable().optional(),
  mailboxAccountId: z.string().nullable().optional(),
  bodyText: z.string().nullable().optional(),
  bodyHtml: z.string().nullable().optional(),
  fromAddress: z.string().nullable().optional(),
  fromName: z.string().nullable().optional(),
  toAddresses: z.array(z.string()).default([]),
  ccAddresses: z.array(z.string()).default([]),
  bccAddresses: z.array(z.string()).default([]),
  receivedAt: z.coerce.date().nullable().optional(),
  providerThreadId: z.string().nullable().optional(),
  routingMethod: z.enum(["manual", "email_match", "thread_match", "content_match", "llm"]).nullable().optional(),
  routingConfidence: z.number().min(0).max(1).nullable().optional(),
  attachmentsJson: z.any().optional(),
});

export type InsertCommunication = z.infer<typeof insertCommunicationSchema>;
export type Communication = typeof communications.$inferSelect;

export const communicationLinks = pgTable("communication_links", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  communicationId: varchar("communication_id").notNull().references(() => communications.id, { onDelete: "cascade" }),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  linkedType: text("linked_type").notNull().$type<"ticket" | "contract" | "proposal" | "equipment_ticket" | "snow_event">(),
  linkedId: varchar("linked_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertCommunicationLinkSchema = createInsertSchema(communicationLinks).omit({
  id: true,
  createdAt: true,
}).extend({
  linkedType: z.enum(["ticket", "contract", "proposal", "equipment_ticket", "snow_event"]),
});

export type InsertCommunicationLink = z.infer<typeof insertCommunicationLinkSchema>;
export type CommunicationLink = typeof communicationLinks.$inferSelect;

export type CommunicationWithDetails = Communication & {
  customerName?: string | null;
  contactName?: string | null;
  sentByName?: string | null;
  createdByName?: string | null;
  templateName?: string | null;
  isOverdue?: boolean;
  replyCount?: number;
  threadSubjectRoot?: string;
  scheduledFor?: Date | string | null;
  followUpDueAt?: Date | string | null;
  followUpStatus?: string | null;
  wasManuallySorted?: boolean;
  manuallySortedByName?: string | null;
};

export interface CommunicationAnalytics {
  totalSentPeriod: number;
  totalSentThisWeek: number;
  totalSentThisMonth: number;
  draftsCount: number;
  overdueFollowUpsCount: number;
  sentByType: { type: string; count: number }[];
  sentByStaff: { userId: string; userName: string; count: number }[];
  topCustomers: { customerId: string; customerName: string; count: number }[];
  topTemplates: { templateId: string; templateName: string; count: number }[];
}

export type CommunicationThreadWithMessages = CommunicationThread & {
  messages: CommunicationWithDetails[];
  latestActivity?: Date;
  messageCount: number;
};

// Service Plan Layer Tables

export const SERVICE_PLAN_CATEGORIES = [
  "mowing",
  "pet_station",
  "chemical",
  "shrub_trimming",
  "ornamental_grass",
  "aeration",
  "cleanups",
  "tree_pruning",
  "irrigation_open",
  "irrigation_close",
  "irrigation_winterization",
  "snow_removal",
  "other",
] as const;
export type ServicePlanCategory = typeof SERVICE_PLAN_CATEGORIES[number];

export const SERVICE_PLAN_CATEGORY_LABELS: Record<ServicePlanCategory, string> = {
  mowing: "Mowing",
  pet_station: "Pet Station",
  chemical: "Chemical",
  shrub_trimming: "Shrub Trimming",
  ornamental_grass: "Ornamental Grass",
  aeration: "Aeration",
  cleanups: "Cleanups",
  tree_pruning: "Tree Pruning",
  irrigation_open: "Irrigation Open",
  irrigation_close: "Irrigation Close",
  irrigation_winterization: "Irrigation Winterization",
  snow_removal: "Snow Removal",
  other: "Other",
};

export const servicePlanTemplates = pgTable("service_plan_templates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  active: text("active").notNull().default("true").$type<"true" | "false">(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertServicePlanTemplateSchema = createInsertSchema(servicePlanTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  name: z.string().min(1).max(200),
  active: z.enum(["true", "false"]).default("true"),
});

export type InsertServicePlanTemplate = z.infer<typeof insertServicePlanTemplateSchema>;
export type ServicePlanTemplate = typeof servicePlanTemplates.$inferSelect;

export const servicePlanTemplateItems = pgTable("service_plan_template_items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  templateId: varchar("template_id").notNull().references(() => servicePlanTemplates.id, { onDelete: "cascade" }),
  serviceCategory: text("service_category").notNull().$type<ServicePlanCategory>(),
  defaultAnnualQuantity: integer("default_annual_quantity").notNull().default(1),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertServicePlanTemplateItemSchema = createInsertSchema(servicePlanTemplateItems).omit({
  id: true,
  createdAt: true,
}).extend({
  serviceCategory: z.enum(SERVICE_PLAN_CATEGORIES),
  defaultAnnualQuantity: z.number().int().min(0),
});

export type InsertServicePlanTemplateItem = z.infer<typeof insertServicePlanTemplateItemSchema>;
export type ServicePlanTemplateItem = typeof servicePlanTemplateItems.$inferSelect;

export const customerServicePlans = pgTable("customer_service_plans", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  year: integer("year").notNull(),
  serviceCategory: text("service_category").notNull().$type<ServicePlanCategory>(),
  expectedQuantity: integer("expected_quantity").notNull().default(1),
  notes: text("notes"),
  sourceContractRef: varchar("source_contract_ref").references(() => contracts.id, { onDelete: "set null" }),
  sourceTemplateId: varchar("source_template_id").references(() => servicePlanTemplates.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  customerServicePlansCustomerIdx: index("customer_service_plans_customer_idx").on(table.customerId),
  customerServicePlansCompanyIdx: index("customer_service_plans_company_idx").on(table.companyId),
}));

export const insertCustomerServicePlanSchema = createInsertSchema(customerServicePlans).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  serviceCategory: z.enum(SERVICE_PLAN_CATEGORIES),
  year: z.number().int().min(2000).max(2100),
  expectedQuantity: z.number().int().min(0),
  notes: z.string().nullable().optional(),
  sourceContractRef: z.string().nullable().optional(),
  sourceTemplateId: z.string().nullable().optional(),
});

export type InsertCustomerServicePlan = z.infer<typeof insertCustomerServicePlanSchema>;
export type CustomerServicePlan = typeof customerServicePlans.$inferSelect;

export type ServiceFulfillmentRow = {
  serviceCategory: ServicePlanCategory;
  expectedQuantity: number;
  scheduledCount: number;
  completedCount: number;
  notes: string | null;
  planId: string;
};

export type ServicePlanTemplateWithItems = ServicePlanTemplate & {
  items: ServicePlanTemplateItem[];
  customerCount: number;
};


// ─────────────────────────────────────────────────────────────────────────────
// Mailbox Backfill Runs (Slice 2.5)
// ─────────────────────────────────────────────────────────────────────────────

export const mailboxBackfillRuns = pgTable("mailbox_backfill_runs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  mailboxAccountId: varchar("mailbox_account_id").notNull().references(() => mailboxAccounts.id, { onDelete: "cascade" }),
  startedAt: timestamp("started_at").notNull().defaultNow(),
  finishedAt: timestamp("finished_at"),
  rangeStart: timestamp("range_start").notNull(),
  rangeEnd: timestamp("range_end").notNull(),
  includeInbox: boolean("include_inbox").notNull().default(true),
  includeSent: boolean("include_sent").notNull().default(true),
  status: text("status").notNull().$type<"queued" | "running" | "success" | "partial" | "error" | "cancelled">().default("queued"),
  cancelRequested: boolean("cancel_requested").notNull().default(false),
  estimatedTotal: integer("estimated_total"),
  currentMonth: text("current_month"),
  inboxFetched: integer("inbox_fetched").notNull().default(0),
  inboxRouted: integer("inbox_routed").notNull().default(0),
  inboxUnsorted: integer("inbox_unsorted").notNull().default(0),
  inboxDeduped: integer("inbox_deduped").notNull().default(0),
  sentFetched: integer("sent_fetched").notNull().default(0),
  sentRouted: integer("sent_routed").notNull().default(0),
  sentUnsorted: integer("sent_unsorted").notNull().default(0),
  sentDeduped: integer("sent_deduped").notNull().default(0),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  mailboxBackfillRunsMailboxStartedIdx: index("mailbox_backfill_runs_mailbox_started_idx").on(table.mailboxAccountId, table.startedAt),
}));

export const insertMailboxBackfillRunSchema = createInsertSchema(mailboxBackfillRuns).omit({
  id: true,
  startedAt: true,
  createdAt: true,
}).extend({
  status: z.enum(["queued", "running", "success", "partial", "error", "cancelled"]).default("queued"),
  cancelRequested: z.boolean().default(false),
  estimatedTotal: z.number().int().nullable().optional(),
  currentMonth: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  finishedAt: z.coerce.date().nullable().optional(),
});

export type InsertMailboxBackfillRun = z.infer<typeof insertMailboxBackfillRunSchema>;
export type MailboxBackfillRun = typeof mailboxBackfillRuns.$inferSelect;

// Mobile v1 Slice 4 — flag tag taxonomy (mirrors lib/db/src/flag-tags.ts).
export const FLAG_TAGS = [
  { value: "document_expiring",    label: "Document expiring",    color: "#b45309" },
  { value: "equipment_renewal",    label: "Registration expiring", color: "#0369a1" },
  { value: "contract_question",    label: "Contract question",    color: "#be185d" },
  { value: "irrigation_issue",     label: "Irrigation issue",     color: "#2563eb" },
  { value: "property_damage",      label: "Property damage",      color: "#dc2626" },
  { value: "access_problem",       label: "Access problem",       color: "#d97706" },
  { value: "customer_interaction", label: "Customer interaction", color: "#7c3aed" },
  { value: "material_needed",      label: "Material needed",      color: "#0d9488" },
  { value: "safety_concern",       label: "Safety concern",       color: "#b91c1c" },
  { value: "question",             label: "Question",             color: "#475569" },
  { value: "other",                label: "Other",                color: "#6b7280" },
] as const;
export type FlagTag = (typeof FLAG_TAGS)[number]["value"];
export const FLAG_STATUSES = ["new", "acknowledged", "in_progress", "resolved", "dismissed"] as const;
export type FlagStatus = (typeof FLAG_STATUSES)[number];
export const FLAG_NOTE_MAX_LENGTH = 280;

// ─── Plant Library ─────────────────────────────────────────────────────────────

export type PlantCategory =
  | "tree"
  | "shrub"
  | "perennial"
  | "shrub_rose"
  | "vine"
  | "ornamental_grass";

export const PLANT_CATEGORY_LABELS: Record<PlantCategory, { en: string; es: string }> = {
  tree:             { en: "Trees",              es: "Árboles" },
  shrub:            { en: "Shrubs",             es: "Arbustos" },
  perennial:        { en: "Perennials",         es: "Perennes" },
  shrub_rose:       { en: "Roses",              es: "Rosas" },
  vine:             { en: "Vines",              es: "Enredaderas" },
  ornamental_grass: { en: "Ornamental Grasses", es: "Pastos Ornamentales" },
};

export interface PlantCatalogItem {
  id: string;
  companyId: string;
  productCode: string;
  category: PlantCategory;
  varietyKey: string;
  rawDescription: string;
  commonName: string;
  botanicalName: string | null;
  sizeCode: string | null;
  sizeLabel: string;
  onHand: number;
  retailPrice: string | null;
  salePrice: string | null;
  wholesaleCost: string | null;
  wsCode: string | null;
  location: string | null;
  isActive: boolean;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlantSyncRun {
  id: string;
  companyId: string;
  status: "running" | "success" | "partial" | "error";
  source: "availability" | "enrichment";
  startedAt: string;
  finishedAt: string | null;
  itemsUpserted: number;
  itemsDeactivated: number;
  errorMessage: string | null;
  processedCount: number | null;
  totalCount: number | null;
}

export interface PlantVarietyGroup {
  varietyKey: string;
  commonName: string;
  botanicalName: string | null;
  category: PlantCategory;
  location: string | null;
  enrichment?: PlantEnrichmentData | null;
  sizes: Array<{
    productCode: string;
    sizeCode: string | null;
    sizeLabel: string;
    onHand: number;
    salePrice: string | null;
    wholesaleCost: string | null;
  }>;
}

export type PlantMatchStatus = "unmatched" | "auto" | "confirmed" | "rejected";
export type PlantAttributeSource = "auto" | "confirmed";

export interface PlantEnrichmentData {
  id: string;
  companyId: string;
  varietyKey: string;
  displayName: string | null;
  treefarmUrl: string | null;
  treefarmSlug: string | null;
  imageUrl: string | null;
  imageStoragePath: string | null;
  photoUrl?: string | null;
  imageAttribution: string | null;
  descriptionText: string | null;
  factsJson: Record<string, string> | null;
  matchStatus: PlantMatchStatus;
  matchConfidence: number | null;
  attributeSource: PlantAttributeSource | null;
  light: string | null;
  waterUse: string | null;
  isXeriscape: boolean | null;
  bloomTime: string | null;
  bloomColor: string | null;
  fallColor: string | null;
  foliageType: string | null;
  isNative: boolean | null;
  isPollinatorFriendly: boolean | null;
  deerResistant: boolean | null;
  saltTolerant: boolean | null;
  growthRate: string | null;
  lastEnrichedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlantMatchQueueItem {
  varietyKey: string;
  commonName: string;
  botanicalName: string | null;
  category: PlantCategory;
  enrichment: PlantEnrichmentData;
}

export interface PlantCandidateProduct {
  slug: string;
  title: string;
  imageUrl: string | null;
  pageUrl: string;
}

// -------------------- PLANT PALETTES --------------------

/** @deprecated Dormant since Slice 4.3. Drop in a dedicated, reviewed migration once no unlinked draft proposal references a palette. */
export interface PlantPalette {
  id: string;
  companyId: string;
  customerId: string | null;
  isTemplate: boolean;
  createdById: string | null;
  title: string;
  introText: string | null;
  paletteDate: string | null;
  status: "draft" | "published";
  createdAt: string;
  updatedAt: string;
}

/** @deprecated Dormant since Slice 4.3. Drop in a dedicated, reviewed migration once no unlinked draft proposal references a palette. */
export interface PlantPaletteItem {
  id: string;
  paletteId: string;
  companyId: string;
  plantCatalogItemId: string | null;
  varietyKey: string | null;
  nameSnapshot: string;
  typeLabel: string;
  category: string;
  imageStoragePathSnapshot: string | null;
  imageUrlSnapshot: string | null;
  displayOrder: number;
  createdAt: string;
}

/** @deprecated Dormant since Slice 4.3. Drop in a dedicated, reviewed migration once no unlinked draft proposal references a palette. */
export interface PlantPaletteWithItems extends PlantPalette {
  items: PlantPaletteItem[];
  customerName?: string | null;
}

// -------------------- QBO CUSTOMER CACHE --------------------

export interface QboCustomerCache {
  id: string;
  companyId: string;
  qboId: string;
  displayName: string;
  normalized: unknown;
  syncToken: string | null;
  parentQboId: string | null;
  isJob: boolean;
  qboCreatedAt: string | null;
  qboUpdatedAt: string | null;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  billAddrLine1: string | null;
  billAddrCity: string | null;
  billAddrPostalCode: string | null;
  billAddrCountrySubDivisionCode: string | null;
  active: boolean;
  syncedAt: string;
  seedCustomerId: string | null;
  seedSource: string | null;
  createdAt: string;
  updatedAt: string;
}

export type QboCacheState = "in_crm" | "not_in_crm" | "inactive";

export interface QboCacheRow extends QboCustomerCache {
  state: QboCacheState;
  boundCrmCustomerId: string | null;
  boundCrmCustomerName: string | null;
}

export interface QboSuggestion {
  qboId: string;
  displayName: string;
  billAddrCity: string | null;
  billAddrPostalCode: string | null;
  score: number;
  verified: boolean;
}

export interface QboMappingRow {
  qboSyncState?: string;
  customerId: string;
  customerName: string;
  customerCity: string;
  customerZip: string;
  customerStatus: string;
  bound: boolean;
  qboCustomerId: string | null;
  qboDisplayName: string | null;
  qboSyncedAt: string | null;
  stale: boolean;
  suggestions: QboSuggestion[];
}

export interface QboPullResult {
  pulled: number;
  inserted: number;
  updated: number;
  deactivated: number;
  staleBindings: number;
  lastPulledAt: string;
}

// -------------------- QBO CUSTOMER CACHE --------------------

// Automatic QuickBooks mirror, sync-service writes only; customers owns billing.
export const qboCustomerCache = pgTable("qbo_customer_cache", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  qboId: text("qbo_id").notNull(),
  displayName: text("display_name").notNull(),
  normalized: jsonb("normalized"),
  syncToken: text("sync_token"),
  parentQboId: text("parent_qbo_id"),
  isJob: boolean("is_job").notNull().default(false),
  qboCreatedAt: timestamp("qbo_created_at", { withTimezone: true }),
  qboUpdatedAt: timestamp("qbo_updated_at", { withTimezone: true }),
  companyName: text("company_name"),
  email: text("email"),
  phone: text("phone"),
  billAddrLine1: text("bill_addr_line1"),
  billAddrCity: text("bill_addr_city"),
  billAddrPostalCode: text("bill_addr_postal_code"),
  billAddrCountrySubDivisionCode: text("bill_addr_country_sub_division_code"),
  active: boolean("active").notNull().default(true),
  syncedAt: timestamp("synced_at").notNull().defaultNow(),
  seedCustomerId: varchar("seed_customer_id"),
  seedSource: text("seed_source"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  qboCustomerCacheCompanyQboIdUniq: uniqueIndex("qbo_customer_cache_company_qbo_id_uniq").on(table.companyId, table.qboId),
  qboCustomerCacheCompanyIdIdx: index("qbo_customer_cache_company_id_idx").on(table.companyId),
  qboCustomerCacheDisplayNameTrgmIdx: index("qbo_customer_cache_display_name_trgm_idx")
    .using("gin", sql`lower(display_name) gin_trgm_ops`),
}));

export type QboCustomerCacheRecord = typeof qboCustomerCache.$inferSelect;

// Intentional review evidence snapshots, never billing owners.
export const qboCustomerReviews = pgTable("qbo_customer_reviews", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  customerId: varchar("customer_id").references(() => customers.id, { onDelete: "set null" }),
  qboId: text("qbo_id"),
  kind: text("kind").notNull(),
  fields: jsonb("fields"),
  qboSnapshot: jsonb("qbo_snapshot"),
  message: text("message"),
  status: text("status").notNull().default("open"),
  resolution: text("resolution"),
  resolvedById: varchar("resolved_by_id").references(() => users.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t: any) => ({
  openQbo: uniqueIndex("qbo_customer_reviews_open_qbo").on(t.companyId, t.qboId, t.kind).where(sql`${t.status} = 'open' AND ${t.qboId} IS NOT NULL`),
  openCustomer: uniqueIndex("qbo_customer_reviews_open_customer").on(t.companyId, t.customerId, t.kind).where(sql`${t.status} = 'open' AND ${t.customerId} IS NOT NULL`),
  kind: check("qbo_customer_reviews_kind_check", sql`${t.kind} IN ('changed_in_qbo','new_in_qbo','sub_customer','qbo_inactive','qbo_removed','name_taken','push_failed')`),
  status: check("qbo_customer_reviews_status_check", sql`${t.status} IN ('open','resolved','dismissed')`),
}));
export interface QboCustomerSyncStatus {
  baselineAt: string | null; cursor: string | null; fullPullAt: string | null;
  lastSyncAt: string | null; nextSyncAt: string | null; openReviews: number;
}
export interface QboInitialSyncResult {
  linkedUpdated: number; reviewsRaised: number; unboundCrmCustomers: number; qboCustomersNotInCrm: number;
  branchesLinkedUnderMasterParent: { customerId: string; name: string; qboId: string }[];
}

// -------------------- QBO CONNECTION --------------------

export interface QboConnection {
  id: string;
  companyId: string;
  realmId: string;
  customerBaselineAt: string | null;
  customerCdcCursor: string | null;
  customerFullPullAt: string | null;
  accessTokenEnc: string;
  refreshTokenEnc: string;
  tokenExpiresAt: string;
  refreshTokenExpiresAt: string | null;
  status: "connected" | "expired" | "revoked" | "error";
  companyName: string | null;
  environment: "sandbox" | "production";
  lastErrorMessage: string | null;
  connectedAt: string;
  updatedAt: string;
}

export interface QboConnectionStatus {
  status: "not_connected" | "connected" | "expired" | "revoked" | "error";
  realmId?: string;
  companyName?: string | null;
  environment?: "sandbox" | "production";
  lastErrorMessage?: string | null;
  connectedAt?: string;
  updatedAt?: string;
  qboWriteEnabled?: boolean;
}

export interface QboDuplicateCandidate {
  qboId: string;
  displayName: string;
  city: string | null;
  zip: string | null;
  score: number;
  source: "cache" | "live";
  matchType: "exact_display_name" | "near";
}

export interface QboDuplicateCheckResult {
  candidates: QboDuplicateCandidate[];
  crmCustomer: {
    name: string;
    street: string;
    city: string;
    state: string;
    zip: string;
    primaryEmail: string | null;
    primaryPhone: string | null;
  };
}

/** Read-only IrrigoPro mirror (frontend-safe explicit types; JSON timestamps are strings). */
export interface IrrigationCatalogItem {
  id: string;
  companyId: string;
  externalSku: string;
  category: string;
  name: string;
  description: string | null;
  material: string | null;
  size: string | null;
  brand: string | null;
  fittingType: string | null;
  detail: string | null;
  unit: string;
  wholesaleCostCents: number | null;
  retailPriceCents: number | null;
  umbrellaKey: string;
  isActive: boolean;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}
export type IrrigationSyncRunStatus = "running" | "success" | "partial" | "error";
export interface IrrigationSyncRun {
  id: string;
  companyId: string;
  status: IrrigationSyncRunStatus;
  source: string;
  startedAt: string;
  finishedAt: string | null;
  itemsUpserted: number;
  itemsDeactivated: number;
  itemsSkipped: number;
  errorMessage: string | null;
  filename: string | null;
  importedById: string | null;
  skippedRows: { line: number; reason: string }[] | null;
}

export const TICKET_WORK_LINE_TYPES = [
  "plant",
  "hardscape",
  "irrigation",
  "equipment",
  "service",
  "fee",
  "custom",
] as const;
export type TicketWorkLineType = (typeof TICKET_WORK_LINE_TYPES)[number];

import { TICKET_WORK_POSTING_KEYS } from "../../../../lib/db/src/revenueGrid";

export const TICKET_WORK_LINE_CATEGORIES = TICKET_WORK_POSTING_KEYS;
export type TicketWorkLineCategory = (typeof TICKET_WORK_LINE_CATEGORIES)[number];

export const TICKET_WORK_LINE_PRICE_SOURCES = ["catalog", "custom"] as const;
export type TicketWorkLinePriceSource = (typeof TICKET_WORK_LINE_PRICE_SOURCES)[number];

export interface TicketWorkLine {
  id: string;
  companyId: string;
  ticketId: string;
  lineType: TicketWorkLineType;
  catalogRef: string | null;
  name: string;
  detail: string | null;
  quantity: string;
  unit: string;
  unitPriceCents: number;
  category: TicketWorkLineCategory;
  priceSource: TicketWorkLinePriceSource;
  sortOrder: number;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TicketWorkResolvedRate {
  rateKey: string;
  label: string;
  unit: string | null;
  rateCents: number | null;
  priceText: string | null;
  source: "contract" | "rate_card" | "unset";
  termId?: string;
  line?: string;
}

export interface TicketWorkDto {
  ticketId: string;
  workDate: string | null;
  defaultWorkDate: string;
  laborHours: string | null;
  laborRateKey: string | null;
  resolvedLaborRate: TicketWorkResolvedRate;
  laborRates: TicketWorkResolvedRate[];
  lines: TicketWorkLine[];
  summary: string | null;
  internalNotes: string | null;
  photoKeys: string[];
  recommendations: string | null;
  materialsUsedLegacy: string | null;
  editable: boolean;
  editLockReason: string | null;
}
