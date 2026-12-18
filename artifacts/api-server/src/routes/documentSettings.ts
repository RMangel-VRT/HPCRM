import { Router, type Express, type RequestHandler } from "express";
import { patchDocumentSettingsSchema } from "@workspace/db/document-contracts";
import type { UserWithContext } from "../auth";
import { invoiceAccess } from "../lib/invoiceAccess";
import { settingsReadAllowed } from "../../../../lib/db/src/settingsPages";
import { logger } from "../lib/logger";
import { readDocumentSettings, updateDocumentSettings } from "../services/documentSettings";
import { checkDocumentRenderer } from "../services/documents/health";

export function registerDocumentSettingsRoutes(app: Express) {
  const router = Router();
  router.use(invoiceAccess);
  router.use(((req, res, next) => {
    const user = req.user as UserWithContext;
    // GET widens to Documents page viewers; writes stay admin-only.
    const reader = ["GET", "HEAD"].includes(req.method) && settingsReadAllowed(user, "documents");
    if (user.accessRole !== "admin" && !reader) { res.status(403).json({ error: "ACCESS_DENIED" }); return; }
    next();
  }) as RequestHandler);
  router.get("/renderer", async (_req, res): Promise<void> => {
    res.setHeader("Cache-Control", "no-store");
    const ctrl = new AbortController();
    const cancel = () => { if (!res.writableEnded) ctrl.abort(); };
    res.once("close", cancel);
    try {
      const result = await checkDocumentRenderer(ctrl.signal);
      if (!res.destroyed) res.json(result);
    } finally { res.off("close", cancel); }
  });
  router.get("/", async (req, res): Promise<void> => {
    try { res.json(await readDocumentSettings((req.user as UserWithContext).activeCompanyId)); }
    catch { (req.log ?? logger).error("DOCUMENT_SETTINGS_READ_FAILED"); res.status(500).json({ error: "INTERNAL_ERROR" }); }
  });
  router.patch("/", async (req, res): Promise<void> => {
    const parsed = patchDocumentSettingsSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "INVALID_REQUEST" }); return; }
    try {
      const user = req.user as UserWithContext;
      res.json(await updateDocumentSettings(user.activeCompanyId, user.id, parsed.data));
    } catch { (req.log ?? logger).error("DOCUMENT_SETTINGS_WRITE_FAILED"); res.status(500).json({ error: "INTERNAL_ERROR" }); }
  });
  app.use("/api/settings/documents", router);
}
