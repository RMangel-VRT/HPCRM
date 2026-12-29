import type { Express } from "express";
import { z } from "zod/v4";
import { snowGuideSaveInput } from "../../../../lib/db/src/snowGuideContracts";
import type { UserWithContext } from "../auth";
import { DocumentRendererUnavailable } from "../services/documents/browser";
import { renderDocumentPdf } from "../services/documents/render";
import { snowCustomerSheetHtml } from "../services/documents/snowCustomerSheet";
import { readSnowCustomerSheet } from "../services/snowCustomerSheet";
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
  app.get("/api/snow/guide/:customerId/customer-sheet", ...gates, snowAction(async (req, res, companyId) => {
    res.set("Cache-Control", "private, no-store");
    const download = z.enum(["0", "1"]).optional().parse(req.query.download);
    const model = await readSnowCustomerSheet(companyId, snowSeasonParam(req), String(req.params.customerId));
    let pdf: Buffer;
    try {
      pdf = await renderDocumentPdf({ html: snowCustomerSheetHtml(model), footerLabel: `Snow Storm Guide · ${model.season}`, shortHeaderNumber: model.season });
    } catch (error) {
      if (!(error instanceof DocumentRendererUnavailable)) throw error;
      res.status(503).json({ error: "DOCUMENT_RENDERER_UNAVAILABLE" }); return;
    }
    const filename = `Snow Storm Guide - ${model.customerName} - ${model.season}`.replace(/[^\p{L}\p{N} ._–-]/gu, "_").slice(0, 180) + ".pdf";
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `${download === "1" ? "attachment" : "inline"}; filename="${filename.replace(/[^\x20-\x7e]/g, "-")}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(pdf);
  }));
  app.put("/api/snow/guide/:customerId", ...gates, snowAction(async (req, res, companyId) => {
    const input = snowGuideSaveInput.parse(req.body);
    res.json(await saveSnowGuide(companyId, (req.user as UserWithContext).id, snowSeasonParam(req), String(req.params.customerId), input));
  }));
}
