import type { Express, RequestHandler } from "express";
import {
  snowBillingLineCreateInput,
  snowBillingLinePatchInput,
  snowBillingSettingsPatchInput,
  snowEventDatesPatchInput,
  snowStormWeatherPatchInput,
} from "@workspace/db";
import type { UserWithContext } from "../auth";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { canSeeBilling } from "../lib/billing";
import { snowAction } from "./snowRoster";
import {
  patchStormWeatherSummary,
  readStormWeatherWithStatus,
  triggerStormWeatherRefreshInBackground,
} from "../services/snowStormWeather";
import {
  addStormBillingLine,
  createStormInvoices,
  deleteStormBillingLine,
  patchStormBillingLine,
  readSnowBillingSettings,
  readStormBillingReview,
  readStormSendList,
  runStormBillingBuild,
  updateSnowBillingSettings,
  updateStormDates,
} from "../services/snowBilling";

export const snowBillingGate: RequestHandler = (req, res, next) => {
  if (!req.isAuthenticated?.()) { res.status(401).send("Not authenticated"); return; }
  const user = req.user as UserWithContext;
  if (!user.activeCompanyId || !canSeeBilling(user)) {
    res.status(403).send("Insufficient permissions"); return;
  }
  const expected = req.get("X-Company-Id");
  if (expected && expected !== user.activeCompanyId) {
    res.status(409).json({ message: "Active company changed. Reload and try again." }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  next();
};

const snowSettingsReadGate: RequestHandler = (req, res, next) => {
  if (!req.isAuthenticated?.()) { res.status(401).send("Not authenticated"); return; }
  const user = req.user as UserWithContext;
  const role = accessRole(user.activeRole);
  if (!user.activeCompanyId || (!["admin", "office", "field_manager"].includes(role) && !canSeeBilling(user))) {
    res.status(403).send("Insufficient permissions"); return;
  }
  const expected = req.get("X-Company-Id");
  if (expected && expected !== user.activeCompanyId) {
    res.status(409).json({ message: "Active company changed. Reload and try again." }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  next();
};

const snowSettingsAdminGate: RequestHandler = (req, res, next) => {
  if (!req.isAuthenticated?.()) { res.status(401).send("Not authenticated"); return; }
  const user = req.user as UserWithContext;
  if (!user.activeCompanyId || accessRole(user.activeRole) !== "admin") {
    res.status(403).json({ message: "Admin access is required to change company snow billing defaults." }); return;
  }
  const expected = req.get("X-Company-Id");
  if (expected && expected !== user.activeCompanyId) {
    res.status(409).json({ message: "Active company changed. Reload and try again." }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  next();
};

export function registerSnowBillingRoutes(app: Express): void {
  app.get("/api/snow/billing-settings", snowSettingsReadGate, snowAction(async (_req, res, companyId) => {
    res.json(await readSnowBillingSettings(companyId));
  }));

  app.patch("/api/snow/billing-settings", snowSettingsAdminGate, snowAction(async (req, res, companyId) => {
    const userId = (req.user as UserWithContext).id;
    const input = snowBillingSettingsPatchInput.parse(req.body);
    res.json(await updateSnowBillingSettings(companyId, userId, input));
  }));

  app.get("/api/snow-events/:id/billing", snowBillingGate, snowAction(async (req, res, companyId) => {
    res.json(await readStormBillingReview(companyId, String(req.params.id)));
  }));

  app.post("/api/snow-events/:id/billing/build", snowBillingGate, snowAction(async (req, res, companyId) => {
    const userId = (req.user as UserWithContext).id;
    const id = String(req.params.id);
    const review = await runStormBillingBuild(companyId, id, userId);
    // HTTP pulls begin in the background only after the billing transaction has committed.
    const weather = await triggerStormWeatherRefreshInBackground(companyId, id, { ignoreIfRunning: true });
    res.json({
      ...review,
      weatherStatus: weather.weatherStatus,
      weatherStatusAt: weather.weatherStatusAt,
    });
  }));

  app.patch("/api/snow-events/:id/dates", snowBillingGate, snowAction(async (req, res, companyId) => {
    const userId = (req.user as UserWithContext).id;
    const id = String(req.params.id);
    const input = snowEventDatesPatchInput.parse(req.body);
    const review = await updateStormDates(companyId, id, userId, input);
    const weather = await triggerStormWeatherRefreshInBackground(companyId, id, { ignoreIfRunning: true });
    res.json({
      ...review,
      weatherStatus: weather.weatherStatus,
      weatherStatusAt: weather.weatherStatusAt,
    });
  }));

  app.get("/api/snow-events/:id/weather", snowBillingGate, snowAction(async (req, res, companyId) => {
    const { rows, weatherStatus, weatherStatusAt } = await readStormWeatherWithStatus(companyId, String(req.params.id));
    res.setHeader("X-Weather-Status", weatherStatus);
    if (weatherStatusAt) res.setHeader("X-Weather-Status-At", weatherStatusAt);
    res.json(rows);
  }));
  app.post("/api/snow-events/:id/weather/refresh", snowBillingGate, snowAction(async (req, res, companyId) => {
    const started = await triggerStormWeatherRefreshInBackground(companyId, String(req.params.id));
    res.status(202).json({
      weatherStatus: started.weatherStatus,
      weatherStatusAt: started.weatherStatusAt,
    });
  }));
  app.patch("/api/snow-events/:id/weather/:customerId", snowBillingGate, snowAction(async (req, res, companyId) => {
    res.json(await patchStormWeatherSummary(companyId, String(req.params.id), String(req.params.customerId),
      snowStormWeatherPatchInput.parse(req.body), (req.user as UserWithContext).id));
  }));

  app.post("/api/snow-events/:id/billing/lines", snowBillingGate, snowAction(async (req, res, companyId) => {
    const userId = (req.user as UserWithContext).id;
    const input = snowBillingLineCreateInput.parse(req.body);
    res.status(201).json(await addStormBillingLine(companyId, String(req.params.id), userId, input));
  }));

  app.patch("/api/snow-events/:id/billing/lines/:lineId", snowBillingGate, snowAction(async (req, res, companyId) => {
    const input = snowBillingLinePatchInput.parse(req.body);
    res.json(await patchStormBillingLine(companyId, String(req.params.id), String(req.params.lineId), input));
  }));

  app.delete("/api/snow-events/:id/billing/lines/:lineId", snowBillingGate, snowAction(async (req, res, companyId) => {
    const userId = (req.user as UserWithContext).id;
    await deleteStormBillingLine(companyId, String(req.params.id), String(req.params.lineId), userId);
    res.sendStatus(204);
  }));

  app.post("/api/snow-events/:id/invoices", snowBillingGate, snowAction(async (req, res, companyId) => {
    const userId = (req.user as UserWithContext).id;
    res.status(201).json(await createStormInvoices(companyId, String(req.params.id), userId));
  }));

  app.get("/api/snow-events/:id/invoices", snowBillingGate, snowAction(async (req, res, companyId) => {
    res.json(await readStormSendList(companyId, String(req.params.id)));
  }));
}
