import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { and, asc, eq } from "drizzle-orm";
import {
  agreements,
  agreementTerms,
  companies,
  customers,
  invoiceLines,
  invoices,
  rateCardItems,
  termRates,
  tickets,
  ticketStatusHistory,
  ticketWorkLines,
  users,
  visits,
} from "@workspace/db";
import { db } from "../db";
import { companyDateString, companyNoon } from "../lib/companyDay";
import { buildWorkCompletedEmail } from "../services/outgoingEmail/workCompletedEmail";
import { ensureTaskTicketType } from "./routes";
import { registerTicketWorkRoutes } from "./ticketWork";
import { DEFAULT_TICKET_LABOR_RATE_KEY } from "../services/ticketWork";

const TEST_PREFIX = `tj2_work_test_${Date.now()}`;

let companyId = "";
let adminUserId = "";
let fieldUserId = "";
let billingFieldUserId = "";
let customerSeasonId = "";
let customerCardOnlyId = "";
let customerUnsetId = "";
let taskTypeId = "";
let statusNewId = "";
let statusReadyId = "";
let statusScheduledId = "";
let statusWorkCompletedId = "";

let activeMockUser: {
  id: string;
  activeCompanyId: string;
  activeRole: string;
  accessRole: string;
  activeTags: string[];
} | null = null;

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.isAuthenticated = () => activeMockUser !== null;
    req.user = activeMockUser;
    next();
  });
  registerTicketWorkRoutes(app);
  return app;
}

const app = createApp();

async function makeTicket(opts: {
  title: string;
  customerId: string | null;
  statusId: string;
  billingBehavior?: "invoice_required" | "not_billable" | "bundled_contract";
}) {
  const [t] = await db
    .insert(tickets)
    .values({
      companyId,
      ticketTypeId: taskTypeId,
      currentStatusId: opts.statusId,
      title: opts.title,
      description: "Hang lights on front entry",
      customerId: opts.customerId,
      createdById: adminUserId,
      assignedToId: adminUserId,
      billingBehavior: opts.billingBehavior ?? "invoice_required",
    })
    .returning();
  return t;
}

describe("TJ2 ticket work API (real PostgreSQL)", () => {
  beforeAll(async () => {
    const [co] = await db
      .insert(companies)
      .values({ name: `${TEST_PREFIX}_co`, slug: `${TEST_PREFIX}-co` })
      .returning();
    companyId = co.id;

    const [uAdmin] = await db
      .insert(users)
      .values({
        email: `${TEST_PREFIX}_admin@example.com`,
        passwordHash: "hash",
        name: "TJ2 Admin",
      })
      .returning();
    adminUserId = uAdmin.id;

    const [uField] = await db
      .insert(users)
      .values({
        email: `${TEST_PREFIX}_field@example.com`,
        passwordHash: "hash",
        name: "TJ2 Field",
      })
      .returning();
    fieldUserId = uField.id;

    const [uBilling] = await db
      .insert(users)
      .values({
        email: `${TEST_PREFIX}_billing@example.com`,
        passwordHash: "hash",
        name: "TJ2 Billing",
      })
      .returning();
    billingFieldUserId = uBilling.id;

    const seeded = await ensureTaskTicketType(companyId);
    taskTypeId = seeded!.typeId;
    statusNewId = seeded!.statuses.get("new")!;
    statusReadyId = seeded!.statuses.get("ready_to_schedule")!;
    statusScheduledId = seeded!.statuses.get("scheduled")!;
    statusWorkCompletedId = seeded!.statuses.get("work_completed")!;

    // Company rate card for general labor: $65.00/hr
    await db.insert(rateCardItems).values({
      companyId,
      rateKey: DEFAULT_TICKET_LABOR_RATE_KEY,
      line: "landscape",
      category: "Labor",
      label: "General labor",
      unit: "HR",
      priceCents: 6500,
      sortOrder: 1,
      active: true,
    });

    // Customer 1: has active season labor rate $75.00/hr
    const [cSeason] = await db
      .insert(customers)
      .values({ companyId, name: `${TEST_PREFIX} Season Customer`, street: "100 Main St", city: "Denver", state: "CO", zip: "80202" })
      .returning();
    customerSeasonId = cSeason.id;

    const [ag] = await db
      .insert(agreements)
      .values({ companyId, customerId: customerSeasonId, name: "2026 Landscape" })
      .returning();
    const [term] = await db
      .insert(agreementTerms)
      .values({
        companyId,
        agreementId: ag.id,
        line: "landscape",
        seasonLabel: "2026",
        status: "active",
        billingType: "fixed_annual",
        startDate: "2026-01-01",
        endDate: "2026-12-31",
      })
      .returning();
    await db.insert(termRates).values({
      companyId,
      termId: term.id,
      rateKey: DEFAULT_TICKET_LABOR_RATE_KEY,
      line: "landscape",
      category: "Labor",
      label: "General labor",
      unit: "HR",
      priceCents: 7500,
    });

    // Customer 2: no season rate (uses company rate card $65.00/hr)
    const [cCard] = await db
      .insert(customers)
      .values({ companyId, name: `${TEST_PREFIX} Card Customer`, street: "200 Oak St", city: "Denver", state: "CO", zip: "80202" })
      .returning();
    customerCardOnlyId = cCard.id;

    // Customer 3: for unset rate test (we'll request an unknown rateKey)
    const [cUnset] = await db
      .insert(customers)
      .values({ companyId, name: `${TEST_PREFIX} Unset Customer`, street: "300 Pine St", city: "Denver", state: "CO", zip: "80202" })
      .returning();
    customerUnsetId = cUnset.id;
  });

  afterAll(async () => {
    if (companyId) {
      await db.delete(companies).where(eq(companies.id, companyId));
    }
    for (const id of [adminUserId, fieldUserId, billingFieldUserId]) {
      if (id) await db.delete(users).where(eq(users.id, id));
    }
  });

  function asAdmin() {
    activeMockUser = {
      id: adminUserId,
      activeCompanyId: companyId,
      activeRole: "admin",
      accessRole: "admin",
      activeTags: [],
    };
  }

  function asField() {
    activeMockUser = {
      id: fieldUserId,
      activeCompanyId: companyId,
      activeRole: "field",
      accessRole: "field",
      activeTags: [],
    };
  }

  function asBillingTagged() {
    activeMockUser = {
      id: billingFieldUserId,
      activeCompanyId: companyId,
      activeRole: "field",
      accessRole: "field",
      activeTags: ["billing"],
    };
  }

  it("PUT /work with accept_skip_and_record from New lands on Work Completed with 3 history rows (Dec 8 Christmas Lights case)", async () => {
    asAdmin();
    const ticket = await makeTicket({
      title: "Hang Christmas lights",
      customerId: customerSeasonId,
      statusId: statusNewId,
    });

    const res = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-06",
        laborHours: "2",
        laborRateKey: DEFAULT_TICKET_LABOR_RATE_KEY,
        lines: [
          {
            lineType: "custom",
            name: "Christmas lights and garland",
            quantity: "1",
            unit: "EA",
            unitPriceCents: 12544,
            category: "landscape_materials",
            priceSource: "custom",
          },
        ],
        summary: "Hung Christmas lights and garland at main entry.",
        internalNotes: "Used 2 ladders.",
        photoKeys: [`ticket-photos/${companyId}/${ticket.id}/lights-1.jpg`],
        advance: "accept_skip_and_record",
      });

    expect(res.status).toBe(200);
    expect(res.body.workDate).toBe("2026-12-06");
    expect(res.body.laborHours).toBe("2.00");
    expect(res.body.resolvedLaborRate).toMatchObject({
      rateKey: DEFAULT_TICKET_LABOR_RATE_KEY,
      rateCents: 7500,
      source: "contract",
    });
    expect(res.body.lines).toHaveLength(1);
    expect(res.body.lines[0]).toMatchObject({
      name: "Christmas lights and garland",
      unitPriceCents: 12544,
      category: "landscape_materials",
      priceSource: "custom",
    });

    const [updated] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(updated.currentStatusId).toBe(statusWorkCompletedId);
    expect(updated.acceptedAt).not.toBeNull();
    expect(updated.workCompletedDate?.getTime()).toBe(companyNoon("2026-12-06").getTime());
    expect(companyDateString(updated.workCompletedDate!)).toBe("2026-12-06");

    const history = await db
      .select()
      .from(ticketStatusHistory)
      .where(eq(ticketStatusHistory.ticketId, ticket.id))
      .orderBy(asc(ticketStatusHistory.createdAt), asc(ticketStatusHistory.id));
    expect(history.map((h) => h.notes)).toEqual([
      "Accepted",
      "Scheduling skipped: Already done",
      "Work recorded",
    ]);
  });

  it("rolls back all changes if accept_skip_and_record fails (e.g. open visit already exists)", async () => {
    asAdmin();
    const ticket = await makeTicket({
      title: "Already has visit",
      customerId: customerSeasonId,
      statusId: statusNewId,
    });
    await db.insert(visits).values({
      companyId,
      ticketId: ticket.id,
      customerId: customerSeasonId,
      visitDate: "2026-12-10",
      sourceType: "ticket",
      status: "planned",
    });

    const res = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-06",
        laborHours: "1.5",
        laborRateKey: DEFAULT_TICKET_LABOR_RATE_KEY,
        lines: [
          {
            lineType: "custom",
            name: "Mulch",
            quantity: "2",
            unit: "YD",
            unitPriceCents: 4500,
            category: "landscape_materials",
            priceSource: "custom",
          },
        ],
        summary: "Should roll back",
        internalNotes: null,
        photoKeys: [],
        advance: "accept_skip_and_record",
      });

    expect(res.status).toBe(409);
    const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(after.currentStatusId).toBe(statusNewId);
    expect(after.workCompletedDate).toBeNull();
    expect(after.workLaborHours).toBeNull();
    const linesAfter = await db.select().from(ticketWorkLines).where(eq(ticketWorkLines.ticketId, ticket.id));
    expect(linesAfter).toHaveLength(0);
    const historyAfter = await db.select().from(ticketStatusHistory).where(eq(ticketStatusHistory.ticketId, ticket.id));
    expect(historyAfter).toHaveLength(0);
  });

  it("from Needs scheduling skips scheduling and records without an Accepted history row", async () => {
    asAdmin();
    const ticket = await makeTicket({
      title: "Needs scheduling task",
      customerId: customerCardOnlyId,
      statusId: statusReadyId,
    });

    const res = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-07",
        laborHours: "1.25",
        laborRateKey: DEFAULT_TICKET_LABOR_RATE_KEY,
        lines: [],
        summary: "Completed from needs scheduling.",
        internalNotes: null,
        photoKeys: [],
        advance: "accept_skip_and_record",
      });

    expect(res.status).toBe(200);
    const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(after.currentStatusId).toBe(statusWorkCompletedId);
    const history = await db
      .select()
      .from(ticketStatusHistory)
      .where(eq(ticketStatusHistory.ticketId, ticket.id))
      .orderBy(asc(ticketStatusHistory.createdAt), asc(ticketStatusHistory.id));
    expect(history.map((h) => h.notes)).toEqual([
      "Scheduling skipped: Already done",
      "Work recorded",
    ]);
  });

  it("from Scheduled honors the scheduling gate (advance: record succeeds from Scheduled, refused from Needs scheduling)", async () => {
    asAdmin();
    const needsSched = await makeTicket({
      title: "Ungated record attempt",
      customerId: customerCardOnlyId,
      statusId: statusReadyId,
    });
    const blocked = await request(app)
      .put(`/api/tickets/${needsSched.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-07",
        laborHours: "1",
        laborRateKey: DEFAULT_TICKET_LABOR_RATE_KEY,
        lines: [],
        summary: "Blocked by scheduling gate",
        internalNotes: null,
        photoKeys: [],
        advance: "record",
      });
    expect(blocked.status).toBe(422);

    const scheduled = await makeTicket({
      title: "Scheduled task",
      customerId: customerCardOnlyId,
      statusId: statusScheduledId,
    });
    await db.insert(visits).values({
      companyId,
      ticketId: scheduled.id,
      customerId: customerCardOnlyId,
      visitDate: "2026-12-07",
      sourceType: "ticket",
      status: "done",
    });

    const ok = await request(app)
      .put(`/api/tickets/${scheduled.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-07",
        laborHours: "1.5",
        laborRateKey: DEFAULT_TICKET_LABOR_RATE_KEY,
        lines: [],
        summary: "Done on schedule",
        internalNotes: null,
        photoKeys: [],
        advance: "record",
      });
    expect(ok.status).toBe(200);
    const [after] = await db.select().from(tickets).where(eq(tickets.id, scheduled.id));
    expect(after.currentStatusId).toBe(statusWorkCompletedId);
  });

  it("resolves labor rate precedence: season rate -> company rate card -> unset", async () => {
    asAdmin();
    const tSeason = await makeTicket({ title: "Season", customerId: customerSeasonId, statusId: statusNewId });
    const tCard = await makeTicket({ title: "Card", customerId: customerCardOnlyId, statusId: statusNewId });
    const tUnset = await makeTicket({ title: "Unset", customerId: customerUnsetId, statusId: statusNewId });
    await db
      .update(tickets)
      .set({ workLaborRateKey: "rate_nonexistent_custom_key" })
      .where(eq(tickets.id, tUnset.id));

    const [rSeason, rCard, rUnset] = await Promise.all([
      request(app).get(`/api/tickets/${tSeason.id}/work`).set("X-Company-Id", companyId),
      request(app).get(`/api/tickets/${tCard.id}/work`).set("X-Company-Id", companyId),
      request(app).get(`/api/tickets/${tUnset.id}/work`).set("X-Company-Id", companyId),
    ]);

    expect(rSeason.body.resolvedLaborRate).toMatchObject({ source: "contract", rateCents: 7500 });
    expect(rCard.body.resolvedLaborRate).toMatchObject({ source: "rate_card", rateCents: 6500 });
    expect(rUnset.body.resolvedLaborRate).toMatchObject({ source: "unset", rateCents: null });
  });

  it("validates lines and quarter-hour labor: rejects missing custom price, invalid categories, non-quarter hours; preserves catalog price edits", async () => {
    asAdmin();
    const ticket = await makeTicket({ title: "Validation", customerId: customerCardOnlyId, statusId: statusWorkCompletedId });

    // Custom without unitPriceCents -> 400
    const noPrice = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-06",
        laborHours: "1",
        lines: [{ lineType: "custom", name: "Part", quantity: "1", unit: "EA", category: "landscape_materials", priceSource: "custom" }],
        summary: null,
        internalNotes: null,
        photoKeys: [],
      });
    expect(noPrice.status).toBe(400);

    // Invalid category -> 400
    const badCat = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-06",
        laborHours: "1",
        lines: [{ lineType: "custom", name: "Part", quantity: "1", unit: "EA", unitPriceCents: 1000, category: "landscape_labor", priceSource: "custom" }],
        summary: null,
        internalNotes: null,
        photoKeys: [],
      });
    expect(badCat.status).toBe(400);

    // Non-quarter hours -> 400
    const badHours = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-06",
        laborHours: "1.1",
        lines: [],
        summary: null,
        internalNotes: null,
        photoKeys: [],
      });
    expect(badHours.status).toBe(400);

    // Catalog line with edited price is kept as sent
    const catalogEdit = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-06",
        laborHours: "2.25",
        laborRateKey: DEFAULT_TICKET_LABOR_RATE_KEY,
        lines: [
          {
            lineType: "plant",
            catalogRef: "plant-123",
            name: "Karl Foerster Grass",
            quantity: "3",
            unit: "1 GAL",
            unitPriceCents: 2899,
            category: "plants",
            priceSource: "catalog",
          },
        ],
        summary: "Planted grass",
        internalNotes: null,
        photoKeys: [],
      });
    expect(catalogEdit.status).toBe(200);
    expect(catalogEdit.body.laborHours).toBe("2.25");
    expect(catalogEdit.body.lines[0].unitPriceCents).toBe(2899);
  });

  it("enforces access control (403 for field, 200 for billing-tagged) and WORK_LOCKED after issued invoice", async () => {
    const ticket = await makeTicket({ title: "Access & Lock", customerId: customerCardOnlyId, statusId: statusWorkCompletedId });

    // Field role -> 403
    asField();
    expect((await request(app).get(`/api/tickets/${ticket.id}/work`).set("X-Company-Id", companyId)).status).toBe(403);
    expect(
      (
        await request(app)
          .put(`/api/tickets/${ticket.id}/work`)
          .set("X-Company-Id", companyId)
          .send({ workDate: "2026-12-06", laborHours: "1", lines: [], summary: null, internalNotes: null, photoKeys: [] })
      ).status,
    ).toBe(403);

    // Billing-tagged user -> 200
    asBillingTagged();
    expect((await request(app).get(`/api/tickets/${ticket.id}/work`).set("X-Company-Id", companyId)).status).toBe(200);
    expect(
      (
        await request(app)
          .put(`/api/tickets/${ticket.id}/work`)
          .set("X-Company-Id", companyId)
          .send({ workDate: "2026-12-06", laborHours: "1", lines: [], summary: "Billing edit", internalNotes: null, photoKeys: [] })
      ).status,
    ).toBe(200);

    // Link an issued invoice -> GET reports editable=false, PUT returns 409 WORK_LOCKED
    const [inv] = await db
      .insert(invoices)
      .values({
        companyId,
        customerId: customerCardOnlyId,
        invoicePrefix: "PR",
        invoiceSeq: 1,
        kind: "standalone",
        title: "TJ2 Locked Invoice",
        status: "issued",
        txnDate: "2026-12-08",
        dueDate: "2027-01-07",
        subtotalCents: 6500,
        preTaxTotalCents: 6500,
        taxCents: 0,
        totalCents: 6500,
        balanceCents: 6500,
      })
      .returning();
    await db.insert(invoiceLines).values({
      companyId,
      invoiceId: inv.id,
      displayOrder: 0,
      category: "landscape_labor",
      description: "General labor",
      quantity: "1",
      unit: "HR",
      rateCents: 6500,
      amountCents: 6500,
      sourceType: "ticket",
      sourceId: ticket.id,
    });

    asAdmin();
    const lockedGet = await request(app).get(`/api/tickets/${ticket.id}/work`).set("X-Company-Id", companyId);
    expect(lockedGet.status).toBe(200);
    expect(lockedGet.body.editable).toBe(false);
    expect(lockedGet.body.editLockReason).toBe("WORK_LOCKED");

    const lockedPut = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({ workDate: "2026-12-06", laborHours: "2", lines: [], summary: "Blocked", internalNotes: null, photoKeys: [] });
    expect(lockedPut.status).toBe(409);
    expect(lockedPut.body.error).toBe("WORK_LOCKED");
  });

  it("rejects foreign-tenant and path-traversal photoKeys with 400 INVALID_PHOTO_KEY", async () => {
    asAdmin();
    const ticket = await makeTicket({
      title: "Photo scope check",
      customerId: customerCardOnlyId,
      statusId: statusWorkCompletedId,
    });

    const foreignRes = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-06",
        laborHours: "1",
        lines: [],
        summary: "Attempt foreign photo",
        internalNotes: null,
        photoKeys: ["ticket-photos/other-company-id/other-ticket-id/secret.jpg"],
      });
    expect(foreignRes.status).toBe(400);
    expect(foreignRes.body.error).toBe("INVALID_PHOTO_KEY");

    const traversalRes = await request(app)
      .put(`/api/tickets/${ticket.id}/work`)
      .set("X-Company-Id", companyId)
      .send({
        workDate: "2026-12-06",
        laborHours: "1",
        lines: [],
        summary: "Attempt traversal",
        internalNotes: null,
        photoKeys: [`ticket-photos/${companyId}/${ticket.id}/../other/secret.jpg`],
      });
    expect(traversalRes.status).toBe(400);
    expect(traversalRes.body.error).toBe("INVALID_PHOTO_KEY");
  });

  it("work-completed email continues rendering summary, date, and photos from recorded work", async () => {
    const email = await buildWorkCompletedEmail({
      company: {
        name: "High Plains Property Maintenance",
        email: "office@highplains.example.com",
        phone: "303-555-0100",
        website: "https://highplains.example.com",
        addressLine: "123 Main St, Denver, CO 80202",
      },
      ticket: {
        id: "t-email-1",
        companyId,
        title: "Hang Christmas lights",
        workSummaryForCustomer: "Hung Christmas lights and garland at main entry.",
        workCompletedDate: companyNoon("2026-12-06"),
        completedAt: null,
        recommendations: null,
      },
      customer: { name: "Oakridge Plaza" },
      photoUrls: ["https://example.com/photos/lights-1.jpg"],
    });

    expect(email.html).toContain("Hung Christmas lights and garland at main entry.");
    expect(email.html).toContain("December 6, 2026");
    expect(email.html).toContain("https://example.com/photos/lights-1.jpg");
  });
});
