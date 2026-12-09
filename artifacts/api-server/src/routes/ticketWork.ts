import type { Express, Response } from "express";
import { z } from "zod/v4";
import type { UserWithContext } from "../auth";
import { canSeeBilling } from "../lib/billing";
import { matchesCapturedCompany } from "../lib/capturedCompany";
import { ContractCenterError } from "../lib/contractCenterService";
import { logger } from "../lib/logger";
import { VisitError } from "../lib/visitLocks";
import { InvoiceError } from "../services/invoiceErrors";
import { moveLegacyInvoiceTicket } from "../services/invoiceFeeders";
import { getTicketWork, putTicketWork, startTicketInvoice, TicketWorkError } from "../services/ticketWork";

function fail(res: Response, error: unknown) {
  if (error instanceof TicketWorkError) {
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof InvoiceError) {
    res.status(error.status).json({ error: error.error, message: error.error });
    return;
  }
  if (error instanceof VisitError) {
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof ContractCenterError) {
    res.status(error.status).json({ error: "CONTRACT_ERROR", message: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    const first = error.issues[0];
    res.status(400).json({ error: "INVALID_REQUEST", message: first?.message || "Invalid request payload" });
    return;
  }
  if (error instanceof RangeError) {
    res.status(400).json({ error: "INVALID_VALUE", message: error.message });
    return;
  }
  logger.error({ err: error }, "Ticket work request failed");
  res.status(500).json({ error: "TICKET_WORK_ERROR", message: "Failed to process ticket work" });
}

export function registerTicketWorkRoutes(app: Express): void {
  app.get("/api/tickets/:id/work", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!req.isAuthenticated?.()) {
      res.status(401).json({ error: "NOT_AUTHENTICATED", message: "Not authenticated" });
      return;
    }
    const user = req.user as UserWithContext;
    if (!user.activeCompanyId || !canSeeBilling(user)) {
      res.status(403).json({ error: "ACCESS_DENIED", message: "Access denied" });
      return;
    }
    if (!matchesCapturedCompany(req, res, user.activeCompanyId)) return;

    try {
      const work = await getTicketWork(user.activeCompanyId, String(req.params.id));
      res.json(work);
    } catch (error) {
      fail(res, error);
    }
  });

  app.put("/api/tickets/:id/work", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!req.isAuthenticated?.()) {
      res.status(401).json({ error: "NOT_AUTHENTICATED", message: "Not authenticated" });
      return;
    }
    const user = req.user as UserWithContext;
    if (!user.activeCompanyId || !canSeeBilling(user)) {
      res.status(403).json({ error: "ACCESS_DENIED", message: "Access denied" });
      return;
    }
    if (!matchesCapturedCompany(req, res, user.activeCompanyId)) return;

    try {
      const work = await putTicketWork(user.activeCompanyId, user, String(req.params.id), req.body);
      res.json(work);
    } catch (error) {
      fail(res, error);
    }
  });

  app.post("/api/tickets/:id/start-invoice", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!req.isAuthenticated?.()) {
      res.status(401).json({ error: "NOT_AUTHENTICATED", message: "Not authenticated" });
      return;
    }
    const user = req.user as UserWithContext;
    if (!user.activeCompanyId || !canSeeBilling(user)) {
      res.status(403).json({ error: "ACCESS_DENIED", message: "Access denied" });
      return;
    }
    if (!matchesCapturedCompany(req, res, user.activeCompanyId)) return;

    try {
      const invoice = await startTicketInvoice(user.activeCompanyId, user, String(req.params.id));
      res.json(invoice);
    } catch (error) {
      fail(res, error);
    }
  });

  app.post("/api/tickets/:id/move-to-invoice-center", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!req.isAuthenticated?.()) {
      res.status(401).json({ error: "NOT_AUTHENTICATED", message: "Not authenticated" });
      return;
    }
    const user = req.user as UserWithContext;
    if (!user.activeCompanyId || !canSeeBilling(user)) {
      res.status(403).json({ error: "ACCESS_DENIED", message: "Access denied" });
      return;
    }
    if (!matchesCapturedCompany(req, res, user.activeCompanyId)) return;

    try {
      const result = await moveLegacyInvoiceTicket(user.activeCompanyId, user.id, String(req.params.id));
      res.json(result);
    } catch (error) {
      fail(res, error);
    }
  });
}
