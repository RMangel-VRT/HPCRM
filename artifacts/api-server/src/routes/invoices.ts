import { Router, type Express, type RequestHandler } from "express";
import { z } from "zod/v4";
import { CreateInvoiceSupplementBody, ListInvoiceChangeOrdersResponse, GetMonthlyInvoiceSendListResponse, SendInvoiceTestResponse } from "@workspace/api-zod";
import { createInvoiceSchema, patchInvoiceSchema, createInvoiceLineSchema, patchInvoiceLineSchema, INVOICE_PREFIXES,
   reorderInvoiceLinesSchema, cancelInvoiceSchema, isInvoiceCatalogLineBody, replaceInvoiceLineSchema, invoiceListQuerySchema, invoiceIdSchema, pushInvoiceSchema, voidInvoiceSchema } from "@workspace/db/invoice-contracts";
import { readSnowBillingSettings } from "../services/snowBilling";
import type { UserWithContext } from "../auth";
import { db } from "../db";
import { invoiceAccess } from "../lib/invoiceAccess";
import { revenueByTradeReport } from "../services/revenueByTradeReport";
import { tieOutReport } from "../services/tieOutReport";
import { logger } from "../lib/logger";
import { InvoiceError } from "../services/invoiceErrors";
import { postgresCode, EstimateError } from "../services/estimateErrors";
import { isInvoiceCenterEnabled } from "../services/invoiceFeature";
import { listInvoices, readInvoice, readInvoiceEvents } from "../services/invoiceReads";
import { renderInvoicePdf } from "../services/invoicePdf";
import { pushInvoice, voidInvoice } from "../services/invoiceQbo";
import { updateQboInvoice, acknowledgeInvoiceDrift } from "../services/invoiceQbo";
import { countUnfrozenIssuedInvoices, freezeIssuedInvoiceItems } from "../services/invoiceQboFreeze";
import { paymentPullStatus, pullPayments, requestPaymentRefresh } from "../services/invoicePayments";
import { acknowledgeInvoiceDriftSchema, refreshInvoicePaymentsSchema } from "@workspace/db/invoice-contracts";
import { countOutdatedIssuedInvoicePdfs, ensureIssuedInvoicePdf, readIssuedInvoicePdf, rebuildIssuedInvoicePdfs } from "../services/invoiceIssuedPdf";
import { emailInvoice, markInvoiceSent, previewInvoiceEmail, testInvoiceEmail } from "../services/invoiceEmail";
import { monthlySendList } from "../services/invoiceMonthlySendList";
import { previewEstimateRates } from "../services/estimateRates";
import { listInvoicePickerPlants } from "../services/invoicePicker";
import { estimateQuickCatalog } from "../services/estimateQuickItems";
import { estimateCategoryCatalog } from "../services/estimateServiceCategories";
import { irrigationCatalog } from "../lib/irrigationCatalog";
import { storage } from "../storage";
import { QUICK_ITEM_KINDS } from "@workspace/db";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { DocumentRendererUnavailable } from "../services/documents/browser";
import { createDraftInvoice, patchDraftInvoice, createInvoiceLine, patchInvoiceLine, replaceInvoiceLine, duplicateInvoiceLine,
  deleteInvoiceLine, reorderInvoiceLines, cancelDraftInvoice, reviseInvoice } from "../services/invoices";
import { monthlyRunInput, componentCategoryInput } from "@workspace/db/invoice-contracts";
import { createSupplementalInvoice, listInvoiceChangeOrders } from "../services/invoiceChangeOrders";
import { createDraftFromJob, rebuildInvoiceFromWork, waitingInvoiceJobs } from "../services/invoiceFeeders";
import { sourceInvoicePanel } from "../services/invoiceJobSources";
import { applyInvoiceQuote, acknowledgeEstimateTotal } from "../services/invoiceJobActions";
import { previewMonthlyRun, createMonthlyRun, saveComponentCategories, monthlyRunReminder, unbilledContractPayments } from "../services/invoiceMonthly";
import { ImageNormalizeError } from "../services/imageNormalize";
import {
  attachInvoicePhoto,
  deleteInvoicePhoto,
  listInvoicePhotos,
  patchInvoicePhoto,
  readInvoicePhotoImage,
  readInvoicePhotoRow,
  registerInvoicePhoto,
  reorderInvoicePhotos,
  resolveInvoiceSourcePhotos,
  startInvoicePhotoUpload,
} from "../services/invoicePhotos";
import {
  attachInvoicePhotoSchema,
  invoicePhotoUploadUrlSchema,
  patchInvoicePhotoSchema,
  registerInvoicePhotoSchema,
  reorderInvoicePhotosSchema,
} from "@workspace/db/invoice-contracts";

const handle = (fn: RequestHandler): RequestHandler => async (req, res, next) => {
  try { await fn(req, res, next); } catch (error) {
    if (error instanceof DocumentRendererUnavailable) {
      res.status(503).json({ error: "DOCUMENT_RENDERER_UNAVAILABLE" }); return;
    }
    if (error instanceof ImageNormalizeError) {
      res.status(error.status).json({ error: "INVALID_PHOTO", message: error.message }); return;
    }
    if (error instanceof z.ZodError) { res.status(400).json({ error: "INVALID_REQUEST" }); return; }
    if (error instanceof InvoiceError) { res.status(error.status).json({ error: error.error,
      ...(error.detailMessage ? { message: error.detailMessage } : {}),
      ...(error.error === "INVOICE_PAID" ? { message: "Paid invoices can't be revised. Ask the bookkeeper about a credit." } : {}) }); return; }
    // Shared estimate resolvers (IC12 snapshots and catalog saves) keep their own safe codes.
    if (error instanceof EstimateError) { res.status(error.status).json({ error: error.error, ...error.extra }); return; }
    if (error instanceof RangeError) { res.status(422).json({ error: "AMOUNT_OUT_OF_RANGE" }); return; }
    const code = postgresCode(error);
    if (code === "23505") { res.status(409).json({ error: "CONFLICT" }); return; }
    if (code === "22003") { res.status(422).json({ error: "AMOUNT_OUT_OF_RANGE" }); return; }
    // Never log PostgreSQL detail, message, raw errors or request bodies.
    (req.log ?? logger).error({ code: code && /^[0-9A-Z]{5}$/.test(code) ? code : "INVOICE_ERROR" }, "Invoice request failed");
    res.status(500).json({ error: "INTERNAL_ERROR" });
  }
};
const path = z.object({ id: invoiceIdSchema, lineId: invoiceIdSchema.optional() });
export function registerInvoiceRoutes(app: Express) {
  const router = Router();
  router.use(invoiceAccess);
  router.get("/feature", handle(async (req, res) => {
    res.json({ enabled: await isInvoiceCenterEnabled((req.user as UserWithContext).activeCompanyId) });
  }));
  const rebuildIssuedPdfsBody = z.object({
    limit: z.number().int().min(1).max(25).optional(),
  }).strict();
  router.get("/admin/rebuild-issued-pdfs/status", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    if (accessRole(u.activeRole) !== "admin") throw new InvoiceError(403, "ADMIN_REQUIRED");
    if (!await isInvoiceCenterEnabled(u.activeCompanyId)) throw new InvoiceError(404, "FEATURE_DISABLED");
    res.json({ remaining: await countOutdatedIssuedInvoicePdfs(u.activeCompanyId) });
  }));
  router.post("/admin/rebuild-issued-pdfs", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    if (accessRole(u.activeRole) !== "admin") throw new InvoiceError(403, "ADMIN_REQUIRED");
    if (!await isInvoiceCenterEnabled(u.activeCompanyId)) throw new InvoiceError(404, "FEATURE_DISABLED");
    const body = rebuildIssuedPdfsBody.parse(req.body ?? {});
    res.json(await rebuildIssuedInvoicePdfs(u.activeCompanyId, { limit: body.limit }));
  }));
  // RC2: admin-only, run manually. Deliberately not behind the Invoice Center
  // flag: the item-link guard on QuickBooks setup depends on it either way.
  router.get("/admin/freeze-qbo-items/status", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    if (accessRole(u.activeRole) !== "admin") throw new InvoiceError(403, "ADMIN_REQUIRED");
    res.json({ remaining: await countUnfrozenIssuedInvoices(u.activeCompanyId) });
  }));
  router.post("/admin/freeze-qbo-items", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    if (accessRole(u.activeRole) !== "admin") throw new InvoiceError(403, "ADMIN_REQUIRED");
    res.json(await freezeIssuedInvoiceItems(u.activeCompanyId));
  }));
  router.use(handle(async (req, res, next) => {
    if (!await isInvoiceCenterEnabled((req.user as UserWithContext).activeCompanyId)) {
      res.status(404).json({ error: "INVOICE_CENTER_DISABLED" }); return;
    }
    next();
  }));
  // IC12 line search reads. Invoice-authorized (billing-tagged users included), read-only and active rows only;
  // catalog administration stays behind the estimate and catalog permissions.
  const filter = z.string().max(500).optional();
  const pickerQuery = z.object({ search: filter, category: filter, brand: filter }).strict();
  router.get("/picker/plants", handle(async (req, res) => {
    const q = pickerQuery.parse(req.query);
    res.json(await listInvoicePickerPlants((req.user as UserWithContext).activeCompanyId, q.search ?? ""));
  }));
  router.get("/picker/hardscape", handle(async (req, res) => {
    const q = pickerQuery.parse(req.query);
    res.json(await storage.getHardscapeCatalog((req.user as UserWithContext).activeCompanyId,
      { search: q.search?.trim() || undefined, category: q.category || undefined, includeInactive: false }));
  }));
  router.get("/picker/irrigation", handle(async (req, res) => {
    const q = pickerQuery.parse(req.query);
    res.json(await irrigationCatalog.list((req.user as UserWithContext).activeCompanyId,
      { search: q.search?.trim() || undefined, category: q.category || undefined, brand: q.brand || undefined, includeInactive: false }));
  }));
  router.get("/picker/quick-items", handle(async (req, res) => {
    const { kind, prefix } = z.object({
      kind: z.enum(QUICK_ITEM_KINDS),
      prefix: z.enum(INVOICE_PREFIXES).optional(),
    }).strict().parse(req.query);
    const companyId = (req.user as UserWithContext).activeCompanyId;
    const items = (await estimateQuickCatalog.list(companyId, kind)).filter(i => i.isActive);
    if (prefix === "SN" && kind === "fee") {
      const settings = await readSnowBillingSettings(companyId);
      res.json([
        {
          id: "__snow_accumulation_check",
          companyId,
          kind: "fee",
          label: "Accumulation check",
          defaultUnit: "EA",
          defaultRateCents: settings.accumulationCheckCents,
          defaultDetail: settings.accumulationCheckDetail,
          umbrellaKey: "fees_surcharges",
          invoiceCategory: "snow_services",
          manualEntry: true,
          isActive: true,
          sortOrder: -1,
        },
        ...items,
      ]);
      return;
    }
    res.json(items);
  }));
  router.get("/picker/service-categories", handle(async (req, res) => {
    res.json((await estimateCategoryCatalog.list((req.user as UserWithContext).activeCompanyId)).filter(c => c.isActive));
  }));
  const reportQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict();
  router.get("/reports/tie-out", handle(async (req, res) => {
    const { month } = reportQuery.parse(req.query);
    res.json(await tieOutReport((req.user as UserWithContext).activeCompanyId, month));
  }));
  router.get("/reports/revenue-by-trade", handle(async (req, res) => {
    const { month } = reportQuery.parse(req.query);
    res.json(await revenueByTradeReport((req.user as UserWithContext).activeCompanyId, month));
  }));
  router.get("/runs/monthly/reminder", handle(async (req, res) => {
    res.json(await monthlyRunReminder((req.user as UserWithContext).activeCompanyId));
  }));
  router.get("/jobs/waiting", handle(async (req, res) => {
    res.json(await waitingInvoiceJobs((req.user as UserWithContext).activeCompanyId));
  }));
  router.get("/change-orders", handle(async (req, res) => {
    res.json(ListInvoiceChangeOrdersResponse.parse(await listInvoiceChangeOrders((req.user as UserWithContext).activeCompanyId)));
  }));
  router.post("/estimates/:estimateId/supplement", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    // Generated validators use the default Zod entry point; do not rely on
    // instanceof the route's zod/v4 error class for their request failures.
    const parsed = CreateInvoiceSupplementBody.strict().safeParse(req.body);
    if (!parsed.success) throw new InvoiceError(400, "INVALID_REQUEST");
    const { versionId } = parsed.data;
    res.status(201).json(await createSupplementalInvoice(u.activeCompanyId, u.id,
      invoiceIdSchema.parse(req.params.estimateId), versionId));
  }));
  router.post("/jobs/:ticketId/draft", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    z.object({}).strict().parse(req.body);
    res.json(await createDraftFromJob(u.activeCompanyId, invoiceIdSchema.parse(req.params.ticketId), u.id));
  }));
  router.get("/sources/:kind/:sourceId", handle(async (req, res) => {
    res.json(await sourceInvoicePanel((req.user as UserWithContext).activeCompanyId,
      z.enum(["ticket", "estimate"]).parse(req.params.kind), invoiceIdSchema.parse(req.params.sourceId)));
  }));
  router.post("/:id/apply-quote", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    z.object({}).strict().parse(req.body);
    res.json(await applyInvoiceQuote(u.activeCompanyId, u.id, path.parse(req.params).id));
  }));
  router.post("/:id/rebuild-from-work", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    z.object({}).strict().parse(req.body);
    res.json(await rebuildInvoiceFromWork(u.activeCompanyId, u.id, path.parse(req.params).id));
  }));
  router.post("/:id/acknowledge-estimate-total", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    res.json(await acknowledgeEstimateTotal(u.activeCompanyId, u.id, path.parse(req.params).id, req.body));
  }));
  router.get("/runs/monthly", handle(async (req, res) => {
    res.json(await previewMonthlyRun((req.user as UserWithContext).activeCompanyId, monthlyRunInput.parse(req.query).month));
  }));
  router.get("/runs/monthly/unbilled", handle(async (req, res) => {
    res.json(await unbilledContractPayments((req.user as UserWithContext).activeCompanyId));
  }));
  router.get("/runs/monthly/send-list", handle(async (req, res) => {
    res.json(GetMonthlyInvoiceSendListResponse.parse(await monthlySendList((req.user as UserWithContext).activeCompanyId, monthlyRunInput.parse(req.query).month)));
  }));
  router.post("/runs/monthly", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    res.json(await createMonthlyRun(u.activeCompanyId, u.id, monthlyRunInput.parse(req.body)));
  }));
  router.put("/runs/monthly/categories", handle(async (req, res) => {
    res.json(await saveComponentCategories((req.user as UserWithContext).activeCompanyId, componentCategoryInput.parse(req.body)));
  }));
  router.get("/", handle(async (req, res) => {
    const companyId = (req.user as UserWithContext).activeCompanyId;
    res.json(await listInvoices(companyId, invoiceListQuerySchema.parse(req.query)));
  }));
  router.post("/payments/refresh", handle(async (req, res) => {
    const companyId = (req.user as UserWithContext).activeCompanyId;
    const { force } = refreshInvoicePaymentsSchema.parse(req.body);
    if (force) {
      const result = await pullPayments(companyId);
      res.json({ ...await paymentPullStatus(companyId), ...result });
    } else {
      requestPaymentRefresh(companyId);
      res.json(await paymentPullStatus(companyId));
    }
  }));
  router.get("/payments/status", handle(async (req, res) => {
    res.json(await paymentPullStatus((req.user as UserWithContext).activeCompanyId));
  }));
  router.post("/", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    res.status(201).json(await createDraftInvoice(u.activeCompanyId, u.id, createInvoiceSchema.parse(req.body)));
  }));
  router.get("/:id", handle(async (req, res) => {
    const companyId = (req.user as UserWithContext).activeCompanyId;
    const invoice = await readInvoice(companyId, path.parse(req.params).id);
    if (invoice.status === "issued") requestPaymentRefresh(companyId);
    res.json(invoice);
  }));
  router.post("/:id/repush", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    if (!["admin", "office"].includes(u.activeRole)) { res.status(403).json({ error: "OFFICE_REQUIRED" }); return; }
    z.object({}).strict().parse(req.body);
    res.json(await updateQboInvoice(u.activeCompanyId, u.id, path.parse(req.params).id));
  }));
  router.post("/:id/revise", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    if (!["admin", "office"].includes(u.activeRole)) { res.status(403).json({ error: "OFFICE_REQUIRED" }); return; }
    z.object({}).strict().parse(req.body);
    res.status(201).json(await reviseInvoice(u.activeCompanyId, u.id, path.parse(req.params).id));
  }));
  router.post("/:id/acknowledge-drift", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    if (u.activeRole !== "admin") { res.status(403).json({ error: "ADMIN_REQUIRED" }); return; }
    res.json(await acknowledgeInvoiceDrift(u.activeCompanyId, u.id, path.parse(req.params).id, acknowledgeInvoiceDriftSchema.parse(req.body)));
  }));
  router.get("/:id/labor-rates", handle(async (req, res) => {
    const companyId = (req.user as UserWithContext).activeCompanyId;
    const invoice = await readInvoice(companyId, path.parse(req.params).id);
    res.json(await previewEstimateRates(companyId, invoice.customerId));
  }));
  router.get("/:id/send-preview", handle(async (req, res) => {
    res.json(await previewInvoiceEmail(req.user as UserWithContext, path.parse(req.params).id, req.query));
  }));
  router.post("/:id/send", handle(async (req, res) => {
    res.json(await emailInvoice(req.user as UserWithContext, path.parse(req.params).id, req.body));
  }));
  router.post("/:id/mark-sent", handle(async (req, res) => {
    res.json(await markInvoiceSent(req.user as UserWithContext, path.parse(req.params).id, req.body));
  }));
  router.post("/:id/send-test", handle(async (req, res) => {
    res.json(SendInvoiceTestResponse.parse(await testInvoiceEmail(req.user as UserWithContext, path.parse(req.params).id, req.body)));
  }));
  router.get("/:id/pdf", handle(async (req, res) => {
    const result = await renderInvoicePdf((req.user as UserWithContext).activeCompanyId, path.parse(req.params).id);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${req.query.download === "1" ? "attachment" : "inline"}; filename="${result.filename.replace(/[^A-Za-z0-9_.-]/g, "_")}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (result.missingPhotoCount > 0) res.setHeader("X-Invoice-Missing-Photos", String(result.missingPhotoCount));
    res.send(result.buffer);
  }));
  router.patch("/:id", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    res.json(await patchDraftInvoice(u.activeCompanyId, u.id, path.parse(req.params).id, patchInvoiceSchema.parse(req.body)));
  }));
  router.post("/:id/push", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const invoice = await readInvoice(u.activeCompanyId, path.parse(req.params).id);
    if (invoice.supersedesInvoiceId && !["admin", "office"].includes(u.activeRole)) {
      res.status(403).json({ error: "OFFICE_REQUIRED" }); return;
    }
    res.json(await pushInvoice(u.activeCompanyId, u.id, path.parse(req.params).id, pushInvoiceSchema.parse(req.body)));
  }));
  router.post("/:id/void", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    if (u.activeRole !== "admin") { res.status(403).json({ error: "ADMIN_REQUIRED" }); return; }
    res.json(await voidInvoice(u.activeCompanyId, u.id, path.parse(req.params).id, voidInvoiceSchema.parse(req.body)));
  }));
  router.post("/:id/pdf/issued", handle(async (req, res) => {
    const companyId = (req.user as UserWithContext).activeCompanyId, id = path.parse(req.params).id;
    await ensureIssuedInvoicePdf(companyId, id);
    res.json(await readInvoice(companyId, id));
  }));
  router.get("/:id/pdf/issued", handle(async (req, res) => {
    const result = await readIssuedInvoicePdf((req.user as UserWithContext).activeCompanyId, path.parse(req.params).id);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${req.query.download === "1" ? "attachment" : "inline"}; filename="${result.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(result.buffer);
  }));
  router.post("/:id/lines", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    // Saving a Custom line to a catalog is catalog administration: admin and office only.
    if (req.body && typeof req.body === "object" && "saveToCatalog" in req.body && !["admin", "office"].includes(accessRole(u.activeRole))) {
      res.status(403).json({ error: "CATALOG_SAVE_FORBIDDEN" }); return;
    }
    res.status(201).json(await createInvoiceLine(u.activeCompanyId, u.id, path.parse(req.params).id,
      isInvoiceCatalogLineBody(req.body) ? req.body : createInvoiceLineSchema.parse(req.body)));
  }));
  router.post("/:id/lines/:lineId/replace", handle(async (req, res) => {
    const u = req.user as UserWithContext, p = path.parse(req.params);
    res.json(await replaceInvoiceLine(u.activeCompanyId, u.id, p.id, p.lineId!, replaceInvoiceLineSchema.parse(req.body)));
  }));
  router.post("/:id/lines/:lineId/duplicate", handle(async (req, res) => {
    const u = req.user as UserWithContext, p = path.parse(req.params);
    z.object({}).strict().parse(req.body ?? {});
    res.status(201).json(await duplicateInvoiceLine(u.activeCompanyId, u.id, p.id, p.lineId!));
  }));
  router.patch("/:id/lines/:lineId", handle(async (req, res) => {
    const u = req.user as UserWithContext, p = path.parse(req.params);
    res.json(await patchInvoiceLine(u.activeCompanyId, u.id, p.id, p.lineId!, patchInvoiceLineSchema.parse(req.body)));
  }));
  router.delete("/:id/lines/:lineId", handle(async (req, res) => {
    const u = req.user as UserWithContext, p = path.parse(req.params);
    res.json(await deleteInvoiceLine(u.activeCompanyId, u.id, p.id, p.lineId!));
  }));
  router.post("/:id/lines/reorder", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    res.json(await reorderInvoiceLines(u.activeCompanyId, u.id, path.parse(req.params).id, reorderInvoiceLinesSchema.parse(req.body).lineIds));
  }));
  router.post("/:id/cancel", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    res.json(await cancelDraftInvoice(u.activeCompanyId, u.id, path.parse(req.params).id, cancelInvoiceSchema.parse(req.body).reason));
  }));
  router.get("/:id/events", handle(async (req, res) => {
    res.json(await readInvoiceEvents((req.user as UserWithContext).activeCompanyId, path.parse(req.params).id));
  }));
  // ── IC18: Invoice photos ───────────────────────────────────────────────────
  router.get("/:id/photos", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    res.json(await listInvoicePhotos(u.activeCompanyId, path.parse(req.params).id));
  }));
  router.get("/:id/photos/available-preview", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const companyId = u.activeCompanyId;
    if (req.query.company !== undefined && req.query.company !== companyId) throw new InvoiceError(404, "NOT_FOUND");
    const invoiceId = path.parse(req.params).id;
    const { sourceType, sourceRef } = z.object({
      sourceType: z.enum(["ticket_photo", "campaign_item_photo", "snow_storm_photo"]),
      sourceRef: z.string().trim().min(1).max(1000),
    }).parse(req.query);
    const allowed = await resolveInvoiceSourcePhotos(db, companyId, invoiceId);
    if (!allowed.some(a => a.sourceType === sourceType && a.sourceRef === sourceRef)) {
      throw new InvoiceError(404, "NOT_FOUND");
    }
    const image = await readInvoicePhotoImage({ companyId, sourceType, sourceRef }, { mode: "screen" });
    if (!image) throw new InvoiceError(404, "PHOTO_SOURCE_MISSING");
    res.set("X-Content-Type-Options", "nosniff").set("Cache-Control", "private, max-age=300").type(image.contentType).send(image.bytes);
  }));
  router.get("/:id/photos/:photoId/image", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const companyId = u.activeCompanyId;
    if (req.query.company !== undefined && req.query.company !== companyId) throw new InvoiceError(404, "NOT_FOUND");
    const invoiceId = path.parse(req.params).id;
    const photoId = invoiceIdSchema.parse(req.params.photoId);
    const photo = await readInvoicePhotoRow(companyId, invoiceId, photoId);
    const image = await readInvoicePhotoImage(photo, { mode: "screen" });
    if (!image) throw new InvoiceError(404, "PHOTO_SOURCE_MISSING");
    res.set("X-Content-Type-Options", "nosniff").set("Cache-Control", "private, max-age=300").type(image.contentType).send(image.bytes);
  }));
  router.post("/:id/photos/upload-url", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const invoiceId = path.parse(req.params).id;
    res.json(await startInvoicePhotoUpload(
      { companyId: u.activeCompanyId, invoiceId, userId: u.id, sessionId: req.sessionID },
      invoicePhotoUploadUrlSchema.parse(req.body),
    ));
  }));
  router.post("/:id/photos", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const invoiceId = path.parse(req.params).id;
    res.status(201).json(await registerInvoicePhoto(
      { companyId: u.activeCompanyId, invoiceId, userId: u.id, sessionId: req.sessionID },
      registerInvoicePhotoSchema.parse(req.body),
    ));
  }));
  router.post("/:id/photos/attach", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const invoiceId = path.parse(req.params).id;
    res.status(201).json(await attachInvoicePhoto(
      u.activeCompanyId,
      u.id,
      invoiceId,
      attachInvoicePhotoSchema.parse(req.body),
    ));
  }));
  router.put("/:id/photos/order", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const invoiceId = path.parse(req.params).id;
    res.json(await reorderInvoicePhotos(
      u.activeCompanyId,
      u.id,
      invoiceId,
      reorderInvoicePhotosSchema.parse(req.body).photoIds,
    ));
  }));
  router.patch("/:id/photos/:photoId", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const invoiceId = path.parse(req.params).id;
    const photoId = invoiceIdSchema.parse(req.params.photoId);
    res.json(await patchInvoicePhoto(
      u.activeCompanyId,
      u.id,
      invoiceId,
      photoId,
      patchInvoicePhotoSchema.parse(req.body),
    ));
  }));
  router.delete("/:id/photos/:photoId", handle(async (req, res) => {
    const u = req.user as UserWithContext;
    const invoiceId = path.parse(req.params).id;
    const photoId = invoiceIdSchema.parse(req.params.photoId);
    res.json(await deleteInvoicePhoto(u.activeCompanyId, u.id, invoiceId, photoId));
  }));
  app.use("/api/invoices", router);
}
