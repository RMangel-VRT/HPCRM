import { Router, type Express, type Request, type RequestHandler, type Response } from "express";
import { and, eq, isNull, max } from "drizzle-orm";
import { equipmentServiceTasks } from "@workspace/db";
import { z } from "zod/v4";
import { db } from "../db";
import type { UserWithContext } from "../auth";
import { pickProvided } from "../lib/patchBody";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { isCalendarDate } from "../../../../lib/db/src/schema/calendarDate";
import {
  JOB_KINDS, JOB_SYSTEMS, OPEN_JOB_STATUSES, PART_STATES, SERVICE_EQUIPMENT_TYPES,
} from "../../../../lib/db/src/equipmentService";
import { lockShopCompany, ShopError } from "../services/equipmentReadings";
import { countRenewalsDue, countReplacementsDue } from "../services/equipmentOffice";
import {
  ensureServicePlans, listServicePlans, readMeterCheck, readSchedule, readShopSettings, saveBaselines,
  saveMeterCheck, saveShopSettings,
} from "../services/equipmentShop";
import {
  addPart, cancelJob, findLegacyJobId, finishJob, logProblem, moveJob, patchJob, readBoard, readCounts, readHistory, readJob, readJobs,
  readNextService, readParts, removePart, setItemResult, startService, updatePart,
} from "../services/shopJobs";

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
        res.status(error.status)
          .json({ ...error.details, message: error.message, code: error.code, equipmentId: error.equipmentId }); return;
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

// ── Jobs ────────────────────────────────────────────────────────────────────
const requiredText = z.string().trim().min(1).max(200);
const emptyToUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess(value => (value === "" || value === null ? undefined : value), schema.optional());
const cents = blankToNull(z.number().int().min(0).max(100_000_000).nullable().optional());
const system = blankToNull(z.enum(JOB_SYSTEMS).nullable().optional());

const problemBody = z.object({
  equipmentId: z.string().min(1), title: requiredText, canStillBeUsed: z.boolean(), reportedByName: optionalText,
});
const serviceBody = z.object({
  equipmentId: z.string().min(1),
  taskIds: z.array(z.string().min(1)).min(1).max(100)
    .refine(ids => new Set(ids).size === ids.length, "Each task once").optional(),
});
const jobPatch = z.strictObject({
  title: requiredText,
  note: z.string().trim().max(4000),
  system,
  reportedByName: optionalText,
  hours: blankToNull(z.number().min(0).max(9999).nullable().optional()),
  vendorName: optionalText,
  vendorCostCents: cents,
}).partial();
const OFFICE_JOB_FIELDS = ["vendorName", "vendorCostCents"];
const statusBody = z.object({ status: z.enum(OPEN_JOB_STATUSES) });
const itemBody = z.object({ result: blankToNull(z.enum(["done", "skipped", "good", "needs_work"]).nullable()) });
const finishBody = z.object({
  reading: blankToNull(z.number().min(0).max(999_999_999).nullable().optional()),
  confirmJump: z.boolean().optional(),
  system,
});
const cancelBody = z.object({ reason: z.string().trim().min(1, "Give a reason").max(500) });
const partFields = z.object({
  name: requiredText,
  quantity: z.number().min(0.01).max(999_999),
  unitCostCents: cents,
  state: z.enum(PART_STATES),
});
const partCreate = partFields.extend({ quantity: partFields.shape.quantity.default(1), state: partFields.shape.state.default("here") });
const partPatch = partFields.partial();
const historyQuery = z.object({
  equipmentId: emptyToUndefined(z.string()),
  kind: emptyToUndefined(z.enum(JOB_KINDS)),
  from: emptyToUndefined(date),
  to: emptyToUndefined(date),
  q: emptyToUndefined(z.string().trim().max(100)),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/** Office reads, logs problems and adds an outside invoice. Only the shop works jobs. */
function registerJobRoutes(router: Router): void {
  const shop = only("admin", "shop_manager");
  const actorOf = (req: Request) => {
    const user = req.user as UserWithContext;
    return { id: user.id, role: user.activeRole };
  };
  const id = (req: Request) => String(req.params.id);

  router.get("/board", action(async (_req, res, companyId) => { res.json(await readBoard(companyId)); }));
  router.get("/counts", action(async (req, res, companyId) => {
    const counts = { ...await readCounts(companyId), replacementsDue: await countReplacementsDue(companyId) };
    // Renewals is an office page, so only the office gets its badge.
    res.json(roleOf(req) === "shop_manager" ? counts : { ...counts, renewalsDue: await countRenewalsDue(companyId) });
  }));
  router.get("/parts", action(async (_req, res, companyId) => { res.json(await readParts(companyId)); }));
  router.get("/history", action(async (req, res, companyId) => {
    res.json(await readHistory(companyId, historyQuery.parse(req.query)));
  }));
  router.get("/jobs/:id", action(async (req, res, companyId) => { res.json(await readJob(companyId, id(req))); }));

  router.get("/legacy-tickets/:id", action(async (req, res, companyId) => {
    res.json({ jobId: await findLegacyJobId(companyId, id(req)) });
  }));

  router.post("/jobs", action(async (req, res, companyId) => {
    const jobId = await logProblem(companyId, actorOf(req), problemBody.parse(req.body));
    res.status(201).json(await readJob(companyId, jobId));
  }));
  router.post("/jobs/service", shop, action(async (req, res, companyId) => {
    const jobId = await startService(companyId, actorOf(req), serviceBody.parse(req.body));
    res.status(201).json(await readJob(companyId, jobId));
  }));
  router.patch("/jobs/:id", action(async (req, res, companyId) => {
    if (roleOf(req) === "office" && Object.keys(req.body ?? {}).some(key => !OFFICE_JOB_FIELDS.includes(key))) {
      res.status(403).send("Insufficient permissions"); return;
    }
    const updates = pickProvided(jobPatch.parse(req.body), req.body);
    res.json(await readJob(companyId, await patchJob(companyId, id(req), updates)));
  }));
  router.post("/jobs/:id/status", shop, action(async (req, res, companyId) => {
    const { status } = statusBody.parse(req.body);
    res.json(await readJob(companyId, await moveJob(companyId, actorOf(req), id(req), status)));
  }));
  router.patch("/jobs/:id/items/:itemId", shop, action(async (req, res, companyId) => {
    const { result } = itemBody.parse(req.body);
    res.json(await readJob(companyId, await setItemResult(companyId, id(req), String(req.params.itemId), result)));
  }));
  router.post("/jobs/:id/finish", shop, action(async (req, res, companyId) => {
    const { equipmentId, followUpIds } = await finishJob(companyId, actorOf(req), id(req), finishBody.parse(req.body));
    const [job, nextService, followUps] = await Promise.all([
      readJob(companyId, id(req)), readNextService(companyId, equipmentId), readJobs(companyId, followUpIds),
    ]);
    res.json({ job, nextService, followUps });
  }));
  router.post("/jobs/:id/cancel", shop, action(async (req, res, companyId) => {
    const { reason } = cancelBody.parse(req.body);
    res.json(await readJob(companyId, await cancelJob(companyId, actorOf(req), id(req), reason)));
  }));

  router.post("/jobs/:id/parts", shop, action(async (req, res, companyId) => {
    const part = partCreate.parse(req.body);
    res.status(201).json(await readJob(companyId, await addPart(companyId, id(req), part)));
  }));
  router.patch("/jobs/:id/parts/:partId", shop, action(async (req, res, companyId) => {
    const updates = pickProvided(partPatch.parse(req.body), req.body);
    res.json(await readJob(companyId, await updatePart(companyId, id(req), String(req.params.partId), updates)));
  }));
  router.delete("/jobs/:id/parts/:partId", shop, action(async (req, res, companyId) => {
    res.json(await readJob(companyId, await removePart(companyId, id(req), String(req.params.partId))));
  }));
}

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

  registerJobRoutes(router);

  app.use("/api/shop", router);
}
