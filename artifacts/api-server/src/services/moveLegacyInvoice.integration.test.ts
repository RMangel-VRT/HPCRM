import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import express from "express";
import request from "supertest";
import {
  companies,
  customers,
  users,
  settings,
  tickets,
  ticketTypes,
  ticketTypeStatuses,
  ticketTypeFields,
  ticketFieldValues,
  ticketLinks,
  ticketStatusHistory,
  ticketWorkLines,
  estimates,
  estimateVersions,
  estimateSections,
  estimateLines,
  invoices,
  invoiceEvents,
  rateCardItems,
  pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { createDraftFromJob, waitingInvoiceJobs } from "./invoiceFeeders";
import { cancelDraftInvoice, setInvoiceStatus } from "./invoices";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { loadPendingInvoices } from "../routes/pendingInvoices";
import { registerTicketWorkRoutes } from "../routes/ticketWork";
import { lockVisitCompany } from "../lib/visitLocks";
import { propagateInvoiceCompletion } from "../lib/invoiceCompletion";
import { storage } from "../storage";
import { inTransaction } from "../db";

const companyId = `tj4-${randomUUID()}`;
const otherCompanyId = `tj4-other-${randomUUID()}`;
const flagOffCompanyId = `tj4-off-${randomUUID()}`;
const actor = randomUUID();
const fieldUser = randomUUID();

let customerId: string;
let otherCustomerId: string;
let flagOffCustomerId: string;

let taskTypeId: string;
let taskWorkCompletedId: string;
let taskReadyId: string;
let taskDoneId: string;

let invoiceTypeId: string;
let invoicePendingId: string;
let invoiceFinalId: string;
let invoiceNumberFieldId: string;
let invoiceAmountFieldId: string;

let otherInvoiceTypeId: string;
let otherInvoicePendingId: string;

let flagOffInvoiceTypeId: string;
let flagOffInvoicePendingId: string;

function appFor(role = "admin", opts: { userId?: string; compId?: string; tags?: string[] } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
    req.user = {
      id: opts.userId ?? actor,
      name: "TJ4 Tester",
      activeCompanyId: opts.compId ?? companyId,
      activeRole: role,
      activeTags: opts.tags ?? [],
    } as Express.User;
    next();
  });
  registerTicketWorkRoutes(app);
  return app;
}

async function makeTask(extra: Partial<typeof tickets.$inferInsert> = {}) {
  const [row] = await db
    .insert(tickets)
    .values({
      companyId,
      customerId,
      ticketTypeId: taskTypeId,
      currentStatusId: taskReadyId,
      title: "TJ4 Parent Job",
      workType: "extra_work",
      billingBehavior: "invoice_required",
      createdById: actor,
      ...extra,
    })
    .returning();
  return row;
}

async function makeLegacyInvoice(extra: Partial<typeof tickets.$inferInsert> = {}) {
  const [row] = await db
    .insert(tickets)
    .values({
      companyId,
      customerId,
      ticketTypeId: invoiceTypeId,
      currentStatusId: invoicePendingId,
      title: "Invoice: Legacy Work",
      description: "Legacy invoice memo text",
      workType: "admin",
      billingBehavior: "internal",
      createdById: actor,
      ...extra,
    })
    .returning();
  return row;
}

async function issueAndDeliver(invoiceId: string) {
  await db.transaction(async (tx) => {
    await lockVisitCompany(tx, companyId);
    await setInvoiceStatus(tx, companyId, invoiceId, "issued");
    const [inv] = await tx
      .update(invoices)
      .set({ qboInvoiceId: `qbo-${invoiceId}`, issuedAt: new Date(), deliveryState: "sent" })
      .where(eq(invoices.id, invoiceId))
      .returning();
    await invoiceSourceSync(tx, inv, "deliver", actor);
  });
}

beforeAll(async () => {
  await db.insert(companies).values([
    { id: companyId, slug: companyId, name: "TJ4 Test Co" },
    { id: otherCompanyId, slug: otherCompanyId, name: "TJ4 Other Co" },
    { id: flagOffCompanyId, slug: flagOffCompanyId, name: "TJ4 Flag Off Co" },
  ]);
  await db.insert(users).values([
    { id: actor, name: "TJ4 Admin", passwordHash: "not-a-login" },
    { id: fieldUser, name: "TJ4 Field", passwordHash: "not-a-login" },
  ]);
  await db.insert(settings).values([
    { companyId, companyName: "TJ4 Test Co", featureFlags: '{"invoiceCenter":true}' },
    { companyId: otherCompanyId, companyName: "TJ4 Other Co", featureFlags: '{"invoiceCenter":true}' },
    { companyId: flagOffCompanyId, companyName: "TJ4 Flag Off Co", featureFlags: '{"invoiceCenter":false}' },
  ]);

  const [c1, c2, c3] = await db
    .insert(customers)
    .values([
      { companyId, name: "TJ4 Customer", street: "100 Main", city: "Denver", state: "CO", zip: "80202" },
      { companyId: otherCompanyId, name: "Other Customer", street: "200 Main", city: "Denver", state: "CO", zip: "80202" },
      { companyId: flagOffCompanyId, name: "Flag Off Customer", street: "300 Main", city: "Denver", state: "CO", zip: "80202" },
    ])
    .returning();
  customerId = c1.id;
  otherCustomerId = c2.id;
  flagOffCustomerId = c3.id;

  await db.insert(rateCardItems).values({
    companyId,
    rateKey: "rate_general_labor",
    label: "General Labor",
    line: "landscape",
    category: "Labor",
    unit: "HR",
    priceCents: 9500,
    active: true,
    sortOrder: 0,
  });

  const [taskType] = await db
    .insert(ticketTypes)
    .values({ companyId, name: "Task", typeKey: "task", requiresInvoicing: "false" })
    .returning();
  taskTypeId = taskType.id;
  const [stWork, stReady, stDone] = await db
    .insert(ticketTypeStatuses)
    .values([
      { ticketTypeId: taskTypeId, name: "Work Completed", statusKey: "work_completed", displayOrder: 0, isFinal: "false" },
      { ticketTypeId: taskTypeId, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 1, isFinal: "false" },
      { ticketTypeId: taskTypeId, name: "Done", statusKey: "completed", displayOrder: 2, isFinal: "true" },
    ])
    .returning();
  taskWorkCompletedId = stWork.id;
  taskReadyId = stReady.id;
  taskDoneId = stDone.id;

  const [invType] = await db
    .insert(ticketTypes)
    .values({ companyId, name: "Invoice", typeKey: "invoice", requiresInvoicing: "false" })
    .returning();
  invoiceTypeId = invType.id;
  const [stPending, stInvoiced] = await db
    .insert(ticketTypeStatuses)
    .values([
      { ticketTypeId: invoiceTypeId, name: "Pending Invoice", statusKey: "pending_invoice", displayOrder: 0, isFinal: "false" },
      { ticketTypeId: invoiceTypeId, name: "Invoiced", statusKey: "invoiced", displayOrder: 1, isFinal: "true" },
    ])
    .returning();
  invoicePendingId = stPending.id;
  invoiceFinalId = stInvoiced.id;

  const [fNum, fAmt] = await db
    .insert(ticketTypeFields)
    .values([
      { ticketTypeId: invoiceTypeId, statusId: invoiceFinalId, fieldKey: "invoice_number", fieldLabel: "Invoice Number", fieldType: "text", isRequired: "true", displayOrder: 0 },
      { ticketTypeId: invoiceTypeId, statusId: invoiceFinalId, fieldKey: "invoice_amount", fieldLabel: "Invoice Amount", fieldType: "currency", isRequired: "false", displayOrder: 1 },
    ])
    .returning();
  invoiceNumberFieldId = fNum.id;
  invoiceAmountFieldId = fAmt.id;

  const [otherInvType] = await db
    .insert(ticketTypes)
    .values({ companyId: otherCompanyId, name: "Invoice", typeKey: "invoice", requiresInvoicing: "false" })
    .returning();
  otherInvoiceTypeId = otherInvType.id;
  const [otherPending] = await db
    .insert(ticketTypeStatuses)
    .values([
      { ticketTypeId: otherInvoiceTypeId, name: "Pending Invoice", statusKey: "pending_invoice", displayOrder: 0, isFinal: "false" },
      { ticketTypeId: otherInvoiceTypeId, name: "Invoiced", statusKey: "invoiced", displayOrder: 1, isFinal: "true" },
    ])
    .returning();
  otherInvoicePendingId = otherPending.id;

  const [offInvType] = await db
    .insert(ticketTypes)
    .values({ companyId: flagOffCompanyId, name: "Invoice", typeKey: "invoice", requiresInvoicing: "false" })
    .returning();
  flagOffInvoiceTypeId = offInvType.id;
  const [offPending] = await db
    .insert(ticketTypeStatuses)
    .values([
      { ticketTypeId: flagOffInvoiceTypeId, name: "Pending Invoice", statusKey: "pending_invoice", displayOrder: 0, isFinal: "false" },
      { ticketTypeId: flagOffInvoiceTypeId, name: "Invoiced", statusKey: "invoiced", displayOrder: 1, isFinal: "true" },
    ])
    .returning();
  flagOffInvoicePendingId = offPending.id;
});

afterAll(async () => {
  for (const cid of [companyId, otherCompanyId, flagOffCompanyId]) {
    await db.delete(companies).where(eq(companies.id, cid));
  }
  await db.delete(users).where(eq(users.id, actor));
  await db.delete(users).where(eq(users.id, fieldUser));
  await pool.end();
  await schemaPool.end();
});

describe("TJ4 — POST /api/tickets/:id/move-to-invoice-center", () => {
  it("parent with recorded work: builds PR draft from recorded work, closes legacy ticket without closing parent, writes event, and closes parent on send", async () => {
    const parent = await makeTask({
      title: "Valve manifold rebuild",
      workLaborHours: "2.50",
      workLaborRateKey: "rate_general_labor",
      workSummaryForCustomer: "Replaced manifold and tested zone 3.",
    });
    await db.insert(ticketWorkLines).values({
      companyId,
      ticketId: parent.id,
      sortOrder: 0,
      lineType: "irrigation",
      category: "irrigation_materials",
      name: "Hunter PGV Valve",
      quantity: "2.00",
      unit: "EA",
      unitPriceCents: 4500,
      priceSource: "catalog",
      createdById: actor,
    });
    const legacy = await makeLegacyInvoice({ title: "Invoice: Valve manifold rebuild" });
    await db.insert(ticketLinks).values({
      sourceTicketId: parent.id,
      targetTicketId: legacy.id,
      linkType: "invoice_for",
    });

    // Before moving: parent is blocked by LEGACY_INVOICE_EXISTS and excluded from waitingInvoiceJobs
    await expect(createDraftFromJob(companyId, parent.id, actor)).rejects.toMatchObject({
      status: 409,
      error: "LEGACY_INVOICE_EXISTS",
    });
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).not.toContain(parent.id);

    const res = await request(appFor("admin"))
      .post(`/api/tickets/${legacy.id}/move-to-invoice-center`)
      .set("X-Company-Id", companyId)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.parentTicketId).toBe(parent.id);
    expect(res.body.legacyTicketId).toBe(legacy.id);
    expect(res.body.invoiceNumber).toMatch(/^PR-\d+$/);
    expect(res.body.invoice.lines).toHaveLength(2);
    expect(res.body.invoice.lines.map((l: any) => l.reportCategory)).toEqual(["General Labor", "Irrigation Materials"]);
    expect(res.body.invoice.lines[0]).toMatchObject({
      quantity: "2.50",
      rateCents: 9500,
      amountCents: 23750,
    });
    expect(res.body.invoice.lines[1]).toMatchObject({
      description: "Hunter PGV Valve",
      quantity: "2.00",
      rateCents: 4500,
      amountCents: 9000,
    });

    // Legacy ticket is closed with PR number + history note, link row retained
    const [updatedLegacy] = await db.select().from(tickets).where(eq(tickets.id, legacy.id));
    expect(updatedLegacy.currentStatusId).toBe(invoiceFinalId);
    expect(updatedLegacy.completedAt).not.toBeNull();
    expect(updatedLegacy.invoiceNumber).toBe(res.body.invoiceNumber);

    const [fieldVal] = await db
      .select()
      .from(ticketFieldValues)
      .where(and(eq(ticketFieldValues.ticketId, legacy.id), eq(ticketFieldValues.fieldId, invoiceNumberFieldId)));
    expect(fieldVal?.value).toBe(res.body.invoiceNumber);

    const history = await db
      .select()
      .from(ticketStatusHistory)
      .where(eq(ticketStatusHistory.ticketId, legacy.id));
    expect(history.some(h => h.notes === `Moved to Invoice Center as ${res.body.invoiceNumber}`)).toBe(true);

    const links = await db.select().from(ticketLinks).where(eq(ticketLinks.targetTicketId, legacy.id));
    expect(links).toHaveLength(1);

    // Durable invoice_events row recorded
    const events = await db
      .select()
      .from(invoiceEvents)
      .where(and(eq(invoiceEvents.invoiceId, res.body.invoice.id), eq(invoiceEvents.kind, "legacy_ticket_moved")));
    expect(events).toHaveLength(1);
    expect(events[0].detail).toEqual({ legacyTicketId: legacy.id, parentTicketId: parent.id });

    // Parent is NOT closed yet — still Ready to invoice
    const [parentAfterMove] = await db.select().from(tickets).where(eq(tickets.id, parent.id));
    expect(parentAfterMove.currentStatusId).toBe(taskReadyId);
    expect(parentAfterMove.completedAt).toBeNull();

    // Pending invoices waiting list drops the moved legacy ticket
    const pending = await loadPendingInvoices({ id: actor, activeCompanyId: companyId });
    expect(pending.map(r => r.id)).not.toContain(legacy.id);

    // Second move returns 409
    const duplicate = await request(appFor("admin"))
      .post(`/api/tickets/${legacy.id}/move-to-invoice-center`)
      .set("X-Company-Id", companyId)
      .send({});
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toBe("LEGACY_INVOICE_ALREADY_FINAL");

    // Sending the new PR invoice closes the parent via TJ3's deliver rule
    await issueAndDeliver(res.body.invoice.id);
    const [parentAfterDeliver] = await db.select().from(tickets).where(eq(tickets.id, parent.id));
    expect(parentAfterDeliver.currentStatusId).toBe(taskDoneId);
    expect(parentAfterDeliver.completedAt).not.toBeNull();
  }, 30_000);

  it("parent with accepted estimate: builds PR draft from accepted estimate lines", async () => {
    const parent = await makeTask({ title: "Tree planting project" });
    const [est] = await db
      .insert(estimates)
      .values({
        companyId,
        customerId,
        ticketId: parent.id,
        estimateNumber: `EST-${randomUUID().slice(0, 6)}`,
        title: "Tree Planting",
        createdById: actor,
      })
      .returning();
    const [ver] = await db
      .insert(estimateVersions)
      .values({
        companyId,
        estimateId: est.id,
        versionNumber: 1,
        status: "accepted",
        acceptedAt: new Date(),
        frozenSubtotalCents: 60000,
        frozenTotalCents: 60000,
      })
      .returning();
    const [sec] = await db
      .insert(estimateSections)
      .values({ companyId, versionId: ver.id, name: "Planting", sortOrder: 0 })
      .returning();
    await db.insert(estimateLines).values({
      companyId,
      versionId: ver.id,
      sectionId: sec.id,
      lineType: "plant",
      priceSource: "manual",
      umbrellaKey: "plants",
      name: "Autumn Blaze Maple",
      quantity: "2.00",
      unit: "EA",
      unitPriceCents: 30000,
      extendedCents: 60000,
      sortOrder: 0,
    });
    const legacy = await makeLegacyInvoice({ title: "Invoice: Tree planting project" });
    await db.insert(ticketLinks).values({
      sourceTicketId: parent.id,
      targetTicketId: legacy.id,
      linkType: "invoice_for",
    });

    const res = await request(appFor("office"))
      .post(`/api/tickets/${legacy.id}/move-to-invoice-center`)
      .set("X-Company-Id", companyId)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.parentTicketId).toBe(parent.id);
    expect(res.body.invoice.lines).toHaveLength(1);
    expect(res.body.invoice.lines[0]).toMatchObject({
      description: "Autumn Blaze Maple",
      rateSource: "estimate",
      amountCents: 60000,
    });
  });

  it("standalone legacy Invoice ticket with Invoice Amount and without Invoice Amount", async () => {
    const withAmt = await makeLegacyInvoice({
      title: "Standalone snow haul-off",
      description: "Extra loader hours on north lot.",
    });
    await db.insert(ticketFieldValues).values({
      ticketId: withAmt.id,
      fieldId: invoiceAmountFieldId,
      value: "$1,250.50",
      capturedById: actor,
    });

    const resAmt = await request(appFor("field_manager", { userId: fieldUser, tags: ["billing"] }))
      .post(`/api/tickets/${withAmt.id}/move-to-invoice-center`)
      .set("X-Company-Id", companyId)
      .send({});
    expect(resAmt.status).toBe(200);
    expect(resAmt.body.parentTicketId).toBeNull();
    expect(resAmt.body.invoice.title).toBe("Standalone snow haul-off");
    expect(resAmt.body.invoice.memo).toBe("Extra loader hours on north lot.");
    expect(resAmt.body.invoice.lines).toHaveLength(1);
    expect(resAmt.body.invoice.lines[0]).toMatchObject({
      description: "Standalone snow haul-off",
      quantity: "1.00",
      unit: "lot",
      rateCents: 125050,
      amountCents: 125050,
      sourceType: "manual",
    });

    const withoutAmt = await makeLegacyInvoice({
      title: "Standalone unpriced charge",
      description: "Check receipts before pricing.",
    });
    const resNoAmt = await request(appFor("admin"))
      .post(`/api/tickets/${withoutAmt.id}/move-to-invoice-center`)
      .set("X-Company-Id", companyId)
      .send({});
    expect(resNoAmt.status).toBe(200);
    expect(resNoAmt.body.parentTicketId).toBeNull();
    expect(resNoAmt.body.invoice.memo).toBe("Check receipts before pricing.");
    expect(resNoAmt.body.invoice.lines).toHaveLength(1);
    expect(resNoAmt.body.invoice.lines[0]).toMatchObject({
      description: "Standalone unpriced charge",
      quantity: null,
      unit: "lot",
      rateCents: null,
      amountCents: null,
      sourceType: "manual",
    });
  });

  it("moved link no longer blocks createDraftFromJob or waitingInvoiceJobs if the PR draft is cancelled, and parent with live invoice returns 409", async () => {
    const parent = await makeTask({ title: "Unblocked after move", quotedPriceCents: 50000 });
    const legacy = await makeLegacyInvoice({ title: "Invoice: Unblocked after move" });
    await db.insert(ticketLinks).values({
      sourceTicketId: parent.id,
      targetTicketId: legacy.id,
      linkType: "invoice_for",
    });

    const moveRes = await request(appFor("admin"))
      .post(`/api/tickets/${legacy.id}/move-to-invoice-center`)
      .set("X-Company-Id", companyId)
      .send({});
    expect(moveRes.status).toBe(200);

    // Cancel the created PR draft: parent should now appear in waitingInvoiceJobs and allow createDraftFromJob!
    await cancelDraftInvoice(companyId, actor, moveRes.body.invoice.id, "Rebuilding");
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).toContain(parent.id);
    const recreated = await createDraftFromJob(companyId, parent.id, actor);
    expect(recreated.id).not.toBe(moveRes.body.invoice.id);

    // If a second open legacy ticket exists for a parent that already has a live invoice, move returns 409
    const siblingLegacy = await makeLegacyInvoice({ title: "Invoice: Duplicate sibling" });
    await db.insert(ticketLinks).values({
      sourceTicketId: parent.id,
      targetTicketId: siblingLegacy.id,
      linkType: "invoice_for",
    });
    const conflict = await request(appFor("admin"))
      .post(`/api/tickets/${siblingLegacy.id}/move-to-invoice-center`)
      .set("X-Company-Id", companyId)
      .send({});
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe("PARENT_HAS_LIVE_INVOICE");
  }, 30_000);

  it("refuses field roles without billing tag, final tickets, non-Invoice tickets, flag off, and other company", async () => {
    const openLegacy = await makeLegacyInvoice({ title: "Invoice: Guard checks" });
    const closedLegacy = await makeLegacyInvoice({
      title: "Invoice: Already closed",
      currentStatusId: invoiceFinalId,
      completedAt: new Date(),
    });
    const nonInvoiceTask = await makeTask({ title: "Not an invoice ticket", currentStatusId: taskWorkCompletedId });

    const [otherLegacy] = await db
      .insert(tickets)
      .values({
        companyId: otherCompanyId,
        customerId: otherCustomerId,
        ticketTypeId: otherInvoiceTypeId,
        currentStatusId: otherInvoicePendingId,
        title: "Other company invoice",
        workType: "admin",
        billingBehavior: "internal",
        createdById: actor,
      })
      .returning();

    const [offLegacy] = await db
      .insert(tickets)
      .values({
        companyId: flagOffCompanyId,
        customerId: flagOffCustomerId,
        ticketTypeId: flagOffInvoiceTypeId,
        currentStatusId: flagOffInvoicePendingId,
        title: "Flag off invoice",
        workType: "admin",
        billingBehavior: "internal",
        createdById: actor,
      })
      .returning();

    // Field role without billing tag → 403
    expect(
      (await request(appFor("field", { userId: fieldUser }))
        .post(`/api/tickets/${openLegacy.id}/move-to-invoice-center`)
        .set("X-Company-Id", companyId)
        .send({})).status,
    ).toBe(403);

    // Final legacy ticket → 409
    expect(
      (await request(appFor("admin"))
        .post(`/api/tickets/${closedLegacy.id}/move-to-invoice-center`)
        .set("X-Company-Id", companyId)
        .send({})).status,
    ).toBe(409);

    // Non-invoice ticket → 422
    expect(
      (await request(appFor("admin"))
        .post(`/api/tickets/${nonInvoiceTask.id}/move-to-invoice-center`)
        .set("X-Company-Id", companyId)
        .send({})).status,
    ).toBe(422);

    // Invoice Center switched off → 404
    const offRes = await request(appFor("admin", { compId: flagOffCompanyId }))
      .post(`/api/tickets/${offLegacy.id}/move-to-invoice-center`)
      .set("X-Company-Id", flagOffCompanyId)
      .send({});
    expect(offRes.status).toBe(404);
    expect(offRes.body.error).toBe("INVOICE_CENTER_DISABLED");

    // Another company's ticket → 404
    expect(
      (await request(appFor("admin"))
        .post(`/api/tickets/${otherLegacy.id}/move-to-invoice-center`)
        .set("X-Company-Id", companyId)
        .send({})).status,
    ).toBe(404);
  });

  it("existing manual QuickBooks-number completion path still closes the parent", async () => {
    const parent = await makeTask({ title: "Manual QBO completion job" });
    const legacy = await makeLegacyInvoice({ title: "Invoice: Manual QBO completion job" });
    await db.insert(ticketLinks).values({
      sourceTicketId: parent.id,
      targetTicketId: legacy.id,
      linkType: "invoice_for",
    });

    const outcome = await db.transaction(async (tx) => {
      await lockVisitCompany(tx, companyId);
      return inTransaction(tx, () =>
        propagateInvoiceCompletion(legacy, companyId, actor, storage, tx),
      );
    });
    expect(outcome).toMatchObject({ parentTicketId: parent.id, parentAdvanced: true, siblingHeld: false });
    const [parentAfter] = await db.select().from(tickets).where(eq(tickets.id, parent.id));
    expect(parentAfter.currentStatusId).toBe(taskDoneId);
    expect(parentAfter.completedAt).not.toBeNull();
  });
});
