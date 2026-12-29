import type { Express } from "express";
import { snowGuideSaveInput } from "../../../../lib/db/src/snowGuideContracts";
import type { UserWithContext } from "../auth";
import { readSnowGuide, readSnowGuideList, saveSnowGuide } from "../services/snowGuides";
import { snowBillingGate } from "./snowBilling";
import { officeOnly } from "./snowHistory";
import { snowAction, snowSeasonParam } from "./snowRoster";

/** Admin and office with billing access. */
const gates = [snowBillingGate, officeOnly];

export function registerSnowGuideRoutes(app: Express): void {
  app.get("/api/snow/guide", ...gates, snowAction(async (req, res, companyId) => {
    res.json(await readSnowGuideList(companyId, snowSeasonParam(req)));
  }));
  app.get("/api/snow/guide/:customerId", ...gates, snowAction(async (req, res, companyId) => {
    res.json(await readSnowGuide(companyId, snowSeasonParam(req), String(req.params.customerId)));
  }));
  app.put("/api/snow/guide/:customerId", ...gates, snowAction(async (req, res, companyId) => {
    const input = snowGuideSaveInput.parse(req.body);
    res.json(await saveSnowGuide(companyId, (req.user as UserWithContext).id, snowSeasonParam(req), String(req.params.customerId), input));
  }));
}
