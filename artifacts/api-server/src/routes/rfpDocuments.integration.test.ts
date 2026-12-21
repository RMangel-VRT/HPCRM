import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import express from "express";
import request from "supertest";
import { transformSync } from "esbuild";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { companies, companyUsers, users, tickets, ticketTypes, ticketTypeStatuses, ticketTypeFields, ticketFieldValues, insertTicketSchema } from "@workspace/db";
import { db, pool } from "../db";
import { storage } from "../storage";
import { transactionalTicketPatch } from "../lib/ticketPatchTransaction";
import { guardTicketCustomerChange } from "../lib/guardedTicketEdit";
import { applyTicketStatus } from "../lib/ticketStatusChange";
import { applyVisitTicketEdit } from "../lib/visitTicketCompatibility";
import { applySchedulingTransition, assertSchedulingGate, assertSchedulingInitialStatus } from "../lib/schedulingTransition";
import { hasOpenTicketVisit, VisitError } from "../lib/visitLocks";
import { maintainScheduleBy } from "../lib/scheduleByMaintenance";
import { pickProvided } from "../lib/patchBody";
import { canSeeBilling, isBillingInvoiceAction } from "../lib/billing";
import { estimateDrivesStatus, findSeededStatus, isSeededStatus, isSeededTicketType } from "../shared/ticketCapabilities";
import { guardEstimateRequestStatus, EstimateStatusGuardError } from "../lib/estimateStatusGuard";
import { getBillingBehaviorForWorkType } from "../shared/workTypeCatalog";
import { assertNotParentCustomer } from "../utils/parentGuard";
import { signTicketDocumentUpload, ticketDocumentAdditions, appendTicketDocuments, supportsTicketDocuments } from "../lib/ticketDocumentUploads";
import { signTicketPhotoUpload, ticketPhotoAdditions } from "../lib/ticketPhotoUploads";
import { matchesCapturedCompany } from "../lib/capturedCompany";
import { relabelRfpResponseDue } from "../lib/rfpResponseDueLabel";
import { RFP_FIELDS_BY_STAGE } from "../lib/rfpWorkflowDefinitions";
import { TICKET_EDIT_REASONS } from "../../../../lib/db/src/ticketEditContracts";

const enabled = process.env.RFP_P1_DB_TEST === "1";
const companyId = randomUUID(), userId = randomUUID();
const source = readFileSync(new URL("./routes.ts", import.meta.url), "utf8");
const extract = (start: string, end: string) => {
  const at = source.indexOf(start);
  if (at < 0 || source.indexOf(end, at + 1) < 0) throw new Error("Route anchors changed");
  return source.slice(at, source.indexOf(end, at + 1));
};
const routeCode = transformSync([
  extract('  app.post("/api/tickets/document-upload-url",', '  app.post("/api/tickets",'),
  extract('  app.post("/api/tickets",', '  app.post("/api/tickets/batch",'),
  extract('  app.patch("/api/tickets/:id",', '  // Manual invoice ticket creation'),
].join("\n"), { loader: "ts", target: "es2022" }).code;
const acl = vi.fn().mockResolvedValue(undefined);
const path = "/objects/uploads/11111111-1111-4111-8111-111111111111";
const types = new Map<string, { id: string; status: string }>();
const scope = { companyId, userId };
const append = (overrides = {}) => [{ path, fileName: "Package.pdf", uploadToken: signTicketDocumentUpload(path, scope, "session"), ...overrides }];
const url = (id: string) => `/api/tickets/${id}`;
function http(options: { session?: string; user?: string; company?: string; role?: string; authenticated?: boolean } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => options.authenticated !== false) as typeof req.isAuthenticated;
    req.sessionID = options.session ?? "session";
    req.user = { id: options.user ?? userId, activeCompanyId: options.company ?? companyId, activeRole: options.role ?? "admin", accessRole: options.role ?? "admin", activeTags: [] } as unknown as Express.User;
    next();
  });
  const deps = {
    app, db, storage, transactionalTicketPatch, guardTicketCustomerChange, applyTicketStatus, applyVisitTicketEdit,
    applySchedulingTransition, assertSchedulingGate, assertSchedulingInitialStatus, hasOpenTicketVisit, maintainScheduleBy,
    pickProvided, canSeeBilling, isBillingInvoiceAction, findSeededStatus, isSeededStatus, isSeededTicketType, estimateDrivesStatus, guardEstimateRequestStatus, EstimateStatusGuardError,
    getBillingBehaviorForWorkType, assertNotParentCustomer, insertTicketSchema, TICKET_EDIT_REASONS, VisitError,
    signTicketDocumentUpload, ticketDocumentAdditions, appendTicketDocuments, supportsTicketDocuments,
    signTicketPhotoUpload, ticketPhotoAdditions, matchesCapturedCompany,
    ObjectStorageService: class {
      getObjectEntityUploadURL = async () => "https://upload.invalid";
      normalizeObjectEntityPath = () => path;
      trySetObjectEntityAclPolicy = acl;
    },
    ObjectAccessGroupType: { COMPANY_MEMBER: "company_member" }, ObjectPermission: { READ: "read" },
    notifyTicketAssignment: async () => {}, sendPushToUser: async () => {},
  };
  new Function(...Object.keys(deps), routeCode)(...Object.values(deps));
  return request(app);
}
async function makeTicket(key = "rfp_request") {
  const flow = types.get(key)!;
  return (await db.insert(tickets).values({
    companyId, createdById: userId, assignedToId: userId, title: "Disposable document ticket",
    ticketTypeId: flow.id, currentStatusId: flow.status, workType: key === "estimate_request" ? "estimate_request" : "admin",
    documents: ["/objects/old"], documentNames: ["Existing.pdf"],
  }).returning())[0];
}
describe.skipIf(!enabled)("RFP package requests on disposable PostgreSQL", () => {
  beforeAll(async () => {
    const target = new URL(process.env.DATABASE_URL!);
    if (target.hostname !== "127.0.0.1" || target.pathname !== "/rfp_p1_test") throw new Error("Requires disposable local rfp_p1_test");
    const identity = await db.execute(sql`SELECT current_database() AS name, current_setting('neon.endpoint_id', true) AS managed, inet_server_addr()::text AS address`);
    expect(identity.rows).toEqual([{ name: "rfp_p1_test", managed: null, address: "127.0.0.1/32" }]);
    await db.insert(companies).values({ id: companyId, name: "Disposable RFP company", slug: companyId });
    await db.insert(users).values({ id: userId, name: "Disposable office user", passwordHash: "not-a-login" });
    await db.insert(companyUsers).values({ companyId, userId, role: "admin" });
    for (const key of ["rfp_request", "estimate_request", "todo"] as const) {
      const [type] = await db.insert(ticketTypes).values({ companyId, name: `Renamed ${key}`, typeKey: key }).returning();
      const [status] = await db.insert(ticketTypeStatuses).values({ ticketTypeId: type.id, name: "Received", statusKey: "new", displayOrder: 0 }).returning();
      types.set(key, { id: type.id, status: status.id });
    }
  });
  beforeEach(() => acl.mockClear());
  afterAll(() => pool.end());
  it("issues document-scoped grants and refuses a stale captured company", async () => {
    expect((await http().post("/api/tickets/document-upload-url").set("X-Company-Id", "foreign")).status).toBe(409);
    const response = await http().post("/api/tickets/document-upload-url").set("X-Company-Id", companyId);
    expect(response.status).toBe(200);
    expect(ticketDocumentAdditions([{ path, fileName: "a.pdf", uploadToken: response.body.uploadToken }], scope, "session")).toEqual([{ path, fileName: "a.pdf" }]);
    expect((await http({ authenticated: false }).post("/api/tickets/document-upload-url")).status).toBe(401);
  });
  it.each(["rfp_request", "estimate_request"])("appends on %s, preserving existing files and idempotent retries", async key => {
    const ticket = await makeTicket(key);
    for (let i = 0; i < 2; i++) {
      const result = await http().patch(url(ticket.id)).set("X-Company-Id", companyId).send({ appendDocuments: append() });
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(result.body.documents).toEqual(["/objects/old", path]);
      expect(result.body.documentNames).toEqual(["Existing.pdf", "Package.pdf"]);
    }
    const [saved] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(saved.documents).toEqual(["/objects/old", path]);
  });
  it("serializes simultaneous additions under the existing ticket lock", async () => {
    const ticket = await makeTicket();
    const second = "/objects/uploads/22222222-2222-4222-8222-222222222222";
    const responses = await Promise.all([path, second].map(p => http().patch(url(ticket.id)).send({
      appendDocuments: append({ path: p, fileName: `${p.slice(-4)}.pdf`, uploadToken: signTicketDocumentUpload(p, scope, "session") }),
    })));
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    const [saved] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(saved.documents).toHaveLength(3);
    expect(new Set(saved.documents)).toEqual(new Set(["/objects/old", path, second]));
    expect(saved.documentNames).toHaveLength(3);
  });
  it("rejects To-Do attachments, replacement conflicts and non-office edits before ACL changes", async () => {
    const todo = await makeTicket("todo"), rfp = await makeTicket();
    expect((await http().patch(url(todo.id)).send({ appendDocuments: append() })).status).toBe(422);
    expect((await http().patch(url(rfp.id)).send({ appendDocuments: append(), documents: [] })).status).toBe(400);
    expect((await http().patch(url(rfp.id)).send({ appendDocuments: append(), documentNames: [] })).status).toBe(400);
    expect((await http({ role: "field_manager" }).patch(url(rfp.id)).send({ appendDocuments: append() })).status).toBe(403);
    expect(acl).not.toHaveBeenCalled();
  });
  it("refuses foreign session/company/user/expired grants and validates the whole batch before any ACL", async () => {
    const ticket = await makeTicket();
    const invalidTokens = [
      signTicketDocumentUpload(path, scope, "another-session"),
      signTicketDocumentUpload(path, { ...scope, companyId: "foreign" }, "session"),
      signTicketDocumentUpload(path, { ...scope, userId: "foreign" }, "session"),
      signTicketDocumentUpload(path, scope, "session", Date.now() - 3_600_001),
      signTicketPhotoUpload(path, scope, "session"),
    ];
    for (const uploadToken of invalidTokens) {
      const result = await http().patch(url(ticket.id)).send({ appendDocuments: [...append(), ...append({ uploadToken })] });
      expect(result.status).toBe(400);
    }
    expect((await http().patch(url(ticket.id)).set("X-Company-Id", "foreign").send({ appendDocuments: append() })).status).toBe(409);
    expect(acl).not.toHaveBeenCalled();
    const [saved] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(saved.documents).toEqual(["/objects/old"]);
    expect(saved.documentNames).toEqual(["Existing.pdf"]);
  });
  it("creates an admin-work RFP with documents and the existing Received answer only", async () => {
    const type = types.get("rfp_request")!;
    const [field] = await db.insert(ticketTypeFields).values({
      ticketTypeId: type.id, statusId: type.status, fieldKey: "proposal_due_date", fieldLabel: "Response due", fieldType: "date", displayOrder: 0,
    }).returning();
    const result = await http().post("/api/tickets").send({
      ticketTypeId: type.id, title: "Disposable RFP package", assignedToId: userId, workType: "admin",
      documents: [path], documentNames: ["Package.pdf"], initialFieldValues: { proposal_due_date: "2026-12-15" },
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body.documents).toEqual([path]);
    expect(result.body.documentNames).toEqual(["Package.pdf"]);
    expect(result.body.dueDate).toBeNull();
    const [answer] = await db.select().from(ticketFieldValues).where(eq(ticketFieldValues.ticketId, result.body.id));
    expect(answer.fieldId).toBe(field.id);
    expect(answer.value).toBe("2026-12-15");
  });
  it("relabels only keyed RFP fields with the exact old default and safely reruns", async () => {
    expect(RFP_FIELDS_BY_STAGE.new?.find(f => f.fieldKey === "proposal_due_date")?.fieldLabel).toBe("Response due");
    const values = [
      { ticketTypeId: types.get("rfp_request")!.id, fieldKey: "proposal_due_date", fieldLabel: "Proposal Due Date" },
      { ticketTypeId: types.get("rfp_request")!.id, fieldKey: "proposal_due_date", fieldLabel: "Custom deadline" },
      { ticketTypeId: types.get("estimate_request")!.id, fieldKey: "proposal_due_date", fieldLabel: "Proposal Due Date" },
      { ticketTypeId: types.get("rfp_request")!.id, fieldKey: "custom", fieldLabel: "Proposal Due Date" },
    ];
    const rows = await db.insert(ticketTypeFields).values(values.map(value => ({ ...value, fieldType: "date" as const, displayOrder: 0 }))).returning();
    await relabelRfpResponseDue();
    await relabelRfpResponseDue();
    for (const [i, row] of rows.entries()) {
      const [saved] = await db.select().from(ticketTypeFields).where(eq(ticketTypeFields.id, row.id));
      expect(saved.fieldLabel).toBe(i === 0 ? "Response due" : values[i].fieldLabel);
    }
  });
});
