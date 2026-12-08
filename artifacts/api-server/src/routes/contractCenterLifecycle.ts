import type { Express, Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { z } from "zod/v4";
import {
  agreements, agreementTerms, customers, propertyManagementCompanies, termLegacySources,
  termScopeLines, termRates, termBillingMonths, termDocuments, serviceCalendar, type TermStatus,
} from "@workspace/db";
import { db } from "../db";
import type { UserWithContext } from "../auth";
import { pickProvided } from "../lib/patchBody";
import {
  ContractCenterError, createContractSchema, termFieldsSchema, scopeSchema, ratesSchema, paymentsSchema,
  renewSchema, validateDates, validateSnow, expandPayments, recoverPayments, paymentSummary,
  buildScope, snapshotRates, assertEditable, assertMove, selectRenewalSource, displayStatus,
  nonRenewalSchema, isNotRenewing,
  preparePayments, validateExplicitWindow, monthIndex,
  renewalSet, rateChanges, correctionReason, assertCorrectable, assertCorrectionDates, assertSeasonDates,
} from "../lib/contractCenterService";
import {
  fullDetail, getTerm, getAgreement, lockAgreement, lockTerm, writeTerm, addHistory,
  activeCard, termWhere, loadContractList, replaceRows, agreementSeasons,
  lockContractCompany,
  loadContractAttention,
} from "../lib/contractCenterPersistence";
import { planChangingRenewal } from "../lib/contractChangingRenewal";
import { ObjectStorageService } from "../objectStorage";
import { ObjectAccessGroupType, ObjectPermission } from "../objectAcl";
import type { Session } from "express-session";
import { validateRfpCreation, loadLinkedContracts } from "../lib/rfpContracts";
import { applyContractStatus } from "../lib/contractCenterStatusChange";
import { recordNonRenewal, undoNonRenewal } from "../lib/contractNonRenewal";
import { NON_RENEWAL_CONFLICT } from "@workspace/db/contract-non-renewal";
import { activeCustomersAsOf, loadActiveCustomers } from "../lib/activeCustomers";
import { customerActivation } from "../services/customerActivation";
import { activeCustomersReport } from "../services/documents/activeCustomers";
import { renderDocumentPdf } from "../services/documents/render";
import { DocumentRendererUnavailable } from "../services/documents/browser";
import { loadMergeCandidates, mergeSeparateAgreement } from "../lib/contractMerge";
import { latestMatchingSeason, matchesNewContract, nextSeasonConflict } from "../../../../lib/db/src/contractNextSeason";
import { isInvoiceCenterEnabled } from "../services/invoiceFeature";
import { loadContractIntegrity } from "../lib/contractIntegrity";
import { endSeasonEarly, undoEndSeasonEarly, endSeasonEarlySchema } from "../lib/contractEndEarly";
import { restoreWorkedSeason, deleteSeason, removeContractDocumentRow, cleanupRemovedDocumentObject, seasonReasonSchema } from "../lib/contractSeasonLifecycle";
import { addChargeSchema, endChargeSchema, changeChargeSchema, mutateCharge } from "../lib/contractCharges";

type Authorize = (req: Request, res: Response) => UserWithContext | null;
type UploadSession = Session & { contractCenterUploads?: Record<string, { companyId: string; termId: string }> };
const documentsSchema = z.object({
  uploadURL: z.string().min(1), filename: z.string().trim().min(1).max(255),
  fileSize: z.number().int().min(0).max(2147483647), mimeType: z.string().trim().min(1).max(150),
  kind: z.enum(["signed", "their_form", "other"]),
});
function context(req: Request, user: UserWithContext) {
  return { companyId: user.activeCompanyId, userId: user.id, id: String(req.params.termId ?? req.params.agreementId) };
}
function correctionContext(req: Request, user: UserWithContext) {
  const header = req.get("X-Contract-Correction-Reason");
  if (header !== undefined && user.accessRole !== "admin")
    throw new ContractCenterError(403, "Only an admin can correct a past season.");
  // Ordinary requests keep the existing company guard. Corrections also require
  // the initiating company rather than allowing a missing header.
  if (header !== undefined && req.get("X-Company-Id") !== user.activeCompanyId)
    throw new ContractCenterError(409, "Active company changed. Reload and try again.");
  return correctionReason(header);
}
const correctionNote = (reason: string | undefined, note: string) =>
  reason === undefined ? note : `Corrected past season (${reason}): ${note}`;
function reportAsOf(req: Request, user: UserWithContext) {
  if (req.get("X-Company-Id") && req.get("X-Company-Id") !== user.activeCompanyId)
    throw new ContractCenterError(409, "Active company changed. Reload and try again.");
  const query = new URLSearchParams(req.originalUrl.split("?")[1] ?? "");
  if (query.getAll("asOf").length > 1 || [...query.keys()].some(key => key.startsWith("asOf[")))
    throw new ContractCenterError(400, "As of must be a single calendar date");
  return activeCustomersAsOf(req.query.asOf);
}
export function registerContractCenterLifecycle(app: Express, authorize: Authorize) {
  const handle = (fn: (req: Request, res: Response, user: UserWithContext) => Promise<void>) =>
    async (req: Request, res: Response) => {
      const user = authorize(req, res); if (!user) return;
      try { await fn(req, res, user); } catch (error) {
        if (error instanceof ContractCenterError) { res.status(error.status).json({ message: error.message, ...(error.allowed ? { allowed: error.allowed } : {}) }); return; }
        if (error instanceof z.ZodError) { res.status(400).json({ message: error.message }); return; }
        req.log?.error({ err: error }, "Contract Center request failed");
        res.status(500).json({ message: "Contract Center request failed" });
      }
    };
   app.get("/api/contract-center/charge-components", handle(async (_req, res, user) => {
     res.set("Cache-Control", "private, no-store");
     const rows = await db.selectDistinct({ component: termBillingMonths.component }).from(termBillingMonths)
       .where(eq(termBillingMonths.companyId, user.activeCompanyId)).orderBy(termBillingMonths.component);
     res.json(rows.map(r => r.component));
   }));
   app.get("/api/contract-center/attention", handle(async (_req, res, user) => {
    res.set("Cache-Control", "private, no-store");
    res.json(await loadContractAttention(db, user.activeCompanyId));
  }));
  app.get("/api/contract-center/integrity", handle(async (_req, res, user) => {
    res.set("Cache-Control", "private, no-store");
    res.json(await loadContractIntegrity(user.activeCompanyId));
  }));
  app.get("/api/contract-center/active-customers", handle(async (req, res, user) => {
    res.set("Cache-Control", "private, no-store");
    const asOf = reportAsOf(req, user);
    res.json(await loadActiveCustomers(db, user.activeCompanyId, asOf));
  }));
  app.get("/api/contract-center/active-customers.pdf", handle(async (req, res, user) => {
    res.set("Cache-Control", "private, no-store");
    const asOf = reportAsOf(req, user);
    const data = await loadActiveCustomers(db, user.activeCompanyId, asOf);
    const { html, footerLabel, shortHeaderNumber, pageCountTemplate } = activeCustomersReport(data, req.query.lang);
    let bytes: Buffer;
    try {
      bytes = await renderDocumentPdf({ html, footerLabel, shortHeaderNumber, pageCountTemplate });
    } catch (error) {
      if (!(error instanceof DocumentRendererUnavailable)) throw error;
      res.status(503).json({ error: error.message, message: error.message }); return;
    }
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `attachment; filename="High Plains - Active Customers - ${asOf}.pdf"`);
    res.send(bytes);
  }));
  app.get("/api/contract-center/contracts", handle(async (req, res, user) => {
    const filter = z.object({ bidTicketId: z.string().min(1).optional(), line: z.enum(["landscape", "snow"]).optional(), customerId: z.string().min(1).optional(),
      includeParent: z.enum(["true", "false"]).optional(), q: z.string().max(200).optional() }).parse(req.query);
    const companyId = user.activeCompanyId;
    if (filter.bidTicketId) {
      res.json(await loadLinkedContracts(db, companyId, [filter.bidTicketId]));
      return;
    }
    const rows = await loadContractList(db, companyId, filter);
    res.json(rows.map(row => ({ ...row, canRecordNonRenewal: ["admin", "office"].includes(user.accessRole)
      && !row.notRenewing && !!row.renewalSource && ["signed", "active", "renewed"].includes(row.renewalSource.status) })));
  }));
  app.get("/api/contract-center/contracts/by-legacy/:legacyContractId", handle(async (req, res, user) => {
    const [row] = await db.select({ agreementId: agreementTerms.agreementId }).from(termLegacySources)
      .innerJoin(agreementTerms, and(eq(agreementTerms.id, termLegacySources.termId), eq(agreementTerms.companyId, user.activeCompanyId)))
      .where(and(eq(termLegacySources.companyId, user.activeCompanyId), eq(termLegacySources.legacyContractId, String(req.params.legacyContractId))));
    if (!row) throw new ContractCenterError(404, "Contract not found");
    await getAgreement(db, user.activeCompanyId, row.agreementId);
    res.json(row);
  }));
  app.get("/api/contract-center/contracts/:agreementId", handle(async (req, res, user) => {
    const requestedCompany = req.get("X-Company-Id");
    if (requestedCompany !== undefined && requestedCompany !== user.activeCompanyId)
      throw new ContractCenterError(409, "Active company changed. Reload and try again.");
    const permitted = ["admin", "office"].includes(user.accessRole);
    const detail = await fullDetail(db, user.activeCompanyId, String(req.params.agreementId), permitted);
    res.json({ ...detail, canRecordNonRenewal: permitted && detail.canRecordNonRenewal, canUndoNonRenewal: permitted,
      canCorrectPastSeasons: user.accessRole === "admin" });
  }));
  app.get("/api/contract-center/contracts/:agreementId/merge-candidates", handle(async (req, res, user) => {
    if (!["admin", "office"].includes(user.accessRole)) throw new ContractCenterError(403, "Admin or office access required");
    res.set("Cache-Control", "private, no-store");
    res.json(await loadMergeCandidates(db, user.activeCompanyId, String(req.params.agreementId)));
  }));
  app.post("/api/contract-center/contracts/:agreementId/merge", handle(async (req, res, user) => {
    if (!["admin", "office"].includes(user.accessRole)) throw new ContractCenterError(403, "Admin or office access required");
    if (req.get("X-Company-Id") !== user.activeCompanyId)
      throw new ContractCenterError(409, "Active company changed. Reload and try again.");
    const body = z.object({ sourceAgreementId: z.string().trim().min(1) }).strict().parse(req.body);
    res.json(await db.transaction(tx => mergeSeparateAgreement(tx, user.activeCompanyId, user.id, String(req.params.agreementId), body.sourceAgreementId)));
  }));
  app.post("/api/contract-center/contracts", handle(async (req, res, user) => {
    const body = createContractSchema.parse(req.body), companyId = user.activeCompanyId;
    const [customer] = await db.select().from(customers).where(and(eq(customers.id, body.customerId), eq(customers.companyId, companyId)));
    if (!customer) throw new ContractCenterError(404, "Customer not found");
    validateDates(body.term.startDate, body.term.endDate); validateSnow(body.line, body.term);
    const detail = await db.transaction(async tx => {
      const bid = body.bidTicketId ? await validateRfpCreation(tx, companyId, body.bidTicketId, customer) : null;
      await lockContractCompany(tx, companyId);
      const managementId = body.propertyManagementCompanyId ?? customer.propertyManagementCompanyId;
      if (managementId) {
        const [management] = await tx.select().from(propertyManagementCompanies).where(and(eq(propertyManagementCompanies.id, managementId), eq(propertyManagementCompanies.companyId, companyId)));
        if (!management) throw new ContractCenterError(404, "Management company not found");
      }
      const scope = buildScope(body.scope, body.line), rates = snapshotRates(await activeCard(tx, companyId), body.rates, body.line);
      const { rows: billing, preStart, ...paymentFields } = preparePayments(body.payments, body.term.startDate, body.term.endDate, body.line, body.term.snowPricing);
       let agreement, source;
       if (body.agreementId) {
         agreement = await lockAgreement(tx, companyId, body.agreementId);
         if (agreement.customerId !== body.customerId) throw new ContractCenterError(404, "Contract not found");
         const seasons = await agreementSeasons(tx, companyId, agreement.id);
         assertSeasonDates({ ...body.term, status: "draft" }, seasons);
         source = selectRenewalSource(seasons);
         const conflict = nextSeasonConflict(source, seasons, [body.term]);
         if (conflict) throw new ContractCenterError(409, conflict.message);
       } else {
         const existing = await loadContractList(tx, companyId, { customerId: body.customerId });
         if (!body.separateReason && existing.some(a => matchesNewContract(a, latestMatchingSeason(a.nextSeasonTerms), body.line))) {
           const lineLabel = { landscape: "Landscape", snow: "Snow", both: "Landscape + Snow" }[body.line];
           throw new ContractCenterError(409, `${customer.name} already has a ${lineLabel} contract. Add this as its next season or give a reason for a separate contract.`,
             ["next_season", "separate"]);
         }
         [agreement] = await tx.insert(agreements).values({ companyId, customerId: body.customerId,
           propertyManagementCompanyId: managementId }).returning();
       }
       const notes = [bid ? `Created from RFP ${bid.estimateNumber || bid.title}` : null,
         source ? `Added as the next season after ${source.seasonLabel} (entered as a new contract)` :
           body.separateReason ? `Created as a separate contract: ${body.separateReason}` : bid ? null : "Created in the Contract Center"];
      const term = await writeTerm(tx, companyId, user.id, null, { ...body.term, bidTicketId: body.bidTicketId ?? null, line: body.line, form: body.form, agreementId: agreement.id, status: "draft",
         renewedFromTermId: source?.id ?? null, ...paymentFields }, notes.filter(Boolean).join("\n"));
       if (source && (agreement.propertyManagementCompanyId ?? null) !== (managementId ?? null)) {
         const managementName = async (id: string | null | undefined) => {
           if (!id) return "None";
           const [row] = await tx.select().from(propertyManagementCompanies).where(and(eq(propertyManagementCompanies.id, id), eq(propertyManagementCompanies.companyId, companyId)));
           return row?.name ?? "None";
         };
         await addHistory(tx, companyId, user.id, term,
           `Entered management company: ${await managementName(managementId)}; agreement management company retained: ${await managementName(agreement.propertyManagementCompanyId)}.`);
       }
      if (preStart) await addHistory(tx, companyId, user.id, term, `Authorized pre-start payments for start month ${body.term.startDate.slice(0, 7)}: ${billing.filter(r => r.month < body.term.startDate.slice(0, 7) + "-01").map(r => `${r.component} ${r.month}`).join(", ")}`);
      await replaceRows(tx, companyId, term.id, termScopeLines, scope);
      await replaceRows(tx, companyId, term.id, termRates, rates);
      await replaceRows(tx, companyId, term.id, termBillingMonths, billing, { allowPreStart: preStart });
       return { ...await fullDetail(tx, companyId, agreement.id), createdTermId: term.id };
    });
    res.status(201).json(detail);
  }));
  app.patch("/api/contract-center/terms/:termId", handle(async (req, res, user) => {
    if (!user.isSuperAdminBool && !["admin", "office"].includes(user.accessRole) &&
      !await isInvoiceCenterEnabled(user.activeCompanyId))
      throw new ContractCenterError(403, "Invoice Center is disabled");
    const reason = correctionContext(req, user);
    const parsed = termFieldsSchema.partial().parse(req.body);
    const updates = pickProvided(parsed, req.body);
    if (!Object.keys(updates).length) throw new ContractCenterError(400, "Nothing to update");
    const { companyId, userId, id } = context(req, user);
    const result = await db.transaction(async tx => {
      const { term, agreement } = await lockTerm(tx, companyId, id);
      if (reason === undefined) assertEditable(term); else assertCorrectable(term, user, reason);
      const next = { ...term, ...updates };
      if (term.endedEarlyOn && (next.startDate !== term.startDate || next.endDate !== term.endDate))
        throw new ContractCenterError(409, "Undo End season early before changing this season's dates.");
      validateDates(next.startDate, next.endDate); validateSnow(term.line, next);
      if (reason !== undefined && (next.startDate !== term.startDate || next.endDate !== term.endDate))
        assertCorrectionDates(term, next, await agreementSeasons(tx, companyId, agreement.id));
      const stored = await tx.select().from(termBillingMonths).where(termWhere(termBillingMonths, companyId, id));
      const payments = term.paymentSchedule !== "explicit" && term.paymentPattern != null ? term.paymentPattern : recoverPayments(stored);
      paymentSummary(payments, term.line, next.snowPricing);
      const datesChanged = next.startDate !== term.startDate || next.endDate !== term.endDate;
      if (term.paymentSchedule === "explicit" && datesChanged)
        validateExplicitWindow(stored, next.startDate, next.endDate, true, term.startDate);
      const annualRows = term.paymentSchedule === "explicit" ? stored.filter(r => monthIndex(r.month) >= monthIndex(next.startDate) && monthIndex(r.month) < monthIndex(next.startDate) + 12) : stored;
      const summary = paymentSummary(term.paymentSchedule === "explicit" ? recoverPayments(annualRows) : payments, term.line, next.snowPricing);
      const row = await writeTerm(tx, companyId, userId, term, { ...updates,
        annualPriceCents: term.paymentSchedule === "explicit" && !datesChanged && next.snowPricing === term.snowPricing
          ? term.annualPriceCents
          : term.paymentSchedule === "explicit" && summary.annualPriceCents === null && stored.some(r => !r.isFee) && !(term.line === "snow" && next.snowPricing === "time_and_materials") ? 0 : summary.annualPriceCents,
        billingType: summary.billingType,
        ...(datesChanged && term.paymentSchedule !== "explicit" ? { paymentPattern: payments } : {}) }, correctionNote(reason, Object.keys(updates).join(", ")),
        reason === undefined ? "edit" : "outcome");
      if (datesChanged && term.paymentSchedule !== "explicit")
        await replaceRows(tx, companyId, id, termBillingMonths, expandPayments(payments, next.startDate, next.endDate));
      return row;
    });
    res.json(result);
  }));
  for (const part of ["scope", "rates", "payments"] as const) {
    app.put(`/api/contract-center/terms/:termId/${part}`, handle(async (req, res, user) => {
      const reason = correctionContext(req, user);
      // Accept the named field or the array itself for full replacements.
      const input = Array.isArray(req.body) ? req.body : req.body?.[part];
      const { companyId, userId, id } = context(req, user);
      const result = await db.transaction(async tx => {
        const { term, agreement } = await lockTerm(tx, companyId, id);
        if (reason === undefined) assertEditable(term); else assertCorrectable(term, user, reason);
        if (part === "scope") await replaceRows(tx, companyId, id, termScopeLines, buildScope(scopeSchema.parse(input), term.line));
        if (part === "rates") {
          const before = await tx.select().from(termRates).where(termWhere(termRates, companyId, id));
          const rates = snapshotRates(await activeCard(tx, companyId), ratesSchema.parse(input), term.line, before);
          const changes = rateChanges(before, rates).filter(c => c.reason !== "carried");
          await replaceRows(tx, companyId, id, termRates, rates);
          return writeTerm(tx, companyId, userId, term, {}, correctionNote(reason, `Rates updated: ${JSON.stringify(changes)}`), "outcome");
        }
        let summary = {};
        if (part === "payments") {
          const { rows, preStart, ...fields } = preparePayments(req.body?.schedule === "explicit" ? req.body : input, term.startDate, term.endDate, term.line, term.snowPricing);
          summary = fields;
          await replaceRows(tx, companyId, id, termBillingMonths, rows, { allowPreStart: preStart });
          if (preStart) await addHistory(tx, companyId, userId, term, `Authorized pre-start payments for start month ${term.startDate.slice(0, 7)}: ${rows.filter(r => r.month < term.startDate.slice(0, 7) + "-01").map(r => `${r.component} ${r.month}`).join(", ")}`);
        }
        return writeTerm(tx, companyId, userId, term, summary, correctionNote(reason, part),
          reason === undefined ? "edit" : "outcome");
      });
      res.json(result);
    }));
  }
  for (const operation of ["add", "end", "change"] as const) {
    const path = operation === "add" ? "" : `/${operation}`;
    app.post(`/api/contract-center/terms/:termId/charges${path}`, handle(async (req, res, user) => {
      if (req.get("X-Company-Id") !== user.activeCompanyId)
        throw new ContractCenterError(409, "Active company changed. Reload and try again.");
      const reason = correctionContext(req, user);
      const schema = operation === "add" ? addChargeSchema : operation === "end" ? endChargeSchema : changeChargeSchema;
      const body = schema.parse(req.body);
      const { companyId, userId, id } = context(req, user);
      const result = await db.transaction(tx => mutateCharge(tx, companyId, userId, id, operation, body, user, reason));
      res.status(operation === "add" ? 201 : 200).json(result);
    }));
  }
  app.post("/api/contract-center/terms/:termId/status", handle(async (req, res, user) => {
    const body = z.object({ to: z.string(), note: z.string().max(10000).optional() }).parse(req.body);
    const { companyId, userId, id } = context(req, user);
    const row = await db.transaction(tx => applyContractStatus(tx, { companyId, userId, termId: id, to: body.to, note: body.note }));
    res.json(row);
  }));
  app.post("/api/contract-center/terms/:termId/non-renewal", handle(async (req, res, user) => {
    if (!["admin", "office"].includes(user.accessRole)) throw new ContractCenterError(403, "Admin or office access required");
    const body = nonRenewalSchema.parse(req.body), { companyId, userId, id } = context(req, user);
    res.json(await db.transaction(tx => recordNonRenewal(tx, companyId, userId, id, body)));
  }));
  app.post("/api/contract-center/terms/:termId/end-early", handle(async (req, res, user) => {
    if (!["admin", "office"].includes(user.accessRole)) throw new ContractCenterError(403, "Admin or office access required");
    if (req.get("X-Company-Id") !== user.activeCompanyId) throw new ContractCenterError(409, "Active company changed. Reload and try again.");
    const body = endSeasonEarlySchema.parse(req.body), { companyId, userId, id } = context(req, user);
    res.json(await db.transaction(tx => endSeasonEarly(tx, companyId, userId, id, body)));
  }));
  app.delete("/api/contract-center/terms/:termId/end-early", handle(async (req, res, user) => {
    if (!["admin", "office"].includes(user.accessRole)) throw new ContractCenterError(403, "Admin or office access required");
    if (req.get("X-Company-Id") !== user.activeCompanyId) throw new ContractCenterError(409, "Active company changed. Reload and try again.");
    const { companyId, userId, id } = context(req, user);
    res.json(await db.transaction(tx => undoEndSeasonEarly(tx, companyId, userId, id)));
  }));
  app.delete("/api/contract-center/terms/:termId/non-renewal", handle(async (req, res, user) => {
    if (!["admin", "office"].includes(user.accessRole)) throw new ContractCenterError(403, "Admin or office access required");
    const { companyId, userId, id } = context(req, user);
    res.json(await db.transaction(tx => undoNonRenewal(tx, companyId, userId, id)));
  }));
  app.post("/api/contract-center/terms/:termId/restore-worked", handle(async (req, res, user) => {
    if (user.accessRole !== "admin") throw new ContractCenterError(403, "Only an admin can restore a worked season.");
    if (req.get("X-Company-Id") !== user.activeCompanyId) throw new ContractCenterError(409, "Active company changed. Reload and try again.");
    const body = seasonReasonSchema.parse(req.body), { companyId, userId, id } = context(req, user);
    res.json(await db.transaction(tx => restoreWorkedSeason(tx, companyId, userId, id, body.reason)));
  }));
  app.delete("/api/contract-center/terms/:termId", handle(async (req, res, user) => {
    if (user.accessRole !== "admin") throw new ContractCenterError(403, "Only an admin can delete a season.");
    if (req.get("X-Company-Id") !== user.activeCompanyId) throw new ContractCenterError(409, "Active company changed. Reload and try again.");
    const body = seasonReasonSchema.parse(req.body), { companyId, userId, id } = context(req, user);
    res.json(await db.transaction(tx => deleteSeason(tx, companyId, userId, id, body.reason)));
  }));
  app.post("/api/contract-center/contracts/:agreementId/renew", handle(async (req, res, user) => {
    const body = renewSchema.parse(req.body), { companyId, userId, id } = context(req, user);
    const result = await db.transaction(async tx => {
      const agreement = body.dryRun ? await getAgreement(tx, companyId, id) : await lockAgreement(tx, companyId, id);
      const terms = await tx.select().from(agreementTerms).where(and(eq(agreementTerms.agreementId, id), eq(agreementTerms.companyId, companyId)));
      const source = selectRenewalSource(terms);
      if (isNotRenewing(source)) throw new ContractCenterError(409, NON_RENEWAL_CONFLICT);
      if (!source || !["active", "signed", "expired"].includes(displayStatus(source, terms))) throw new ContractCenterError(409, "Current term cannot be renewed");
      if (terms.some(t => t.renewedFromTermId === source.id && ["draft", "sent"].includes(t.status))) throw new ContractCenterError(409, "A draft or sent renewal already exists");
      const scope = await tx.select().from(termScopeLines).where(termWhere(termScopeLines, companyId, source.id));
      const oldRates = await tx.select().from(termRates).where(termWhere(termRates, companyId, source.id));
      if (source.paymentSchedule === "explicit" && !body.rebuildSchedule)
        throw new ContractCenterError(400, "Rebuild the schedule confirmation is required for an exact-date season");
      const sourceRows = await tx.select().from(termBillingMonths).where(termWhere(termBillingMonths, companyId, source.id));
      const before = source.paymentSchedule !== "explicit" && source.paymentPattern != null ? source.paymentPattern :
        recoverPayments(source.paymentSchedule === "explicit" ? sourceRows.filter(r => monthIndex(r.month) >= monthIndex(source.startDate) && monthIndex(r.month) < monthIndex(source.startDate) + 12) : sourceRows);
      const calendar = await tx.select().from(serviceCalendar).where(eq(serviceCalendar.companyId, companyId));
      const plan = planChangingRenewal(source, before, scope, oldRates, await activeCard(tx, companyId), body, calendar);
      if (body.dryRun) return plan;
      let previous = source;
      const range = `${plan.years[0].startDate.slice(0, 4)}–${plan.years[plan.years.length - 1].endDate.slice(0, 4)}`;
      for (const [i, year] of plan.years.entries()) {
        const { before: _before, after, payments: _payments, snowFlatPrice: _snow, ...fields } = year;
        const term = await writeTerm(tx, companyId, userId, null, { ...fields, paymentPattern: after, agreementId: id, renewedFromTermId: previous.id },
          `Renewed from ${previous.seasonLabel} (year ${i + 1} of ${range} renewal, ${fields.renewalIncreasePct === null ? "new annual price" :
            `${Number(fields.renewalIncreasePct) >= 0 ? "+" : ""}${fields.renewalIncreasePct}%`})`);
        await replaceRows(tx, companyId, term.id, termScopeLines, plan.scope);
        await replaceRows(tx, companyId, term.id, termRates, plan.rates);
        await replaceRows(tx, companyId, term.id, termBillingMonths, expandPayments(after, fields.startDate, fields.endDate));
        previous = term;
      }
      return fullDetail(tx, companyId, id);
    });
    res.status(body.dryRun ? 200 : 201).json(result);
  }));
  app.post("/api/contract-center/terms/:termId/documents/upload-url", handle(async (req, res, user) => {
    await getTerm(db, user.activeCompanyId, String(req.params.termId));
    const service = new ObjectStorageService(), uploadURL = await service.getObjectEntityUploadURL();
    const session = req.session as UploadSession;
    // Bind uploaded objects to the authorized company/term, not an arbitrary client URL.
    const pending = session.contractCenterUploads ?? {};
    session.contractCenterUploads = Object.fromEntries(Object.entries(pending).slice(-49));
    session.contractCenterUploads[service.normalizeObjectEntityPath(uploadURL)] = { companyId: user.activeCompanyId, termId: String(req.params.termId) };
    res.json({ uploadURL });
  }));
  app.post("/api/contract-center/terms/:termId/documents", handle(async (req, res, user) => {
    const body = documentsSchema.parse(req.body), { companyId, userId, id } = context(req, user);
    const row = await db.transaction(async tx => {
      const { term } = await lockTerm(tx, companyId, id);
      let coversThroughTermId: string | null = null;
      if (body.kind === "signed") {
        const terms = await agreementSeasons(tx, companyId, term.agreementId);
        const set = renewalSet(terms, terms.find(t => t.id === id)!);
        if (set[0].id === id && set.length > 1) coversThroughTermId = set[set.length - 1].id;
      }
      const service = new ObjectStorageService(), path = service.normalizeObjectEntityPath(body.uploadURL);
      if (!path.startsWith("/objects/")) throw new ContractCenterError(400, "Invalid storage object path");
      const binding = (req.session as UploadSession | undefined)?.contractCenterUploads?.[path];
      if (!binding || binding.companyId !== companyId || binding.termId !== id) throw new ContractCenterError(404, "Upload not found for this term");
      await service.getObjectEntityFile(path);
      await service.trySetObjectEntityAclPolicy(body.uploadURL, { owner: userId, visibility: "private",
        aclRules: [{ group: { type: ObjectAccessGroupType.COMPANY_MEMBER, id: companyId }, permission: ObjectPermission.READ }] });
      const existing = await tx.select().from(termDocuments).where(and(termWhere(termDocuments, companyId, id), eq(termDocuments.kind, body.kind)));
      const version = Math.max(0, ...existing.map(d => d.version)) + 1;
      const [document] = await tx.insert(termDocuments).values({ companyId, termId: id, uploadedBy: userId,
        coversThroughTermId, version, storageObjectPath: path, filename: body.filename, fileSize: body.fileSize, mimeType: body.mimeType, kind: body.kind }).returning();
      return document;
    });
    delete (req.session as UploadSession).contractCenterUploads?.[row.storageObjectPath];
    const activation = body.kind === "signed" ? await customerActivation(companyId, async () => {
      const term = await getTerm(db, companyId, id);
      return (await getAgreement(db, companyId, term.agreementId)).customerId;
    }) : undefined;
    res.status(201).json({ ...row, ...(activation ? { customerActivation: activation } : {}) });
  }));
  app.patch("/api/contract-center/documents/:documentId/coverage", handle(async (req, res, user) => {
    const parsed = z.object({ coversThroughTermId: z.string().trim().min(1).nullable() }).strict().parse(req.body);
    const updates = pickProvided(parsed, req.body), companyId = user.activeCompanyId;
    const documentId = String(req.params.documentId);
    const row = await db.transaction(async tx => {
      const where = and(eq(termDocuments.id, documentId), eq(termDocuments.companyId, companyId));
      const [initial] = await tx.select().from(termDocuments).where(where);
      if (!initial) throw new ContractCenterError(404, "Document not found");
      const { term } = await lockTerm(tx, companyId, initial.termId);
      const [document] = await tx.select().from(termDocuments).where(where).for("update");
      if (!document) throw new ContractCenterError(404, "Document not found");
      const terms = await agreementSeasons(tx, companyId, term.agreementId);
      const target = terms.find(t => t.id === updates.coversThroughTermId);
      if (updates.coversThroughTermId !== null && (!target || target.startDate <= term.startDate))
        throw new ContractCenterError(400, "Coverage must end at a strictly later season of the same agreement");
      const [updated] = await tx.update(termDocuments).set(updates).where(where).returning();
      await addHistory(tx, companyId, user.id, term, target
        ? `Document ${document.filename} now also covers ${term.seasonLabel}–${target.seasonLabel}`
        : `Document ${document.filename} covers this season only`);
      return updated;
    });
    res.json(row);
  }));
  app.delete("/api/contract-center/documents/:documentId", handle(async (req, res, user) => {
    if (!user.isSuperAdminBool && !["admin", "office"].includes(user.accessRole))
      throw new ContractCenterError(403, "Admin or office access required");
    if (req.get("X-Company-Id") !== user.activeCompanyId)
      throw new ContractCenterError(409, "Active company changed. Reload and try again.");
    const body = seasonReasonSchema.parse(req.body);
    const documentId = String(req.params.documentId);
    const result = await db.transaction(tx =>
      removeContractDocumentRow(tx, user.activeCompanyId, user.id, documentId, body.reason));
    await cleanupRemovedDocumentObject(result.storageObjectPath, req.log);
    res.json({ removedDocumentId: result.removedDocumentId, termId: result.termId, agreementId: result.agreementId });
  }));
}
