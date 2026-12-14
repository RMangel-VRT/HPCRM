import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import express from "express";
import request from "supertest";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  campaigns,
  campaignItems,
  companies,
  customers,
  invoiceEvents,
  invoiceLines,
  invoicePhotos,
  invoices,
  settings,
  snowBillingLines,
  snowEvents,
  ticketPhotos,
  tickets,
  ticketTypes,
  ticketTypeStatuses,
  users,
} from "@workspace/db";
import { db } from "../db";
import { ObjectNotFoundError, ObjectStorageService } from "../objectStorage";
import { registerInvoiceRoutes } from "../routes/invoices";
import { createDraftInvoice, reviseInvoice, setInvoiceStatus } from "./invoices";
import {
  attachInvoicePhoto,
  deleteInvoicePhoto,
  listInvoicePhotos,
  patchInvoicePhoto,
  registerInvoicePhoto,
  reorderInvoicePhotos,
  startInvoicePhotoUpload,
  type InvoicePhotoDeps,
  type SnowStormPhotoRecord,
} from "./invoicePhotos";
import type { InvoicePhotoGrant, InvoicePhotoObjects } from "./invoicePhotoStorage";
import { invoiceDocumentHtml } from "./documents/invoice";
import { buildInvoiceDocumentModel, loadInvoiceDocumentPhotos, renderInvoicePdf } from "./invoicePdf";
import { ensureIssuedInvoicePdf, issuedInvoicePdfs, readIssuedInvoicePdf } from "./invoiceIssuedPdf";
import { readInvoice } from "./invoiceReads";

const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "images");
const loadFixture = (name: string) => readFile(path.join(fixturesDir, name));

class MemoryInvoicePhotoObjects implements InvoicePhotoObjects {
  public staged = new Map<string, Buffer>();
  public stored = new Map<string, Buffer>();
  public removed: string[] = [];

  async start(id: string) {
    return { uploadUrl: `https://memory.test/invoice-photos/pending/${id}` };
  }
  async readUpload(grant: InvoicePhotoGrant) {
    const buf = this.staged.get(grant.id);
    if (!buf) throw new ObjectNotFoundError();
    return buf;
  }
  async readAccepted(objectPath: string) {
    const key = objectPath.startsWith("/objects/") ? objectPath.slice("/objects/".length) : objectPath;
    return this.stored.get(key) ?? null;
  }
  async save(relativePath: string, bytes: Buffer) {
    this.stored.set(relativePath, bytes);
  }
  async remove(relativePath: string) {
    this.removed.push(relativePath);
    this.stored.delete(relativePath);
    const pendingPrefix = "invoice-photos/pending/";
    if (relativePath.startsWith(pendingPrefix)) {
      this.staged.delete(relativePath.slice(pendingPrefix.length));
    }
  }
}

const companyA = `ic18-${randomUUID()}`;
const actorId = randomUUID();
const sessionId = `sess-${randomUUID()}`;

let customerId: string;
let ticketTypeId: string;
let ticketStatusId: string;
let ownTicketId: string;
let otherTicketId: string;
let pdfTicketId: string;
let ownTicketPhotoId: string;
let otherTicketPhotoId: string;
let pdfTicketPhotoId: string;
let campaignId: string;
let ownCampaignItemId: string;
let otherCampaignItemId: string;
let ownCampaignPhotoKey: string;
let otherCampaignPhotoKey: string;
let ownSnowEventId: string;
let otherSnowEventId: string;
let ownSnowBillingLineId: string;

const ticketPhotoStore = new Map<string, Buffer>();
const campaignPhotoStore = new Map<string, Buffer>();
const snowPhotoRecords = new Map<string, SnowStormPhotoRecord & { snowEventId: string; customerId: string }>();

let largeJpgBytes: Buffer;
let heicBytes: Buffer;
let pngBytes: Buffer;

function appFor(role: string | null = "admin", company = companyA) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => role !== null) as typeof req.isAuthenticated;
    req.user = { id: actorId, activeCompanyId: company, activeRole: role, accessRole: role } as unknown as Express.User;
    (req as unknown as { sessionID: string }).sessionID = sessionId;
    next();
  });
  registerInvoiceRoutes(app);
  return app;
}

beforeAll(async () => {
  process.env.SESSION_SECRET ||= "test-session-secret-ic18";
  largeJpgBytes = await loadFixture("sample-large.jpg");
  heicBytes = await loadFixture("sample.heic");
  pngBytes = await loadFixture("sample.png");

  await db.insert(companies).values({ id: companyA, name: "IC18 Test Co", slug: companyA });
  await db.insert(users).values({ id: actorId, name: "Billing Tester", passwordHash: "not-a-login" });
  await db.insert(settings).values({
    companyId: companyA,
    companyName: "IC18 Test Co",
    featureFlags: JSON.stringify({ invoiceCenter: true }),
  });

  const [cust] = await db.insert(customers).values({
    companyId: companyA,
    name: "IC18 Property HOA",
    street: "100 Alpine Way",
    city: "Denver",
    state: "CO",
    zip: "80202",
  }).returning();
  customerId = cust.id;

  const [tt] = await db.insert(ticketTypes).values({
    companyId: companyA,
    name: "Extra Work",
    slug: `extra-work-${randomUUID().slice(0, 8)}`,
  }).returning();
  ticketTypeId = tt.id;

  const [ts] = await db.insert(ticketTypeStatuses).values({
    ticketTypeId,
    name: "Ready to invoice",
    color: "#22c55e",
    displayOrder: 1,
  }).returning();
  ticketStatusId = ts.id;

  const [t1, t2, t3] = await db.insert(tickets).values([
    { companyId: companyA, customerId, ticketTypeId, currentStatusId: ticketStatusId, title: "Own Job", createdById: actorId },
    { companyId: companyA, customerId, ticketTypeId, currentStatusId: ticketStatusId, title: "Other Job", createdById: actorId },
    { companyId: companyA, customerId, ticketTypeId, currentStatusId: ticketStatusId, title: "PDF Job", createdById: actorId },
  ]).returning();
  ownTicketId = t1.id;
  otherTicketId = t2.id;
  pdfTicketId = t3.id;

  const ownTicketKey = `ticket-photos/${companyA}/${ownTicketId}/own.jpg`;
  const otherTicketKey = `ticket-photos/${companyA}/${otherTicketId}/other.jpg`;
  const pdfTicketKey = `ticket-photos/${companyA}/${pdfTicketId}/pdf.jpg`;
  ticketPhotoStore.set(ownTicketKey, largeJpgBytes);
  ticketPhotoStore.set(otherTicketKey, pngBytes);
  ticketPhotoStore.set(pdfTicketKey, largeJpgBytes);

  const [tp1, tp2, tp3] = await db.insert(ticketPhotos).values([
    { companyId: companyA, ticketId: ownTicketId, uploadedByUserId: actorId, storageKey: ownTicketKey, contentType: "image/jpeg", byteSize: largeJpgBytes.length },
    { companyId: companyA, ticketId: otherTicketId, uploadedByUserId: actorId, storageKey: otherTicketKey, contentType: "image/png", byteSize: pngBytes.length },
    { companyId: companyA, ticketId: pdfTicketId, uploadedByUserId: actorId, storageKey: pdfTicketKey, contentType: "image/jpeg", byteSize: largeJpgBytes.length },
  ]).returning();
  ownTicketPhotoId = tp1.id;
  otherTicketPhotoId = tp2.id;
  pdfTicketPhotoId = tp3.id;

  const [camp] = await db.insert(campaigns).values({
    companyId: companyA,
    title: "Fall Cleanups",
    category: "extra_billable",
    windowStart: "2026-10-01",
    windowEnd: "2026-11-30",
  }).returning();
  campaignId = camp.id;

  const ci1Id = randomUUID();
  const ci2Id = randomUUID();
  ownCampaignPhotoKey = `/bucket/private/extra-billable-photos/${companyA}/${ci1Id}/eb1.jpg`;
  otherCampaignPhotoKey = `/bucket/private/extra-billable-photos/${companyA}/${ci2Id}/eb2.jpg`;
  campaignPhotoStore.set(ownCampaignPhotoKey, pngBytes);
  campaignPhotoStore.set(otherCampaignPhotoKey, pngBytes);

  await db.insert(campaignItems).values([
    { id: ci1Id, companyId: companyA, campaignId, customerId, customerName: "IC18 Property HOA", photos: [ownCampaignPhotoKey] },
    { id: ci2Id, companyId: companyA, campaignId, customerId, customerName: "IC18 Property HOA", photos: [otherCampaignPhotoKey] },
  ]);
  ownCampaignItemId = ci1Id;
  otherCampaignItemId = ci2Id;

  const [se1, se2] = await db.insert(snowEvents).values([
    { companyId: companyA, eventName: "Dec 12 Storm", eventStartDateTime: new Date("2026-12-12T06:00:00Z"), snowRange: "2-4", createdByUserId: actorId },
    { companyId: companyA, eventName: "Dec 14 Storm", eventStartDateTime: new Date("2026-12-14T06:00:00Z"), snowRange: "4-6", createdByUserId: actorId },
  ]).returning();
  ownSnowEventId = se1.id;
  otherSnowEventId = se2.id;

  const [sbl] = await db.insert(snowBillingLines).values({
    companyId: companyA,
    snowEventId: ownSnowEventId,
    customerId,
    kind: "service",
    description: "Plowing",
    quantity: "1",
    unit: "EA",
    rateCents: 25000,
    included: true,
  }).returning();
  ownSnowBillingLineId = sbl.id;

  snowPhotoRecords.set("storm-photo-own", {
    id: "storm-photo-own",
    snowEventId: ownSnowEventId,
    customerId,
    storagePath: "/objects/invoice-photos/accepted/storm-own.jpg",
    takenAt: new Date("2026-12-12T08:00:00Z"),
    label: "Storm photo",
  });
  snowPhotoRecords.set("storm-photo-other", {
    id: "storm-photo-other",
    snowEventId: otherSnowEventId,
    customerId,
    storagePath: "/objects/invoice-photos/accepted/storm-other.jpg",
    takenAt: new Date("2026-12-14T08:00:00Z"),
    label: "Other storm photo",
  });
});

afterAll(async () => {
  await db.delete(companies).where(eq(companies.id, companyA));
  await db.delete(users).where(eq(users.id, actorId));
});

function makeDeps(objects: MemoryInvoicePhotoObjects): InvoicePhotoDeps {
  return {
    objects,
    readTicketPhotoBytes: async (key) => ticketPhotoStore.get(key) ?? null,
    readCampaignItemPhotoBytes: async (key) => campaignPhotoStore.get(key) ?? null,
    listSnowStormPhotos: async (_tx, _companyId, pairs) =>
      [...snowPhotoRecords.values()].filter((r) =>
        pairs.some((p) => p.snowEventId === r.snowEventId && p.customerId === r.customerId),
      ),
    readSnowStormPhoto: async (_tx, _companyId, photoId) => snowPhotoRecords.get(photoId) ?? null,
  };
}

describe("Invoice Center IC18: Invoice Photos", () => {
  it("enforces allowInvoicePhoto on ObjectStorageService.getObjectEntityFile", async () => {
    const store = new ObjectStorageService();
    await expect(store.getObjectEntityFile("/objects/invoice-photos/accepted/test.jpg")).rejects.toBeInstanceOf(
      ObjectNotFoundError,
    );
    await expect(store.getObjectEntityFile("/objects/invoice-photos/pending/abc")).rejects.toBeInstanceOf(
      ObjectNotFoundError,
    );
  });

  it("refuses field roles (403) and mutations on issued invoices (409)", async () => {
    const draft = await createDraftInvoice(companyA, actorId, {
      customerId,
      prefix: "PR",
      kind: "standalone",
      title: "Role & Status Test",
    });

    const fieldApp = appFor("field");
    const resField = await request(fieldApp)
      .post(`/api/invoices/${draft.id}/photos/upload-url`)
      .send({ filename: "a.jpg", fileSize: 100 });
    expect(resField.status).toBe(403);

    // Issue the invoice and verify 409 on photo mutations
    await db.transaction((tx) => setInvoiceStatus(tx, companyA, draft.id, "issued"));
    const adminApp = appFor("admin");
    const resIssuedUpload = await request(adminApp)
      .post(`/api/invoices/${draft.id}/photos/upload-url`)
      .send({ filename: "a.jpg", fileSize: 100 });
    expect(resIssuedUpload.status).toBe(409);

    const resIssuedAttach = await request(adminApp)
      .post(`/api/invoices/${draft.id}/photos/attach`)
      .send({ sourceType: "ticket_photo", sourceRef: ownTicketPhotoId });
    expect(resIssuedAttach.status).toBe(409);

    // GET on issued invoice still works read-only
    const resIssuedGet = await request(adminApp).get(`/api/invoices/${draft.id}/photos`);
    expect(resIssuedGet.status).toBe(200);
    expect(resIssuedGet.body.available).toEqual([]);
  });

  it("uploads (HEIC -> JPEG), attaches only own sources, enforces single memo placement, and deletes only uploads", async () => {
    const objects = new MemoryInvoicePhotoObjects();
    const deps = makeDeps(objects);

    const draft = await createDraftInvoice(companyA, actorId, {
      customerId,
      prefix: "PR",
      kind: "standalone",
      title: "Job + Campaign Invoice",
    });

    // Attach lines from ownTicketId and ownCampaignItemId
    await db.insert(invoiceLines).values([
      {
        companyId: companyA,
        invoiceId: draft.id,
        category: "landscape_labor",
        description: "Job line",
        unit: "hr",
        quantity: "2",
        rateCents: 10000,
        amountCents: 20000,
        sourceType: "ticket",
        sourceId: ownTicketId,
      },
      {
        companyId: companyA,
        invoiceId: draft.id,
        category: "landscape_materials",
        description: "Extra billable line",
        unit: "ea",
        quantity: "1",
        rateCents: 15000,
        amountCents: 15000,
        sourceType: "campaign_item",
        sourceId: ownCampaignItemId,
      },
    ]);

    // 1. Available lists only unattached photos from own sources
    const initial = await listInvoicePhotos(companyA, draft.id, deps);
    expect(initial.photos).toHaveLength(0);
    expect(initial.available.map((a) => `${a.sourceType}:${a.sourceRef}`).sort()).toEqual([
      `campaign_item_photo:${ownCampaignItemId}:${ownCampaignPhotoKey}`,
      `ticket_photo:${ownTicketPhotoId}`,
    ]);

    // 2. Upload HEIC via grant + register
    const grant = await startInvoicePhotoUpload(
      { companyId: companyA, invoiceId: draft.id, userId: actorId, sessionId },
      { filename: "iphone.heic", mimeType: "image/heic", fileSize: heicBytes.length },
      deps,
    );
    // Extract staged id from uploadUrl
    const stagedId = grant.uploadUrl.split("/").pop()!;
    objects.staged.set(stagedId, heicBytes);

    const afterUpload = await registerInvoicePhoto(
      { companyId: companyA, invoiceId: draft.id, userId: actorId, sessionId },
      { uploadToken: grant.uploadToken, caption: "Uploaded HEIC", placement: "memo" },
      deps,
    );
    expect(afterUpload.photos).toHaveLength(1);
    const uploadedPhoto = afterUpload.photos[0];
    expect(uploadedPhoto.sourceType).toBe("upload");
    expect(uploadedPhoto.placement).toBe("memo");
    expect(uploadedPhoto.caption).toBe("Uploaded HEIC");
    expect(objects.stored.size).toBe(1);

    // 3. Attach own ticket photo succeeds; another ticket's photo is refused (403)
    await expect(
      attachInvoicePhoto(companyA, actorId, draft.id, {
        sourceType: "ticket_photo",
        sourceRef: otherTicketPhotoId,
      }, deps),
    ).rejects.toMatchObject({ status: 403, error: "PHOTO_SOURCE_NOT_ON_INVOICE" });

    const afterTicket = await attachInvoicePhoto(
      companyA,
      actorId,
      draft.id,
      { sourceType: "ticket_photo", sourceRef: ownTicketPhotoId, caption: "From job" },
      deps,
    );
    expect(afterTicket.photos).toHaveLength(2);
    expect(afterTicket.available.map((a) => a.sourceType)).toEqual(["campaign_item_photo"]);

    // 4. Attach own campaign item photo succeeds; other campaign item refused (403)
    await expect(
      attachInvoicePhoto(companyA, actorId, draft.id, {
        sourceType: "campaign_item_photo",
        sourceRef: `${otherCampaignItemId}:${otherCampaignPhotoKey}`,
      }, deps),
    ).rejects.toMatchObject({ status: 403, error: "PHOTO_SOURCE_NOT_ON_INVOICE" });

    const afterCampaign = await attachInvoicePhoto(
      companyA,
      actorId,
      draft.id,
      {
        sourceType: "campaign_item_photo",
        sourceRef: `${ownCampaignItemId}:${ownCampaignPhotoKey}`,
        caption: "From extra work",
      },
      deps,
    );
    expect(afterCampaign.photos).toHaveLength(3);
    expect(afterCampaign.available).toHaveLength(0);

    // 5. Placement: setting a second photo to 'memo' moves the first to 'pages'
    const ticketAttached = afterCampaign.photos.find((p) => p.sourceType === "ticket_photo")!;
    const afterMemoSwap = await patchInvoicePhoto(
      companyA,
      actorId,
      draft.id,
      ticketAttached.id,
      { placement: "memo" },
      deps,
    );
    expect(afterMemoSwap.photos.filter((p) => p.placement === "memo").map((p) => p.id)).toEqual([
      ticketAttached.id,
    ]);
    expect(afterMemoSwap.photos.find((p) => p.id === uploadedPhoto.id)?.placement).toBe("pages");

    // 6. Reorder
    const reversed = [...afterMemoSwap.photos].reverse().map((p) => p.id);
    const afterReorder = await reorderInvoicePhotos(companyA, actorId, draft.id, reversed, deps);
    expect(afterReorder.photos.map((p) => p.id)).toEqual(reversed);

    // 7. Remove linked ticket photo leaves ticket_photos row intact
    await deleteInvoicePhoto(companyA, actorId, draft.id, ticketAttached.id, deps);
    const [stillThere] = await db.select().from(ticketPhotos).where(eq(ticketPhotos.id, ownTicketPhotoId));
    expect(stillThere).toBeDefined();

    // 8. Remove uploaded photo deletes its object from storage
    const uploadRelPath = uploadedPhoto.sourceRef.slice("/objects/".length);
    await deleteInvoicePhoto(companyA, actorId, draft.id, uploadedPhoto.id, deps);
    expect(objects.stored.has(uploadRelPath)).toBe(false);
    expect(objects.removed).toContain(uploadRelPath);

    // 9. Events logged
    const events = await db
      .select({ kind: invoiceEvents.kind })
      .from(invoiceEvents)
      .where(and(eq(invoiceEvents.companyId, companyA), eq(invoiceEvents.invoiceId, draft.id)));
    const kinds = new Set(events.map((e) => e.kind));
    expect(kinds.has("photo_added")).toBe(true);
    expect(kinds.has("photo_attached")).toBe(true);
    expect(kinds.has("photo_updated")).toBe(true);
    expect(kinds.has("photos_reordered")).toBe(true);
    expect(kinds.has("photo_removed")).toBe(true);
  }, 30_000);

  it("enforces storm photo source ownership for snow_billing_line invoices", async () => {
    const objects = new MemoryInvoicePhotoObjects();
    const deps = makeDeps(objects);
    const snowDraft = await createDraftInvoice(companyA, actorId, {
      customerId,
      prefix: "SN",
      kind: "standalone",
      title: "Snow Storm Invoice",
    });
    await db.insert(invoiceLines).values({
      companyId: companyA,
      invoiceId: snowDraft.id,
      category: "snow_services",
      description: "Plowing",
      unit: "EA",
      quantity: "1",
      rateCents: 25000,
      amountCents: 25000,
      sourceType: "snow_billing_line",
      sourceId: ownSnowBillingLineId,
    });

    const listed = await listInvoicePhotos(companyA, snowDraft.id, deps);
    expect(listed.available.map((a) => a.sourceRef)).toEqual(["storm-photo-own"]);

    await expect(
      attachInvoicePhoto(companyA, actorId, snowDraft.id, {
        sourceType: "snow_storm_photo",
        sourceRef: "storm-photo-other",
      }, deps),
    ).rejects.toMatchObject({ status: 403, error: "PHOTO_SOURCE_NOT_ON_INVOICE" });

    const attached = await attachInvoicePhoto(
      companyA,
      actorId,
      snowDraft.id,
      { sourceType: "snow_storm_photo", sourceRef: "storm-photo-own" },
      deps,
    );
    expect(attached.photos).toHaveLength(1);
    expect(attached.photos[0].sourceType).toBe("snow_storm_photo");
  });

  it("renders non-photo invoices identically, embeds memo + 2-per-page photos <= 900px, skips missing sources, freezes issued PDFs, and copies photos on revision", async () => {
    const objects = new MemoryInvoicePhotoObjects();
    const deps = makeDeps(objects);

    const draft = await createDraftInvoice(companyA, actorId, {
      customerId,
      prefix: "PR",
      kind: "standalone",
      title: "PDF Photo Verification",
      memo: "Summary text for page 1",
    });
    await db.insert(invoiceLines).values({
      companyId: companyA,
      invoiceId: draft.id,
      category: "landscape_labor",
      description: "Crew labor",
      unit: "hr",
      quantity: "4",
      rateCents: 9500,
      amountCents: 38000,
      sourceType: "ticket",
      sourceId: pdfTicketId,
    });

    // Non-photo invoice HTML has no photo CSS, no memo-with-photo, no photo pages
    const detailBefore = await readInvoice(companyA, draft.id);
    const modelNoPhotos = buildInvoiceDocumentModel(
      detailBefore,
      { companyName: "IC18 Test Co", customerName: "IC18 Property HOA", customerAddress: "100 Alpine Way" },
      "2026-12-14",
    );
    const htmlNoPhotos = invoiceDocumentHtml(modelNoPhotos);
    expect(htmlNoPhotos).not.toContain("memo-with-photo");
    expect(htmlNoPhotos).not.toContain("estimate-photo-page");

    // Upload 3 photos (1 memo + 2 pages) and attach 1 ticket photo (3rd page photo -> 2 Photos pages!)
    for (const [i, placement] of (["memo", "pages", "pages"] as const).entries()) {
      const grant = await startInvoicePhotoUpload(
        { companyId: companyA, invoiceId: draft.id, userId: actorId, sessionId },
        { filename: `photo-${i}.jpg`, fileSize: largeJpgBytes.length },
        deps,
      );
      objects.staged.set(grant.uploadUrl.split("/").pop()!, largeJpgBytes);
      await registerInvoicePhoto(
        { companyId: companyA, invoiceId: draft.id, userId: actorId, sessionId },
        { uploadToken: grant.uploadToken, caption: `Caption ${i + 1}`, placement },
        deps,
      );
    }
    await attachInvoicePhoto(
      companyA,
      actorId,
      draft.id,
      { sourceType: "ticket_photo", sourceRef: pdfTicketPhotoId, caption: "Ticket photo caption" },
      deps,
    );

    // Load PDF photos and verify every embedded image is <= 900px wide
    const loaded = await loadInvoiceDocumentPhotos(companyA, draft.id, deps);
    expect(loaded.missingPhotoCount).toBe(0);
    expect(loaded.memoPhoto).not.toBeNull();
    expect(loaded.pagePhotos).toHaveLength(3);

    for (const item of [loaded.memoPhoto!, ...loaded.pagePhotos]) {
      const b64 = item.dataUri.replace(/^data:image\/jpeg;base64,/, "");
      const meta = await sharp(Buffer.from(b64, "base64")).metadata();
      expect(meta.format).toBe("jpeg");
      expect(meta.width).toBeLessThanOrEqual(900);
    }

    // Verify HTML structure: memo-with-photo on page 1, and two Photos pages (2 + 1)
    const htmlWithPhotos = invoiceDocumentHtml({
      ...modelNoPhotos,
      memoPhoto: loaded.memoPhoto,
      pagePhotos: loaded.pagePhotos,
    });
    expect(htmlWithPhotos).toContain("memo-with-photo");
    expect(htmlWithPhotos).toContain("Caption 1");
    expect((htmlWithPhotos.match(/class="content estimate-photo-page"/g) ?? []).length).toBe(2);
    expect(htmlWithPhotos).toContain("<h2>Photos</h2>");
    expect(htmlWithPhotos).toContain("<h2>Photos (continued)</h2>");

    // Verify missing linked source is skipped with warning count without breaking render
    const savedTicketBytes = ticketPhotoStore.get(`ticket-photos/${companyA}/${pdfTicketId}/pdf.jpg`)!;
    ticketPhotoStore.delete(`ticket-photos/${companyA}/${pdfTicketId}/pdf.jpg`);
    const loadedMissing = await loadInvoiceDocumentPhotos(companyA, draft.id, deps);
    expect(loadedMissing.missingPhotoCount).toBe(1);
    expect(loadedMissing.pagePhotos).toHaveLength(2);
    ticketPhotoStore.set(`ticket-photos/${companyA}/${pdfTicketId}/pdf.jpg`, savedTicketBytes);

    // Render real draft PDF via Chromium
    const draftPdf = await renderInvoicePdf(companyA, draft.id, deps);
    expect(draftPdf.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(draftPdf.missingPhotoCount).toBe(0);

    // Issue invoice and freeze issued PDF (using in-memory stub for issuedInvoicePdfs)
    const frozenStore = new Map<string, Buffer>();
    const origRead = issuedInvoicePdfs.read;
    const origSave = issuedInvoicePdfs.save;
    issuedInvoicePdfs.read = async (k) => frozenStore.get(k) ?? null;
    issuedInvoicePdfs.save = async (k, buf) => { frozenStore.set(k, buf); };
    try {
      await db.transaction(async (tx) => {
        await setInvoiceStatus(tx, companyA, draft.id, "issued");
        await tx.update(invoices).set({
          qboInvoiceId: `qbo-${randomUUID()}`,
          billToSnapshot: { name: "IC18 Property HOA", address: "100 Alpine Way" },
          taxCents: 0,
          totalCents: 38000,
          balanceCents: 38000,
        }).where(eq(invoices.id, draft.id));
      });
      await ensureIssuedInvoicePdf(companyA, draft.id, deps);
      const issuedBefore = await readIssuedInvoicePdf(companyA, draft.id);
      expect(issuedBefore.buffer.subarray(0, 5).toString()).toBe("%PDF-");

      // Revise invoice -> copies all 4 photo links onto the new draft!
      const revision = await reviseInvoice(companyA, actorId, draft.id);
      const revPhotos = await listInvoicePhotos(companyA, revision.id, deps);
      expect(revPhotos.photos).toHaveLength(4);
      expect(revPhotos.photos.filter((p) => p.placement === "memo")).toHaveLength(1);

      // Removing a copied upload from the revision draft does NOT delete the storage object
      // because the issued predecessor still references it!
      const copiedUpload = revPhotos.photos.find((p) => p.sourceType === "upload")!;
      const relPath = copiedUpload.sourceRef.slice("/objects/".length);
      await deleteInvoicePhoto(companyA, actorId, revision.id, copiedUpload.id, deps);
      expect(objects.stored.has(relPath)).toBe(true);

      // Issued PDF remains frozen and unchanged
      const issuedAfter = await readIssuedInvoicePdf(companyA, draft.id);
      expect(issuedAfter.buffer.equals(issuedBefore.buffer)).toBe(true);
    } finally {
      issuedInvoicePdfs.read = origRead;
      issuedInvoicePdfs.save = origSave;
    }
  }, 60_000);
});
