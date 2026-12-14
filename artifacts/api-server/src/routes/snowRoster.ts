import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { and, eq, sql } from "drizzle-orm";
import { companyUsers, snowPeople, snowPlanNeeds, snowSeasonEquipment, snowTeams, subcontractors } from "@workspace/db";
import { z } from "zod/v4";
import { db, type AppTransaction } from "../db";
import type { UserWithContext } from "../auth";
import { companyToday } from "../lib/companyDay";
import { insuranceStatus, snowPersonFields, snowTeamFields, subcontractorFields } from "../../../../lib/db/src/snowRosterContracts";
import { copySnowTeams, listSnowTeams, lockSnowCompany, requireSnowSeason, saveSnowTeam, SnowError } from "../services/snowTeams";
import { CompanyDocumentObjects } from "../services/companyDocumentObjects";
import { signDocumentGrant, readDocumentGrant } from "../services/customerDocumentGrants";
import { CustomerDocumentError, validateCustomerDocument } from "../services/customerDocumentContent";
import { ImageNormalizeError } from "../services/imageNormalize";
import { COMPANY_DOCUMENT_MAX_BYTES } from "../../../../lib/db/src/companyDocumentContracts";

type Action = (req: Request, res: Response, companyId: string) => Promise<void>;
export function snowAction(fn: Action) {
  return async (req: Request, res: Response): Promise<void> => {
    try { await fn(req, res, (req.user as UserWithContext).activeCompanyId); }
    catch (error) {
      if (error instanceof SnowError) { res.status(error.status).json({ message: error.message }); return; }
      if (error instanceof ImageNormalizeError) { res.status(error.status).json({ message: error.message }); return; }
      if (error instanceof z.ZodError) { res.status(400).json({ message: "Invalid snow details", errors: error.issues }); return; }
      if (error instanceof CustomerDocumentError) { res.status(error.status).json({ message: error.code }); return; }
      const cause = (error as { cause?: unknown })?.cause ?? error;
      const code = (cause as { code?: string | number })?.code;
      if (code === "23503") { res.status(409).json({ message: "This record is in use, or a linked record changed. Reload and try again." }); return; }
      if (code === "23505") { res.status(409).json({ message: "This user is already linked to a snow person in this company." }); return; }
      if (code === 404) { res.status(404).json({ message: "Stored file not found" }); return; }
      req.log?.error({ err: error }, "Snow operation failed");
      res.status(500).json({ message: "Snow operation failed. Reload and try again." });
    }
  };
}
export function snowSeasonParam(req: Request) {
  if (typeof req.query.season !== "string" || !req.query.season.trim()) throw new SnowError(400, "A season is required");
  return req.query.season;
}
const provided = <T extends Record<string, unknown>>(v: T) =>
  Object.fromEntries(Object.entries(v).filter(([, value]) => value !== undefined)) as T;
export async function validateSnowUser(tx: AppTransaction, companyId: string, userId?: string | null) {
  if (!userId) return;
  const [member] = await tx.select({ id: companyUsers.id }).from(companyUsers)
    .where(and(eq(companyUsers.companyId, companyId), eq(companyUsers.userId, userId), eq(companyUsers.status, "active")));
  if (!member) throw new SnowError(422, "User is not an active member of this company");
}
export async function requireSnowSubcontractor(tx: AppTransaction, companyId: string, id?: string | null) {
  if (!id) return;
  const [row] = await tx.select({ id: subcontractors.id }).from(subcontractors).where(and(eq(subcontractors.companyId, companyId), eq(subcontractors.id, id)));
  if (!row) throw new SnowError(422, "Subcontractor not found in this company");
}
export function registerSnowRosterRoutes(router: Router) {
  router.get("/people", snowAction(async (req, res, companyId) => {
    const seasonId = req.query.season === undefined ? null : snowSeasonParam(req);
    const teams = seasonId ? await listSnowTeams(companyId, seasonId) : [];
    const people = await db.select().from(snowPeople).where(eq(snowPeople.companyId, companyId)).orderBy(snowPeople.name);
    res.json(people.map(person => {
      const team = teams.find(t => t.members.some(m => m.id === person.id));
      return { ...person, team: team ? { id: team.id, name: team.name, color: team.color, leaderPersonId: team.leaderPersonId } : null };
    }));
  }));
  router.post("/people", snowAction(async (req, res, companyId) => {
    const input = provided(snowPersonFields.parse(req.body));
    const row = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      await validateSnowUser(tx, companyId, input.userId);
      return (await tx.insert(snowPeople).values({ ...input, companyId }).returning())[0];
    });
    res.status(201).json(row);
  }));
  router.patch("/people/:id", snowAction(async (req, res, companyId) => {
    const input = provided(snowPersonFields.partial().parse(req.body));
    const row = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      await validateSnowUser(tx, companyId, input.userId);
      const [person] = await tx.update(snowPeople).set({ ...input, updatedAt: new Date() })
        .where(and(eq(snowPeople.companyId, companyId), eq(snowPeople.id, String(req.params.id)))).returning();
      if (!person) throw new SnowError(404, "Snow person not found");
      return person;
    });
    res.json(row);
  }));
  router.delete("/people/:id", snowAction(async (req, res, companyId) => {
    await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const [row] = await tx.delete(snowPeople).where(and(eq(snowPeople.companyId, companyId), eq(snowPeople.id, String(req.params.id)))).returning();
      if (!row) throw new SnowError(404, "Snow person not found");
    });
    res.sendStatus(204);
  }));
  router.get("/teams", snowAction(async (req, res, companyId) => { res.json(await listSnowTeams(companyId, snowSeasonParam(req))); }));
  router.post("/teams/copy-forward", snowAction(async (req, res, companyId) => { res.status(201).json(await copySnowTeams(companyId, snowSeasonParam(req))); }));
  router.post("/teams", snowAction(async (req, res, companyId) => {
    res.status(201).json(await saveSnowTeam(companyId, snowSeasonParam(req), provided(snowTeamFields.parse(req.body))));
  }));
  router.patch("/teams/:id", snowAction(async (req, res, companyId) => {
    res.json(await saveSnowTeam(companyId, snowSeasonParam(req), provided(snowTeamFields.partial().parse(req.body)), String(req.params.id)));
  }));
  router.delete("/teams/:id", snowAction(async (req, res, companyId) => {
    const seasonId = snowSeasonParam(req);
    await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      await requireSnowSeason(tx, companyId, seasonId);
      await tx.delete(snowPlanNeeds).where(and(
        eq(snowPlanNeeds.companyId, companyId), eq(snowPlanNeeds.seasonId, seasonId),
        eq(snowPlanNeeds.teamId, String(req.params.id)),
        sql`EXISTS (SELECT 1 FROM snow_plan_needs other WHERE other.company_id = ${snowPlanNeeds.companyId}
          AND other.season_id = ${snowPlanNeeds.seasonId} AND other.customer_id = ${snowPlanNeeds.customerId}
          AND other.method = ${snowPlanNeeds.method} AND other.id <> ${snowPlanNeeds.id})`,
      ));
      const [row] = await tx.delete(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasonId), eq(snowTeams.id, String(req.params.id)))).returning();
      if (!row) throw new SnowError(404, "Snow team not found");
    });
    res.sendStatus(204);
  }));
}
export function subcontractorRouter(objects = new CompanyDocumentObjects()) {
  const router = Router();
  const get = async (companyId: string, id: string, connection: typeof db | AppTransaction = db) => {
    const [row] = await connection.select().from(subcontractors).where(and(eq(subcontractors.companyId, companyId), eq(subcontractors.id, id)));
    if (!row) throw new SnowError(404, "Subcontractor not found");
    return row;
  };
  router.get("/", snowAction(async (_req, res, companyId) => {
    const [subs, gear, teams] = await Promise.all([
      db.select().from(subcontractors).where(eq(subcontractors.companyId, companyId)).orderBy(subcontractors.name),
      db.select({ id: snowSeasonEquipment.id, name: snowSeasonEquipment.name, seasonId: snowSeasonEquipment.seasonId, subcontractorId: snowSeasonEquipment.subcontractorId })
        .from(snowSeasonEquipment).where(eq(snowSeasonEquipment.companyId, companyId)),
      db.select({ id: snowTeams.id, name: snowTeams.name, seasonId: snowTeams.seasonId, subcontractorId: snowTeams.subcontractorId })
        .from(snowTeams).where(eq(snowTeams.companyId, companyId)),
    ]);
    res.json(subs.map(sub => ({ ...sub, insuranceStatus: insuranceStatus(sub, companyToday()),
      equipment: gear.filter(e => e.subcontractorId === sub.id), teams: teams.filter(t => t.subcontractorId === sub.id) })));
  }));
  router.get("/:id", snowAction(async (req, res, companyId) => { res.json(await get(companyId, String(req.params.id))); }));
  router.post("/", snowAction(async (req, res, companyId) => {
    const input = provided(subcontractorFields.parse(req.body));
    const row = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      await validateSnowUser(tx, companyId, input.userId);
      return (await tx.insert(subcontractors).values({ ...input, companyId }).returning())[0];
    });
    res.status(201).json(row);
  }));
  router.patch("/:id", snowAction(async (req, res, companyId) => {
    const input = provided(subcontractorFields.partial().parse(req.body));
    const row = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      await get(companyId, String(req.params.id), tx);
      await validateSnowUser(tx, companyId, input.userId);
      return (await tx.update(subcontractors).set({ ...input, updatedAt: new Date() })
        .where(and(eq(subcontractors.companyId, companyId), eq(subcontractors.id, String(req.params.id)))).returning())[0];
    });
    res.json(row);
  }));
  router.delete("/:id", snowAction(async (req, res, companyId) => {
    await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const [row] = await tx.delete(subcontractors).where(and(eq(subcontractors.companyId, companyId), eq(subcontractors.id, String(req.params.id)))).returning();
      if (!row) throw new SnowError(404, "Subcontractor not found");
    });
    res.sendStatus(204);
  }));
  router.post("/:id/insurance/upload-url", snowAction(async (req, res, companyId) => {
    const sub = await get(companyId, String(req.params.id));
    const input = z.object({ fileName: z.string().min(1).max(255), fileSize: z.number().int().min(1).max(COMPANY_DOCUMENT_MAX_BYTES),
      contentType: z.string().max(150) }).strict().parse(req.body);
    if (!/\.(pdf|png|jpe?g|heic)$/i.test(input.fileName)) throw new SnowError(422, "Upload a PDF or image insurance certificate");
    const id = randomUUID(), namespace = `snow-insurance-${sub.id}`;
    const upload = await objects.upload(`company-documents/${companyId}/${namespace}/pending/${id}`);
    const grant = signDocumentGrant({ id, companyId, customerId: namespace, userId: (req.user as UserWithContext).id,
      path: upload.objectPath, filename: input.fileName, expires: Date.now() + 3600000 }, req.sessionID);
    // Signed current-file identity gives concurrent replacements optimistic
    // concurrency and makes a successfully used grant non-replayable.
    const token = signDocumentGrant({ id, companyId, customerId: namespace, userId: (req.user as UserWithContext).id,
      path: grant, filename: sub.coiFilePath ?? "", expires: Date.now() + 3600000 }, req.sessionID);
    res.json({ uploadURL: upload.uploadURL, uploadToken: token });
  }));
  router.post("/:id/insurance", snowAction(async (req, res, companyId) => {
    const { uploadToken } = z.object({ uploadToken: z.string().min(1).max(4096) }).strict().parse(req.body);
    const wrapper = readDocumentGrant(uploadToken, req.sessionID), grant = readDocumentGrant(wrapper.path, req.sessionID);
    const id = String(req.params.id), namespace = `snow-insurance-${id}`, userId = (req.user as UserWithContext).id;
    if (wrapper.companyId !== companyId || grant.companyId !== companyId || wrapper.customerId !== namespace || grant.customerId !== namespace ||
      wrapper.userId !== userId || grant.userId !== userId || wrapper.id !== grant.id || wrapper.expires < Date.now() || grant.expires < Date.now())
      throw new SnowError(404, "Insurance upload expired");
    const content = await validateCustomerDocument(await objects.read(grant.path, companyId, namespace));
    if (!["pdf", "jpg", "png"].includes(content.fileType)) throw new SnowError(422, "Upload a PDF or image insurance certificate");
    const row = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const sub = await get(companyId, id, tx);
      if ((sub.coiFilePath ?? "") !== wrapper.filename) throw new SnowError(409, "Insurance changed. Reload before uploading again.");
      const path = await objects.save(`company-documents/${companyId}/${namespace}/accepted/${grant.id}/${randomUUID()}`, content.buffer, content.mimeType);
      return (await tx.update(subcontractors).set({ coiFilePath: path, updatedAt: new Date() })
        .where(and(eq(subcontractors.companyId, companyId), eq(subcontractors.id, id))).returning())[0];
    });
    try { await objects.remove(grant.path, companyId, namespace); } catch (err) { req.log?.warn({ err }, "Insurance staging cleanup failed"); }
    res.status(201).json(row);
  }));
  router.get("/:id/insurance", snowAction(async (req, res, companyId) => {
    const sub = await get(companyId, String(req.params.id));
    if (!sub.coiFilePath) throw new SnowError(404, "Insurance certificate not found");
    const bytes = await objects.read(sub.coiFilePath, companyId, `snow-insurance-${sub.id}`);
    const pdf = bytes.subarray(0, 4).toString() === "%PDF";
    const png = bytes.subarray(1, 4).toString() === "PNG";
    res.set({ "Content-Type": pdf ? "application/pdf" : png ? "image/png" : "image/jpeg", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox", "Content-Disposition": `inline; filename="insurance.${pdf ? "pdf" : png ? "png" : "jpg"}"` });
    res.send(bytes);
  }));
  return router;
}
