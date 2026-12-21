// @vitest-environment node

import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertTicketSchema, insertTicketFieldValueSchema } from "@workspace/db";
import * as capabilities from "../shared/ticketCapabilities";
import {
  ESTIMATE_OWNED_STATUS_KEYS,
  isEstimateOwnedStatus,
} from "../shared/ticketCapabilities";
import {
  ESTIMATE_LIFECYCLE_SOURCE,
  EstimateStatusGuardError,
  guardEstimateRequestStatus,
} from "./estimateStatusGuard";
import { pickProvided } from "./patchBody";
import { computeScheduleBy } from "./scheduleBy";
import { maintainScheduleBy } from "./scheduleByMaintenance";
import { applySchedulingTransition, assertSchedulingGate, assertSchedulingInitialStatus, isSchedulingGateType } from "./schedulingTransition";
import { VisitError } from "./visitLocks";
import { getBillingBehaviorForWorkType } from "../shared/workTypeCatalog";

const mockedStorage = vi.hoisted(() => ({
  getCustomerById: vi.fn(),
  getCompanyUser: vi.fn(),
  getTicketTypeById: vi.fn(),
  getTicketTypeStatuses: vi.fn(),
  getTicketTypeFields: vi.fn(),
  getTicketTypeFieldById: vi.fn(),
  createTicket: vi.fn(),
  createTicketStatusHistory: vi.fn(),
  createTicketSource: vi.fn(),
  upsertTicketFieldValue: vi.fn(),
  getTicketById: vi.fn(),
  updateTicket: vi.fn(),
  createTicketComment: vi.fn(),
  getTicketLinks: vi.fn(),
  deleteTicketFieldValuesByFieldIds: vi.fn(),
  dismissDueDateNotificationsForTicket: vi.fn(),
  getCompanyUsersByCompanyId: vi.fn(),
  createNotification: vi.fn(),
  getTicketComments: vi.fn(),
}));
vi.mock("../storage", () => ({ storage: mockedStorage }));
vi.mock("../auth", () => ({ setupAuth: vi.fn(), hashPassword: vi.fn() }));

const source = readFileSync(new URL("../routes/routes.ts", import.meta.url), "utf8");
const start = source.indexOf('  app.post("/api/tickets",');
const end = source.indexOf("  // Manual invoice ticket creation", start);
const decisionStart = source.indexOf('  app.put("/api/tickets/:ticketId/field-values/:fieldId",');
const decisionEnd = source.indexOf("  // Ticket Status History routes", decisionStart);
if (start < 0 || end < 0 || decisionStart < 0 || decisionEnd < 0) {
  throw new Error("Ticket route blocks not found");
}

const mount = new Function("deps", `
  const guardTicketCustomerChange = async () => null;
  const isInvoiceCenterEnabled = async () => true;
  const acceptedJobEstimate = async () => null;
  const createDraftFromJob = async () => null;
  const jobInvoiceLinks = async () => [];
  const invoiceJobLogger = { error: () => {} };
  const { getBillingBehaviorForWorkType } = deps;
  const isInvoiceEligibleType = (type) => ["project", "estimate_request"].includes(type?.typeKey) || type?.requiresInvoicing === "true";
  const { app, storage, ensureTaskTicketType, ensureInvoiceTicketType,
    insertTicketSchema, insertTicketFieldValueSchema, pickProvided, computeScheduleBy, maintainScheduleBy,
    notifyTicketAssignment, maybeAutoCreateInvoiceOnRfb,
    isSeededTicketType, estimateDrivesStatus, isSeededStatus, findSeededStatus, canSeeBilling, isBillingInvoiceAction, propagateInvoiceCompletion, wasDueDateExtendedToFuture,
    assertNotParentCustomer, sendPushToUser, APPROVED_BILLING_STATUS_KEYS,
    guardEstimateRequestStatus, EstimateStatusGuardError,
    db, transactionalTicketPatch, applyVisitTicketEdit, applySchedulingTransition, applyTicketStatus, ContractCenterError, guardManualRfpStatus,
    assertSchedulingGate, assertSchedulingInitialStatus, isSchedulingGateType, hasOpenTicketVisit, VisitError } = deps;
  ${transformSync(source.slice(start, end) + "\n" + source.slice(decisionStart, decisionEnd), { loader: "ts", target: "es2022" }).code}
`);

function makeFakeTx(estimateRow: { id: string } | null, versions: Array<{
  versionNumber: number;
  status: string;
  sentAt: Date | null;
  acceptedAt: Date | null;
  declinedAt: Date | null;
}>) {
  let call = 0;
  return {
    select: () => ({
      from: () => ({
        where: () => {
          call += 1;
          if (call === 1) {
            return { limit: async () => (estimateRow ? [estimateRow] : []) };
          }
          return Promise.resolve(versions);
        },
      }),
    }),
  };
}

describe("ESTIMATE_OWNED_STATUS_KEYS shared constant", () => {
  it("lists exact seeded estimate-owned status keys and recognizes keyed + unkeyed legacy rows", () => {
    expect(ESTIMATE_OWNED_STATUS_KEYS).toEqual([
      "proposal_sent",
      "decision_received",
      "ready_to_schedule",
      "closed_lost",
    ]);
    for (const key of ESTIMATE_OWNED_STATUS_KEYS) {
      expect(isEstimateOwnedStatus({ name: "Custom Label", statusKey: key })).toBe(true);
    }
    expect(isEstimateOwnedStatus({ name: "Proposal Sent", statusKey: null })).toBe(true);
    expect(isEstimateOwnedStatus({ name: "Decision Received", statusKey: null })).toBe(true);
    expect(isEstimateOwnedStatus({ name: "Needs scheduling", statusKey: null })).toBe(true);
    expect(isEstimateOwnedStatus({ name: "Closed - Lost", statusKey: null })).toBe(true);
    expect(isEstimateOwnedStatus({ name: "Estimating", statusKey: "estimating" })).toBe(false);
    expect(isEstimateOwnedStatus({ name: "Scheduled", statusKey: "scheduled" })).toBe(false);
    expect(isEstimateOwnedStatus({ name: "Work Completed", statusKey: "work_completed" })).toBe(false);
    expect(isEstimateOwnedStatus({ name: "Invoicing", statusKey: "invoicing" })).toBe(false);
  });
});

describe("guardEstimateRequestStatus unit rules", () => {
  const estType = { name: "Estimate Request", typeKey: "estimate_request" as const };
  const projectType = { name: "Project", typeKey: "project" as const };

  it("rejects manual moves into every estimate-owned status with ESTIMATE_DRIVES_STATUS", async () => {
    for (const statusKey of ESTIMATE_OWNED_STATUS_KEYS) {
      await expect(guardEstimateRequestStatus({
        tx: makeFakeTx(null, []) as never,
        companyId: "c1",
        ticketId: "t1",
        ticketType: estType,
        targetStatus: { name: statusKey, statusKey },
      })).rejects.toMatchObject({ status: 422, code: "ESTIMATE_DRIVES_STATUS" });
    }
  });

  it("verifies source: estimate_lifecycle against the real linked estimate state", async () => {
    // No linked estimate -> rejected even with marker
    await expect(guardEstimateRequestStatus({
      tx: makeFakeTx(null, []) as never,
      companyId: "c1", ticketId: "t1", ticketType: estType,
      targetStatus: { name: "Proposal Sent", statusKey: "proposal_sent" },
      source: ESTIMATE_LIFECYCLE_SOURCE,
    })).rejects.toMatchObject({ status: 422, code: "ESTIMATE_DRIVES_STATUS" });

    // Draft estimate -> rejected
    await expect(guardEstimateRequestStatus({
      tx: makeFakeTx({ id: "e1" }, [{ versionNumber: 1, status: "draft", sentAt: null, acceptedAt: null, declinedAt: null }]) as never,
      companyId: "c1", ticketId: "t1", ticketType: estType,
      targetStatus: { name: "Proposal Sent", statusKey: "proposal_sent" },
      source: ESTIMATE_LIFECYCLE_SOURCE,
    })).rejects.toMatchObject({ status: 422, code: "ESTIMATE_DRIVES_STATUS" });

    // Sent estimate -> allows proposal_sent, rejects ready_to_schedule
    const sentAt = new Date("2026-12-20T12:00:00Z");
    await expect(guardEstimateRequestStatus({
      tx: makeFakeTx({ id: "e1" }, [{ versionNumber: 1, status: "sent", sentAt, acceptedAt: null, declinedAt: null }]) as never,
      companyId: "c1", ticketId: "t1", ticketType: estType,
      targetStatus: { name: "Proposal Sent", statusKey: "proposal_sent" },
      source: ESTIMATE_LIFECYCLE_SOURCE,
    })).resolves.toBeUndefined();

    await expect(guardEstimateRequestStatus({
      tx: makeFakeTx({ id: "e1" }, [{ versionNumber: 1, status: "sent", sentAt, acceptedAt: null, declinedAt: null }]) as never,
      companyId: "c1", ticketId: "t1", ticketType: estType,
      targetStatus: { name: "Needs scheduling", statusKey: "ready_to_schedule" },
      source: ESTIMATE_LIFECYCLE_SOURCE,
    })).rejects.toMatchObject({ status: 422, code: "ESTIMATE_DRIVES_STATUS" });

    // Accepted estimate -> allows ready_to_schedule
    const acceptedAt = new Date("2026-12-21T12:00:00Z");
    await expect(guardEstimateRequestStatus({
      tx: makeFakeTx({ id: "e1" }, [{ versionNumber: 1, status: "accepted", sentAt, acceptedAt, declinedAt: null }]) as never,
      companyId: "c1", ticketId: "t1", ticketType: estType,
      targetStatus: { name: "Needs scheduling", statusKey: "ready_to_schedule" },
      source: ESTIMATE_LIFECYCLE_SOURCE,
    })).resolves.toBeUndefined();

    // Declined estimate -> allows closed_lost
    const declinedAt = new Date("2026-12-21T14:00:00Z");
    await expect(guardEstimateRequestStatus({
      tx: makeFakeTx({ id: "e1" }, [{ versionNumber: 1, status: "declined", sentAt, acceptedAt: null, declinedAt }]) as never,
      companyId: "c1", ticketId: "t1", ticketType: estType,
      targetStatus: { name: "Closed - Lost", statusKey: "closed_lost" },
      source: ESTIMATE_LIFECYCLE_SOURCE,
    })).resolves.toBeUndefined();
  });

  it("allows manual Closed - Lost with a reason and rejects without one", async () => {
    await expect(guardEstimateRequestStatus({
      tx: makeFakeTx(null, []) as never,
      companyId: "c1", ticketId: "t1", ticketType: estType,
      targetStatus: { name: "Closed - Lost", statusKey: "closed_lost" },
      lossReason: "   ",
    })).rejects.toMatchObject({ status: 422, code: "ESTIMATE_DRIVES_STATUS", details: { reasonRequired: true } });

    await expect(guardEstimateRequestStatus({
      tx: makeFakeTx(null, []) as never,
      companyId: "c1", ticketId: "t1", ticketType: estType,
      targetStatus: { name: "Closed - Lost", statusKey: "closed_lost" },
      lossReason: "Duplicate request",
    })).resolves.toBeUndefined();

    await expect(guardEstimateRequestStatus({
      tx: makeFakeTx(null, []) as never,
      companyId: "c1", ticketId: "t1", ticketType: estType,
      targetStatus: { name: "Closed - Lost", statusKey: "closed_lost" },
      fieldValues: [{ fieldKey: "loss_reason", value: "Timing" }],
    })).resolves.toBeUndefined();
  });

  it("leaves Project and other non-estimate_request ticket types unaffected", async () => {
    for (const statusKey of ESTIMATE_OWNED_STATUS_KEYS) {
      await expect(guardEstimateRequestStatus({
        tx: makeFakeTx(null, []) as never,
        companyId: "c1", ticketId: "t1", ticketType: projectType,
        targetStatus: { name: statusKey, statusKey },
      })).resolves.toBeUndefined();
    }
  });
});

describe("Ticket routes Legacy Flow Guardrails", () => {
  const estType = { id: "tt-est", name: "Estimate Request", typeKey: "estimate_request" as const, requiresInvoicing: "true" };
  const projectType = { id: "tt-proj", name: "Project", typeKey: "project" as const, requiresInvoicing: "true" };
  const invoiceType = { id: "tt-inv", name: "Invoice", typeKey: "invoice" as const, requiresInvoicing: "false" };
  const estStatuses = [
    "new", "estimating", "proposal_draft", "proposal_sent", "decision_received",
    "ready_to_schedule", "scheduled", "work_completed", "ready_for_billing", "invoicing", "closed_lost",
  ].map((statusKey, displayOrder) => ({
    id: statusKey, statusKey, name: statusKey, displayOrder,
    isFinal: statusKey === "invoicing" || statusKey === "closed_lost" ? "true" : "false",
  }));

  let app: ReturnType<typeof express>;
  let ticket: Record<string, any>;
  let currentType: any;
  let fakeTx: ReturnType<typeof makeFakeTx>;

  beforeEach(() => {
    vi.clearAllMocks();
    currentType = estType;
    fakeTx = makeFakeTx(null, []);
    ticket = {
      id: "t-er",
      companyId: "company",
      customerId: "cust-1",
      ticketTypeId: estType.id,
      currentStatusId: "new",
      workType: "estimate_request",
      billingBehavior: "invoice_required",
      title: "Patio install",
      priority: "normal",
      assignedToId: "actor",
      createdAt: new Date("2026-10-01T12:00:00Z"),
      estimateNumber: null,
      quotedPriceCents: null,
      scheduleBy: null,
    };

    mockedStorage.getTicketById.mockImplementation(async () => ({ ...ticket }));
    mockedStorage.getTicketTypeById.mockImplementation(async () => currentType);
    mockedStorage.getTicketTypeStatuses.mockImplementation(async () => estStatuses);
    mockedStorage.getTicketTypeFields.mockResolvedValue([
      { id: "f-loss-reason", ticketTypeId: estType.id, fieldKey: "loss_reason" },
      { id: "f-decision", ticketTypeId: estType.id, fieldKey: "decision_outcome" },
    ]);
    mockedStorage.getTicketTypeFieldById.mockResolvedValue({ id: "f-decision", ticketTypeId: estType.id, fieldKey: "decision_outcome" });
    mockedStorage.getTicketLinks.mockResolvedValue([]);
    mockedStorage.createTicket.mockImplementation(async (data) => ({ id: "new-t", ...data }));
    mockedStorage.updateTicket.mockImplementation(async (_id, _co, updates) => {
      Object.assign(ticket, updates);
      return { ...ticket };
    });
    mockedStorage.upsertTicketFieldValue.mockImplementation(async (data) => data);
    mockedStorage.getCustomerById.mockResolvedValue({ id: "cust-1", name: "Acme", companyId: "company", isParent: "false" });
    mockedStorage.getCompanyUser.mockResolvedValue({ userId: "actor", companyId: "company", status: "active" });
    mockedStorage.getCompanyUsersByCompanyId.mockResolvedValue([{ userId: "actor", companyId: "company", status: "active" }]);

    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
      req.user = { id: "actor", activeCompanyId: "company", activeRole: "admin", accessRole: "admin", activeTags: ["billing"] } as unknown as Express.User;
      next();
    });

    mount({
      app,
      storage: mockedStorage,
      getBillingBehaviorForWorkType,
      ensureTaskTicketType: vi.fn(),
      ensureInvoiceTicketType: vi.fn(),
      insertTicketSchema,
      insertTicketFieldValueSchema,
      pickProvided,
      computeScheduleBy,
      maintainScheduleBy,
      notifyTicketAssignment: vi.fn(),
      maybeAutoCreateInvoiceOnRfb: vi.fn(),
      ...capabilities,
      canSeeBilling: () => true,
      isBillingInvoiceAction: () => false,
      propagateInvoiceCompletion: vi.fn(),
      wasDueDateExtendedToFuture: () => false,
      assertNotParentCustomer: async () => false,
      sendPushToUser: vi.fn(),
      APPROVED_BILLING_STATUS_KEYS: ["ready_to_schedule", "scheduled", "work_completed", "ready_for_billing", "invoicing"],
      guardEstimateRequestStatus,
      EstimateStatusGuardError,
      db: new Proxy({}, { get: (_target, prop) => (fakeTx as any)[prop] }),
      transactionalTicketPatch: (h: any) => h,
      applyVisitTicketEdit: async () => false,
      applySchedulingTransition,
      applyTicketStatus: async (_tx: unknown, { ticket: existing, updates }: any) => mockedStorage.updateTicket(existing.id, existing.companyId, updates),
      ContractCenterError: class extends Error { status = 409; },
      guardManualRfpStatus: async () => {},
      assertSchedulingGate,
      assertSchedulingInitialStatus,
      isSchedulingGateType,
      hasOpenTicketVisit: async () => false,
      VisitError,
    });
  });

  it("allows non-estimate statuses manually (New -> Estimating)", async () => {
    const res = await request(app).patch("/api/tickets/t-er").send({ currentStatusId: "estimating" });
    expect(res.status).toBe(200);
    expect(ticket.currentStatusId).toBe("estimating");
  });

  it("rejects manual moves into Proposal Sent, Decision Received, Needs scheduling, and Closed - Lost without reason", async () => {
    ticket.currentStatusId = "estimating";
    for (const target of ESTIMATE_OWNED_STATUS_KEYS) {
      const res = await request(app).patch("/api/tickets/t-er").send({ currentStatusId: target });
      expect(res.status).toBe(422);
      expect(res.body.error).toBe("ESTIMATE_DRIVES_STATUS");
    }
    expect(ticket.currentStatusId).toBe("estimating");
  });

  it("allows verified estimate_lifecycle moves and rejects forged markers", async () => {
    ticket.currentStatusId = "estimating";
    // Forged marker without estimate
    const forged = await request(app).patch("/api/tickets/t-er").send({ currentStatusId: "proposal_sent", source: "estimate_lifecycle" });
    expect(forged.status).toBe(422);
    expect(forged.body.error).toBe("ESTIMATE_DRIVES_STATUS");

    // Real sent estimate -> succeeds
    fakeTx = makeFakeTx({ id: "e1" }, [{ versionNumber: 1, status: "sent", sentAt: new Date("2026-12-20T12:00:00Z"), acceptedAt: null, declinedAt: null }]);
    const sent = await request(app).patch("/api/tickets/t-er").send({ currentStatusId: "proposal_sent", source: "estimate_lifecycle" });
    expect(sent.status).toBe(200);
    expect(ticket.currentStatusId).toBe("proposal_sent");
  });

  it("allows manual Closed - Lost with a reason from New or legacy Proposal Sent", async () => {
    const fromNew = await request(app).patch("/api/tickets/t-er").send({ currentStatusId: "closed_lost", lossReason: "Duplicate" });
    expect(fromNew.status).toBe(200);
    expect(ticket.currentStatusId).toBe("closed_lost");

    ticket.currentStatusId = "proposal_sent";
    const fromLegacy = await request(app).patch("/api/tickets/t-er").send({
      currentStatusId: "closed_lost",
      fieldValues: [{ fieldId: "f-loss-reason", value: "Price" }],
    });
    expect(fromLegacy.status).toBe(200);
    expect(ticket.currentStatusId).toBe("closed_lost");
  });

  it("allows legacy tickets in Proposal Sent to move forward into work/invoicing steps", async () => {
    ticket.currentStatusId = "proposal_sent";
    const res = await request(app).patch("/api/tickets/t-er").send({ currentStatusId: "work_completed" });
    expect(res.status).toBe(200);
    expect(ticket.currentStatusId).toBe("work_completed");
  });

  it("closes the decision_outcome PUT bypass", async () => {
    ticket.currentStatusId = "decision_received";
    const res = await request(app).put("/api/tickets/t-er/field-values/f-decision").send({ value: "Approved" });
    expect(res.status).toBe(200);
    expect(ticket.currentStatusId).toBe("decision_received");
  });

  it("rejects direct writes to tickets.estimateNumber on POST and PATCH", async () => {
    const postRes = await request(app).post("/api/tickets").send({
      ticketTypeId: estType.id, customerId: "cust-1", assignedToId: "actor", workType: "estimate_request", title: "Test", estimateNumber: "MANUAL-1",
    });
    expect(postRes.status).toBe(409);
    expect(postRes.body.error).toBe("ESTIMATE_NUMBER_IS_MIRROR");

    const patchRes = await request(app).patch("/api/tickets/t-er").send({ estimateNumber: "MANUAL-2" });
    expect(patchRes.status).toBe(409);
    expect(patchRes.body.error).toBe("ESTIMATE_NUMBER_IS_MIRROR");
  });

  it("rejects quotedPriceCents on estimate_request but keeps it allowed on Project tickets", async () => {
    const estRes = await request(app).patch("/api/tickets/t-er").send({ quotedPriceCents: 50000 });
    expect(estRes.status).toBe(403);
    expect(estRes.body.error).toBe("QUOTED_PRICE_NOT_ALLOWED");

    currentType = projectType;
    ticket.ticketTypeId = projectType.id;
    const projRes = await request(app).patch("/api/tickets/t-er").send({ quotedPriceCents: 50000 });
    expect(projRes.status).toBe(200);
    expect(ticket.quotedPriceCents).toBe(50000);
  });

  it("leaves Project and Invoice tickets unaffected by estimate status guards", async () => {
    currentType = projectType;
    ticket.ticketTypeId = projectType.id;
    ticket.currentStatusId = "new";
    const projRes = await request(app).patch("/api/tickets/t-er").send({ currentStatusId: "ready_to_schedule" });
    expect(projRes.status).toBe(200);

    currentType = invoiceType;
    ticket.ticketTypeId = invoiceType.id;
    mockedStorage.getTicketTypeStatuses.mockResolvedValue([
      { id: "pending_invoice", statusKey: "pending_invoice", name: "Pending Invoice", displayOrder: 0, isFinal: "false" },
      { id: "invoiced", statusKey: "invoiced", name: "Invoiced", displayOrder: 1, isFinal: "true" },
    ]);
    ticket.currentStatusId = "pending_invoice";
    const invRes = await request(app).patch("/api/tickets/t-er").send({ currentStatusId: "invoiced" });
    expect(invRes.status).toBe(200);
  });
});
