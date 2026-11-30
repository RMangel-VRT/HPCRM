import { Router, type Express, type RequestHandler } from "express";
import { z } from "zod/v4";
import { and, asc, eq } from "drizzle-orm";
import { customers, statements } from "@workspace/db";
import type { UserWithContext } from "../auth";
import { db } from "../db";
import { invoiceAccess } from "../lib/invoiceAccess";
import { logger } from "../lib/logger";
import { InvoiceError, requireInvoice } from "../services/invoiceErrors";
import { isInvoiceCenterEnabled } from "../services/invoiceFeature";
import { buildStatement, listStatements, readStatement, refreshStatement, selectStatementInvoice, statementScope } from "../services/statements";
import { previewStatementEmail, emailStatement } from "../services/statementEmail";
import { renderStatementPdf, statementPdfs } from "../services/statementPdf";
import { statementContext } from "../services/statements";
import { StatementPdfError } from "../services/statementSources";
import { DocumentRendererUnavailable } from "../services/documents/browser";

const id = z.string().trim().min(1).max(150);
const params = z.object({ id, itemId: id.optional() });
const setting = z.object({ enabled: z.boolean() }).strict();
const handle = (fn: RequestHandler): RequestHandler => async (req, res, next) => {
  try { await fn(req, res, next); } catch (error) {
    if (error instanceof z.ZodError) { res.status(400).json({ error: "INVALID_REQUEST" }); return; }
    if (error instanceof StatementPdfError) {
      res.status(error.status).json({ error: error.error, invoiceNumber: error.invoiceNumber,
        message: `Could not fetch the QuickBooks PDF for invoice ${error.invoiceNumber}. Nothing was sent.` }); return;
    }
    if (error instanceof InvoiceError) { res.status(error.status).json({ error: error.error }); return; }
    if (error instanceof DocumentRendererUnavailable) { res.status(503).json({ error: "DOCUMENT_RENDERER_UNAVAILABLE" }); return; }
    if (error instanceof RangeError) { res.status(422).json({ error: "AMOUNT_OUT_OF_RANGE" }); return; }
    (req.log ?? logger).error("Statement request failed");
    res.status(500).json({ error: "INTERNAL_ERROR" });
  }
};
const owner: RequestHandler = (req, res, next) => {
  if (!["admin", "office"].includes((req.user as UserWithContext).activeRole)) { res.status(403).json({ error: "ACCESS_DENIED" }); return; }
  next();
};
export function registerStatementRoutes(app: Express) {
  const router = Router();
  router.use(invoiceAccess, handle(async (req, res, next) => {
    if (!await isInvoiceCenterEnabled((req.user as UserWithContext).activeCompanyId)) {
      res.status(404).json({ error: "INVOICE_CENTER_DISABLED" }); return;
    }
    next();
  }));
  router.get("/customers", handle(async (req, res) => {
    res.json(await db.select({ id: customers.id, name: customers.name }).from(customers).where(and(
      eq(customers.companyId, (req.user as UserWithContext).activeCompanyId), eq(customers.sendMonthlyStatement, true))).orderBy(asc(customers.name)));
  }));
  router.get("/customer/:id/setting", owner, handle(async (req, res) => {
    const row = requireInvoice((await db.select({ enabled: customers.sendMonthlyStatement }).from(customers).where(and(
      eq(customers.companyId, (req.user as UserWithContext).activeCompanyId), eq(customers.id, params.parse(req.params).id))))[0]);
    res.json(row);
  }));
  router.patch("/customer/:id/setting", owner, handle(async (req, res) => {
    const { enabled } = setting.parse(req.body);
    const row = requireInvoice((await db.update(customers).set({ sendMonthlyStatement: enabled, updatedAt: new Date() }).where(and(
      eq(customers.companyId, (req.user as UserWithContext).activeCompanyId), eq(customers.id, params.parse(req.params).id)))
      .returning({ enabled: customers.sendMonthlyStatement }))[0]);
    res.json(row);
  }));
  router.get("/", handle(async (req, res) => { res.json(await listStatements((req.user as UserWithContext).activeCompanyId)); }));
  router.post("/", handle(async (req, res) => { res.status(201).json(await buildStatement((req.user as UserWithContext).activeCompanyId, req.body)); }));
  router.get("/:id", handle(async (req, res) => { res.json(await readStatement((req.user as UserWithContext).activeCompanyId, params.parse(req.params).id)); }));
  router.post("/:id/refresh", handle(async (req, res) => {
    z.object({}).strict().parse(req.body);
    res.json(await refreshStatement((req.user as UserWithContext).activeCompanyId, params.parse(req.params).id));
  }));
  router.patch("/:id/items/:itemId", handle(async (req, res) => {
    const p = params.extend({ itemId: id }).parse(req.params);
    res.json(await selectStatementInvoice((req.user as UserWithContext).activeCompanyId, p.id, p.itemId, req.body));
  }));
  router.get("/:id/preview", handle(async (req, res) => {
    const u = req.user as UserWithContext, p = params.parse(req.params);
    const pdf = await db.transaction(async tx => {
      const row = requireInvoice((await tx.select().from(statements).where(statementScope(u.activeCompanyId, p.id)))[0]);
      const context = await statementContext(tx, u.activeCompanyId, row);
      return renderStatementPdf(tx, context.detail);
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
    res.setHeader("Content-Type", "application/pdf"); res.setHeader("Content-Disposition", `inline; filename="${pdf.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff"); res.send(pdf.buffer);
  }));
  router.get("/:id/pdf", handle(async (req, res) => {
    const row = requireInvoice((await db.select().from(statements).where(statementScope(
      (req.user as UserWithContext).activeCompanyId, params.parse(req.params).id)))[0]);
    if (row.status !== "sent" || !row.pdfObjectKey) throw new InvoiceError(404, "STATEMENT_PDF_NOT_FOUND");
    const buffer = await statementPdfs.read(row.pdfObjectKey);
    if (!buffer) throw new InvoiceError(404, "STATEMENT_PDF_NOT_FOUND");
    res.setHeader("Content-Type", "application/pdf"); res.setHeader("Content-Disposition", `inline; filename="${row.number}.pdf"`);
    res.setHeader("X-Content-Type-Options", "nosniff"); res.send(buffer);
  }));
  router.post("/:id/email-preview", handle(async (req, res) => {
    res.json(await previewStatementEmail(req.user as UserWithContext, params.parse(req.params).id, req.body));
  }));
  router.post("/:id/send", handle(async (req, res) => {
    res.json(await emailStatement(req.user as UserWithContext, params.parse(req.params).id, req.body));
  }));
  app.use("/api/statements", router);
}
