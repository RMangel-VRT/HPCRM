import type { Express, RequestHandler } from "express";
import { accessRole } from "../../../../lib/db/src/accessRole";
import {
  snowHistoryImportInput, snowHistoryInvoicePatchInput, snowHistoryInvoiceQuery, snowHistoryLinkInput,
} from "../../../../lib/db/src/snowGuideContracts";
import type { UserWithContext } from "../auth";
import {
  confirmSuggestedMatches, listSnowHistoryInvoices, readSnowHistorySummary, setSnowHistoryCustomerLink, setSnowHistoryMatch,
} from "../services/snowHistory";
import { startSnowHistoryImport, type SnowHistoryDeps } from "../services/snowHistoryImport";
import { snowBillingGate } from "./snowBilling";
import { snowAction } from "./snowRoster";

const roleOf = (req: Parameters<RequestHandler>[0]) => accessRole((req.user as UserWithContext).activeRole);
/** Admin and office only; a billing tag alone does not open history. Runs after snowBillingGate. */
export const officeOnly: RequestHandler = (req, res, next) => {
  if (!["admin", "office"].includes(roleOf(req))) { res.status(403).send("Insufficient permissions"); return; }
  next();
};
const adminOnly: RequestHandler = (req, res, next) => {
  if (roleOf(req) !== "admin") { res.status(403).json({ message: "Admin access is required to load snow history." }); return; }
  next();
};
const actor = (req: Parameters<RequestHandler>[0]) => (req.user as UserWithContext).id;
const gates = [snowBillingGate, officeOnly];

export function registerSnowHistoryRoutes(app: Express, deps: SnowHistoryDeps = {}): void {
  app.get("/api/snow/history", ...gates, snowAction(async (req, res, companyId) => {
    res.json(await readSnowHistorySummary(companyId, roleOf(req) === "admin"));
  }));
  app.get("/api/snow/history/invoices", ...gates, snowAction(async (req, res, companyId) => {
    res.json(await listSnowHistoryInvoices(companyId, snowHistoryInvoiceQuery.parse(req.query)));
  }));
  app.post("/api/snow/history/import", ...gates, adminOnly, snowAction(async (req, res, companyId) => {
    const input = snowHistoryImportInput.parse(req.body ?? {});
    res.status(202).json(await startSnowHistoryImport(companyId, actor(req), input, deps));
  }));
  app.patch("/api/snow/history/invoices/:id", ...gates, snowAction(async (req, res, companyId) => {
    const input = snowHistoryInvoicePatchInput.parse(req.body);
    res.json(await setSnowHistoryMatch(companyId, actor(req), String(req.params.id), input));
  }));
  app.post("/api/snow/history/confirm-suggested", ...gates, snowAction(async (req, res, companyId) => {
    res.json(await confirmSuggestedMatches(companyId, actor(req)));
  }));
  app.put("/api/snow/history/customer-links/:qboCustomerId", ...gates, snowAction(async (req, res, companyId) => {
    const { customerId } = snowHistoryLinkInput.parse(req.body);
    res.json(await setSnowHistoryCustomerLink(companyId, actor(req), String(req.params.qboCustomerId), customerId));
  }));
}
