import { Router, type Express, type RequestHandler } from "express";
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod/v4";
import { snowEvents, snowEventLog, snowRunStops, snowEventPropertyImpacts, customers, SNOW_RANGES, SNOW_SERVICE_TYPES,
  accumulationCheckCents, accumulationCheckScope } from "@workspace/db";
import { db, inTransaction } from "../db";
import type { UserWithContext } from "../auth";
import { requireMobileAuth } from "../mobileAuth";
import { storage } from "../storage";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { oneOffStopInput, runStopAction, stormDepth, stormEntryMode, stormTiming } from "../../../../lib/db/src/snowRunContracts";
import { snowAction } from "./snowRoster";
import { appendStormLog, buildRunSheets, eventScope, impactCompletion, readRunSheets, requireStorm, stormHasRecordedWork, stormSeason,
  syncImpactsFromRunSheet, updateRunStop, addRunStop, userSnowTeamIds } from "../services/snowRuns";
import { buildStormBillingLines } from "../services/snowBilling";
import { registerSnowBillingRoutes } from "./snowBilling";
import { lockSnowCompany, SnowError } from "../services/snowTeams";
import { companyToday } from "../lib/companyDay";
import { defaultSnowSeason } from "./snow";
import { seasons } from "@workspace/db";
import { readSnowPlan } from "../services/snowPlanRead";
import { GetSnowRunSheetsResponse, GetSnowStormLogResponse } from "@workspace/api-zod";
import { isInvoiceCenterEnabled } from "../services/invoiceFeature";
import { findSeededTicketType } from "../shared/ticketCapabilities";

const eventFields = {
  eventName: z.string().max(500).nullable().optional(),
  eventStartDateTime: z.iso.datetime({ offset: true }).optional(),
  eventEndDateTime: z.iso.datetime({ offset: true }).nullable().optional(),
  snowRange: z.enum(SNOW_RANGES).optional(), timing: stormTiming, entryMode: stormEntryMode,
  reportedTotalInches: z.preprocess(v => v === "" || v === null ? null : v, z.union([stormDepth, z.string().trim().regex(/^\d+(\.\d)?$/).transform(Number).pipe(stormDepth)]).nullable().optional()),
  trigger_inches: stormDepth.nullable().optional(), triggerInches: stormDepth.nullable().optional(),
  accumulationCheckEnabled: z.boolean().optional(),
  accumulationCheckCents,
  accumulationCheckScope,
  measurementNotes: z.string().max(10000).nullable().optional(), eventNotes: z.string().max(10000).nullable().optional(),
};
const ACCUMULATION_CHECK_KEYS = new Set(["accumulationCheckEnabled", "accumulationCheckCents", "accumulationCheckScope"]);
const eventInput = z.object(eventFields).strict();
const sessionOrBearer: RequestHandler = (req, res, next) => {
  if (req.get("Authorization")) { void requireMobileAuth()(req, res, next); return; }
  if (!req.isAuthenticated?.()) { res.status(401).json({ message: "Not authenticated" }); return; }
  next();
};
function expectedCompany(req: Parameters<RequestHandler>[0], companyId: string) {
  if (req.get("X-Company-Id") && req.get("X-Company-Id") !== companyId) throw new SnowError(409, "Active company changed. Reload and try again.");
}
export function registerSnowRunRoutes(app: Express, gate: RequestHandler) {
  // These two exact routes are intentionally outside the office/view router.
  // Being a member of a snow team grants access only to its sheet and actions.
  app.get("/api/snow/my-run-sheet", sessionOrBearer, snowAction(async (req, res, companyId) => {
    expectedCompany(req, companyId);
    res.setHeader("Cache-Control", "private, no-store");
    const [event] = await db.select().from(snowEvents).where(and(eq(snowEvents.companyId, companyId), ne(snowEvents.status, "locked")))
      .orderBy(desc(snowEvents.eventStartDateTime), desc(snowEvents.createdAt), snowEvents.id).limit(1);
    if (!event?.seasonId) { res.json(null); return; }
    const ids = await userSnowTeamIds(companyId, event.seasonId, (req.user as UserWithContext).id);
    if (!ids.length) { res.json(null); return; }
    if (ids.length > 1) throw new SnowError(409, "User belongs to more than one snow team in this season. Office review is required.");
    res.json(await readRunSheets(companyId, event, false, db, ids[0]));
  }));
  app.patch("/api/snow/run-stops/:id", sessionOrBearer, snowAction(async (req, res, companyId) => {
    expectedCompany(req, companyId);
    const user = req.user as UserWithContext;
    res.json(await updateRunStop(companyId, user.id, String(req.params.id), runStopAction.parse(req.body),
      !req.mobileTokenHash && ["admin", "office"].includes(accessRole(user.activeRole))));
  }));
  app.get("/api/snow/running", gate, snowAction(async (_req, res, companyId) => {
    const all = await db.select().from(snowEvents).where(and(eq(snowEvents.companyId, companyId), ne(snowEvents.status, "locked")))
      .orderBy(desc(snowEvents.eventStartDateTime), desc(snowEvents.createdAt), snowEvents.id);
    const stops = await db.select({ eventId: snowRunStops.snowEventId }).from(snowRunStops).where(eq(snowRunStops.companyId, companyId));
    const event = all.find(e => stops.some(s => s.eventId === e.id)) ?? null;
    const season = defaultSnowSeason(await db.select().from(seasons).where(eq(seasons.companyId, companyId)));
    const readiness = season ? (await readSnowPlan(companyId, season.id)).readiness : null;
    res.json({ event, sheets: event ? await readRunSheets(companyId, event) : null, readiness });
  }));
  const router = Router();
  router.use(gate);
  router.get("/", snowAction(async (req, res, companyId) => {
    if (req.query.preview === undefined) { res.json(await storage.getSnowEvents(companyId)); return; }
    if (typeof req.query.preview !== "string") throw new SnowError(400, "Invalid preview");
    let raw: unknown;
    try { raw = JSON.parse(req.query.preview); } catch { throw new SnowError(400, "Invalid preview"); }
    const input = z.object({ eventStartDateTime: z.iso.datetime({ offset: true }), reportedTotalInches: stormDepth, timing: stormTiming }).strict().parse(raw);
    const event = { id: "preview", companyId, eventName: null, eventStartDateTime: new Date(input.eventStartDateTime),
      eventEndDateTime: null, snowRange: SNOW_RANGES[0], reportedTotalInches: String(input.reportedTotalInches),
      triggerInches: input.reportedTotalInches, timing: input.timing ?? "overnight", entryMode: "run_sheets" as const, status: "draft" as const,
      seasonId: await stormSeason(db, companyId, new Date(input.eventStartDateTime)),
      accumulationCheckEnabled: false, accumulationCheckCents: null, accumulationCheckScope: "unserviced" as const,
      measurementNotes: null, eventNotes: null, createdByUserId: (req.user as UserWithContext).id, createdAt: new Date(), updatedAt: new Date() };
    res.json(await readRunSheets(companyId, event, true));
  }));
  router.post("/", snowAction(async (req, res, companyId) => {
    expectedCompany(req, companyId);
    const input = eventInput.parse(req.body);
    if (!input.eventStartDateTime || !input.snowRange) throw new SnowError(400, "Start time and accumulation range are required");
    const start = new Date(input.eventStartDateTime);
    if (input.eventEndDateTime && new Date(input.eventEndDateTime) < start) throw new SnowError(400, "End time must follow start");
    const userId = (req.user as UserWithContext).id;
    const result = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const entryMode = input.entryMode ?? "run_sheets";
      const [event] = await tx.insert(snowEvents).values({ companyId, createdByUserId: userId,
        eventName: input.eventName || `Snow Event - ${companyToday(start)}`, eventStartDateTime: start,
        eventEndDateTime: input.eventEndDateTime ? new Date(input.eventEndDateTime) : null,
        snowRange: input.snowRange!, timing: input.timing ?? "overnight", entryMode,
        reportedTotalInches: input.reportedTotalInches == null ? null : String(input.reportedTotalInches),
        triggerInches: input.reportedTotalInches ?? input.trigger_inches ?? input.triggerInches ?? null,
        seasonId: await stormSeason(tx, companyId, start),
        ...(input.accumulationCheckEnabled !== undefined ? { accumulationCheckEnabled: input.accumulationCheckEnabled } : {}),
        ...(input.accumulationCheckCents !== undefined ? { accumulationCheckCents: input.accumulationCheckCents } : {}),
        ...(input.accumulationCheckScope !== undefined ? { accumulationCheckScope: input.accumulationCheckScope } : {}),
        measurementNotes: input.measurementNotes, eventNotes: input.eventNotes }).returning();
      await appendStormLog(tx, companyId, event.id, userId, `Storm started · ${event.snowRange} · ${event.timing} order · ${entryMode === "log" ? "log mode" : "run sheets"}`);
      if (event.entryMode === "run_sheets") await buildRunSheets(tx, companyId, event, userId);
      return event;
    });
    res.json(result);
  }));
  router.patch("/:id", snowAction(async (req, res, companyId) => {
    expectedCompany(req, companyId);
    const input = eventInput.parse(req.body);
    const changes = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    const changeKeys = Object.keys(changes);
    const checkOnlyPatch = changeKeys.length > 0 && changeKeys.every(k => ACCUMULATION_CHECK_KEYS.has(k));
    const userId = (req.user as UserWithContext).id;
    const result = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const existing = await requireStorm(tx, companyId, String(req.params.id), !checkOnlyPatch);
      const nextMode = input.entryMode ?? existing.entryMode;
      const switchedToLog = existing.entryMode === "run_sheets" && nextMode === "log";
      const switchedToRunSheets = existing.entryMode === "log" && nextMode === "run_sheets";
      if (switchedToLog && await stormHasRecordedWork(tx, companyId, existing.id))
        throw new SnowError(409, "Cannot switch to log mode after work has been recorded on a run sheet");
      const { trigger_inches, triggerInches, ...scalar } = changes;
      const depth = input.reportedTotalInches !== undefined ? input.reportedTotalInches : input.trigger_inches !== undefined ? input.trigger_inches : input.triggerInches;
      const start = input.eventStartDateTime ? new Date(input.eventStartDateTime) : existing.eventStartDateTime;
      // Season/order remain the create-time snapshot even if the display date changes.
      const end = input.eventEndDateTime === undefined ? existing.eventEndDateTime : input.eventEndDateTime ? new Date(input.eventEndDateTime) : null;
      if (end && end < start) throw new SnowError(400, "End time must follow start");
      const [event] = await tx.update(snowEvents).set({ ...scalar, eventStartDateTime: start, eventEndDateTime: end,
        ...(input.reportedTotalInches !== undefined ? { reportedTotalInches: input.reportedTotalInches == null ? null : String(input.reportedTotalInches) } : {}),
        ...(depth !== undefined ? { triggerInches: depth } : {}), updatedAt: new Date() }).where(eventScope(companyId, existing.id)).returning();
      const checkChanged = existing.accumulationCheckEnabled !== event.accumulationCheckEnabled
        || existing.accumulationCheckCents !== event.accumulationCheckCents
        || existing.accumulationCheckScope !== event.accumulationCheckScope;
      await appendStormLog(tx, companyId, event.id, userId, `Storm details updated${depth !== undefined ? ` · reported depth ${depth ?? "not stated"}"` : ""}${nextMode !== existing.entryMode ? ` · ${nextMode === "log" ? "log mode" : "run sheets"}` : ""}${checkChanged ? ` · accumulation check ${event.accumulationCheckEnabled ? "on" : "off"}` : ""}`);
      if (switchedToLog) {
        await tx.delete(snowRunStops).where(and(eq(snowRunStops.companyId, companyId), eq(snowRunStops.snowEventId, event.id), eq(snowRunStops.oneOff, false)));
        await syncImpactsFromRunSheet(tx, companyId, event.id);
      } else if (event.entryMode === "run_sheets" && (switchedToRunSheets || (event.triggerInches != null && (existing.triggerInches == null || event.triggerInches > existing.triggerInches)))) {
        await buildRunSheets(tx, companyId, event, userId);
      } else if (!checkOnlyPatch) {
        await syncImpactsFromRunSheet(tx, companyId, event.id);
      }
      if (checkChanged) {
        await buildStormBillingLines(tx, companyId, event, { checksOnly: true });
      }
      return event;
    });
    res.json(result);
  }));
  router.get("/:id/run-sheets", snowAction(async (req, res, companyId) => {
    const result = await readRunSheets(companyId, await requireStorm(db, companyId, String(req.params.id)));
    // Dates are serialized at the HTTP boundary before generated output validation.
    GetSnowRunSheetsResponse.parse(JSON.parse(JSON.stringify(result)));
    res.json(result);
  }));
  router.post("/:id/run-stops", snowAction(async (req, res, companyId) => {
    res.status(201).json(await addRunStop(companyId, String(req.params.id), (req.user as UserWithContext).id, oneOffStopInput.parse(req.body)));
  }));
  router.get("/:id/log", snowAction(async (req, res, companyId) => {
    await requireStorm(db, companyId, String(req.params.id));
    const result = await db.select().from(snowEventLog).where(and(eq(snowEventLog.companyId, companyId),
      eq(snowEventLog.snowEventId, String(req.params.id)))).orderBy(desc(snowEventLog.at), snowEventLog.id);
    GetSnowStormLogResponse.parse(JSON.parse(JSON.stringify(result)));
    res.json(result);
  }));
  router.get("/:id/impacts", snowAction(async (req, res, companyId) => {
    await requireStorm(db, companyId, String(req.params.id));
    const eligible = await impactCompletion(companyId, String(req.params.id));
    res.json((await storage.getSnowEventPropertyImpacts(String(req.params.id), companyId)).map(i => ({ ...i, ticketEligible: eligible(i) })));
  }));
  router.post("/:id/lock", snowAction(async (req, res, companyId) => {
    res.json(await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const event = await requireStorm(tx, companyId, String(req.params.id));
      if (event.status === "locked") return event;
      await syncImpactsFromRunSheet(tx, companyId, event.id);
      await appendStormLog(tx, companyId, event.id, (req.user as UserWithContext).id, "Storm locked");
      return (await tx.update(snowEvents).set({ status: "locked", updatedAt: new Date() }).where(eventScope(companyId, event.id)).returning())[0];
    }));
  }));
  router.delete("/:id", snowAction(async (req, res, companyId) => {
    await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const event = await requireStorm(tx, companyId, String(req.params.id), true);
      await tx.delete(snowEvents).where(eventScope(companyId, event.id));
    });
    res.json({ success: true });
  }));
  const manualFields = z.object({ serviceTypes: z.array(z.enum(SNOW_SERVICE_TYPES)).optional(),
    siteNotes: z.string().nullable().optional(), laborHours: z.string().nullable().optional(),
    materialUsed: z.string().nullable().optional() }).strict();
  router.post(["/:id/impacts", "/:id/impacts/bulk"], snowAction(async (req, res, companyId) => {
    const bulk = req.path.endsWith("/bulk");
    const input = bulk ? z.object({ customerIds: z.array(z.string().min(1)).min(1).max(10000),
      serviceTypes: z.array(z.enum(SNOW_SERVICE_TYPES)).optional() }).strict().parse(req.body)
      : z.object({ customerId: z.string().min(1), ...manualFields.shape }).strict().parse(req.body);
    const ids = "customerIds" in input ? [...new Set(input.customerIds)] : [input.customerId];
    const result = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const event = await requireStorm(tx, companyId, String(req.params.id), true);
      const known = await tx.select({ id: customers.id }).from(customers).where(eq(customers.companyId, companyId));
      if (ids.some(id => !known.some(c => c.id === id))) throw new SnowError(422, "Property not found in this company");
      const existing = await tx.select().from(snowEventPropertyImpacts).where(and(
        eq(snowEventPropertyImpacts.companyId, companyId), eq(snowEventPropertyImpacts.snowEventId, event.id)));
      const created = [];
      for (const customerId of ids) {
        if (existing.some(i => i.customerId === customerId)) continue;
        const fields = "customerIds" in input ? { serviceTypes: input.serviceTypes ?? [] } : manualFields.parse(
          Object.fromEntries(Object.entries(input).filter(([k]) => k !== "customerId")));
        created.push((await tx.insert(snowEventPropertyImpacts).values({ ...fields, companyId, snowEventId: event.id, customerId, runSheetManaged: false }).returning())[0]);
      }
      await appendStormLog(tx, companyId, event.id, (req.user as UserWithContext).id, `${created.length} properties added by office`);
      return created;
    });
    res.json(bulk ? result : result[0] ?? null);
  }));
  router.patch("/:id/impacts/:impactId", snowAction(async (req, res, companyId) => {
    const input = manualFields.parse(req.body);
    const result = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const event = await requireStorm(tx, companyId, String(req.params.id), true);
      const scope = and(eq(snowEventPropertyImpacts.companyId, companyId), eq(snowEventPropertyImpacts.snowEventId, event.id),
        eq(snowEventPropertyImpacts.id, String(req.params.impactId)));
      const [impact] = await tx.select().from(snowEventPropertyImpacts).where(scope);
      if (!impact) throw new SnowError(404, "Impact not found");
      if (impact.runSheetManaged && ["serviceTypes", "laborHours", "materialUsed"].some(k => Object.hasOwn(input, k)))
        throw new SnowError(422, "Run-sheet services and labor are managed on the team's sheet");
      const [updated] = await tx.update(snowEventPropertyImpacts).set({ ...input, updatedAt: new Date() }).where(scope).returning();
      await appendStormLog(tx, companyId, event.id, (req.user as UserWithContext).id, `Affected property ${impact.customerId} updated by office`);
      return updated;
    });
    res.json(result);
  }));
  router.delete("/:id/impacts/:impactId", snowAction(async (req, res, companyId) => {
    await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const event = await requireStorm(tx, companyId, String(req.params.id), true);
      const scope = and(eq(snowEventPropertyImpacts.companyId, companyId), eq(snowEventPropertyImpacts.snowEventId, event.id),
        eq(snowEventPropertyImpacts.id, String(req.params.impactId)));
      const [impact] = await tx.select().from(snowEventPropertyImpacts).where(scope);
      if (!impact) throw new SnowError(404, "Impact not found");
      if (impact.runSheetManaged) throw new SnowError(422, "Run-sheet properties cannot be removed from Affected Properties");
      await tx.delete(snowEventPropertyImpacts).where(scope);
      await appendStormLog(tx, companyId, event.id, (req.user as UserWithContext).id, `Hand-added property ${impact.customerId} removed`);
    });
    res.json({ success: true });
  }));
  // Preserve the legacy ticket workflow, but serialize its eligibility decision
  // with depth changes, execution actions and event locking.
  router.post("/:id/generate-tickets", snowAction(async (req, res, companyId) => {
    if (await isInvoiceCenterEnabled(companyId)) {
      res.status(409).json({ error: "USE_INVOICE_CENTER", message: "Create snow invoice drafts in Invoice Center." }); return;
    }
    const result = await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const event = await requireStorm(tx, companyId, String(req.params.id), true);
      return inTransaction(tx, async () => {
        const eligible = await impactCompletion(companyId, event.id, tx);
        const impacts = (await storage.getSnowEventPropertyImpacts(event.id, companyId)).filter(i => i.billingStatus === "not_created" && eligible(i));
        if (!impacts.length) throw new SnowError(400, "No properties pending ticket creation");
        const type = findSeededTicketType(await storage.getTicketTypes(companyId), "invoice");
        if (!type) throw new SnowError(400, "No 'Invoice' ticket type found. Please create one first.");
        const statuses = await storage.getTicketTypeStatuses(type.id);
        if (!statuses.length) throw new SnowError(400, "Invoice ticket type has no statuses");
        const initialStatus = statuses.sort((a, b) => a.displayOrder - b.displayOrder)[0];
        const dateStr = new Date(event.eventStartDateTime).toISOString().split("T")[0];
        const created = [];
        for (const impact of impacts) {
          const description = [`Storm Date: ${dateStr}`, `Accumulation: ${event.snowRange}`,
            event.reportedTotalInches ? `Reported Total: ${event.reportedTotalInches}"` : null,
            `Services: ${(impact.serviceTypes || []).join(", ") || "N/A"}`,
            event.eventNotes ? `Event Notes: ${event.eventNotes}` : null, impact.siteNotes ? `Site Notes: ${impact.siteNotes}` : null].filter(Boolean).join("\n");
          const ticket = await storage.createTicket({ companyId, ticketTypeId: type.id, currentStatusId: initialStatus.id,
            title: `Snow Event (${event.snowRange}) - ${impact.customerName} - ${dateStr}`, description,
            customerId: impact.customerId, assignedToId: (req.user as UserWithContext).id, createdById: (req.user as UserWithContext).id,
            priority: "normal", workType: "contract", invoiceCategory: "snow", billingBehavior: "no_invoice" });
          await storage.updateSnowEventPropertyImpact(impact.id, companyId, { billingStatus: "ticket_created", ticketId: ticket.id });
          created.push(ticket);
        }
        if (event.status === "draft") await storage.updateSnowEvent(event.id, companyId, { status: "ready" });
        await appendStormLog(tx, companyId, event.id, (req.user as UserWithContext).id, `${created.length} invoice tickets generated`);
        return { created: created.length, tickets: created };
      });
    });
    res.json(result);
  }));
  registerSnowBillingRoutes(app);
  app.use("/api/snow-events", router);
}
