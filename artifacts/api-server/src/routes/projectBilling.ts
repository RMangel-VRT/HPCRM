import { Router, type Express, type RequestHandler } from "express";
import { z } from "zod/v4";
import {
  invoiceIdSchema,
  progressBillInputSchema,
  progressDepositInputSchema,
  projectListQuerySchema,
  recordProjectProgressInputSchema,
  type ProjectRailCountsDto,
} from "@workspace/db/invoice-contracts";
import type { UserWithContext } from "../auth";
import { estimateAccess } from "../lib/estimateAccess";
import { invoiceAccess } from "../lib/invoiceAccess";
import { logger } from "../lib/logger";
import { postgresCode } from "../services/estimateErrors";
import { InvoiceError } from "../services/invoiceErrors";
import { isInvoiceCenterEnabled } from "../services/invoiceFeature";
import {
  billProjectDeposit,
  billProjectProgress,
  billProjectRemaining,
  listProjects,
  readProjectLedger,
  readTicketProjectLedger,
  recordProjectProgress,
} from "../services/projectBilling";
import { loadEstimatesBoard } from "./estimatesBoard";

const ESTIMATE_COUNT_STAGES = new Set(["estimating", "proposal", "sent", "decision"]);

const handle = (fn: RequestHandler): RequestHandler => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: "INVALID_REQUEST" });
      return;
    }
    if (error instanceof InvoiceError) {
      res.status(error.status).json({
        error: error.error,
        ...(error.detailMessage ? { message: error.detailMessage } : {}),
      });
      return;
    }
    if (error instanceof RangeError) {
      res.status(422).json({ error: "AMOUNT_OUT_OF_RANGE" });
      return;
    }
    const code = postgresCode(error);
    if (code === "23505") {
      res.status(409).json({ error: "CONFLICT" });
      return;
    }
    if (code === "22003") {
      res.status(422).json({ error: "AMOUNT_OUT_OF_RANGE" });
      return;
    }
    (req.log ?? logger).error(
      { code: code && /^[0-9A-Z]{5}$/.test(code) ? code : "PROJECT_BILLING_ERROR" },
      "Project billing request failed",
    );
    res.status(500).json({ error: "INTERNAL_ERROR" });
  }
};

const requireInvoiceCenter: RequestHandler = handle(async (req, res, next) => {
  if (!await isInvoiceCenterEnabled((req.user as UserWithContext).activeCompanyId)) {
    res.status(404).json({ error: "INVOICE_CENTER_DISABLED" });
    return;
  }
  next();
});

export function registerProjectBillingRoutes(app: Express) {
  const estimateBilling = Router({ mergeParams: true });
  estimateBilling.use(invoiceAccess, requireInvoiceCenter);

  estimateBilling.get("/", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const estimateId = invoiceIdSchema.parse(req.params.id);
    res.json(await readProjectLedger(u.activeCompanyId, estimateId));
  }));

  estimateBilling.post("/deposit", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const estimateId = invoiceIdSchema.parse(req.params.id);
    res.json(await billProjectDeposit(u.activeCompanyId, u.id, estimateId, progressDepositInputSchema.parse(req.body)));
  }));

  estimateBilling.post("/progress", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const estimateId = invoiceIdSchema.parse(req.params.id);
    res.json(await billProjectProgress(u.activeCompanyId, u.id, estimateId, progressBillInputSchema.parse(req.body)));
  }));

  estimateBilling.post("/remaining", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const estimateId = invoiceIdSchema.parse(req.params.id);
    z.object({}).strict().parse(req.body ?? {});
    res.json(await billProjectRemaining(u.activeCompanyId, u.id, estimateId));
  }));

  app.use("/api/estimates/:id/billing", estimateBilling);

  app.get("/api/tickets/:id/project-billing", invoiceAccess, requireInvoiceCenter, handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const ticketId = invoiceIdSchema.parse(req.params.id);
    res.json(await readTicketProjectLedger(u.activeCompanyId, ticketId));
  }));

  // PC1 Project Center: admin and office only (billing-tagged users are not enough).
  app.post("/api/estimates/:id/progress", estimateAccess, requireInvoiceCenter, handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const estimateId = invoiceIdSchema.parse(req.params.id);
    const input = recordProjectProgressInputSchema.parse(req.body);
    res.json(await recordProjectProgress(u.activeCompanyId, u.id, { estimateId }, input));
  }));

  app.post("/api/tickets/:id/progress", estimateAccess, requireInvoiceCenter, handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const ticketId = invoiceIdSchema.parse(req.params.id);
    const input = recordProjectProgressInputSchema.parse(req.body);
    res.json(await recordProjectProgress(u.activeCompanyId, u.id, { ticketId }, input));
  }));

  app.get("/api/projects", estimateAccess, requireInvoiceCenter, handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const query = projectListQuerySchema.parse(req.query);
    res.json(await listProjects(u.activeCompanyId, query));
  }));

  app.get("/api/projects/counts", estimateAccess, requireInvoiceCenter, handle(async (req, res) => {
    const u = req.user as UserWithContext;
    z.object({}).strict().parse(req.query);
    const [{ counts }, board] = await Promise.all([
      listProjects(u.activeCompanyId),
      loadEstimatesBoard(u.activeCompanyId),
    ]);
    const body: ProjectRailCountsDto = {
      ...counts,
      requests: board.stages.find(stage => stage.key === "new")?.tickets.length ?? 0,
      estimates: board.stages
        .filter(stage => ESTIMATE_COUNT_STAGES.has(stage.key))
        .reduce((sum, stage) => sum + stage.tickets.length, 0),
    };
    res.json(body);
  }));
}
