import type { Router } from "express";
import { z } from "zod/v4";
import { snowNeedsInput, snowSitePatch } from "@workspace/db";
import { snowAction, snowSeasonParam } from "./snowRoster";
import { readSnowPlan } from "../services/snowPlanRead";
import { assignSnowNeed, copySnowPlan, reorderSnowStops, savePropertyNeeds, saveSnowSite } from "../services/snowPlan";
import { SnowError } from "../services/snowTeams";

export function registerSnowPlanRoutes(router: Router) {
  router.get("/plan", snowAction(async (req, res, companyId) => {
    res.json(await readSnowPlan(companyId, snowSeasonParam(req)));
  }));
  router.put("/plan/needs/:customerId", snowAction(async (req, res, companyId) => {
    await savePropertyNeeds(companyId, snowSeasonParam(req), String(req.params.customerId), snowNeedsInput.parse(req.body).needs);
    res.json({ ok: true });
  }));
  router.patch("/plan/needs/:id/team", snowAction(async (req, res, companyId) => {
    const { teamId } = z.object({ teamId: z.preprocess(v => v === "" ? null : v, z.string().min(1).nullable()) }).strict().parse(req.body);
    await assignSnowNeed(companyId, String(req.params.id), teamId);
    res.json({ ok: true });
  }));
  router.put("/teams/:id/stops", snowAction(async (req, res, companyId) => {
    const input = z.object({ customerIds: z.array(z.string().min(1)).max(10000) }).strict().parse(req.body);
    await reorderSnowStops(companyId, String(req.params.id), input.customerIds);
    res.json({ ok: true });
  }));
  router.patch("/sites/:customerId", snowAction(async (req, res, companyId) => {
    const input = snowSitePatch.parse(req.body);
    // Empty enum input is normalized by the shared validator; explicit null/blank clears this nullable owner.
    await saveSnowSite(companyId, String(req.params.customerId), { ...input,
      ...(Object.hasOwn(req.body, "priorityTag") && input.priorityTag === undefined ? { priorityTag: null } : {}) });
    res.json({ ok: true });
  }));
  router.post("/plan/copy-from", snowAction(async (req, res, companyId) => {
    if (typeof req.query.from !== "string" || !req.query.from.trim()) throw new SnowError(400, "A source season is required");
    await copySnowPlan(companyId, snowSeasonParam(req), req.query.from);
    res.json({ ok: true });
  }));
}
