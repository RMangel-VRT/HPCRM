import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agreementTerms, customerDocuments, customers, termDocuments, termStatusHistory } from "@workspace/db";
import { db, pool } from "../db";
import { ObjectStorageService } from "../objectStorage";
import { createNonRenewalFixture, removeNonRenewalFixture, resetNonRenewalFixture } from "./contractNonRenewalFixture";
import { registerContractCenterRoutes } from "../routes/contractCenter";

const enabled = process.env.CONTRACT_INTEGRITY_DB_TEST === "1" && process.env.NODE_ENV !== "production";

describe.skipIf(!enabled)("CI5 real development database contract document removal", { timeout: 60000 }, () => {
  let f: Awaited<ReturnType<typeof createNonRenewalFixture>>;
  let other: Awaited<ReturnType<typeof createNonRenewalFixture>> | null = null;
  let app: express.Express;
  let role = "admin";
  let requestCompany: string;
  let deletePrivatePathSpy: ReturnType<typeof vi.spyOn>;
  const base = "/api/contract-center";
  const pattern = [
    { component: "Contract", months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 10000 })) },
  ];

  const create = (dates = { startDate: "2026-03-01", endDate: "2026-11-30", seasonLabel: "2026" }, extra = {}) =>
    request(app).post(`${base}/contracts`).send({
      customerId: f.customerId, separateReason: "CI5 fixture",
      line: "landscape", form: "ours", term: dates, payments: pattern, rates: [], scope: [], ...extra,
    });

  const removeDoc = (docId: string, reason = "Uploaded to wrong season") =>
    request(app).delete(`${base}/documents/${docId}`).set("X-Company-Id", requestCompany).send({ reason });

  const deleteSeasonReq = (termId: string, reason = "Customer did not renew") =>
    request(app).delete(`${base}/terms/${termId}`).set("X-Company-Id", requestCompany).send({ reason });

  beforeEach(async () => {
    f = await createNonRenewalFixture();
    await resetNonRenewalFixture(f.companyId, f.customerId);
    other = null;
    requestCompany = f.companyId;
    role = "admin";
    deletePrivatePathSpy = vi.spyOn(ObjectStorageService.prototype, "deletePrivatePath").mockResolvedValue(undefined);
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      Object.assign(req, {
        isAuthenticated: () => true,
        user: {
          id: f.userId, activeCompanyId: f.companyId,
          accessRole: role, activeRole: role, activeTags: [], isSuperAdminBool: false,
        },
      });
      next();
    });
    registerContractCenterRoutes(app);
  }, 30000);

  afterEach(async () => {
    vi.restoreAllMocks();
    if (other) await removeNonRenewalFixture(other.companyId, other.userId);
    if (f) await removeNonRenewalFixture(f.companyId, f.userId);
  }, 30000);

  afterAll(async () => { await pool.end(); });

  it("deletes the row, writes the history note, and deletes an unshared stored file (for office too)", async () => {
    const c = await create();
    expect(c.status).toBe(201);
    const termId = c.body.terms[0].id;
    const [doc] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId, kind: "their_form", version: 2,
      filename: "wadsworth-2026.pdf", mimeType: "application/pdf", fileSize: 1234,
      storageObjectPath: "/objects/uploads/ci5-unshared.pdf", uploadedBy: f.userId,
    }).returning();

    role = "office";
    const res = await removeDoc(doc.id, "  Wrong file uploaded  ");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ removedDocumentId: doc.id, termId, agreementId: c.body.id });

    expect(await db.select().from(termDocuments).where(eq(termDocuments.id, doc.id))).toHaveLength(0);
    const hist = await db.select().from(termStatusHistory).where(eq(termStatusHistory.termId, termId));
    expect(hist.some(h => h.note === "Removed document wadsworth-2026.pdf (their_form, v2): Wrong file uploaded")).toBe(true);
    expect(deletePrivatePathSpy).toHaveBeenCalledTimes(1);
    expect(deletePrivatePathSpy).toHaveBeenCalledWith("uploads/ci5-unshared.pdf");
  });

  it("keeps the stored file when another term_documents row or customer_documents row uses the same path", async () => {
    const c = await create();
    const termId = c.body.terms[0].id;

    // 1. Shared with another term_documents row
    const [docA] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId, kind: "other", version: 1,
      filename: "shared-term-a.pdf", mimeType: "application/pdf", fileSize: 100,
      storageObjectPath: "/objects/uploads/ci5-shared-term.pdf", uploadedBy: f.userId,
    }).returning();
    const [docB] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId, kind: "other", version: 2,
      filename: "shared-term-b.pdf", mimeType: "application/pdf", fileSize: 100,
      storageObjectPath: "/objects/uploads/ci5-shared-term.pdf", uploadedBy: f.userId,
    }).returning();

    const resA = await removeDoc(docA.id, "Removing duplicate term reference");
    expect(resA.status).toBe(200);
    expect(deletePrivatePathSpy).not.toHaveBeenCalled();

    // Removing the second (last) reference deletes the file
    const resB = await removeDoc(docB.id, "Removing last term reference");
    expect(resB.status).toBe(200);
    expect(deletePrivatePathSpy).toHaveBeenCalledTimes(1);
    expect(deletePrivatePathSpy).toHaveBeenCalledWith("uploads/ci5-shared-term.pdf");
    deletePrivatePathSpy.mockClear();

    // 2. Shared with a customer_documents row
    const sharedPath = `/objects/map-documents/${f.companyId}/${f.customerId}/ci5-shared-cust.pdf`;
    const [docC] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId, kind: "signed", version: 1,
      filename: "shared-cust.pdf", mimeType: "application/pdf", fileSize: 200,
      storageObjectPath: sharedPath, uploadedBy: f.userId,
    }).returning();
    await db.insert(customerDocuments).values({
      companyId: f.companyId, customerId: f.customerId, name: "Customer copy",
      category: "other", filePath: sharedPath, fileType: "pdf",
      mimeType: "application/pdf", fileSize: 200, uploadedBy: f.userId,
    });

    const resC = await removeDoc(docC.id, "Removing contract copy shared with customer docs");
    expect(resC.status).toBe(200);
    expect(await db.select().from(termDocuments).where(eq(termDocuments.id, docC.id))).toHaveLength(0);
    expect(deletePrivatePathSpy).not.toHaveBeenCalled();
  });

  it("still returns 200 with the row gone when object storage deletion fails", async () => {
    const c = await create();
    const termId = c.body.terms[0].id;
    const [doc] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId, kind: "other", version: 1,
      filename: "storage-fail.pdf", mimeType: "application/pdf", fileSize: 50,
      storageObjectPath: "/objects/uploads/ci5-storage-fail.pdf", uploadedBy: f.userId,
    }).returning();

    deletePrivatePathSpy.mockRejectedValueOnce(new Error("GCS 503 unavailable"));
    const res = await removeDoc(doc.id, "Testing storage resilience");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await db.select().from(termDocuments).where(eq(termDocuments.id, doc.id))).toHaveLength(0);
    expect(deletePrivatePathSpy).toHaveBeenCalledTimes(1);
  });

  it("refuses field roles (403), company mismatch (409), invalid reason (400), and foreign-company docs (404)", async () => {
    const c = await create();
    const termId = c.body.terms[0].id;
    const [doc] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId, kind: "other", version: 1,
      filename: "guarded.pdf", mimeType: "application/pdf", fileSize: 50,
      storageObjectPath: "/objects/uploads/ci5-guarded.pdf", uploadedBy: f.userId,
    }).returning();

    // Field role -> 403
    role = "field";
    expect((await removeDoc(doc.id)).status).toBe(403);
    role = "admin";

    // Company mismatch -> 409
    requestCompany = "other-company-id";
    expect((await removeDoc(doc.id)).status).toBe(409);
    requestCompany = f.companyId;

    // Missing X-Company-Id -> 409
    expect((await request(app).delete(`${base}/documents/${doc.id}`).send({ reason: "Valid reason here" })).status).toBe(409);

    // Too-short reason -> 400
    expect((await removeDoc(doc.id, "no")).status).toBe(400);

    // Document from another company -> 404
    other = await createNonRenewalFixture();
    await resetNonRenewalFixture(other.companyId, other.customerId);
    const otherApp = express();
    otherApp.use(express.json());
    otherApp.use((req, _res, next) => {
      Object.assign(req, {
        isAuthenticated: () => true,
        user: {
          id: other!.userId, activeCompanyId: other!.companyId,
          accessRole: "admin", activeRole: "admin", activeTags: [], isSuperAdminBool: false,
        },
      });
      next();
    });
    registerContractCenterRoutes(otherApp);
    const otherCreate = await request(otherApp).post(`${base}/contracts`).send({
      customerId: other.customerId, separateReason: "CI5 other fixture",
      line: "landscape", form: "ours",
      term: { startDate: "2026-03-01", endDate: "2026-11-30", seasonLabel: "2026" },
      payments: pattern, rates: [], scope: [],
    });
    const [otherDoc] = await db.insert(termDocuments).values({
      companyId: other.companyId, termId: otherCreate.body.terms[0].id, kind: "other", version: 1,
      filename: "foreign.pdf", mimeType: "application/pdf", fileSize: 50,
      storageObjectPath: "/objects/uploads/ci5-foreign.pdf", uploadedBy: other.userId,
    }).returning();

    expect((await removeDoc(otherDoc.id)).status).toBe(404);
    expect(await db.select().from(termDocuments).where(eq(termDocuments.id, doc.id))).toHaveLength(1);
    expect(await db.select().from(termDocuments).where(eq(termDocuments.id, otherDoc.id))).toHaveLength(1);
    expect(deletePrivatePathSpy).not.toHaveBeenCalled();
  });

  it("removing a signed document leaves season status, customer activation, and other documents' versions untouched", async () => {
    const c = await create();
    const termId = c.body.terms[0].id;
    expect((await request(app).post(`${base}/terms/${termId}/status`).send({ to: "sent" })).status).toBe(200);
    expect((await request(app).post(`${base}/terms/${termId}/status`).send({ to: "signed" })).status).toBe(200);
    await db.update(customers).set({ status: "active" }).where(eq(customers.id, f.customerId));

    const [v1] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId, kind: "signed", version: 1,
      filename: "signed-v1.pdf", mimeType: "application/pdf", fileSize: 100,
      storageObjectPath: "/objects/uploads/ci5-signed-v1.pdf", uploadedBy: f.userId,
    }).returning();
    const [v2] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId, kind: "signed", version: 2,
      filename: "signed-v2.pdf", mimeType: "application/pdf", fileSize: 120,
      storageObjectPath: "/objects/uploads/ci5-signed-v2.pdf", uploadedBy: f.userId,
    }).returning();

    const res = await removeDoc(v1.id, "Superseded by corrected signed copy");
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const [termAfter] = await db.select().from(agreementTerms).where(eq(agreementTerms.id, termId));
    expect(termAfter.status).toBe("signed");
    const [custAfter] = await db.select().from(customers).where(eq(customers.id, f.customerId));
    expect(custAfter.status).toBe("active");
    const [v2After] = await db.select().from(termDocuments).where(eq(termDocuments.id, v2.id));
    expect(v2After.version).toBe(2);
  });

  it("end-to-end: cancelled season with stored doc refuses Delete season, removing doc unblocks Delete season", async () => {
    const c = await create({ startDate: "2025-03-01", endDate: "2026-02-28", seasonLabel: "2025–26" });
    const srcId = c.body.terms[0].id;
    expect((await request(app).post(`${base}/terms/${srcId}/status`).send({ to: "sent" })).status).toBe(200);
    expect((await request(app).post(`${base}/terms/${srcId}/status`).send({ to: "signed" })).status).toBe(200);

    const ren = await request(app).post(`${base}/contracts/${c.body.id}/renew`).send({ increasePct: 0, roundTo: "dollar" });
    expect(ren.status).toBe(201);
    const childId = ren.body.terms.find((t: { id: string }) => t.id !== srcId).id;
    await db.update(agreementTerms).set({ status: "cancelled" }).where(eq(agreementTerms.id, childId));

    const [doc] = await db.insert(termDocuments).values({
      companyId: f.companyId, termId: childId, kind: "their_form", version: 1,
      filename: "wadsworth-2026-27-renewal.pdf", mimeType: "application/pdf", fileSize: 300,
      storageObjectPath: "/objects/uploads/ci5-wadsworth.pdf", uploadedBy: f.userId,
    }).returning();

    // 1. Delete season refuses while document is stored
    const blocked = await deleteSeasonReq(childId, "Wadsworth did not renew");
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toMatch(/document/i);

    // 2. Remove the document
    const removed = await removeDoc(doc.id, "Customer did not renew 2026–27");
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(deletePrivatePathSpy).toHaveBeenCalledWith("uploads/ci5-wadsworth.pdf");

    // 3. Delete season now succeeds
    const deleted = await deleteSeasonReq(childId, "Wadsworth did not renew");
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.body).toMatchObject({ deletedTermId: childId, agreementId: c.body.id, auditTermId: srcId });
    expect(await db.select().from(agreementTerms).where(eq(agreementTerms.id, childId))).toHaveLength(0);
  });
});
