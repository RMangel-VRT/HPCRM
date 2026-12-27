/**
 * EQ5: equipment writes and office pages. Every write names the fields each
 * role may send; anything that changes a unit runs under the shop lock.
 */
import type { Express, Request, RequestHandler, Response } from "express";
import { and, eq } from "drizzle-orm";
import { z } from "zod/v4";
import { companyUsers, equipment, snowRoleSchema } from "@workspace/db";
import { db } from "../db";
import type { UserWithContext } from "../auth";
import { pickProvided } from "../lib/patchBody";
import { companyToday } from "../lib/companyDay";
import { validateEquipmentSnowRole } from "../lib/snowEquipmentValidation";
import { scheduleEquipmentRegistrationFlags } from "../lib/equipmentRegistrationFlags";
import { ObjectStorageService } from "../objectStorage";
import { ObjectAccessGroupType, ObjectPermission, setObjectAclPolicy } from "../objectAcl";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { isCalendarDate } from "../../../../lib/db/src/schema/calendarDate";
import { COST_RANGES } from "../../../../lib/db/src/equipmentReports";
import { SERVICE_EQUIPMENT_TYPES, SHOP_OPINIONS } from "../../../../lib/db/src/equipmentService";
import { lockShopCompany, ShopError } from "../services/equipmentReadings";
import {
  deleteUnit, readAccounts, readCosts, readOverview, readRenewals, readReplacementPlan, readUnitSummary, restoreUnit,
  retireUnit,
} from "../services/equipmentOffice";

const ALL = ["admin", "office", "shop_manager"];
const OFFICE = ["admin", "office"];
const roleOf = (req: Request) => accessRole((req.user as UserWithContext).activeRole);

const only = (roles: string[]): RequestHandler => (req, res, next) => {
  if (!req.isAuthenticated?.()) { res.status(401).send("Not authenticated"); return; }
  const user = req.user as UserWithContext;
  if (!user.activeCompanyId || !roles.includes(roleOf(req))) { res.status(403).send("Insufficient permissions"); return; }
  const expected = req.get("X-Company-Id");
  if (expected && expected !== user.activeCompanyId) {
    res.status(409).json({ message: "Active company changed. Reload and try again." }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  next();
};

function action(fn: (req: Request, res: Response, companyId: string, user: UserWithContext) => Promise<void>): RequestHandler {
  return async (req, res) => {
    const user = req.user as UserWithContext;
    try { await fn(req, res, user.activeCompanyId, user); }
    catch (error) {
      if (error instanceof ShopError) {
        res.status(error.status).json({ ...error.details, message: error.message, code: error.code }); return;
      }
      if (error instanceof z.ZodError) {
        res.status(400).json({ message: "Invalid equipment details", errors: error.issues }); return;
      }
      req.log?.error({ err: error }, "Equipment operation failed");
      res.status(500).json({ message: "Equipment operation failed. Reload and try again." });
    }
  };
}

// ── Fields ──────────────────────────────────────────────────────────────────
const blankToNull = <T extends z.ZodType>(schema: T) =>
  z.preprocess(value => (typeof value === "string" && !value.trim() ? null : value), schema);
const text = (max = 200) => blankToNull(z.string().trim().max(max).nullable().optional());
const whole = (min: number, max: number) => blankToNull(z.number().int().min(min).max(max).nullable().optional());
const cents = whole(0, 2_000_000_000);
const choice = blankToNull(z.enum(SHOP_OPINIONS).nullable().optional());
/** A calendar day, kept as midnight UTC in the existing timestamp columns. */
const calendarDay = blankToNull(z.string().regex(/^\d{4}-\d{2}-\d{2}(T00:00:00(\.000)?Z)?$/)
  .refine(value => isCalendarDate(value.slice(0, 10)), "Invalid calendar date")
  .transform(value => new Date(`${value.slice(0, 10)}T00:00:00Z`)).nullable().optional());

/** Identification, assignment, notes, photo and fuel card: all three roles. */
const sharedFields = {
  name: z.string().trim().min(1).max(200),
  equipmentType: z.enum(SERVICE_EQUIPMENT_TYPES),
  status: z.enum(["active", "in_repair", "out_of_service"]),
  snowRole: snowRoleSchema,
  assignedToId: z.preprocess(value => value === "" || value === "none" ? null : value, z.string().nullable().optional()),
  location: text(), make: text(), model: text(), serialNumber: text(), fuelCard: text(),
  year: whole(1900, 2100), gvwrLbs: whole(1, 10_000_000), axleCount: whole(1, 100),
  deckSize: text(), loadRating: text(), tireSize: text(), fuelType: text(), notes: text(10_000),
  customSpecs: z.record(z.string(), z.string()).nullable(),
  profilePhotoPath: text(1000),
  warrantyExpiration: calendarDay,
};
/** Registration, E-470, purchase, value, lien, title and the replacement decision. */
const officeFields = {
  licensePlate: text(), registrationState: text(), registrationExpiration: calendarDay,
  tollOnAccount: z.boolean(), tollTransponder: text(),
  purchaseDate: calendarDay, purchasedFrom: text(), purchasePriceCents: cents, currentValueCents: cents,
  lienHolder: text(), titleHolder: text(),
  replacementDecision: choice,
};
/** The shop's opinion of a unit; the office only reads it. */
const shopFields = { shopOpinion: choice };

const ROLE_FIELDS: Record<string, string[]> = {
  admin: Object.keys({ ...sharedFields, ...officeFields, ...shopFields }),
  office: Object.keys({ ...sharedFields, ...officeFields }),
  shop_manager: Object.keys({ ...sharedFields, ...shopFields }),
};
const fields = z.object({ ...sharedFields, ...officeFields, ...shopFields }).partial();
type Fields = z.infer<typeof fields>;

/** Replaced by readings, service plans and the linked policy; no longer written. */
const RETIRED_FIELDS = ["currentMileage", "currentHours", "serviceMileageInterval", "serviceHoursInterval",
  "lastServiceDate", "insuranceExpiration"];
/** Set by the server or by their own actions. */
const SERVER_FIELDS = ["meterType", "currentValueAsOf", "retiredOn", "salePriceCents", "retiredNote",
  "shopOpinionAt", "shopOpinionById", "replacementDecisionAt", "replacementDecisionById"];
const RETIRE_MESSAGE = "Use Sell or retire to retire a unit";

/**
 * Parses only what the caller's role may write. An empty value for a field the
 * role may not set is ignored when creating, and refused when editing.
 */
function writable(req: Request, creating: boolean): Fields {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const allowed = ROLE_FIELDS[roleOf(req)] ?? [];
  const known = ROLE_FIELDS.admin;
  const empty = (value: unknown) => value === null || value === undefined || value === "" || value === false;
  const sent = Object.keys(body).filter(key => !creating || !empty(body[key]));
  const forbidden = sent.filter(key => known.includes(key) && !allowed.includes(key));
  if (forbidden.length) throw new ShopError(403, `Only the office can change: ${forbidden.join(", ")}`, "FIELD_FORBIDDEN");
  const gone = sent.filter(key => RETIRED_FIELDS.includes(key) || SERVER_FIELDS.includes(key));
  if (gone.length) throw new ShopError(400, `These fields cannot be edited here: ${gone.join(", ")}`, "FIELD_NOT_WRITABLE");
  if (body.status === "retired") throw new ShopError(400, RETIRE_MESSAGE, "USE_RETIRE");
  const provided = Object.fromEntries(Object.entries(body).filter(([key]) => allowed.includes(key)));
  const updates = pickProvided(fields.parse(provided), provided) as Fields;
  return updates;
}

async function assertAssignee(companyId: string, userId: string) {
  const [member] = await db.select({ id: companyUsers.userId }).from(companyUsers)
    .where(and(eq(companyUsers.companyId, companyId), eq(companyUsers.userId, userId)));
  if (!member) throw new ShopError(422, "Choose a person from this company", "UNKNOWN_ASSIGNEE");
}

/** Columns the server fills in beside what the person typed. */
function stamps(updates: Fields, current: typeof equipment.$inferSelect | null, userId: string) {
  const extra: Partial<typeof equipment.$inferInsert> = {};
  const changed = <K extends keyof Fields & keyof typeof equipment.$inferSelect>(key: K) =>
    updates[key] !== undefined && updates[key] !== (current?.[key] ?? null);
  if (changed("currentValueCents")) extra.currentValueAsOf = updates.currentValueCents == null ? null : companyToday();
  if (changed("shopOpinion")) {
    extra.shopOpinionAt = updates.shopOpinion ? new Date() : null;
    extra.shopOpinionById = updates.shopOpinion ? userId : null;
  }
  if (changed("replacementDecision")) {
    extra.replacementDecisionAt = updates.replacementDecision ? new Date() : null;
    extra.replacementDecisionById = updates.replacementDecision ? userId : null;
  }
  return extra;
}

export interface EquipmentOfficeDependencies {
  reconcile?: (companyId: string) => Promise<void> | void;
  protectPhoto?: (path: string, userId: string, companyId: string) => Promise<void>;
}

async function protectPhoto(path: string, userId: string, companyId: string) {
  try {
    const file = await new ObjectStorageService().getObjectEntityFile(path);
    await setObjectAclPolicy(file, {
      owner: userId,
      visibility: "private",
      aclRules: [{ group: { type: ObjectAccessGroupType.COMPANY_MEMBER, id: companyId }, permission: ObjectPermission.READ }],
    });
  } catch (error) {
    console.error("Error setting profile photo ACL:", error);
  }
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "Invalid calendar date");
const retireBody = z.object({ date, salePriceCents: cents, note: text(2000) });

export function registerEquipmentOfficeRoutes(app: Express, dependencies: EquipmentOfficeDependencies = {}): void {
  const reconcile = dependencies.reconcile ?? scheduleEquipmentRegistrationFlags;
  const protect = dependencies.protectPhoto ?? protectPhoto;
  const changed = (companyId: string) => { void reconcile(companyId); };
  const id = (req: Request) => String(req.params.id);

  app.post("/api/equipment", validateEquipmentSnowRole, only(ALL), action(async (req, res, companyId, user) => {
    const updates = writable(req, true);
    if (!updates.name || !updates.equipmentType) throw new ShopError(400, "Name and type are required", "NAME_REQUIRED");
    if (updates.assignedToId) await assertAssignee(companyId, updates.assignedToId);
    const [row] = await db.insert(equipment).values({
      ...updates, ...stamps(updates, null, user.id),
      name: updates.name, equipmentType: updates.equipmentType, companyId,
    }).returning();
    changed(companyId);
    res.status(201).json(row);
  }));

  app.patch("/api/equipment/:id", validateEquipmentSnowRole, only(ALL), action(async (req, res, companyId, user) => {
    const updates = writable(req, false);
    const scope = and(eq(equipment.id, id(req)), eq(equipment.companyId, companyId));
    const row = await db.transaction(async tx => {
      await lockShopCompany(tx, companyId);
      const [current] = await tx.select().from(equipment).where(scope).for("update");
      if (!current) throw new ShopError(404, "Unit not found");
      if (!Object.keys(updates).length) return current;
      if (updates.status && current.status === "retired") {
        throw new ShopError(409, `${current.name}: bring this unit back before changing its status`, "UNIT_RETIRED");
      }
      if (updates.assignedToId && updates.assignedToId !== current.assignedToId) {
        await assertAssignee(companyId, updates.assignedToId);
      }
      if (updates.profilePhotoPath) await protect(updates.profilePhotoPath, user.id, companyId);
      return (await tx.update(equipment)
        .set({ ...updates, ...stamps(updates, current, user.id), updatedAt: new Date() }).where(scope).returning())[0];
    });
    changed(companyId);
    res.json(row);
  }));

  app.post("/api/equipment/:id/retire", only(OFFICE), action(async (req, res, companyId) => {
    const row = await retireUnit(companyId, id(req), retireBody.parse(req.body));
    changed(companyId);
    res.json(row);
  }));
  app.post("/api/equipment/:id/restore", only(OFFICE), action(async (req, res, companyId) => {
    const row = await restoreUnit(companyId, id(req));
    changed(companyId);
    res.json(row);
  }));
  app.delete("/api/equipment/:id", only(["admin"]), action(async (req, res, companyId) => {
    await deleteUnit(companyId, id(req));
    changed(companyId);
    res.json({ success: true });
  }));

  app.get("/api/equipment/:id/summary", only(ALL), action(async (req, res, companyId) => {
    res.json(await readUnitSummary(companyId, id(req)));
  }));
  // Outside /api/equipment/, so the unit route never catches them.
  app.get("/api/equipment-costs", only(ALL), action(async (req, res, companyId) => {
    res.json(await readCosts(companyId, z.enum(COST_RANGES).default("12m").parse(req.query.range)));
  }));
  app.get("/api/equipment-replacement", only(ALL), action(async (_req, res, companyId) => {
    res.json(await readReplacementPlan(companyId));
  }));
  app.get("/api/equipment-overview", only(OFFICE), action(async (_req, res, companyId) => {
    res.json(await readOverview(companyId));
  }));
  app.get("/api/equipment-renewals", only(OFFICE), action(async (_req, res, companyId) => {
    res.json(await readRenewals(companyId));
  }));
  app.get("/api/equipment-accounts", only(OFFICE), action(async (_req, res, companyId) => {
    res.json(await readAccounts(companyId));
  }));
}
