import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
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
  ticketWorkLines,
  visits,
  estimates,
  estimateVersions,
  estimateSections,
  estimateLines,
  invoices,
  invoiceEvents,
  invoiceSends,
  rateCardItems,
  agreements,
  agreementTerms,
  termRates,
  pool as schemaPool,
} from "@workspace/db";
import { db, pool } from "../db";
import { createDraftFromJob } from "./invoiceFeeders";
import { readInvoice } from "./invoiceReads";
import { createInvoiceLine, patchDraftInvoice, setInvoiceStatus } from "./invoices";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { registerInvoiceRoutes } from "../routes/invoices";
import { registerTicketWorkRoutes } from "../routes/ticketWork";
import { lockVisitCompany } from "../lib/visitLocks";

const companyId = `tj3-${randomUUID()}`;
const customerNoRateCompanyId = `tj3-norate-${randomUUID()}`;
const actor = randomUUID();
const fieldUser = randomUUID();
let customerNoContractId: string;
let customerWithContractId: string;
let customerNoRateId: string;
let taskTypeId: string;
let statusScheduledId: string;
let statusWorkCompletedId: string;
let statusReadyId: string;
let statusDoneId: string;

function appFor(role = "admin", userId = actor, compId = companyId) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
    req.user = {
      id: userId,
      name: "TJ3 Tester",
      activeCompanyId: compId,
      activeRole: role,
    } as Express.User;
    next();
  });
  registerInvoiceRoutes(app);
  registerTicketWorkRoutes(app);
  return app;
}

async function makeTicket(extra: Partial<typeof tickets.$inferInsert> = {}) {
  const [row] = await db
    .insert(tickets)
    .values({
      companyId,
      customerId: customerNoContractId,
      ticketTypeId: taskTypeId,
      currentStatusId: statusReadyId,
      title: "TJ3 test job",
      workType: "extra_work",
      billingBehavior: "invoice_required",
      createdById: actor,
      ...extra,
    })
    .returning();
  return row;
}

async function issueOnly(invoiceId: string) {
  await db.transaction(async (tx) => {
    await lockVisitCompany(tx, companyId);
    await setInvoiceStatus(tx, companyId, invoiceId, "issued");
    const [inv] = await tx
      .update(invoices)
      .set({ qboInvoiceId: `qbo-${invoiceId}`, issuedAt: new Date() })
      .where(eq(invoices.id, invoiceId))
      .returning();
    await invoiceSourceSync(tx, inv, "issue", actor);
  });
}

beforeAll(async () => {
  await db.insert(companies).values([
    { id: companyId, slug: companyId, name: "TJ3 Test Co" },
    { id: customerNoRateCompanyId, slug: customerNoRateCompanyId, name: "TJ3 No Rate Co" },
  ]);
  await db.insert(users).values([
    { id: actor, name: "TJ3 Admin", passwordHash: "not-a-login" },
    { id: fieldUser, name: "TJ3 Field", passwordHash: "not-a-login" },
  ]);
  await db.insert(settings).values([
    { companyId, companyName: "TJ3 Test Co", featureFlags: '{"invoiceCenter":true}' },
    { companyId: customerNoRateCompanyId, companyName: "TJ3 No Rate Co", featureFlags: '{"invoiceCenter":true}' },
  ]);

  const [c1, c2] = await db
    .insert(customers)
    .values([
      { companyId, name: "Rate Card Customer", street: "100 Main", city: "Denver", state: "CO", zip: "80202" },
      { companyId, name: "Contract Customer", street: "200 Oak", city: "Denver", state: "CO", zip: "80202" },
    ])
    .returning();
  customerNoContractId = c1.id;
  customerWithContractId = c2.id;

  const [cNoRate] = await db
    .insert(customers)
    .values({ companyId: customerNoRateCompanyId, name: "No Rate Customer", street: "300 Pine", city: "Denver", state: "CO", zip: "80202" })
    .returning();
  customerNoRateId = cNoRate.id;

  // Seed active company rate card items for companyId
  await db.insert(rateCardItems).values([
    { companyId, rateKey: "landscape_labor", line: "landscape", category: "Labor", label: "Landscape Labor", unit: "hr", priceCents: 8500, active: true },
    { companyId, rateKey: "irrigation_labor", line: "irrigation", category: "Labor", label: "Irrigation Labor", unit: "hr", priceCents: 11000, active: true },
  ]);

  // Seed active contract term override for customerWithContractId
  const [agr] = await db
    .insert(agreements)
    .values({ companyId, customerId: customerWithContractId, line: "landscape", status: "active" })
    .returning();
  const [term] = await db
    .insert(agreementTerms)
    .values({
      companyId,
      agreementId: agr.id,
      line: "landscape",
      seasonLabel: "2026",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      status: "active",
      billingType: "monthly_fixed",
    })
    .returning();
  await db.insert(termRates).values({
    companyId,
    termId: term.id,
    rateKey: "landscape_labor",
    line: "landscape",
    category: "Labor",
    label: "Landscape Labor",
    unit: "hr",
    priceCents: 7200,
  });

  const [tt] = await db
    .insert(ticketTypes)
    .values({ companyId, name: "Task", typeKey: "task", category: "quick_task" })
    .returning();
  taskTypeId = tt.id;
  const statuses = await db
    .insert(ticketTypeStatuses)
    .values([
      { ticketTypeId: taskTypeId, name: "New", statusKey: "new", displayOrder: 0 },
      { ticketTypeId: taskTypeId, name: "Scheduled", statusKey: "scheduled", displayOrder: 1 },
      { ticketTypeId: taskTypeId, name: "Work Completed", statusKey: "work_completed", displayOrder: 2 },
      { ticketTypeId: taskTypeId, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 3 },
      { ticketTypeId: taskTypeId, name: "Done", statusKey: "closed_won", displayOrder: 4, isFinal: "true" },
    ])
    .returning();
  statusScheduledId = statuses[1].id;
  statusWorkCompletedId = statuses[2].id;
  statusReadyId = statuses[3].id;
  statusDoneId = statuses[4].id;
}, 30_000);

afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(invoices).where(eq(invoices.companyId, customerNoRateCompanyId));
  await db.delete(companies).where(sql`${companies.id} IN (${companyId}, ${customerNoRateCompanyId})`);
  await db.delete(users).where(sql`${users.id} IN (${actor}, ${fieldUser})`);
  await Promise.all([pool.end(), schemaPool.end()]);
}, 30_000);

describe("TJ3 — Migration constraint, draft from work, rebuild, start-invoice, close-on-deliver, and mark-sent", () => {
  it("migration 0118 widens invoice_lines.source_type check to allow ticket_work_line and removes old constraint", async () => {
    const constraints = await db.execute(sql`
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = 'invoice_lines'::regclass AND contype = 'c' AND conname LIKE '%source_type%'
    `);
    const names = (constraints.rows as Array<{ conname: string; def: string }>).map((r) => r.conname);
    expect(names).toContain("invoice_lines_source_type_v2_check");
    expect(names).not.toContain("invoice_lines_source_type_check");
    const v2Def = (constraints.rows as Array<{ conname: string; def: string }>).find(
      (r) => r.conname === "invoice_lines_source_type_v2_check",
    )?.def;
    expect(v2Def).toContain("ticket_work_line");
  }, 30_000);

  it("builds draft lines and memo from TJ2 recorded work with contract > rate-card precedence", async () => {
    // 1) Rate-card customer
    const job1 = await makeTicket({
      customerId: customerNoContractId,
      workCompletedDate: new Date("2026-07-15T12:00:00Z"),
      workSummaryForCustomer: "Replaced broken rotor and adjusted zone 4",
      workLaborHours: "2.50",
      workLaborRateKey: "landscape_labor",
    });
    await db.insert(ticketWorkLines).values([
      {
        companyId,
        ticketId: job1.id,
        lineType: "custom",
        name: "Hunter PGP Rotor",
        quantity: "2",
        unit: "ea",
        unitPriceCents: 2450,
        category: "irrigation_materials",
        priceSource: "custom",
        sortOrder: 0,
        createdById: actor,
      },
    ]);

    const draft1 = await createDraftFromJob(companyId, job1.id, actor);
    expect(draft1.builtFromRecordedWork).toBe(true);
    expect(draft1.workChangedSinceDraft).toBe(false);
    expect(draft1.memo).toBe("Work completed Jul 15, 2026.\n\nReplaced broken rotor and adjusted zone 4");
    expect(draft1.lines).toHaveLength(2);
    expect(draft1.lines[0]).toMatchObject({
      category: "landscape_labor",
      sourceType: "ticket",
      sourceId: job1.id,
      rateCents: 8500,
      rateSource: "rate_card",
      amountCents: 21250,
    });
    expect(draft1.lines[1]).toMatchObject({
      category: "irrigation_materials",
      description: "Hunter PGP Rotor",
      sourceType: "ticket_work_line",
      rateCents: 2450,
      amountCents: 4900,
    });

    // 2) Contract customer overrides rate card ($72/hr vs $85/hr)
    const job2 = await makeTicket({
      customerId: customerWithContractId,
      workCompletedDate: new Date("2026-07-15T12:00:00Z"),
      workLaborHours: "3.00",
      workLaborRateKey: "landscape_labor",
    });
    const draft2 = await createDraftFromJob(companyId, job2.id, actor);
    expect(draft2.lines).toHaveLength(1);
    expect(draft2.lines[0]).toMatchObject({
      category: "landscape_labor",
      rateCents: 7200,
      rateSource: "contract",
      amountCents: 21600,
    });
  }, 30_000);

  it("leaves rate unset (null) and blocks push when customer has no contract or rate-card rate", async () => {
    const [noRateType] = await db
      .insert(ticketTypes)
      .values({ companyId: customerNoRateCompanyId, name: "Task", typeKey: "task", category: "quick_task" })
      .returning();
    const [noRateReady] = await db
      .insert(ticketTypeStatuses)
      .values({ ticketTypeId: noRateType.id, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 0 })
      .returning();
    const [jobNoRate] = await db
      .insert(tickets)
      .values({
        companyId: customerNoRateCompanyId,
        customerId: customerNoRateId,
        ticketTypeId: noRateType.id,
        currentStatusId: noRateReady.id,
        title: "Unset rate job",
        billingBehavior: "invoice_required",
        workLaborHours: "2.00",
        workLaborRateKey: "landscape_labor",
        createdById: actor,
      })
      .returning();

    const draft = await createDraftFromJob(customerNoRateCompanyId, jobNoRate.id, actor);
    expect(draft.lines[0]).toMatchObject({
      category: "landscape_labor",
      rateCents: null,
      rateSource: null,
      resolvedRateCents: null,
      amountCents: null,
    });
    expect(draft.pushReadiness.ready).toBe(false);
  }, 30_000);

  it("preserves accepted-estimate and quoted-price fallback branches", async () => {
    // Accepted estimate takes precedence over recorded work
    const estJob = await makeTicket({ workLaborHours: "4.00", workLaborRateKey: "landscape_labor" });
    const [est] = await db
      .insert(estimates)
      .values({ companyId, ticketId: estJob.id, customerId: customerNoContractId, estimateNumber: `EST-${randomUUID()}`, title: "Est" })
      .returning();
    const [ver] = await db
      .insert(estimateVersions)
      .values({ companyId, estimateId: est.id, versionNumber: 1, status: "accepted", acceptedOn: "2026-07-01", frozenSubtotalCents: 50000, frozenTotalCents: 50000 })
      .returning();
    const [sec] = await db.insert(estimateSections).values({ companyId, versionId: ver.id, name: "Main", sortOrder: 0 }).returning();
    await db.insert(estimateLines).values({
      companyId,
      versionId: ver.id,
      sectionId: sec.id,
      lineType: "labor",
      priceSource: "manual",
      name: "Estimate scope",
      unit: "lot",
      quantity: "1",
      unitPriceCents: 50000,
      extendedCents: 50000,
      umbrellaKey: "landscape_labor",
      sortOrder: 0,
    });
    const estDraft = await createDraftFromJob(companyId, estJob.id, actor);
    expect(estDraft.builtFromRecordedWork).toBe(false);
    expect(estDraft.lines).toHaveLength(1);
    expect(estDraft.lines[0].sourceType).toBe("estimate_line");

    // Quoted price fallback when no accepted estimate and no recorded work
    const quotedJob = await makeTicket({ quotedPriceCents: 15000 });
    const quotedDraft = await createDraftFromJob(companyId, quotedJob.id, actor);
    expect(quotedDraft.builtFromRecordedWork).toBe(false);
    expect(quotedDraft.lines).toHaveLength(1);
    expect(quotedDraft.lines[0]).toMatchObject({ sourceType: "ticket", rateCents: 15000 });
  }, 30_000);

  it("rebuilds only ticket-sourced lines when recorded work changes while preserving manual lines, discounts, and fuel surcharge", async () => {
    const job = await makeTicket({
      workCompletedDate: new Date("2026-07-16T12:00:00Z"),
      workSummaryForCustomer: "Initial summary",
      workLaborHours: "1.00",
      workLaborRateKey: "landscape_labor",
    });
    let draft = await createDraftFromJob(companyId, job.id, actor);
    // Add manual line + discount + fuel surcharge
    draft = await createInvoiceLine(companyId, actor, draft.id, {
      category: "plants",
      description: "Manual extra shrub",
      unit: "ea",
      quantity: "1",
      rateCents: 3500,
    });
    draft = await patchDraftInvoice(companyId, actor, draft.id, {
      totalDiscount: { kind: "amount", value: "5.00", label: "Courtesy" },
      fuelSurcharge: { kind: "percent", value: "3.00", label: "Fuel surcharge" },
    });
    expect(draft.lines).toHaveLength(2);

    // Update recorded work after draft updatedAt
    await new Promise((r) => setTimeout(r, 25));
    await db
      .update(tickets)
      .set({ workLaborHours: "3.00", workSummaryForCustomer: "Updated summary", updatedAt: new Date() })
      .where(eq(tickets.id, job.id));

    const beforeRebuild = await readInvoice(companyId, draft.id);
    expect(beforeRebuild.workChangedSinceDraft).toBe(true);

    const app = appFor("admin");
    const res = await request(app).post(`/api/invoices/${draft.id}/rebuild-from-work`).send({});
    expect(res.status).toBe(200);
    // Rebuilding lines preserves manual edits to memo, manual lines, discounts, and fuel surcharge
    expect(res.body.memo).toBe("Work completed Jul 16, 2026.\n\nInitial summary");
    expect(res.body.totalDiscountKind).toBe("amount");
    expect(res.body.totalDiscountValue).toBe(500);
    expect(res.body.fuelSurchargeKind).toBe("percent");
    expect(res.body.fuelSurchargeValue).toBe(300);
    expect(res.body.lines.some((l: any) => l.sourceType === "manual" && l.description === "Manual extra shrub")).toBe(true);
    const laborLine = res.body.lines.find((l: any) => l.sourceType === "ticket" && l.category === "landscape_labor");
    expect(laborLine).toMatchObject({ quantity: "3.00", rateCents: 8500, amountCents: 25500 });
  }, 30_000);

  it("PUT /work with startInvoice: true and POST /start-invoice atomically move to Ready to invoice and create live PR draft", async () => {
    const app = appFor("admin");

    // 1) From Scheduled with a real open stop via PUT /work { advance: "record", startInvoice: true }
    const schedJob = await makeTicket({ currentStatusId: statusScheduledId });
    await db.insert(visits).values({
      companyId,
      ticketId: schedJob.id,
      visitDate: "2026-07-18",
      status: "scheduled",
    });

    const putRes = await request(app)
      .put(`/api/tickets/${schedJob.id}/work`)
      .send({
        workDate: "2026-07-18",
        summary: "Cleaned beds and edged",
        laborHours: "2.00",
        laborRateKey: "landscape_labor",
        lines: [],
        advance: "record",
        startInvoice: true,
      });
    expect(putRes.status).toBe(200);
    expect(putRes.body.invoiceId).toBeTruthy();
    const putDraft = await readInvoice(companyId, putRes.body.invoiceId);
    expect(putDraft.status).toBe("draft");
    expect(putDraft.lines).toHaveLength(1);
    const [afterPut] = await db.select().from(tickets).where(eq(tickets.id, schedJob.id));
    expect(afterPut.currentStatusId).toBe(statusReadyId);

    // 2) From Work Completed via POST /start-invoice
    const wcJob = await makeTicket({
      currentStatusId: statusWorkCompletedId,
      workCompletedDate: new Date("2026-07-19T12:00:00Z"),
      workLaborHours: "1.50",
      workLaborRateKey: "landscape_labor",
    });
    const startRes = await request(app).post(`/api/tickets/${wcJob.id}/start-invoice`).send({});
    expect(startRes.status).toBe(200);
    expect(startRes.body.status).toBe("draft");
    const [afterStart] = await db.select().from(tickets).where(eq(tickets.id, wcJob.id));
    expect(afterStart.currentStatusId).toBe(statusReadyId);

    // Idempotent second call returns the same draft
    const startAgain = await request(app).post(`/api/tickets/${wcJob.id}/start-invoice`).send({});
    expect(startAgain.status).toBe(200);
    expect(startAgain.body.id).toBe(startRes.body.id);

    // Non-billable job rejected
    const noInvJob = await makeTicket({ currentStatusId: statusWorkCompletedId, billingBehavior: "no_invoice" });
    const badRes = await request(app).post(`/api/tickets/${noInvJob.id}/start-invoice`).send({});
    expect(badRes.status).toBe(422);
    expect(badRes.body.error).toBe("JOB_NOT_BILLABLE");
  }, 30_000);

  it("keeps job open on issue and closes on mark-sent (with validation, auth, no invoice_sends row, and audit event)", async () => {
    const job = await makeTicket({ workLaborHours: "2.00", workLaborRateKey: "landscape_labor" });
    const draft = await createDraftFromJob(companyId, job.id, actor);
    const adminApp = appFor("admin");
    const fieldApp = appFor("field", fieldUser);

    // Mark-sent rejected on draft
    const draftMark = await request(adminApp)
      .post(`/api/invoices/${draft.id}/mark-sent`)
      .send({ method: "ariba_or_portal", note: "Too early" });
    expect(draftMark.status).toBe(409);

    // Issue invoice -> mirrors number, job stays at Ready to invoice
    await issueOnly(draft.id);
    const [afterIssue] = await db.select().from(tickets).where(eq(tickets.id, job.id));
    expect(afterIssue.currentStatusId).toBe(statusReadyId);
    expect(afterIssue.invoiceNumber).toBe(draft.number);

    // Rebuild rejected on issued invoice
    const rebuildIssued = await request(adminApp).post(`/api/invoices/${draft.id}/rebuild-from-work`).send({});
    expect(rebuildIssued.status).toBe(409);

    // Unauthorized role rejected
    const unauth = await request(fieldApp)
      .post(`/api/invoices/${draft.id}/mark-sent`)
      .send({ method: "ariba_or_portal", note: "Uploaded" });
    expect(unauth.status).toBe(403);

    // Empty note rejected
    const noNote = await request(adminApp)
      .post(`/api/invoices/${draft.id}/mark-sent`)
      .send({ method: "ariba_or_portal", note: "   " });
    expect(noNote.status).toBe(400);

    // Valid mark-sent closes job, records event, creates NO invoice_sends row
    const okMark = await request(adminApp)
      .post(`/api/invoices/${draft.id}/mark-sent`)
      .send({ method: "ariba_or_portal", note: "Uploaded to Ariba #99" });
    expect(okMark.status).toBe(200);
    expect(okMark.body.deliveryState).toBe("sent");
    expect(okMark.body.markedSent).toMatchObject({ method: "ariba_or_portal", note: "Uploaded to Ariba #99" });

    const [afterMark] = await db.select().from(tickets).where(eq(tickets.id, job.id));
    expect(afterMark.currentStatusId).toBe(statusDoneId);

    const sends = await db.select().from(invoiceSends).where(eq(invoiceSends.invoiceId, draft.id));
    expect(sends).toHaveLength(0);

    const events = await db
      .select()
      .from(invoiceEvents)
      .where(and(eq(invoiceEvents.invoiceId, draft.id), eq(invoiceEvents.kind, "marked_sent")));
    expect(events).toHaveLength(1);
    expect(events[0].detail).toMatchObject({ method: "ariba_or_portal", note: "Uploaded to Ariba #99" });
  }, 30_000);
});
