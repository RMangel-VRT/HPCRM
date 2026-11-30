import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  companies, users, companyUsers, customers, ticketTypes, ticketTypeStatuses, tickets, ticketStatusHistory,
  ticketTypeFields, ticketFieldValues, agreements, agreementTerms,
} from "@workspace/db";
import { compareRfpRows, flattenRfpBoard, isRfpAction, RFP_BOARD_ANSWER_KEYS, type RfpActionTicket } from "@workspace/db/estimate-contracts";
import { db, pool } from "../db";
import { BID_STAGES, loadBidsBoard, registerBidsBoardRoutes } from "./bidsBoard";
import { bidsSummary, mineSummary } from "./dashboardSections";
import { companyDateString } from "../lib/companyDay";
import type { UserWithContext } from "../auth";

// This suite may only be enabled by the guarded disposable-PostgreSQL launcher.
const enabled = process.env.RFP_P2_DB_TEST === "1";
describe.skipIf(!enabled)("RFP action board real serialization and population", () => {
  const companyId = randomUUID(), otherCompanyId = randomUUID(), userId = randomUUID();
  const typeId = randomUUID(), foreignTypeId = randomUUID(), customerId = randomUUID();
  const statusIds = new Map<string, string>();
  const ids = new Map<string, string>();
  const now = new Date();
  let viewer: UserWithContext;
  const app = express();
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
    req.user = viewer; next();
  });
  registerBidsBoardRoutes(app);
  beforeAll(async () => {
    const identity = await db.execute(sql`select current_database() as name, host(inet_server_addr()) as host, inet_server_port() as port`);
    expect(identity.rows[0]).toMatchObject({ name: "rfp_p2_test", host: "127.0.0.1", port: 55479 });
    await db.insert(companies).values([
      { id: companyId, name: "Disposable RFP fixture", slug: `rfp-${companyId}` },
      { id: otherCompanyId, name: "Disposable foreign fixture", slug: `rfp-${otherCompanyId}` },
    ]);
    const [user] = await db.insert(users).values({ id: userId, name: "Disposable office", email: `${userId}@example.invalid`, passwordHash: "not-a-login" }).returning();
    viewer = { ...user, activeCompanyId: companyId, accessRole: "admin", activeRole: "admin", activeTags: [], isSuperAdminBool: false } as UserWithContext;
    await db.insert(companyUsers).values({ companyId, userId, role: "admin", status: "active" });
    await db.insert(customers).values({ id: customerId, companyId, name: "Disposable property", street: "", city: "", state: "CO", zip: "" });
    await db.insert(ticketTypes).values([
      { id: typeId, companyId, typeKey: "rfp_request", name: "Localized renamed RFP" },
      { id: foreignTypeId, companyId: otherCompanyId, typeKey: "rfp_request", name: "Foreign RFP" },
    ]);
    for (const key of [...BID_STAGES.flatMap(stage => [...stage.statusKeys]), "closed_won", "closed_lost"]) {
      const statusId = randomUUID(); statusIds.set(key, statusId);
      await db.insert(ticketTypeStatuses).values({
        id: statusId, ticketTypeId: typeId, statusKey: key, name: `Renamed ${key}`, displayOrder: statusIds.size,
        isFinal: key.startsWith("closed_") ? "true" : "false", actionType: key === "proposal_sent" || key === "waiting_info" ? "waiting" : "needs_action",
      });
    }
    const fixture = [
      ["new", 3], ["reviewing", 14], ["waiting_info", 100], ["site_visit", 4], ["proposal_draft", 5],
      ["proposal_sent", 0], ["awarded", 30], ["onboarding", 14], ["closed_won", 0], ["closed_lost", 0],
    ] as const;
    for (const [statusKey, days] of fixture) {
      const id = randomUUID(); ids.set(statusKey, id);
      await db.insert(tickets).values({
        id, companyId, title: `Fixture ${statusKey}`, ticketTypeId: typeId, currentStatusId: statusIds.get(statusKey)!,
        customerId, assignedToId: userId, createdById: userId, createdAt: new Date(now.getTime() - days * 86_400_000),
        followUpDate: statusKey === "proposal_sent" ? companyDateString(now) : null,
        followUpNote: statusKey === "proposal_sent" ? "Fixture note" : null,
        estimateNumber: "MUST-NOT-LEAK",
      });
    }
    // Board age follows latest entry into the *current* status, not ticket creation.
    await db.insert(ticketStatusHistory).values({
      ticketId: ids.get("reviewing")!, toStatusId: statusIds.get("reviewing")!, changedById: userId,
      createdAt: new Date(now.getTime() - 14 * 86_400_000),
    });
    for (const [index, key] of [...RFP_BOARD_ANSWER_KEYS, "private_unrelated"].entries()) {
      const fieldId = randomUUID();
      await db.insert(ticketTypeFields).values({ id: fieldId, ticketTypeId: typeId, fieldKey: key, fieldLabel: "Renamed label", fieldType: "text", displayOrder: index });
      await db.insert(ticketFieldValues).values({
        ticketId: ids.get("onboarding")!, fieldId, capturedById: userId,
        value: key === "proposal_due_date" ? companyDateString(now) : key === "kickoff_date" ? "2026-12-20" : "Yes",
      });
    }
    // A foreign-type answer attached to a local ticket must not join into its keyed answers.
    const foreignFieldId = randomUUID();
    await db.insert(ticketTypeFields).values({ id: foreignFieldId, ticketTypeId: foreignTypeId, fieldKey: "service_request_type", fieldLabel: "Foreign", fieldType: "text", displayOrder: 0 });
    await db.insert(ticketFieldValues).values({ ticketId: ids.get("onboarding")!, fieldId: foreignFieldId, capturedById: userId, value: "MUST-NOT-LEAK" });
    const [agreement] = await db.insert(agreements).values({ companyId, customerId }).returning();
    await db.insert(agreementTerms).values({
      companyId, agreementId: agreement.id, bidTicketId: ids.get("proposal_sent"), line: "landscape",
      form: "ours", seasonLabel: "2027", startDate: "2027-01-01", endDate: "2027-12-31",
      status: "sent", billingType: "equal_monthly", annualPriceCents: 1250000,
    });
  }, 30_000);
  afterAll(async () => {
    // The entire cluster is disposable; no managed or customer database is touched.
    await pool.end();
  });
  it("keeps all new RFP fields through the actual HTTP handler and generated validator", async () => {
    const response = await request(app).get("/api/bids/board");
    expect(response.status).toBe(200);
    const rows = response.body.stages.flatMap((stage: { tickets: RfpActionTicket[] }) => stage.tickets) as RfpActionTicket[];
    expect(rows).toHaveLength(8);
    expect(response.body.stages.map((stage: { key: string }) => stage.key)).toEqual(BID_STAGES.map(stage => stage.key));
    const onboard = rows.find(row => row.id === ids.get("onboarding"))!;
    expect(onboard.answers).toEqual(Object.fromEntries(RFP_BOARD_ANSWER_KEYS.map(key => [
      key, key === "proposal_due_date" ? companyDateString(new Date()) : key === "kickoff_date" ? "2026-12-20" : "Yes",
    ])));
    expect(onboard.nextAction).toMatchObject({ bucket: "onboard", urgency: "amber", reason: { key: "rfpActions.reason.checklist", params: { done: 4, total: 4 } } });
    const submitted = rows.find(row => row.id === ids.get("proposal_sent"))!;
    expect(submitted).toMatchObject({ followUpDate: companyDateString(new Date()), followUpNote: "Fixture note", nextAction: { bucket: "follow_up" } });
    expect(submitted.contracts).toMatchObject([{ displayStatus: "sent", annualPriceCents: 1250000, seasonLabel: "2027", line: "landscape", form: "ours" }]);
    for (const row of rows) for (const field of ["estimate", "estimateNumber", "owner"]) expect(row).not.toHaveProperty(field);
    expect(rows.some(row => row.statusKey.startsWith("closed_"))).toBe(false);
  });
  it("uses identical prioritized population, red count and reason for page and dashboard; onboarding leaves Mine", async () => {
    const [board, tile, mine] = await Promise.all([loadBidsBoard(companyId, now), bidsSummary(companyId, now), mineSummary(viewer, now)]);
    const rows = flattenRfpBoard(board).filter(row => isRfpAction(row.nextAction.bucket)).sort(compareRfpRows);
    expect(tile).toMatchObject({
      total: rows.length, overdue: rows.filter(row => row.nextAction.urgency === "red").length,
      oldest: { label: rows[0].customer?.name ?? rows[0].title, reason: rows[0].nextAction.reason, href: `/dashboard/tickets/${rows[0].id}?from=rfps` },
    });
    expect(rows).toHaveLength(7);
    expect(rows.filter(row => row.nextAction.urgency === "red")).toHaveLength(2);
    expect(mine.total).toBe(0);
  });
});
