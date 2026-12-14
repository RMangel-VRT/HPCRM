import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import express from "express";
import request from "supertest";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  companies,
  customers,
  invoicePhotos,
  invoices,
  snowBillingLines,
  snowEventAttachments,
  snowEventLog,
  snowEvents,
  snowRunStops,
  snowStormPhotos,
  users,
} from "@workspace/db";
import { db } from "../db";
import { ObjectNotFoundError, ObjectStorageService } from "../objectStorage";
import { registerSnowBillingRoutes } from "./snowBilling";
import * as snowStormPhotoStorage from "../services/snowStormPhotoStorage";
import type { SnowPhotoGrant, SnowPhotoObjects } from "../services/snowStormPhotoStorage";

const fixturesDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "services",
  "__fixtures__",
  "images",
);
const loadFixture = (name: string) => readFile(path.join(fixturesDir, name));

class MemorySnowStormPhotoObjects implements SnowPhotoObjects {
  public staged = new Map<string, Buffer>();
  public stored = new Map<string, Buffer>();
  public removed: string[] = [];

  async start(id: string) {
    return { uploadUrl: `https://memory.test/snow-photos/pending/${id}` };
  }
  async readUpload(grant: SnowPhotoGrant) {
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
    const pendingPrefix = "snow-photos/pending/";
    if (relativePath.startsWith(pendingPrefix)) {
      this.staged.delete(relativePath.slice(pendingPrefix.length));
    }
  }
}

const companyId = `sb5-co-${randomUUID()}`;
const actorId = randomUUID();
const sessionId = `sb5-sess-${randomUUID()}`;
const mem = new MemorySnowStormPhotoObjects();

let custA = "";
let custB = "";
let custCheck = "";
let custOutside = "";
let stormZeroId = "";
let stormMainId = "";
let heicBytes: Buffer;
let pngBytes: Buffer;
let jpgBytes: Buffer;

function appFor(role: string | null = "admin", activeTags: string[] = []) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => role !== null) as typeof req.isAuthenticated;
    req.user = role
      ? ({
          id: actorId,
          activeCompanyId: companyId,
          activeRole: role,
          accessRole: role,
          activeTags,
        } as unknown as Express.User)
      : undefined;
    (req as unknown as { sessionID: string }).sessionID = sessionId;
    next();
  });
  registerSnowBillingRoutes(app);
  return app;
}

async function uploadPhoto(
  app: express.Express,
  eventId: string,
  customerId: string,
  bytes: Buffer,
  originalFileName: string,
  contentType: string,
  caption?: string,
) {
  const grantRes = await request(app)
    .post(`/api/snow-events/${eventId}/photos/upload-url`)
    .send({ customerId, contentType, size: bytes.length, originalFileName });
  expect(grantRes.status).toBe(200);
  const { uploadUrl, uploadToken } = grantRes.body as { uploadUrl: string; uploadToken: string };
  const pendingId = uploadUrl.split("/").pop()!;
  mem.staged.set(pendingId, bytes);
  return request(app)
    .post(`/api/snow-events/${eventId}/photos`)
    .send({ uploadToken, originalFileName, ...(caption !== undefined ? { caption } : {}) });
}

beforeAll(async () => {
  process.env.SESSION_SECRET ||= "test-session-secret-sb5";
  const proto = snowStormPhotoStorage.PrivateSnowPhotoObjects.prototype;
  vi.spyOn(proto, "start").mockImplementation((id) => mem.start(id));
  vi.spyOn(proto, "readUpload").mockImplementation((grant) => mem.readUpload(grant));
  vi.spyOn(proto, "readAccepted").mockImplementation((p) => mem.readAccepted(p));
  vi.spyOn(proto, "save").mockImplementation((p, b) => mem.save(p, b));
  vi.spyOn(proto, "remove").mockImplementation((p) => mem.remove(p));
  heicBytes = await loadFixture("sample.heic");
  pngBytes = await loadFixture("sample.png");
  jpgBytes = await sharp({
    create: { width: 80, height: 60, channels: 3, background: { r: 120, g: 160, b: 220 } },
  }).jpeg().toBuffer();

  await db.insert(companies).values({ id: companyId, name: "SB5 Test Co", slug: companyId });
  await db.insert(users).values({
    id: actorId,
    email: `sb5-${actorId.slice(0, 8)}@test.local`,
    passwordHash: "x",
    name: "SB5 Tester",
  });

  const addr = { street: "100 Main St", city: "Loveland", state: "CO", zip: "80537" };
  const [cA, cB, cChk, cOut] = await db.insert(customers).values([
    { companyId, name: "Aspen Business Park", ...addr },
    { companyId, name: "Birch Medical Plaza", ...addr },
    { companyId, name: "Cedar Check Lot", ...addr },
    { companyId, name: "Outside Property", ...addr },
  ]).returning({ id: customers.id });
  custA = cA.id;
  custB = cB.id;
  custCheck = cChk.id;
  custOutside = cOut.id;

  const [evZero, evMain] = await db.insert(snowEvents).values([
    {
      companyId,
      eventName: "SB5 Zero Photo Storm",
      eventStartDateTime: new Date("2026-12-01T12:00:00Z"),
      snowRange: "3\"",
      status: "locked",
      createdByUserId: actorId,
    },
    {
      companyId,
      eventName: "SB5 Main Storm",
      eventStartDateTime: new Date("2026-12-02T12:00:00Z"),
      snowRange: "4\"",
      status: "running",
      createdByUserId: actorId,
    },
  ]).returning({ id: snowEvents.id });
  stormZeroId = evZero.id;
  stormMainId = evMain.id;

  // Stops on stormZero (custA only)
  await db.insert(snowRunStops).values({
    companyId,
    snowEventId: stormZeroId,
    customerId: custA,
    status: "done",
    enteredByOffice: true,
    sortOrder: 0,
    methods: ["plow"],
  });
  await db.insert(snowBillingLines).values({
    companyId,
    snowEventId: stormZeroId,
    customerId: custA,
    kind: "service",
    description: "Plowing",
    quantity: "2",
    unit: "HR",
    rateCents: 15000,
    included: true,
    sortOrder: 0,
  });

  // Stops + billing lines on stormMain (custA + custB serviced, custCheck check-only)
  await db.insert(snowRunStops).values([
    { companyId, snowEventId: stormMainId, customerId: custA, status: "done", enteredByOffice: true, sortOrder: 0, methods: ["plow"] },
    { companyId, snowEventId: stormMainId, customerId: custB, status: "done", enteredByOffice: true, sortOrder: 1, methods: ["plow"] },
  ]);
  await db.insert(snowBillingLines).values([
    {
      companyId,
      snowEventId: stormMainId,
      customerId: custA,
      kind: "service",
      description: "Plowing",
      quantity: "2",
      unit: "HR",
      rateCents: 15000,
      included: true,
      sortOrder: 0,
    },
    {
      companyId,
      snowEventId: stormMainId,
      customerId: custB,
      kind: "service",
      description: "Plowing",
      quantity: "1",
      unit: "HR",
      rateCents: 15000,
      included: true,
      sortOrder: 1,
    },
    {
      companyId,
      snowEventId: stormMainId,
      customerId: custCheck,
      kind: "check",
      description: "Accumulation check",
      quantity: "1",
      unit: "EA",
      rateCents: 6500,
      included: true,
      sortOrder: 2,
    },
  ]);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actorId));
});

describe("SB5 — Optional measurement photo per property", () => {
  it("runs a zero-photo storm through invoice creation with zero invoice_photos and no errors", async () => {
    const app = appFor("admin");
    const listRes = await request(app).get(`/api/snow-events/${stormZeroId}/photos`);
    expect(listRes.status).toBe(200);
    expect(listRes.body).toEqual([]);

    const invRes = await request(app).post(`/api/snow-events/${stormZeroId}/invoices`).send({});
    expect(invRes.status).toBe(201);
    expect(invRes.body.created).toBe(1);

    const attached = await db
      .select()
      .from(invoicePhotos)
      .where(eq(invoicePhotos.invoiceId, invRes.body.invoiceIds[0]));
    expect(attached).toHaveLength(0);
  });

  it("enforces role guards and customer-on-storm validation", async () => {
    for (const role of ["crew_supervisor", "field_staff", "field_manager", "estimator"]) {
      const denied = await request(appFor(role))
        .get(`/api/snow-events/${stormMainId}/photos`);
      expect(denied.status).toBe(403);
    }

    // Office and billing-tagged users are allowed
    expect((await request(appFor("office")).get(`/api/snow-events/${stormMainId}/photos`)).status).toBe(200);
    expect((await request(appFor("field_manager", ["billing"])).get(`/api/snow-events/${stormMainId}/photos`)).status).toBe(200);

    // Customer not on this storm -> 422
    const outsideRes = await request(appFor("admin"))
      .post(`/api/snow-events/${stormMainId}/photos/upload-url`)
      .send({ customerId: custOutside, contentType: "image/jpeg", size: jpgBytes.length, originalFileName: "out.jpg" });
    expect(outsideRes.status).toBe(422);
  });

  it("normalizes HEIC, renamed-HEIC (.jpg), and PNG to upright JPEG, streams JPEG, and refuses non-images with 415", async () => {
    const app = appFor("office");

    // Non-image (PDF bytes) -> 415 with exact standard message
    const pdfRes = await uploadPhoto(
      app,
      stormMainId,
      custA,
      Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"),
      "receipt.pdf",
      "application/pdf",
    );
    expect(pdfRes.status).toBe(415);
    expect(pdfRes.body.message).toBe(
      "That file isn't a photo we can attach. Use a JPG, PNG or iPhone (HEIC) photo.",
    );

    // Real iPhone HEIC -> normalized JPEG
    const heicRes = await uploadPhoto(app, stormMainId, custA, heicBytes, "IMG_4821.HEIC", "image/heic");
    expect(heicRes.status).toBe(201);
    expect(heicRes.body.mimeType).toBe("image/jpeg");
    expect(heicRes.body.originalFileName).toBe("IMG_4821.HEIC");
    expect(heicRes.body.caption).toMatch(/^Snow measured on site, /);
    expect(heicRes.body.customerId).toBe(custA);

    const streamRes = await request(app).get(heicRes.body.url);
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers["content-type"]).toContain("image/jpeg");
    expect(streamRes.body[0]).toBe(0xff);
    expect(streamRes.body[1]).toBe(0xd8);
    expect(streamRes.body[2]).toBe(0xff);

    const firstRow = await db
      .select({ id: snowStormPhotos.id, storageObjectPath: snowStormPhotos.storageObjectPath })
      .from(snowStormPhotos)
      .where(and(eq(snowStormPhotos.snowEventId, stormMainId), eq(snowStormPhotos.customerId, custA)));
    expect(firstRow).toHaveLength(1);
    const oldObjectKey = firstRow[0].storageObjectPath.replace(/^\/objects\//, "");

    // Renamed HEIC (.jpg filename with HEIC bytes) replaces custA's photo & cleans up old object
    const renamedRes = await uploadPhoto(app, stormMainId, custA, heicBytes, "renamed_heic.jpg", "image/jpeg");
    expect(renamedRes.status).toBe(201);
    expect(renamedRes.body.id).not.toBe(heicRes.body.id);
    expect(renamedRes.body.mimeType).toBe("image/jpeg");
    expect(mem.removed).toContain(oldObjectKey);

    // Still only 1 row for custA on stormMain
    const afterReplace = await db
      .select()
      .from(snowStormPhotos)
      .where(and(eq(snowStormPhotos.snowEventId, stormMainId), eq(snowStormPhotos.customerId, custA)));
    expect(afterReplace).toHaveLength(1);

    // Accumulation-check-only customer (custCheck) can attach a PNG photo
    const chkRes = await uploadPhoto(app, stormMainId, custCheck, pngBytes, "check_ruler.png", "image/png");
    expect(chkRes.status).toBe(201);
    expect(chkRes.body.mimeType).toBe("image/jpeg");
    expect(chkRes.body.customerId).toBe(custCheck);

    // custB has NO photo (per-property isolation)
    const allPhotos = await request(app).get(`/api/snow-events/${stormMainId}/photos`);
    expect(allPhotos.status).toBe(200);
    expect(allPhotos.body.map((p: { customerId: string }) => p.customerId).sort()).toEqual([custA, custCheck].sort());
  });

  it("attaches invoice_photos (snow_storm_photo, memo) only for properties with photos, syncs draft edits, and freezes issued invoices", async () => {
    const app = appFor("admin");

    // Lock stormMain first
    await db.update(snowEvents).set({ status: "locked" }).where(eq(snowEvents.id, stormMainId));

    // Create invoices for stormMain (custA has photo, custB has no photo, custCheck has photo)
    const invRes = await request(app).post(`/api/snow-events/${stormMainId}/invoices`).send({});
    expect(invRes.status).toBe(201);
    expect(invRes.body.created).toBe(3);

    const stormInvoices = await db
      .select({ id: invoices.id, customerId: invoices.customerId, status: invoices.status })
      .from(invoices)
      .where(and(eq(invoices.companyId, companyId), inArray(invoices.id, invRes.body.invoiceIds as string[])));
    const invByCust = new Map(stormInvoices.map(i => [i.customerId, i]));

    // custA & custCheck have 1 memo invoice_photo; custB has 0
    const aPhotos = await db.select().from(invoicePhotos).where(eq(invoicePhotos.invoiceId, invByCust.get(custA)!.id));
    const bPhotos = await db.select().from(invoicePhotos).where(eq(invoicePhotos.invoiceId, invByCust.get(custB)!.id));
    const cPhotos = await db.select().from(invoicePhotos).where(eq(invoicePhotos.invoiceId, invByCust.get(custCheck)!.id));
    expect(aPhotos).toHaveLength(1);
    expect(aPhotos[0].sourceType).toBe("snow_storm_photo");
    expect(aPhotos[0].placement).toBe("memo");
    expect(bPhotos).toHaveLength(0);
    expect(cPhotos).toHaveLength(1);
    expect(cPhotos[0].sourceType).toBe("snow_storm_photo");
    expect(cPhotos[0].placement).toBe("memo");

    // Locked storm + draft invoice: adding a photo to custB syncs to custB's draft invoice only
    const bUpload = await uploadPhoto(app, stormMainId, custB, jpgBytes, "birch_ruler.jpg", "image/jpeg");
    expect(bUpload.status).toBe(201);
    const bPhotosAfterAdd = await db.select().from(invoicePhotos).where(eq(invoicePhotos.invoiceId, invByCust.get(custB)!.id));
    expect(bPhotosAfterAdd).toHaveLength(1);
    expect(bPhotosAfterAdd[0].sourceRef).toBe(bUpload.body.id);

    // Caption edit on custB syncs to custB's draft invoice
    const bPatch = await request(app)
      .patch(`/api/snow-events/${stormMainId}/photos/${bUpload.body.id}`)
      .send({ caption: "4.5 in at north entry" });
    expect(bPatch.status).toBe(200);
    expect(bPatch.body.caption).toBe("4.5 in at north entry");
    const bPhotosAfterPatch = await db.select().from(invoicePhotos).where(eq(invoicePhotos.invoiceId, invByCust.get(custB)!.id));
    expect(bPhotosAfterPatch[0].caption).toBe("4.5 in at north entry");

    // Replacing custB's photo updates draft invoice sourceRef
    const bReplace = await uploadPhoto(app, stormMainId, custB, pngBytes, "birch_new.png", "image/png");
    expect(bReplace.status).toBe(201);
    const bPhotosAfterReplace = await db.select().from(invoicePhotos).where(eq(invoicePhotos.invoiceId, invByCust.get(custB)!.id));
    expect(bPhotosAfterReplace).toHaveLength(1);
    expect(bPhotosAfterReplace[0].sourceRef).toBe(bReplace.body.id);

    // Deleting custB's photo removes custB's draft invoice link
    const bDel = await request(app).delete(`/api/snow-events/${stormMainId}/photos/${bReplace.body.id}`);
    expect(bDel.status).toBe(204);
    const bPhotosAfterDel = await db.select().from(invoicePhotos).where(eq(invoicePhotos.invoiceId, invByCust.get(custB)!.id));
    expect(bPhotosAfterDel).toHaveLength(0);

    // Mark custA's invoice as ISSUED -> all mutations for custA return 409 and invoice_photos stays frozen
    await db.update(invoices).set({ status: "issued" }).where(eq(invoices.id, invByCust.get(custA)!.id));

    const aGrantLocked = await request(app)
      .post(`/api/snow-events/${stormMainId}/photos/upload-url`)
      .send({ customerId: custA, contentType: "image/jpeg", size: jpgBytes.length, originalFileName: "blocked.jpg" });
    expect(aGrantLocked.status).toBe(409);

    const aPatchLocked = await request(app)
      .patch(`/api/snow-events/${stormMainId}/photos/${aPhotos[0].sourceRef}`)
      .send({ caption: "Should fail" });
    expect(aPatchLocked.status).toBe(409);

    const aDelLocked = await request(app)
      .delete(`/api/snow-events/${stormMainId}/photos/${aPhotos[0].sourceRef}`);
    expect(aDelLocked.status).toBe(409);

    const aPhotosFrozen = await db.select().from(invoicePhotos).where(eq(invoicePhotos.invoiceId, invByCust.get(custA)!.id));
    expect(aPhotosFrozen).toHaveLength(1);
    expect(aPhotosFrozen[0].sourceRef).toBe(aPhotos[0].sourceRef);

    // Storm logs recorded photo actions
    const logs = await db.select().from(snowEventLog).where(eq(snowEventLog.snowEventId, stormMainId));
    expect(logs.some(l => l.text.includes("added measurement photo"))).toBe(true);
    expect(logs.some(l => l.text.includes("replaced measurement photo"))).toBe(true);
    expect(logs.some(l => l.text.includes("updated measurement photo caption"))).toBe(true);
    expect(logs.some(l => l.text.includes("removed measurement photo"))).toBe(true);
  }, 15_000);

  it("enforces NOT NULL customer_id, snow-photos storage guard, and leaves snow_event_attachments untouched", async () => {
    // NOT NULL customer_id enforced by Postgres
    await expect(
      db.execute(sql`
        INSERT INTO snow_storm_photos (company_id, snow_event_id, customer_id, storage_object_path, mime_type, file_size, taken_at)
        VALUES (${companyId}, ${stormMainId}, NULL, '/objects/snow-photos/accepted/x.jpg', 'image/jpeg', 100, NOW())
      `),
    ).rejects.toThrow();

    // ObjectStorageService rejects snow-photos/ without allowSnowPhoto: true
    const svc = new ObjectStorageService();
    await expect(svc.getObjectEntityFile("/objects/snow-photos/accepted/test.jpg")).rejects.toBeInstanceOf(
      ObjectNotFoundError,
    );

    // snow_event_attachments table still exists and has zero rows from SB5
    const legacyRows = await db
      .select()
      .from(snowEventAttachments)
      .where(eq(snowEventAttachments.snowEventId, stormMainId));
    expect(legacyRows).toHaveLength(0);
  });
});
