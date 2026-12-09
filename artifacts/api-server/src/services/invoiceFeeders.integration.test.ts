import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import express from "express";
import request from "supertest";
import { companies, customers, users, settings, tickets, ticketTypes, ticketTypeStatuses, ticketLinks,
  estimates, estimateVersions, estimateSections, estimateLines, invoices, invoiceLines, invoiceEvents,
  campaigns, campaignItems, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { createDraftFromJob, waitingInvoiceJobs } from "./invoiceFeeders";
import { sourceInvoicePanel } from "./invoiceJobSources";
import { applyInvoiceQuote, acknowledgeEstimateTotal } from "./invoiceJobActions";
import { createDraftInvoice, createInvoiceLine, patchInvoiceLine, patchDraftInvoice, deleteInvoiceLine, cancelDraftInvoice, setInvoiceStatus } from "./invoices";
import { readInvoice, listInvoices } from "./invoiceReads";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { buildInvoiceDocumentModel } from "./invoicePdf";
import { invoiceDocumentHtml } from "./documents/invoice";
import { registerInvoiceRoutes } from "../routes/invoices";
import { lockVisitCompany } from "../lib/visitLocks";
import { postgresCode } from "./estimateErrors";

const companyId = `ic8-${randomUUID()}`, other = `ic8-other-${randomUUID()}`, actor = randomUUID();
let customerId: string, typeId: string, ready: string, done: string, newStatus: string;
async function job(extra: Partial<typeof tickets.$inferInsert> = {}) {
  return (await db.insert(tickets).values({ companyId, customerId, ticketTypeId: typeId, currentStatusId: ready,
    title: "Disposable billable task", workType: "extra_work", billingBehavior: "invoice_required", createdById: actor,
    locationLabel: "North entrance", locationDescription: "By the service gate", ...extra }).returning())[0];
}
async function accepted(ticketId: string, mode: "discounted" | "plain" | "legacy" | "mismatch" = "discounted") {
  const [estimate] = await db.insert(estimates).values({ companyId, ticketId, customerId, estimateNumber: `EST-${randomUUID()}`, title: "Accepted work" }).returning();
  const [version] = await db.insert(estimateVersions).values({ companyId, estimateId: estimate.id, versionNumber: 2, status: "accepted",
    acceptedOn: "2032-11-23", acceptedAt: new Date("2032-11-23T17:00:00Z"), poNumber: "PO-FROZEN",
    frozenSubtotalCents: 12346, frozenTotalCents: mode === "legacy" ? null : mode === "discounted" ? 11011 : mode === "mismatch" ? 1 : 12346,
    laborDiscountKind: "percent", laborDiscountValue: 1000, laborDiscountLabel: "Winter labor discount",
    totalDiscountKind: "percent", totalDiscountValue: 100, totalDiscountLabel: "Loyalty",
    frozenLaborDiscountCents: mode === "discounted" ? 1235 : null, frozenTotalDiscountCents: mode === "discounted" ? 100 : null,
  }).returning();
  // A newer, unaccepted revision must not displace accepted pricing.
  const [draft] = await db.insert(estimateVersions).values({ companyId, estimateId: estimate.id, versionNumber: 3 }).returning();
  await db.update(estimates).set({ currentVersionId: draft.id }).where(eq(estimates.id, estimate.id));
  const sections = await db.insert(estimateSections).values([
    { companyId, versionId: version.id, name: "Mailboxes", sortOrder: 20 },
    { companyId, versionId: version.id, name: "Front entrance", sortOrder: 10 },
  ]).returning();
  const rows = await db.insert(estimateLines).values([
    { companyId, versionId: version.id, sectionId: sections[0].id, lineType: "labor", priceSource: "manual",
      name: "Trim juniper", detail: "Keep clear", unit: "lot", quantity: "1.00", unitPriceCents: 10000, extendedCents: 10001,
      umbrellaKey: "landscape_labor", sortOrder: 2 },
    { companyId, versionId: version.id, sectionId: sections[1].id, lineType: "labor", priceSource: "manual",
      name: "Prune ash limb", unit: "hour", quantity: "2.50", unitPriceCents: 938, extendedCents: 2345,
      umbrellaKey: "irrigation_labor", sortOrder: 1 },
  ]).returning();
  return { estimate, version, rows };
}
function appFor(company = companyId, role = "admin") {
  const app = express(); app.use(express.json()); app.use((req, _res, next) => {
    req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
    req.user = { id: actor, activeCompanyId: company, activeRole: role } as Express.User; next();
  }); registerInvoiceRoutes(app); return app;
}
async function sync(id: string, action: "issue" | "deliver" | "void" | "payment", paid = false) {
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    if (action === "issue" || action === "void") await setInvoiceStatus(tx, companyId, id, action === "issue" ? "issued" : "void");
    if (action === "deliver") await tx.update(invoices).set({ deliveryState: "sent" }).where(eq(invoices.id, id));
    if (paid) await tx.update(invoices).set({ paymentState: "paid" }).where(eq(invoices.id, id));
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, id));
    await invoiceSourceSync(tx, invoice, action, actor);
  });
}
beforeAll(async () => {
  await db.insert(companies).values([companyId, other].map(id => ({ id, slug: id, name: "IC8 disposable" })));
  await db.insert(users).values({ id: actor, name: "Casey Fixture", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "IC8 disposable", featureFlags: '{"invoiceCenter":true}' });
  [customerId] = (await db.insert(customers).values({ companyId, name: "IC8 disposable customer", street: "123 Fixture", city: "Test", state: "CO", zip: "00000" }).returning()).map(c => c.id);
  [typeId] = (await db.insert(ticketTypes).values({ companyId, name: "Task", typeKey: "task", category: "quick_task" }).returning()).map(t => t.id);
  const statuses = await db.insert(ticketTypeStatuses).values([
    { ticketTypeId: typeId, name: "New", statusKey: "new", displayOrder: 0 },
    { ticketTypeId: typeId, name: "Scheduled", statusKey: "scheduled", displayOrder: 1 },
    { ticketTypeId: typeId, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 2 },
    { ticketTypeId: typeId, name: "Done", statusKey: "closed_won", displayOrder: 3, isFinal: "true" },
  ]).returning();
  newStatus = statuses[0].id; ready = statuses[2].id; done = statuses[3].id;
});
afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(sql`${companies.id} IN (${companyId}, ${other})`);
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});
describe("job invoice feeders", { timeout: 20000 }, () => {
  it("replays the guarded migration and enforces quote/FK checks on PostgreSQL", async () => {
    const migration = await readFile("../../.migration-backup/migrations/0102_invoice_job_drafts.sql", "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query('CREATE SCHEMA ic8_migration_proof; SET LOCAL search_path TO ic8_migration_proof');
      await client.query("CREATE TABLE users(id varchar PRIMARY KEY); CREATE TABLE tickets(id varchar PRIMARY KEY); CREATE TABLE invoice_lines(id varchar PRIMARY KEY)");
      await client.query(migration); await client.query(migration); await client.query(migration);
      await client.query("INSERT INTO users VALUES ('actor'); INSERT INTO tickets(id,quoted_price_cents,quoted_by_id) VALUES ('a',0,'actor')");
      await client.query("DELETE FROM users WHERE id='actor'");
      expect((await client.query("SELECT quoted_by_id FROM tickets")).rows[0].quoted_by_id).toBeNull();
      await client.query("SAVEPOINT invalid");
      await expect(client.query("INSERT INTO tickets(id,quoted_price_cents) VALUES ('b',-1)")).rejects.toMatchObject({ code: "23514" });
      await client.query("ROLLBACK TO SAVEPOINT invalid");
      await expect(client.query("INSERT INTO tickets(id,quoted_by_id) VALUES ('c','missing')")).rejects.toMatchObject({ code: "23503" });
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
  it.each(["discounted", "plain", "legacy", "mismatch"] as const)("carries accepted %s snapshots exactly", async mode => {
    const task = await job();
    const source = await accepted(task.id, mode);
    const draft = await createDraftFromJob(companyId, task.id, actor);
    expect(draft).toMatchObject({ invoicePrefix: "PR", kind: "standalone", title: task.title, poNumber: "PO-FROZEN",
      sourceSummary: `Estimate ${source.estimate.estimateNumber} v2`, subtotalCents: 12346,
      workLocationLabel: "North entrance", workLocationDescription: "By the service gate",
      acceptedEstimate: { version: 2, totalCents: mode === "discounted" ? 11011 : mode === "mismatch" ? 1 : 12346 } });
    expect(draft.lines.map(l => [l.sectionLabel, l.description, l.quantity, l.unit, l.rateCents, l.amountCents, l.rateSource, l.sourceType]))
      .toEqual([["Front entrance", "Prune ash limb", "2.50", "hour", 938, 2345, "estimate", "estimate_line"],
        ["Mailboxes", "Trim juniper — Keep clear", "1.00", "lot", 10000, 10001, "estimate", "estimate_line"]]);
    expect(draft.memo).toContain("version 2 (accepted 2032-11-23)");
    if (mode === "discounted") expect(draft).toMatchObject({ laborDiscountKind: "amount", laborDiscountValue: 1235,
      laborDiscountCents: 1235, laborDiscountLabel: "Winter labor discount (10%)", totalDiscountKind: "amount",
      totalDiscountCents: 100, totalDiscountLabel: "Loyalty (1%)", preTaxTotalCents: 11011 });
    else expect(draft.preTaxTotalCents).toBe(12346);
    expect(draft.pushReadiness.problems.some(p => p.code === "ESTIMATE_TOTAL_MISMATCH")).toBe(mode === "mismatch");
    const panel = await sourceInvoicePanel(companyId, "estimate", source.estimate.id);
    expect(panel.invoices[0].id).toBe(draft.id);
    expect(panel.differenceCents).toBe(mode === "mismatch" ? 12345 : 0);
  });
  it("excludes invoice fuel from accepted-estimate readiness, list SQL, acknowledgement and source panels", async () => {
    const task = await job();
    const source = await accepted(task.id, "plain");
    let draft = await createDraftFromJob(companyId, task.id, actor);
    draft = await patchDraftInvoice(companyId, actor, draft.id, { fuelSurcharge: { kind: "percent", value: "2.99" } });
    expect(draft.preTaxTotalCents).toBe(12715);
    expect(draft.fuelSurchargeCents).toBe(369);
    expect(draft.pushReadiness.problems.some(p => p.code === "ESTIMATE_TOTAL_MISMATCH")).toBe(false);
    expect((await listInvoices(companyId, {})).find(i => i.id === draft.id)?.pushReadiness.problems.some(p => p.code === "ESTIMATE_TOTAL_MISMATCH")).toBe(false);
    expect((await sourceInvoicePanel(companyId, "estimate", source.estimate.id)).differenceCents).toBe(0);
    expect((await sourceInvoicePanel(companyId, "ticket", task.id)).differenceCents).toBe(0);
    await expect(acknowledgeEstimateTotal(companyId, actor, draft.id, { note: "There is no goods mismatch" }))
      .rejects.toMatchObject({ error: "NO_ESTIMATE_TOTAL_MISMATCH" });
    draft = await patchDraftInvoice(companyId, actor, draft.id, { fuelSurcharge: null });
    expect(draft.preTaxTotalCents).toBe(12346);
  });
  it("blocks mismatched totals until an attributed note for those exact amounts", async () => {
    const task = await job(); await accepted(task.id, "mismatch");
    let draft = await createDraftFromJob(companyId, task.id, actor);
    expect(draft.pushReadiness.problems[0]).toEqual({ code: "ESTIMATE_TOTAL_MISMATCH", actualCents: 12346, expectedCents: 1 });
    expect((await listInvoices(companyId, { status: "draft" })).find(i => i.id === draft.id)?.pushReadiness.problems)
      .toContainEqual(draft.pushReadiness.problems[0]);
    await expect(acknowledgeEstimateTotal(companyId, actor, draft.id, { note: "  " })).rejects.toBeTruthy();
    draft = await acknowledgeEstimateTotal(companyId, actor, draft.id, { note: "Reviewed original extension discrepancy" });
    expect(draft.pushReadiness.problems.some(p => p.code === "ESTIMATE_TOTAL_MISMATCH")).toBe(false);
    expect((await listInvoices(companyId, { status: "draft" })).find(i => i.id === draft.id)?.pushReadiness.problems
      .some(p => p.code === "ESTIMATE_TOTAL_MISMATCH")).toBe(false);
    const event = (await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, draft.id), eq(invoiceEvents.kind, "estimate_total_acknowledged"))))[0];
    expect(event.actorId).toBe(actor);
    draft = await patchInvoiceLine(companyId, actor, draft.id, draft.lines[0].id, { rateCents: 1000 });
    expect(draft.pushReadiness.problems[0].code).toBe("ESTIMATE_TOTAL_MISMATCH");
  });
  it("is concurrently idempotent, releases only through cancellation, and creates no Invoice ticket", async () => {
    const task = await job({ quotedPriceCents: 30000, quotedById: actor, quotedAt: new Date() });
    const results = await Promise.all([createDraftFromJob(companyId, task.id, actor), createDraftFromJob(companyId, task.id, actor)]);
    expect(results[0].id).toBe(results[1].id);
    expect(results[0].lines[0]).toMatchObject({ quantity: "1.00", rateCents: 30000, amountCents: 30000, sourceType: "ticket", sourceId: task.id });
    expect(results[0].lines[0].sourceLabel).toContain("Quoted by Casey");
    expect(await db.select().from(ticketLinks).where(eq(ticketLinks.sourceTicketId, task.id))).toHaveLength(0);
    await db.update(tickets).set({ currentStatusId: newStatus }).where(eq(tickets.id, task.id));
    await db.update(tickets).set({ currentStatusId: ready }).where(eq(tickets.id, task.id));
    expect((await createDraftFromJob(companyId, task.id, actor)).id).toBe(results[0].id);
    await cancelDraftInvoice(companyId, actor, results[0].id, "Fixture cancellation");
    expect((await createDraftFromJob(companyId, task.id, actor)).id).not.toBe(results[0].id);
  });
  it("uses blank/zero quotes and campaign exact decimal amounts without parsing notes", async () => {
    const blank = await job({ description: "Customer said $9999; do not extract" });
    let draft = await createDraftFromJob(companyId, blank.id, actor);
    expect(draft.lines[0]).toMatchObject({ quantity: null, rateCents: null, amountCents: null });
    expect(draft.pushReadiness.problems).toContainEqual({ code: "UNPRICED_LINE", lineIds: [draft.lines[0].id] });
    draft = await createInvoiceLine(companyId, actor, draft.id, { category: "landscape_labor", description: "Reviewer addition", unit: "hour", quantity: "1", rateCents: 100 });
    expect(draft.lines[1].sourceType).toBe("manual");
    const zero = await createDraftFromJob(companyId, (await job({ quotedPriceCents: 0 })).id, actor);
    expect(zero.lines[0]).toMatchObject({ quantity: "1.00", rateCents: 0, amountCents: 0, rateSource: "quoted" });
    const task = await job();
    const [campaign] = await db.insert(campaigns).values({ companyId, title: "Fixture extra work", category: "extra_billable",
      windowStart: "2032-11-01", windowEnd: "2032-11-30", createdById: actor }).returning();
    await db.insert(campaignItems).values({ companyId, campaignId: campaign.id, customerId, customerName: "Fixture customer", ticketId: task.id, estimatedAmount: "123.45" });
    draft = await createDraftFromJob(companyId, task.id, actor);
    expect(draft.lines[0]).toMatchObject({ rateCents: 12345, sourceLabel: "Campaign estimate" });
    expect(draft.sourceJob?.quoteChanged).toBe(false);
    await sync(draft.id, "issue");
    expect((await db.select().from(campaignItems).where(eq(campaignItems.ticketId, task.id)))[0].billingStatus).toBe("invoiced");
    await sync(draft.id, "payment", true);
    expect((await db.select().from(campaignItems).where(eq(campaignItems.ticketId, task.id)))[0].billingStatus).toBe("paid");
    await sync(draft.id, "void");
    expect((await db.select().from(campaignItems).where(eq(campaignItems.ticketId, task.id)))[0].billingStatus).toBe("ticket_created");
  });
  it("only applies changed quotes explicitly and preserves source claims", async () => {
    const task = await job({ quotedPriceCents: 1234, quotedAt: new Date(), quotedById: actor });
    const draft = await createDraftFromJob(companyId, task.id, actor);
    await db.update(tickets).set({ quotedPriceCents: 2345, quotedAt: new Date(Date.now() + 1000) }).where(eq(tickets.id, task.id));
    const current = await readInvoice(companyId, draft.id);
    expect(current.sourceJob?.quoteChanged).toBe(true); expect(current.lines[0].rateCents).toBe(1234);
    const applied = await applyInvoiceQuote(companyId, actor, draft.id);
    expect(applied.lines[0].rateCents).toBe(2345); expect(applied.sourceJob?.quoteChanged).toBe(false);
    await expect(deleteInvoiceLine(companyId, actor, draft.id, draft.lines[0].id)).rejects.toMatchObject({ error: "SOURCE_LINE_REQUIRED" });
    await expect(patchDraftInvoice(companyId, actor, draft.id, { workLocationLabel: "Cannot change here" })).rejects.toMatchObject({ error: "LOCATION_FROM_JOB" });
    await db.update(tickets).set({ locationLabel: "Changed by job" }).where(eq(tickets.id, task.id));
    expect((await readInvoice(companyId, draft.id)).workLocationLabel).toBe("Changed by job");
  });
  it("keeps exact amounts during cosmetic edits, renders estimate sections, assigns additional work", async () => {
    const task = await job(); await accepted(task.id);
    let draft = await createDraftFromJob(companyId, task.id, actor);
    draft = await patchInvoiceLine(companyId, actor, draft.id, draft.lines[1].id, { description: "Cosmetic change" });
    expect(draft.lines[1].amountCents).toBe(10001);
    draft = await createInvoiceLine(companyId, actor, draft.id, { category: "plants", description: "Added", unit: "ea", quantity: "1", rateCents: 200 });
    expect(draft.lines[2]).toMatchObject({ sourceType: "manual", sectionLabel: "Additional work" });
    const model = buildInvoiceDocumentModel(draft, { companyName: "Fixture", customerName: "Fixture", customerAddress: "Fixture" }, "2032-11-24");
    expect(model.groups.map(g => g.label)).toEqual(["Front entrance", "Mailboxes", "Additional work"]);
    expect(invoiceDocumentHtml(model)).toContain("Mailboxes total");
  });
  it("waits for the last live estimate invoice, mirrors number and releases on void", async () => {
    const task = await job(); await accepted(task.id, "plain");
    const first = await createDraftFromJob(companyId, task.id, actor);
    const second = await createDraftInvoice(companyId, actor, { customerId, title: "Split fixture", prefix: "PR", kind: "standalone" });
    await db.update(invoiceLines).set({ invoiceId: second.id }).where(eq(invoiceLines.id, first.lines[1].id));
    await sync(first.id, "issue");
    expect((await db.select().from(tickets).where(eq(tickets.id, task.id)))[0]).toMatchObject({ currentStatusId: ready, invoiceNumber: first.number });
    await sync(second.id, "issue");
    // TJ3: issuing alone does not close the job — it waits until all live invoices are sent.
    expect((await db.select().from(tickets).where(eq(tickets.id, task.id)))[0]).toMatchObject({ currentStatusId: ready, invoiceNumber: second.number });
    await sync(first.id, "deliver");
    expect((await db.select().from(tickets).where(eq(tickets.id, task.id)))[0]).toMatchObject({ currentStatusId: ready, invoiceNumber: second.number });
    await sync(second.id, "deliver");
    expect((await db.select().from(tickets).where(eq(tickets.id, task.id)))[0]).toMatchObject({ currentStatusId: done, invoiceNumber: second.number });
    await sync(second.id, "void");
    expect((await db.select().from(tickets).where(eq(tickets.id, task.id)))[0]).toMatchObject({ currentStatusId: ready, completedAt: null, invoiceNumber: first.number });
  });
  it("offers recovery only for eligible missing drafts and respects feature/company/access", async () => {
    const task = await job();
    const internal = await job({ billingBehavior: "no_invoice" });
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).toContain(task.id);
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).not.toContain(internal.id);
    const app = appFor();
    expect((await request(app).post(`/api/invoices/jobs/${task.id}/draft`).send({ bad: true })).status).toBe(400);
    const response = await request(app).post(`/api/invoices/jobs/${task.id}/draft`).send({});
    expect(response.status).toBe(200);
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).not.toContain(task.id);
    expect((await request(appFor(other)).post(`/api/invoices/jobs/${task.id}/draft`).send({})).status).toBe(404);
    expect((await request(appFor(companyId, "field")).get("/api/invoices/jobs/waiting")).status).toBe(403);
    await db.update(settings).set({ featureFlags: "{}" }).where(eq(settings.companyId, companyId));
    await expect(createDraftFromJob(companyId, task.id, actor)).rejects.toMatchObject({ error: "INVOICE_CENTER_DISABLED" });
    await db.update(settings).set({ featureFlags: '{"invoiceCenter":true}' }).where(eq(settings.companyId, companyId));
  });
  it("excludes Project and Estimate Request jobs in Invoicing from the waiting list while allowing deliberate draft creation", async () => {
    const [project, estReq] = await db.insert(ticketTypes).values([
      { companyId, name: "Project", typeKey: "project", requiresInvoicing: "true" },
      { companyId, name: "Estimate Request", typeKey: "estimate_request", requiresInvoicing: "true" },
    ]).returning();
    const [projectInvoicing, estInvoicing] = await db.insert(ticketTypeStatuses).values([
      { ticketTypeId: project.id, name: "Invoicing", statusKey: "invoicing", displayOrder: 1, isFinal: "true" },
      { ticketTypeId: estReq.id, name: "Invoicing", statusKey: "invoicing", displayOrder: 1, isFinal: "true" },
    ]).returning();
    const projectDone = await job({ ticketTypeId: project.id, currentStatusId: projectInvoicing.id });
    const estDone = await job({ ticketTypeId: estReq.id, currentStatusId: estInvoicing.id });
    const waiting = (await waitingInvoiceJobs(companyId)).map(j => j.id);
    expect(waiting).not.toContain(projectDone.id);
    expect(waiting).not.toContain(estDone.id);
    // Deliberate draft creation from an Invoicing job's own card still works.
    const draft = await createDraftFromJob(companyId, projectDone.id, actor);
    expect(draft.lines[0].sourceId).toBe(projectDone.id);
    // Unkeyed legacy "Invoicing" status is also excluded from the waiting list.
    await db.update(ticketTypeStatuses).set({ statusKey: null }).where(eq(ticketTypeStatuses.id, projectInvoicing.id));
    const historical = await job({ ticketTypeId: project.id, currentStatusId: projectInvoicing.id });
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).not.toContain(historical.id);
    expect((await createDraftFromJob(companyId, historical.id, actor)).lines[0].sourceId).toBe(historical.id);
  });
  it("tracks Ready to invoice through draft, issue to Invoicing, void, and excludes legacy Invoice links", async () => {
    const [estReq] = await db.insert(ticketTypes).values({ companyId, name: "Estimate Request Lifecycle", typeKey: "estimate_request", requiresInvoicing: "true" }).returning();
    const [estReady, estInvoicing] = await db.insert(ticketTypeStatuses).values([
      { ticketTypeId: estReq.id, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 0 },
      { ticketTypeId: estReq.id, name: "Invoicing", statusKey: "invoicing", displayOrder: 1, isFinal: "true" },
    ]).returning();
    const lifecycle = await job({ ticketTypeId: estReq.id, currentStatusId: estReady.id });
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).toContain(lifecycle.id);
    const lifecycleDraft = await createDraftFromJob(companyId, lifecycle.id, actor);
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).not.toContain(lifecycle.id);
    await sync(lifecycleDraft.id, "issue");
    expect((await db.select().from(tickets).where(eq(tickets.id, lifecycle.id)))[0].currentStatusId).toBe(estReady.id);
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).not.toContain(lifecycle.id);
    await sync(lifecycleDraft.id, "deliver");
    expect((await db.select().from(tickets).where(eq(tickets.id, lifecycle.id)))[0].currentStatusId).toBe(estInvoicing.id);
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).not.toContain(lifecycle.id);
    await sync(lifecycleDraft.id, "void");
    expect((await db.select().from(tickets).where(eq(tickets.id, lifecycle.id)))[0].currentStatusId).toBe(estReady.id);
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).toContain(lifecycle.id);
    // Legacy Invoice-ticket link is excluded.
    const legacyLinked = await job({ ticketTypeId: estReq.id, currentStatusId: estReady.id });
    const legacyInvoiceTicket = await job({ ticketTypeId: estReq.id, currentStatusId: estInvoicing.id });
    await db.insert(ticketLinks).values({ sourceTicketId: legacyLinked.id, targetTicketId: legacyInvoiceTicket.id, linkType: "invoice_for" });
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).not.toContain(legacyLinked.id);
  }, 45_000);
  it("excludes ready_for_billing Estimate Requests marked no_invoice and rejects draft creation with JOB_NOT_BILLABLE", async () => {
    const [estReq] = await db.insert(ticketTypes).values({ companyId, name: "Estimate Request", typeKey: "estimate_request", requiresInvoicing: "true" }).returning();
    const [estReady] = await db.insert(ticketTypeStatuses).values({ ticketTypeId: estReq.id, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 0 }).returning();
    const noInvoiceJob = await job({ ticketTypeId: estReq.id, currentStatusId: estReady.id, billingBehavior: "no_invoice" });
    expect((await waitingInvoiceJobs(companyId)).map(j => j.id)).not.toContain(noInvoiceJob.id);
    await expect(createDraftFromJob(companyId, noInvoiceJob.id, actor)).rejects.toMatchObject({ status: 422, error: "JOB_NOT_BILLABLE" });
  });
});
