import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  companies, customers, users, tickets, ticketTypes, ticketTypeStatuses,
  ticketComments, estimates, estimateVersions,
} from "@workspace/db";
import { db } from "../db";
import { createEstimate, createLine } from "./estimates";
import { linkEstimateTicket } from "./estimateTicketLink";
import { listEstimates } from "./estimateReads";
import { registerEstimateRoutes } from "../routes/estimates";
import { registerEstimatesBoardRoutes } from "../routes/estimatesBoard";
import { canLinkEstimate, estimateDrivesStatus } from "../shared/ticketCapabilities";

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });

const companyA = `est-link-a-${randomUUID()}`;
const companyB = `est-link-b-${randomUUID()}`;
const actorId = randomUUID();

let custA1 = "";
let custA2 = "";
let custB1 = "";
let typeEstReq = "";
let typeProject = "";
let typeTask = "";
let typeInvoice = "";
let typeSnow = "";
let typeBProject = "";

let stEstNew = "";
let stEstSent = "";
let stEstReady = "";
let stEstClosed = "";
let stProjOpen = "";
let stProjDone = "";
let stTaskOpen = "";
let stInvOpen = "";
let stSnowOpen = "";
let stBProjOpen = "";

let currentRole = "admin";
let currentCompany = companyA;
let app: ReturnType<typeof express>;

async function mkTicket(opts: {
  companyId?: string;
  customerId?: string;
  typeId: string;
  statusId: string;
  title: string;
  locationLabel?: string | null;
  locationDescription?: string | null;
  estimateNumber?: string | null;
}) {
  const [row] = await db.insert(tickets).values({
    companyId: opts.companyId ?? companyA,
    customerId: opts.customerId ?? custA1,
    ticketTypeId: opts.typeId,
    currentStatusId: opts.statusId,
    title: opts.title,
    locationLabel: opts.locationLabel ?? null,
    locationDescription: opts.locationDescription ?? null,
    estimateNumber: opts.estimateNumber ?? null,
    createdById: actorId,
  }).returning();
  return row;
}

beforeAll(async () => {
  await db.insert(companies).values([
    { id: companyA, name: "Link Co A", slug: companyA },
    { id: companyB, name: "Link Co B", slug: companyB },
  ]);
  await db.insert(users).values({
    id: actorId,
    name: "Randy Tester",
    email: `randy-${randomUUID()}@example.com`,
    passwordHash: "hash",
  });
  const [c1, c2, c3] = await db.insert(customers).values([
    { companyId: companyA, name: "Hunters Ridge", street: "100 Ridge Rd", city: "Denver", state: "CO", zip: "80202" },
    { companyId: companyA, name: "Other HOA", street: "200 Oak Ave", city: "Denver", state: "CO", zip: "80202" },
    { companyId: companyB, name: "Foreign HOA", street: "300 Pine St", city: "Denver", state: "CO", zip: "80202" },
  ]).returning();
  custA1 = c1.id; custA2 = c2.id; custB1 = c3.id;

  const [tEr, tPr, tTk, tIn, tSn, tBp] = await db.insert(ticketTypes).values([
    { companyId: companyA, name: "Estimate Request", typeKey: "estimate_request" },
    { companyId: companyA, name: "Project", typeKey: "project" },
    { companyId: companyA, name: "Task", typeKey: "task" },
    { companyId: companyA, name: "Invoice", typeKey: "invoice" },
    { companyId: companyA, name: "Snow Event", typeKey: null },
    { companyId: companyB, name: "Project", typeKey: "project" },
  ]).returning();
  typeEstReq = tEr.id; typeProject = tPr.id; typeTask = tTk.id;
  typeInvoice = tIn.id; typeSnow = tSn.id; typeBProject = tBp.id;

  const insertedStatuses = await db.insert(ticketTypeStatuses).values([
    { ticketTypeId: typeEstReq, name: "New", statusKey: "new", displayOrder: 0, isFinal: "false" },
    { ticketTypeId: typeEstReq, name: "Proposal Sent", statusKey: "proposal_sent", displayOrder: 1, isFinal: "false" },
    { ticketTypeId: typeEstReq, name: "Ready to Schedule", statusKey: "ready_to_schedule", displayOrder: 2, isFinal: "false" },
    { ticketTypeId: typeEstReq, name: "Closed Lost", statusKey: "closed_lost", displayOrder: 3, isFinal: "true" },
    { ticketTypeId: typeProject, name: "Open", statusKey: "ready_to_schedule", displayOrder: 0, isFinal: "false" },
    { ticketTypeId: typeProject, name: "Completed", statusKey: "completed", displayOrder: 1, isFinal: "true" },
    { ticketTypeId: typeTask, name: "Open", statusKey: "open", displayOrder: 0, isFinal: "false" },
    { ticketTypeId: typeInvoice, name: "Open", statusKey: "open", displayOrder: 0, isFinal: "false" },
    { ticketTypeId: typeSnow, name: "Open", statusKey: null, displayOrder: 0, isFinal: "false" },
    { ticketTypeId: typeBProject, name: "Open", statusKey: "ready_to_schedule", displayOrder: 0, isFinal: "false" },
  ]).returning();
  stEstNew = insertedStatuses[0].id;
  stEstSent = insertedStatuses[1].id;
  stEstReady = insertedStatuses[2].id;
  stEstClosed = insertedStatuses[3].id;
  stProjOpen = insertedStatuses[4].id;
  stProjDone = insertedStatuses[5].id;
  stTaskOpen = insertedStatuses[6].id;
  stInvOpen = insertedStatuses[7].id;
  stSnowOpen = insertedStatuses[8].id;
  stBProjOpen = insertedStatuses[9].id;

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => true) as unknown as typeof req.isAuthenticated;
    req.user = {
      id: actorId,
      activeCompanyId: currentCompany,
      activeRole: currentRole,
      accessRole: currentRole,
    } as unknown as Express.User;
    next();
  });
  registerEstimatesBoardRoutes(app);
  registerEstimateRoutes(app);
});

afterAll(async () => {
  await db.delete(companies).where(inArray(companies.id, [companyA, companyB]));
  await db.delete(users).where(eq(users.id, actorId));
});

describe("ticket capabilities for estimate linking", () => {
  it("allows estimate_request, project, and task; rejects invoice, todo, rfp_request, and snow", () => {
    expect(canLinkEstimate({ name: "Estimate Request", typeKey: "estimate_request" })).toBe(true);
    expect(canLinkEstimate({ name: "Project", typeKey: "project" })).toBe(true);
    expect(canLinkEstimate({ name: "Task", typeKey: "task" })).toBe(true);
    expect(canLinkEstimate({ name: "Invoice", typeKey: "invoice" })).toBe(false);
    expect(canLinkEstimate({ name: "To-Do", typeKey: "todo" })).toBe(false);
    expect(canLinkEstimate({ name: "RFP Request", typeKey: "rfp_request" })).toBe(false);
    expect(canLinkEstimate({ name: "Snow Event", typeKey: null })).toBe(false);
    // Key is authoritative even when display name says "Estimate Request"
    expect(canLinkEstimate({ name: "Estimate Request", typeKey: "invoice" })).toBe(false);
  });

  it("drives ticket status only for estimate_request", () => {
    expect(estimateDrivesStatus({ name: "Estimate Request", typeKey: "estimate_request" })).toBe(true);
    expect(estimateDrivesStatus({ name: "Project", typeKey: "project" })).toBe(false);
    expect(estimateDrivesStatus({ name: "Task", typeKey: "task" })).toBe(false);
    expect(estimateDrivesStatus({ name: "Estimate Request", typeKey: "project" })).toBe(false);
  });
});

describe("estimate ↔ ticket linking API and service", () => {
  it("supports createEstimate directly from a Project ticket and mirrors estimate_number", async () => {
    const proj = await mkTicket({ typeId: typeProject, statusId: stProjOpen, title: "Landscape Install" });
    const est = await createEstimate(companyA, actorId, {
      customerId: custA1,
      ticketId: proj.id,
      title: "Coloradoscape",
    });
    expect(est.ticketId).toBe(proj.id);
    expect(est.display?.ticket?.typeKey).toBe("project");
    expect(est.display?.ticket?.drivesStatus).toBe(false);

    const [updatedTicket] = await db.select().from(tickets).where(eq(tickets.id, proj.id));
    expect(updatedTicket.estimateNumber).toBe(est.estimateNumber);
  });

  it("links, changes, and unlinks tickets, updating mirror and ticket activity safely", async () => {
    const proj1 = await mkTicket({ typeId: typeProject, statusId: stProjOpen, title: "Phase 1 Install" });
    const proj2 = await mkTicket({ typeId: typeProject, statusId: stProjOpen, title: "Phase 2 Install" });
    const est = await createEstimate(companyA, actorId, { customerId: custA1, title: "Standalone Est" });

    // Link to proj1
    currentRole = "office";
    const linkRes = await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: proj1.id });
    expect(linkRes.status).toBe(200);
    expect(linkRes.body.ticketId).toBe(proj1.id);
    expect(linkRes.body.display.ticket.title).toBe("Phase 1 Install");
    expect(linkRes.body.display.ticket.drivesStatus).toBe(false);

    let [t1] = await db.select().from(tickets).where(eq(tickets.id, proj1.id));
    expect(t1.estimateNumber).toBe(est.estimateNumber);

    // Manually overwrite proj1's estimateNumber to a different value to prove clear only runs when it matches
    await db.update(tickets).set({ estimateNumber: "MANUAL-999" }).where(eq(tickets.id, proj1.id));

    // Change to proj2
    const changeRes = await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: proj2.id });
    expect(changeRes.status).toBe(200);
    expect(changeRes.body.ticketId).toBe(proj2.id);
    [t1] = await db.select().from(tickets).where(eq(tickets.id, proj1.id));
    const [t2] = await db.select().from(tickets).where(eq(tickets.id, proj2.id));
    expect(t1.estimateNumber).toBe("MANUAL-999"); // untouched because it no longer matched
    expect(t2.estimateNumber).toBe(est.estimateNumber);

    // Unlink from proj2 (matches, so mirror clears)
    const unlinkRes = await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: null });
    expect(unlinkRes.status).toBe(200);
    expect(unlinkRes.body.ticketId).toBeNull();
    const [t2After] = await db.select().from(tickets).where(eq(tickets.id, proj2.id));
    expect(t2After.estimateNumber).toBeNull();

    // Activity entries written on both tickets
    const comments1 = await db.select().from(ticketComments).where(eq(ticketComments.ticketId, proj1.id));
    const comments2 = await db.select().from(ticketComments).where(eq(ticketComments.ticketId, proj2.id));
    expect(comments1.some(c => c.body.includes(`Estimate ${est.estimateNumber} linked by Randy Tester`))).toBe(true);
    expect(comments1.some(c => c.body.includes(`Estimate ${est.estimateNumber} unlinked by Randy Tester`))).toBe(true);
    expect(comments2.some(c => c.body.includes(`Estimate ${est.estimateNumber} linked by Randy Tester`))).toBe(true);
    expect(comments2.some(c => c.body.includes(`Estimate ${est.estimateNumber} unlinked by Randy Tester`))).toBe(true);
    currentRole = "admin";
  });

  it("enforces all validation errors, cross-company 404, role gates, and duplicate 409", async () => {
    const invTicket = await mkTicket({ typeId: typeInvoice, statusId: stInvOpen, title: "Inv 1" });
    const snowTicket = await mkTicket({ typeId: typeSnow, statusId: stSnowOpen, title: "Snow Storm" });
    const wrongCust = await mkTicket({ customerId: custA2, typeId: typeProject, statusId: stProjOpen, title: "Other Cust Proj" });
    const foreignTicket = await mkTicket({ companyId: companyB, customerId: custB1, typeId: typeBProject, statusId: stBProjOpen, title: "Foreign Proj" });
    const occupiedTicket = await mkTicket({ typeId: typeProject, statusId: stProjOpen, title: "Occupied Proj" });

    const holder = await createEstimate(companyA, actorId, { customerId: custA1, ticketId: occupiedTicket.id, title: "Holder" });
    const est = await createEstimate(companyA, actorId, { customerId: custA1, title: "Test Est" });

    // Role gate
    currentRole = "field_manager";
    expect((await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: occupiedTicket.id })).status).toBe(403);
    currentRole = "admin";

    // Cross-company / missing -> 404
    const foreignRes = await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: foreignTicket.id });
    expect(foreignRes.status).toBe(404);
    const missingRes = await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: randomUUID() });
    expect(missingRes.status).toBe(404);

    // Invalid types (Invoice, Snow)
    expect((await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: invTicket.id })).body.error).toBe("INVALID_TICKET_TYPE");
    expect((await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: snowTicket.id })).body.error).toBe("INVALID_TICKET_TYPE");

    // Customer mismatch
    const mismatchRes = await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: wrongCust.id });
    expect(mismatchRes.status).toBe(400);
    expect(mismatchRes.body.error).toBe("TICKET_CUSTOMER_MISMATCH");

    // Ticket already has live estimate -> 409 with estimateId + estimateNumber
    const dupRes = await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: occupiedTicket.id });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body).toMatchObject({
      error: "TICKET_HAS_ESTIMATE",
      estimateId: holder.id,
      estimateNumber: holder.estimateNumber,
    });

    // Concurrent race on same target ticket: one wins, one gets 409 TICKET_HAS_ESTIMATE
    const raceTicket = await mkTicket({ typeId: typeProject, statusId: stProjOpen, title: "Race Target" });
    const estA = await createEstimate(companyA, actorId, { customerId: custA1, title: "Racer A" });
    const estB = await createEstimate(companyA, actorId, { customerId: custA1, title: "Racer B" });
    const results = await Promise.allSettled([
      linkEstimateTicket(companyA, actorId, estA.id, raceTicket.id),
      linkEstimateTicket(companyA, actorId, estB.id, raceTicket.id),
    ]);
    const fulfilled = results.filter(r => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.error).toBe("TICKET_HAS_ESTIMATE");

    // Void estimate -> 409 ESTIMATE_VOID
    expect((await request(app).post(`/api/estimates/${est.id}/void`).send({ reason: "Cancelled" })).status).toBe(200);
    const voidRes = await request(app).put(`/api/estimates/${est.id}/ticket`).send({ ticketId: raceTicket.id });
    expect(voidRes.status).toBe(409);
    expect(voidRes.body.error).toBe("ESTIMATE_VOID");
  });

  it("links sent/accepted estimates without creating versions or mutating frozen totals, and suggests status only for estimate_request", async () => {
    const est = await createEstimate(companyA, actorId, { customerId: custA1, title: "Sent Est" });
    await createLine(companyA, est.id, est.version.id, {
      sectionId: est.version.sections[0].id,
      lineType: "custom",
      name: "Landscape work",
      umbrellaKey: "landscape_materials",
      quantity: "1",
      unit: "LS",
      unitPriceCents: 635000,
      priceSource: "manual",
    });
    const sendRes = await request(app).post(`/api/estimates/${est.id}/versions/${est.version.id}/send`).send({ method: "email" });
    expect(sendRes.status).toBe(200);
    const frozenBefore = sendRes.body.version.frozenTotalCents;

    // Link sent estimate to Project -> NO suggestedStatusKey
    const proj = await mkTicket({ typeId: typeProject, statusId: stProjOpen, title: "Project Target" });
    const projRes = await linkEstimateTicket(companyA, actorId, est.id, proj.id);
    expect(projRes.suggestedStatusKey).toBeUndefined();
    expect(projRes.versions).toHaveLength(1);
    expect(projRes.version.frozenTotalCents).toBe(frozenBefore);

    // Link sent estimate to Estimate Request at "New" -> suggestedStatusKey = "proposal_sent", ticket stays at "New"
    const er = await mkTicket({ typeId: typeEstReq, statusId: stEstNew, title: "ER Target" });
    const erRes = await linkEstimateTicket(companyA, actorId, est.id, er.id);
    expect(erRes.suggestedStatusKey).toBe("proposal_sent");
    expect(erRes.suggestedStatusName).toBe("Proposal Sent");
    const [erRow] = await db.select().from(tickets).where(eq(tickets.id, er.id));
    expect(erRow.currentStatusId).toBe(stEstNew); // NEVER moved server-side

    // Accept estimate, unlink, re-link to Estimate Request at "Proposal Sent" -> suggestedStatusKey = "ready_to_schedule"
    const acceptRes = await request(app).post(`/api/estimates/${est.id}/versions/${est.version.id}/accept`).send({
      acceptedOn: "2026-12-08", method: "signed_pdf",
    });
    expect(acceptRes.status).toBe(200);
    await db.update(tickets).set({ currentStatusId: stEstSent }).where(eq(tickets.id, er.id));
    await linkEstimateTicket(companyA, actorId, est.id, null);
    const accRes = await linkEstimateTicket(companyA, actorId, est.id, er.id);
    expect(accRes.suggestedStatusKey).toBe("ready_to_schedule");
    expect(accRes.versions).toHaveLength(1);
    const versionsInDb = await db.select().from(estimateVersions).where(eq(estimateVersions.estimateId, est.id));
    expect(versionsInDb).toHaveLength(1);
    expect(versionsInDb[0].frozenTotalCents).toBe(frozenBefore);

    // Already at ready_to_schedule -> no suggestion
    await db.update(tickets).set({ currentStatusId: stEstReady }).where(eq(tickets.id, er.id));
    const alreadyRes = await linkEstimateTicket(companyA, actorId, est.id, er.id);
    expect(alreadyRes.suggestedStatusKey).toBeUndefined();
  });

  it("returns workLocationConflict without changing either estimate or ticket locations", async () => {
    const proj = await mkTicket({
      typeId: typeProject,
      statusId: stProjOpen,
      title: "South Entry",
      locationLabel: "South Gate",
      locationDescription: "By monument sign",
    });
    const est = await createEstimate(companyA, actorId, { customerId: custA1, title: "Conflict Est" });
    await db.update(estimates).set({
      workLocationLabel: "North Courtyard",
      workLocationDescription: "Near pool",
    }).where(eq(estimates.id, est.id));

    const linked = await linkEstimateTicket(companyA, actorId, est.id, proj.id);
    expect(linked.workLocationConflict).toEqual({
      estimate: { label: "North Courtyard", details: "Near pool", text: "North Courtyard\nNear pool" },
      ticket: { label: "South Gate", details: "By monument sign", text: "South Gate\nBy monument sign" },
    });

    // Neither side changed in DB
    const [estRow] = await db.select().from(estimates).where(eq(estimates.id, est.id));
    const [tickRow] = await db.select().from(tickets).where(eq(tickets.id, proj.id));
    expect(estRow.workLocationLabel).toBe("North Courtyard");
    expect(tickRow.locationLabel).toBe("South Gate");
  });

  it("lists open linkable ticket candidates newest-first with occupancy, search, and listEstimates ticketTitle", async () => {
    const openProj = await mkTicket({ typeId: typeProject, statusId: stProjOpen, title: "Unique Candidate Alpha" });
    const openTask = await mkTicket({ typeId: typeTask, statusId: stTaskOpen, title: "Unique Candidate Task" });
    const closedProj = await mkTicket({ typeId: typeProject, statusId: stProjDone, title: "Unique Candidate Closed" });
    const invTick = await mkTicket({ typeId: typeInvoice, statusId: stInvOpen, title: "Unique Candidate Invoice" });
    const est = await createEstimate(companyA, actorId, { customerId: custA1, title: "Picker Host" });
    const occupant = await createEstimate(companyA, actorId, { customerId: custA1, ticketId: openTask.id, title: "Task Holder" });

    const res = await request(app).get(`/api/estimates/${est.id}/ticket-candidates?q=Unique%20Candidate`);
    expect(res.status).toBe(200);
    const ids = (res.body as { id: string }[]).map(c => c.id);
    expect(ids).toContain(openProj.id);
    expect(ids).toContain(openTask.id);
    expect(ids).not.toContain(closedProj.id); // final/closed excluded
    expect(ids).not.toContain(invTick.id); // non-linkable excluded
    const taskCandidate = (res.body as { id: string; existingEstimate: { id: string; estimateNumber: string } | null }[])
      .find(c => c.id === openTask.id);
    expect(taskCandidate?.existingEstimate).toEqual({ id: occupant.id, estimateNumber: occupant.estimateNumber });

    // listEstimates includes ticketTitle and ticketTypeKey
    const list = await listEstimates(companyA, { customerId: custA1 });
    const found = list.find(e => e.id === occupant.id);
    expect(found?.ticketTitle).toBe("Unique Candidate Task");
    expect(found?.ticketTypeKey).toBe("task");
  });

  it("keeps the Estimates board unaffected by Project-linked estimates", async () => {
    const proj = await mkTicket({ typeId: typeProject, statusId: stProjOpen, title: "Board Isolation Project" });
    await createEstimate(companyA, actorId, { customerId: custA1, ticketId: proj.id, title: "Project Est" });

    const boardRes = await request(app).get("/api/estimates/board");
    expect(boardRes.status).toBe(200);
    const allTicketIds = (boardRes.body.tickets ?? []).map((t: { id: string }) => t.id);
    expect(allTicketIds).not.toContain(proj.id);
  });
});
