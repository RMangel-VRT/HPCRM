// @vitest-environment node
import crypto from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { companies, customers, invoiceLines, invoices, settings, users } from "@workspace/db";
import { db } from "../db";
import { registerInvoiceRoutes } from "../routes/invoices";
import * as invoicePdfModule from "./invoicePdf";
import {
  countOutdatedIssuedInvoicePdfs,
  issuedInvoicePdfs,
  rebuildIssuedInvoicePdfs,
} from "./invoiceIssuedPdf";

const createdCompanyIds: string[] = [];

function buildApp(companyId: string, userId: string, role = "admin") {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).isAuthenticated = () => true;
    (req as any).user = {
      id: userId,
      activeCompanyId: companyId,
      activeRole: role,
      accessRole: role,
      billingAccess: true,
    };
    next();
  });
  registerInvoiceRoutes(app);
  return app;
}

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (createdCompanyIds.length > 0) {
    await db.delete(companies).where(inArray(companies.id, createdCompanyIds));
  }
});

describe("IC19: one-time admin rebuild of issued invoice PDFs to .v2.pdf", () => {
  it("rebuilds old issued PDFs preserving updated_at, old storage object, issue date, and totalCents after partial payment; reports taxNotZero; isolates failures; enforces admin RBAC", async () => {
    const companyId = `ic19-${crypto.randomUUID()}`;
    const userId = `ic19-u-${crypto.randomUUID()}`;
    createdCompanyIds.push(companyId);

    await db.insert(companies).values({ id: companyId, name: "IC19 Test Co", slug: companyId });
    await db.insert(users).values({ id: userId, name: "IC19 Admin", passwordHash: "not-a-login" });
    await db.insert(settings).values({
      companyId,
      companyName: "IC19 Test Co",
      featureFlags: JSON.stringify({ invoiceCenter: true }),
    });

    const [cust] = await db
      .insert(customers)
      .values({ companyId, name: "IC19 HOA", street: "100 Main", city: "Denver", state: "CO", zip: "80202" })
      .returning();

    const oldUpdatedAt1 = new Date("2026-11-10T18:00:00Z");
    const oldUpdatedAt2 = new Date("2026-11-11T18:00:00Z");
    const issuedAt1 = new Date("2026-11-05T19:00:00Z"); // 2026-11-05 in America/Denver
    const issuedAt2 = new Date("2026-11-06T19:00:00Z");

    const oldKey1 = `invoices/${companyId}/PR-1001/r0.pdf`;
    const oldKey2 = `invoices/${companyId}/PR-1002/r0.pdf`;

    const [inv1, inv2] = await db
      .insert(invoices)
      .values([
        {
          companyId,
          customerId: cust.id,
          invoicePrefix: "PR",
          invoiceSeq: 1001,
          revision: 0,
          status: "issued",
          kind: "standalone",
          title: "Fall planting",
          subtotalCents: 100000,
          taxCents: 0,
          totalCents: 100000,
          balanceCents: 25000, // Partially paid! Re-made PDF must still show totalCents ($1,000.00), not balanceCents ($250.00)
          dueDate: "2026-12-05",
          issuedAt: issuedAt1,
          pdfObjectKey: oldKey1,
          updatedAt: oldUpdatedAt1,
        },
        {
          companyId,
          customerId: cust.id,
          invoicePrefix: "PR",
          invoiceSeq: 1002,
          revision: 0,
          status: "issued",
          kind: "standalone",
          title: "Taxed legacy invoice",
          subtotalCents: 50000,
          taxCents: 4000, // Stored tax > 0 -> must appear in taxNotZero
          totalCents: 54000,
          balanceCents: 54000,
          dueDate: "2026-12-06",
          issuedAt: issuedAt2,
          pdfObjectKey: oldKey2,
          updatedAt: oldUpdatedAt2,
        },
      ])
      .returning();

    await db.insert(invoiceLines).values([
      {
        companyId,
        invoiceId: inv1.id,
        category: "plants",
        description: "Blue Spruce",
        quantity: "1.00",
        unit: "ea",
        rateCents: 100000,
        amountCents: 100000,
        sourceType: "manual",
        displayOrder: 0,
      },
      {
        companyId,
        invoiceId: inv2.id,
        category: "plants",
        description: "Pine",
        quantity: "1.00",
        unit: "ea",
        rateCents: 50000,
        amountCents: 50000,
        sourceType: "manual",
        displayOrder: 0,
      },
    ]);

    // In-memory object storage mock
    const store = new Map<string, Buffer>([
      [oldKey1, Buffer.from("OLD-PDF-1")],
      [oldKey2, Buffer.from("OLD-PDF-2")],
    ]);
    vi.spyOn(issuedInvoicePdfs, "read").mockImplementation(async key => store.get(key) ?? null);
    vi.spyOn(issuedInvoicePdfs, "save").mockImplementation(async (key, buf) => {
      store.set(key, buf);
    });

    const renderedModels: invoicePdfModule.InvoiceDocumentModel[] = [];
    let failSecond = true;
    vi.spyOn(invoicePdfModule, "renderInvoiceDocument").mockImplementation(async model => {
      if (failSecond && model.number === "PR-1002") {
        throw new Error("Simulated Chromium hiccup");
      }
      renderedModels.push(model);
      return Buffer.from(`V2-PDF:${model.number}:${model.documentDate}:${model.balanceCents}`);
    });

    // Non-admin gets 403
    const officeApp = buildApp(companyId, userId, "office");
    const forbiddenRes = await request(officeApp).post("/api/invoices/admin/rebuild-issued-pdfs").send({});
    expect(forbiddenRes.status).toBe(403);

    // Status shows 2 remaining
    const adminApp = buildApp(companyId, userId, "admin");
    const status1 = await request(adminApp).get("/api/invoices/admin/rebuild-issued-pdfs/status");
    expect(status1.status).toBe(200);
    expect(status1.body.remaining).toBe(2);

    // Run 1: PR-1001 succeeds, PR-1002 fails -> failure on PR-1002 does NOT stop PR-1001!
    const run1 = await request(adminApp).post("/api/invoices/admin/rebuild-issued-pdfs").send({ limit: 20 });
    expect(run1.status, JSON.stringify(run1.body)).toBe(200);
    expect(run1.body.rebuilt).toBe(1);
    expect(run1.body.failed).toEqual([{ number: "PR-1002", error: "Simulated Chromium hiccup" }]);
    expect(run1.body.remaining).toBe(1);
    expect(run1.body.taxNotZero).toEqual([]);

    // Verify PR-1001 got .v2.pdf key, preserved updated_at, kept old object readable, used issue date and totalCents!
    const [inv1After] = await db.select().from(invoices).where(eq(invoices.id, inv1.id));
    expect(inv1After.pdfObjectKey).toBe(`invoices/${companyId}/PR-1001/r0.v2.pdf`);
    expect(inv1After.updatedAt.toISOString()).toBe(oldUpdatedAt1.toISOString());
    expect(store.get(oldKey1)?.toString()).toBe("OLD-PDF-1");
    expect(store.get(inv1After.pdfObjectKey!)?.toString()).toBe("V2-PDF:PR-1001:2026-11-05:100000");
    expect(renderedModels[0].documentDate).toBe("2026-11-05");
    expect(renderedModels[0].balanceCents).toBe(100000);

    // Run 2: allow PR-1002 to succeed -> rebuilt 1, remaining 0, taxNotZero includes PR-1002
    failSecond = false;
    const run2 = await rebuildIssuedInvoicePdfs(companyId, { limit: 20 });
    expect(run2.rebuilt).toBe(1);
    expect(run2.failed).toEqual([]);
    expect(run2.remaining).toBe(0);
    expect(run2.taxNotZero).toEqual(["PR-1002"]);

    // Run 3 (idempotent): running again rebuilds nothing!
    const run3 = await rebuildIssuedInvoicePdfs(companyId, { limit: 20 });
    expect(run3.rebuilt).toBe(0);
    expect(run3.remaining).toBe(0);
    expect(await countOutdatedIssuedInvoicePdfs(companyId)).toBe(0);
  }, 30_000);
});
