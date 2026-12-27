import { Router, type Express, type Request, type RequestHandler, type Response } from "express";
import { and, eq, isNull, max } from "drizzle-orm";
import { equipmentServiceTasks } from "@workspace/db";
import { z } from "zod/v4";
import { db } from "../db";
import type { UserWithContext } from "../auth";
import { pickProvided } from "../lib/patchBody";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { isCalendarDate } from "../../../../lib/db/src/schema/calendarDate";
import { SERVICE_EQUIPMENT_TYPES } from "../../../../lib/db/src/equipmentService";
import { lockShopCompany, ShopError } from "../services/equipmentReadings";
import {
  ensureServicePlans, listServicePlans, readMeterCheck, readSchedule, readShopSettings, saveBaselines,
  saveMeterCheck, saveShopSettings,
} from "../services/equipmentShop";

const SHOP_ROLES = ["admin", "office", "shop_manager"];
const roleOf = (req: Request) => accessRole((req.user as UserWithContext).activeRole);

const gate: RequestHandler = (req, res, next) => {
  if (!req.isAuthenticated?.()) { res.status(401).send("Not authenticated"); return; }
  const user = req.user as UserWithContext;
  if (!user.activeCompanyId || !SHOP_ROLES.includes(roleOf(req))) { res.status(403).send("Insufficient permissions"); return; }
  const expected = req.get("X-Company-Id");
  if (expected && expected !== user.activeCompanyId) {
    res.status(409).json({ message: "Active company changed. Reload and try again." }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  next();
};
const only = (...roles: string[]): RequestHandler => (req, res, next) => {
  if (!roles.includes(roleOf(req))) { res.status(403).send("Insufficient permissions"); return; }
  next();
};

function action(fn: (req: Request, res: Response, companyId: string, userId: string) => Promise<void>): RequestHandler {
  return async (req, res) => {
    const user = req.user as UserWithContext;
    try { await fn(req, res, user.activeCompanyId, user.id); }
    catch (error) {
      if (error instanceof ShopError) {
        res.status(error.status).json({ message: error.message, code: error.code, equipmentId: error.equipmentId }); return;
      }
      if (error instanceof z.ZodError) { res.status(400).json({ message: "Invalid shop details", errors: error.issues }); return; }
      req.log?.error({ err: error }, "Shop operation failed");
      res.status(500).json({ message: "Shop operation failed. Reload and try again." });
    }
  };
}

const blankToNull = <T extends z.ZodType>(schema: T) =>
  z.preprocess(value => (typeof value === "string" && !value.trim() ? null : value), schema);
const optionalText = blankToNull(z.string().trim().max(200).nullable().optional());
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "Invalid calendar date");

const settingsPatch = z.object({
  shopRateCents: z.number().int().min(0).max(100_000_000),
  meterCheckDays: z.number().int().min(1).max(365),
  tollAccountNumber: optionalText,
  autoPolicyCarrier: optionalText,
  autoPolicyNumber: optionalText,
  autoPolicyDocumentId: optionalText,
}).partial();

const interval = blankToNull(z.number().int().positive().max(1_000_000).nullable().optional());
const planFields = z.object({
  name: z.string().trim().min(1).max(200),
  everyMeter: interval,
  everyMonths: interval,
  position: z.number().int().min(0).max(100_000).optional(),
});
const planCreate = planFields.extend({ equipmentType: z.enum(SERVICE_EQUIPMENT_TYPES) });
const planPatch = planFields.partial();
const LIMIT_MESSAGE = "Set a meter interval, a month interval, or both";

const baselineBody = z.object({
  baselines: z.array(z.object({
    taskId: z.string().min(1),
    doneOn: date,
    meterValue: blankToNull(z.number().min(0).max(999_999_999).nullable().optional()),
  })).min(1).max(100).refine(rows => new Set(rows.map(r => r.taskId)).size === rows.length, "Each task once"),
});

// Values are checked per unit by recordReading so errors can name the unit.
const meterCheckBody = z.object({
  readings: z.array(z.object({
    equipmentId: z.string().min(1),
    value: z.union([z.number(), z.string(), z.null()]).optional(),
  })).max(1000).refine(rows => new Set(rows.map(r => r.equipmentId)).size === rows.length, "Each unit once"),
  confirmJump: z.boolean().optional(),
});

export function registerShopRoutes(app: Express): void {
  const router = Router();
  router.use(gate);

  router.get("/settings", action(async (_req, res, companyId) => {
    res.json(await readShopSettings(db, companyId));
  }));
  router.patch("/settings", only("admin", "office"), action(async (req, res, companyId) => {
    const updates = pickProvided(settingsPatch.parse(req.body), req.body);
    res.json(await saveShopSettings(companyId, updates));
  }));

  router.get("/plans", action(async (_req, res, companyId) => {
    res.json(await listServicePlans(companyId));
  }));
  router.post("/plans", action(async (req, res, companyId) => {
    const input = planCreate.parse(req.body);
    if (input.everyMeter == null && input.everyMonths == null) throw new ShopError(400, LIMIT_MESSAGE);
    // Defaults come first, so a custom task never suppresses them.
    await ensureServicePlans(companyId);
    const row = await db.transaction(async tx => {
      await lockShopCompany(tx, companyId);
      const [{ last }] = await tx.select({ last: max(equipmentServiceTasks.position) }).from(equipmentServiceTasks)
        .where(and(eq(equipmentServiceTasks.companyId, companyId), eq(equipmentServiceTasks.equipmentType, input.equipmentType)));
      return (await tx.insert(equipmentServiceTasks)
        .values({ ...input, position: input.position ?? (last ?? -1) + 1, companyId }).returning())[0];
    });
    res.status(201).json(row);
  }));

  const livePlan = (companyId: string, id: string) => and(eq(equipmentServiceTasks.id, id),
    eq(equipmentServiceTasks.companyId, companyId), isNull(equipmentServiceTasks.archivedAt));
  router.patch("/plans/:id", action(async (req, res, companyId) => {
    const updates = pickProvided(planPatch.parse(req.body), req.body);
    const row = await db.transaction(async tx => {
      await lockShopCompany(tx, companyId);
      const scope = livePlan(companyId, String(req.params.id));
      const [current] = await tx.select().from(equipmentServiceTasks).where(scope).for("update");
      if (!current) throw new ShopError(404, "Service task not found");
      const merged = { ...current, ...updates };
      if (merged.everyMeter == null && merged.everyMonths == null) throw new ShopError(400, LIMIT_MESSAGE);
      return (await tx.update(equipmentServiceTasks).set({ ...updates, updatedAt: new Date() }).where(scope).returning())[0];
    });
    res.json(row);
  }));
  router.delete("/plans/:id", action(async (req, res, companyId) => {
    await db.transaction(async tx => {
      await lockShopCompany(tx, companyId);
      const [row] = await tx.update(equipmentServiceTasks).set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(livePlan(companyId, String(req.params.id))).returning({ id: equipmentServiceTasks.id });
      if (!row) throw new ShopError(404, "Service task not found");
    });
    res.sendStatus(204);
  }));

  router.get("/schedule", action(async (_req, res, companyId) => {
    res.json(await readSchedule(companyId));
  }));
  router.post("/equipment/:id/baselines", action(async (req, res, companyId, userId) => {
    const { baselines } = baselineBody.parse(req.body);
    res.status(201).json(await saveBaselines(companyId, String(req.params.id), userId, baselines));
  }));

  router.get("/meter-check", action(async (_req, res, companyId) => {
    res.json(await readMeterCheck(companyId));
  }));
  router.post("/meter-check", only("admin", "shop_manager"), action(async (req, res, companyId, userId) => {
    const input = meterCheckBody.parse(req.body);
    const readings = input.readings
      .filter(r => r.value !== undefined && r.value !== null && String(r.value).trim() !== "")
      .map(r => ({ equipmentId: r.equipmentId, value: Number(r.value) }));
    if (!readings.length) throw new ShopError(400, "Enter at least one reading");
    res.status(201).json(await saveMeterCheck(companyId,
      { id: userId, role: (req.user as UserWithContext).activeRole }, readings, input.confirmJump === true));
  }));

  app.use("/api/shop", router);
}
