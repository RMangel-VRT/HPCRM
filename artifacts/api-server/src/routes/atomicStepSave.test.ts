// @vitest-environment node
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertTicketSchema, insertTicketFieldValueSchema } from "@workspace/db";
import { pickProvided } from "../lib/patchBody";
import { computeScheduleBy } from "../lib/scheduleBy";
import { maintainScheduleBy } from "../lib/scheduleByMaintenance";
import { notifyTicketAssignment } from "../lib/ticketAssignmentNotification";
import { maybeAutoCreateInvoiceOnRfb } from "../lib/rfbInvoiceAutoCreate";
import { canSeeBilling, isBillingInvoiceAction } from "../lib/billing";
import { dueDateExtendedToFuture as wasDueDateExtendedToFuture } from "../lib/dueDateDismissal";
import * as capabilities from "../shared/ticketCapabilities";
import { guardEstimateRequestStatus, EstimateStatusGuardError } from "../lib/estimateStatusGuard";
import { applySchedulingTransition, assertSchedulingGate, assertSchedulingInitialStatus, isSchedulingGateType } from "../lib/schedulingTransition";
import { VisitError } from "../lib/visitLocks";
import { applyTicketStatus } from "../lib/ticketStatusChange";
import { ContractCenterError } from "../lib/contractCenterService";
import { getBillingBehaviorForWorkType } from "../shared/workTypeCatalog";

const mockedStorage = vi.hoisted(() => ({}));
vi.mock("../storage", () => ({ storage: mockedStorage }));
vi.mock("../db", () => ({ db: {}, inTransaction: (_tx: unknown, fn: () => unknown) => fn() }));
vi.mock("../auth", () => ({ setupAuth: vi.fn(), hashPassword: vi.fn() }));

const source = readFileSync(new URL("./routes.ts", import.meta.url), "utf8");
const start = source.indexOf('  app.post("/api/tickets",');
const end = source.indexOf("  // Manual invoice ticket creation", start);
if (start < 0 || end < 0) throw new Error("Ticket mutation registration block not found");

const mount = new Function("deps", `
  const guardTicketCustomerChange = deps.guardTicketCustomerChange;
  const isInvoiceCenterEnabled = async () => false;
  const acceptedJobEstimate = async () => null;
  const createDraftFromJob = async () => null;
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
  ${transformSync(source.slice(start, end), { loader: "ts", target: "es2022" }).code}
`);

describe("PATCH /api/tickets/:id atomic fieldValues", () => {
  const storage: Record<string, ReturnType<typeof vi.fn>> = mockedStorage;
  const taskType = { id: "task", name: "Task", typeKey: "task" };
  const statuses = ["new", "ready_to_schedule", "scheduled", "work_completed", "ready_for_billing", "closed_won"]
    .map((statusKey, displayOrder) => ({
      id: statusKey,
      statusKey,
      name: statusKey,
      displayOrder,
      isFinal: statusKey === "closed_won" ? "true" : "false",
    }));
  let app: ReturnType<typeof express>;
  let ticket: any;
  let storedFields: Array<{ fieldId: string; value: string }>;

  beforeEach(() => {
    vi.clearAllMocks();
    storedFields = [];
    ticket = {
      id: "t-1",
      companyId: "company-1",
      title: "Spring cleanup",
      ticketTypeId: "task",
      currentStatusId: "work_completed",
      workType: "extra_work",
      billingBehavior: "invoice_required",
      assignedToId: "u-1",
      customerId: null,
      priority: "normal",
      createdAt: new Date("2026-12-01T12:00:00Z"),
      scheduleBy: null,
      acceptedAt: null,
    };

    storage.getTicketById = vi.fn(async () => ticket);
    storage.getTicketTypeById = vi.fn(async () => taskType);
    storage.getTicketTypeStatuses = vi.fn(async () => statuses);
    storage.getTicketTypeFields = vi.fn(async () => [
      { id: "f-date", statusId: "work_completed", fieldKey: "completion_date", fieldType: "date" },
      { id: "f-hours", statusId: "work_completed", fieldKey: "actual_hours", fieldType: "number" },
    ]);
    storage.upsertTicketFieldValue = vi.fn(async (fv: any) => {
      storedFields.push({ fieldId: fv.fieldId, value: fv.value });
      return fv;
    });
    storage.updateTicket = vi.fn(async (_id: string, _companyId: string, updates: any) => {
      ticket = { ...ticket, ...updates };
      return ticket;
    });
    storage.createTicketStatusHistory = vi.fn().mockResolvedValue({});
    storage.createNotification = vi.fn().mockResolvedValue({});
    storage.dismissDueDateNotificationsForTicket = vi.fn().mockResolvedValue({});
    storage.getTicketLinks = vi.fn().mockResolvedValue([]);
    storage.getTicketLinksByTicketId = vi.fn().mockResolvedValue([]);
    storage.getTickets = vi.fn().mockResolvedValue([]);
    storage.getTicketComments = vi.fn().mockResolvedValue([]);
    storage.createTicket = vi.fn(async (data: any) => ({ ...data, id: "created" }));
    storage.createTicketLink = vi.fn(async (data: any) => ({ ...data, id: "link" }));
    storage.getUserById = vi.fn().mockResolvedValue({ id: "u-1", name: "Admin" });
    storage.getCompanyUsers = vi.fn().mockResolvedValue([]);
    storage.getCompanyUsersByCompanyId = vi.fn().mockResolvedValue([{ userId: "u-1", role: "admin" }]);
    storage.getCustomerById = vi.fn().mockResolvedValue({ name: "Customer" });

    app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.isAuthenticated = () => true;
      req.user = {
        id: "u-1",
        name: "Admin",
        activeCompanyId: "company-1",
        activeRole: "admin",
        accessRole: "admin",
        activeTags: ["billing"],
      };
      next();
    });

    mount({
      app,
      storage,
      guardEstimateRequestStatus,
      EstimateStatusGuardError,
      ensureTaskTicketType: vi.fn(),
      ensureInvoiceTicketType: vi.fn(),
      insertTicketSchema,
      insertTicketFieldValueSchema,
      pickProvided,
      computeScheduleBy,
      maintainScheduleBy,
      notifyTicketAssignment,
      maybeAutoCreateInvoiceOnRfb,
      ...capabilities,
      canSeeBilling,
      isBillingInvoiceAction,
      propagateInvoiceCompletion: vi.fn(),
      wasDueDateExtendedToFuture,
      assertNotParentCustomer: vi.fn(async () => false),
      sendPushToUser: vi.fn(),
      APPROVED_BILLING_STATUS_KEYS: new Set(["ready_for_billing", "invoicing", "closed_won"]),
      db: {
        execute: vi.fn(async () => ({ rows: [] })),
        select: vi.fn(() => ({
          from: () => ({
            where: () => ({
              orderBy: () => ({
                for: async () => [{ id: ticket.id, ticketTypeId: ticket.ticketTypeId, currentStatusId: ticket.currentStatusId }],
              }),
            }),
          }),
        })),
      },
      transactionalTicketPatch: (fn: any) => fn,
      applyVisitTicketEdit: vi.fn(),
      applySchedulingTransition,
      applyTicketStatus,
      ContractCenterError,
      guardManualRfpStatus: vi.fn(async () => null),
      assertSchedulingGate,
      assertSchedulingInitialStatus,
      isSchedulingGateType,
      hasOpenTicketVisit: vi.fn(async () => false),
      VisitError,
      guardTicketCustomerChange: vi.fn(async () => null),
      getBillingBehaviorForWorkType,
    });
  });

  it("writes all fieldValues and applies the status transition in one atomic PATCH", async () => {
    const res = await request(app)
      .patch("/api/tickets/t-1")
      .send({
        currentStatusId: "ready_for_billing",
        fieldValues: [
          { fieldId: "f-date", value: "2026-12-06" },
          { fieldId: "f-hours", value: "4.5" },
        ],
      });

    expect(res.status, res.text).toBe(200);
    expect(storedFields).toEqual([
      { fieldId: "f-date", value: "2026-12-06" },
      { fieldId: "f-hours", value: "4.5" },
    ]);
    expect(storage.updateTicket).toHaveBeenCalledTimes(1);
    expect(storage.updateTicket.mock.calls[0][0]).toBe("t-1");
    expect(storage.updateTicket.mock.calls[0][2]).toMatchObject({ currentStatusId: "ready_for_billing" });
  });

  it("rejects the entire PATCH and writes nothing if any fieldId does not belong to the ticket type", async () => {
    const res = await request(app)
      .patch("/api/tickets/t-1")
      .send({
        currentStatusId: "ready_for_billing",
        fieldValues: [
          { fieldId: "f-date", value: "2026-12-06" },
          { fieldId: "f-foreign", value: "bad" },
        ],
      });

    expect(res.status).toBe(400);
    expect(storage.upsertTicketFieldValue).not.toHaveBeenCalled();
    expect(storage.updateTicket).not.toHaveBeenCalled();
    expect(ticket.currentStatusId).toBe("work_completed");
  });

  it("rejects non-array fieldValues with 400 and writes nothing", async () => {
    const res = await request(app)
      .patch("/api/tickets/t-1")
      .send({
        currentStatusId: "ready_for_billing",
        fieldValues: "not-an-array",
      });

    expect(res.status).toBe(400);
    expect(storage.upsertTicketFieldValue).not.toHaveBeenCalled();
    expect(storage.updateTicket).not.toHaveBeenCalled();
  });
});
