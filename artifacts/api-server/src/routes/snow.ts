import { Router, type Express, type RequestHandler } from "express";
import { and, desc, eq, isNotNull, lte } from "drizzle-orm";
import { equipment, seasons, snowSeasonEquipment, type Season } from "@workspace/db";
import { db } from "../db";
import type { UserWithContext } from "../auth";
import { companyToday } from "../lib/companyDay";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { settingsReadAllowed } from "../../../../lib/db/src/settingsPages";
import { seasonEquipmentFields, seasonEquipmentPatch, rentalDatesValid } from "../lib/snowEquipmentValidation";
import { registerSnowRosterRoutes, requireSnowSubcontractor, snowAction, subcontractorRouter } from "./snowRoster";
import { lockSnowCompany } from "../services/snowTeams";
import type { CompanyDocumentObjects } from "../services/companyDocumentObjects";
import { registerSnowPlanRoutes } from "./snowPlan";
import { registerSnowRunRoutes } from "./snowRuns";
import { registerSnowHistoryRoutes } from "./snowHistory";
import { registerSnowGuideRoutes } from "./snowGuide";
import type { SnowHistoryDeps } from "../services/snowHistoryImport";

const gate: RequestHandler = (req, res, next) => {
  if (!req.isAuthenticated?.()) { res.status(401).send("Not authenticated"); return; }
  const user = req.user as UserWithContext;
  const role = accessRole(user.activeRole);
  if (!user.activeCompanyId || !["admin", "office", "field_manager"].includes(role)) {
    res.status(403).send("Insufficient permissions"); return;
  }
  if (!["GET", "HEAD"].includes(req.method) && !["admin", "office"].includes(role)) {
    res.status(403).send("Insufficient permissions"); return;
  }
  const expected = req.get("X-Company-Id");
  if (expected && expected !== user.activeCompanyId) {
    res.status(409).json({ message: "Active company changed. Reload and try again." }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  next();
};
export function defaultSnowSeason(rows: Season[], today = companyToday()): Season | null {
  return rows.filter(row => row.startDate && row.endDate && row.startDate <= today && row.endDate >= today)
    .sort((a, b) => b.startDate!.localeCompare(a.startDate!) || a.id.localeCompare(b.id))[0] ?? null;
}
export function registerSnowRoutes(app: Express, dependencies: { insuranceObjects?: CompanyDocumentObjects; history?: SnowHistoryDeps } = {}): void {
  registerSnowRunRoutes(app, gate);
  registerSnowHistoryRoutes(app, dependencies.history);
  registerSnowGuideRoutes(app);
  const router = Router();
  router.use(gate);
  registerSnowRosterRoutes(router);
  registerSnowPlanRoutes(router);
  app.use("/api/subcontractors", gate, (req, res, next) => {
    const user = req.user as UserWithContext;
    // GET widens to Subcontractors page viewers; every other method keeps admin/office (gate above as well).
    const reader = ["GET", "HEAD"].includes(req.method) && settingsReadAllowed(user, "subcontractors");
    if (!reader && !["admin", "office"].includes(accessRole(user.activeRole))) {
      res.status(403).json({ message: "Insufficient permissions" }); return;
    }
    next();
  }, subcontractorRouter(dependencies.insuranceObjects));
  router.get("/season", async (req, res): Promise<void> => {
    const companyId = (req.user as UserWithContext).activeCompanyId;
    if (req.query.season !== undefined && (typeof req.query.season !== "string" || !req.query.season)) {
      res.status(400).json({ message: "Invalid season" }); return;
    }
    const rows = await db.select().from(seasons).where(and(eq(seasons.companyId, companyId),
      isNotNull(seasons.startDate), isNotNull(seasons.endDate), lte(seasons.startDate, seasons.endDate)))
      .orderBy(desc(seasons.startDate), seasons.id);
    const selected = req.query.season ? rows.find(row => row.id === req.query.season) : defaultSnowSeason(rows);
    if (req.query.season && !selected) { res.status(404).json({ message: "Dated season not found" }); return; }
    res.json({ season: selected ?? null, seasons: rows });
  });
  // Snow-only read projection: field managers do not gain access to Equipment.
  router.get("/equipment", async (req, res): Promise<void> => {
    res.json(await db.select({
      id: equipment.id, name: equipment.name, equipmentType: equipment.equipmentType,
      snowRole: equipment.snowRole, make: equipment.make, model: equipment.model, status: equipment.status,
      year: equipment.year, licensePlate: equipment.licensePlate,
    }).from(equipment).where(eq(equipment.companyId, (req.user as UserWithContext).activeCompanyId)).orderBy(equipment.name));
  });
  router.use("/season-equipment", async (req, res, next): Promise<void> => {
    if (typeof req.query.season !== "string" || !req.query.season) {
      res.status(400).json({ message: "A season is required" }); return;
    }
    const [season] = await db.select({ id: seasons.id }).from(seasons).where(and(
      eq(seasons.id, req.query.season), eq(seasons.companyId, (req.user as UserWithContext).activeCompanyId),
      isNotNull(seasons.startDate), isNotNull(seasons.endDate), lte(seasons.startDate, seasons.endDate)));
    if (!season) { res.status(404).json({ message: "Dated season not found" }); return; }
    next();
  });
  router.get("/season-equipment", async (req, res): Promise<void> => {
    res.json(await db.select().from(snowSeasonEquipment).where(and(
      eq(snowSeasonEquipment.companyId, (req.user as UserWithContext).activeCompanyId),
      eq(snowSeasonEquipment.seasonId, String(req.query.season)))).orderBy(snowSeasonEquipment.name));
  });
  router.post("/season-equipment", snowAction(async (req, res, companyId): Promise<void> => {
    const parsed = seasonEquipmentFields.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ message: "Invalid season equipment", errors: parsed.error.issues }); return; }
    const data = parsed.data;
    if (!rentalDatesValid(data)) { res.status(400).json({ message: "Until must not be before From" }); return; }
    const row = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      await requireSnowSubcontractor(tx, companyId, data.subcontractorId);
      return (await tx.insert(snowSeasonEquipment).values({
        ...data, companyId, seasonId: String(req.query.season),
        ...(data.ownership === "subcontractor" ? { rentalVendor: null, rentalRate: null, rentalFrom: null, rentalTo: null } : { subcontractorId: null }),
      }).returning())[0];
    });
    res.status(201).json(row);
  }));
  // Item URLs are used by the CRM. Collection PATCH/DELETE also accept a body
  // id, retaining the collection endpoint stated in the SN1 contract.
  router.patch(["/season-equipment/:id", "/season-equipment"], snowAction(async (req, res, companyId): Promise<void> => {
    const id = req.params.id ?? req.body?.id;
    if (typeof id !== "string" || !id.trim()) { res.status(400).json({ message: "An equipment id is required" }); return; }
    const body = req.params.id ? req.body : Object.fromEntries(Object.entries(req.body ?? {}).filter(([key]) => key !== "id"));
    const parsed = seasonEquipmentPatch.safeParse(body);
    if (!parsed.success) { res.status(400).json({ message: "Invalid season equipment", errors: parsed.error.issues }); return; }
    const result = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const scope = and(eq(snowSeasonEquipment.id, id),
        eq(snowSeasonEquipment.companyId, (req.user as UserWithContext).activeCompanyId),
        eq(snowSeasonEquipment.seasonId, String(req.query.season)));
      const [current] = await tx.select().from(snowSeasonEquipment).where(scope).for("update");
      if (!current) return { status: 404, body: { message: "Season equipment not found" } };
      const changes = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined));
      const merged = { ...current, ...changes };
      await requireSnowSubcontractor(tx, companyId, merged.subcontractorId);
      if (!rentalDatesValid(merged)) return { status: 400, body: { message: "Until must not be before From" } };
      const [row] = await tx.update(snowSeasonEquipment).set({
        ...changes, updatedAt: new Date(),
        ...(merged.ownership === "subcontractor" ? { rentalVendor: null, rentalRate: null, rentalFrom: null, rentalTo: null } : { subcontractorId: null }),
      }).where(scope).returning();
      return { status: 200, body: row };
    });
    res.status(result.status).json(result.body);
  }));
  router.delete(["/season-equipment/:id", "/season-equipment"], snowAction(async (req, res, companyId): Promise<void> => {
    const id = req.params.id ?? req.body?.id;
    if (typeof id !== "string" || !id.trim()) { res.status(400).json({ message: "An equipment id is required" }); return; }
    const row = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      return (await tx.delete(snowSeasonEquipment).where(and(eq(snowSeasonEquipment.id, id),
        eq(snowSeasonEquipment.companyId, companyId),
        eq(snowSeasonEquipment.seasonId, String(req.query.season)))).returning({ id: snowSeasonEquipment.id }))[0];
    });
    if (!row) { res.status(404).json({ message: "Season equipment not found" }); return; }
    res.sendStatus(204);
  }));
  app.use("/api/snow", router);
}
