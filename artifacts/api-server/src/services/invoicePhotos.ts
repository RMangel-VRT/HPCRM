import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  campaignItems,
  invoiceEvents,
  invoiceLines,
  invoicePhotos,
  invoices,
  snowBillingLines,
  ticketPhotos,
  ticketWorkLines,
  type InvoicePhoto,
} from "@workspace/db";
import {
  attachInvoicePhotoSchema,
  invoicePhotoUploadUrlSchema,
  patchInvoicePhotoSchema,
  registerInvoicePhotoSchema,
  reorderInvoicePhotosSchema,
  type AttachInvoicePhotoInput,
  type InvoiceAvailablePhotoDto,
  type InvoicePhotoDto,
  type InvoicePhotosResponseDto,
  type InvoicePhotoSourceType,
  type InvoicePhotoUploadUrlInput,
  type PatchInvoicePhotoInput,
  type RegisterInvoicePhotoInput,
} from "@workspace/db/invoice-contracts";
import { db, type AppTransaction } from "../db";
import { logger } from "../lib/logger";
import { objectStorageClient, ObjectNotFoundError, ObjectStorageService } from "../objectStorage";
import { InvoiceError, requireInvoice } from "./invoiceErrors";
import { mutateDraft } from "./invoices";
import { normalizeImageForPdf, normalizeUploadedImage } from "./imageNormalize";
import {
  invoicePhotoAcceptedPath,
  PrivateInvoicePhotoObjects,
  readInvoicePhotoGrant,
  removeInvoicePhotoStaging,
  signInvoicePhotoGrant,
  type InvoicePhotoObjects,
} from "./invoicePhotoStorage";

type Reader = AppTransaction | typeof db;

export interface SnowStormPhotoRecord {
  id: string;
  storagePath: string;
  takenAt: Date | null;
  label?: string;
}

export interface InvoicePhotoDeps {
  objects?: InvoicePhotoObjects;
  /** Reads a ticket_photos.storage_key from the default bucket (matches mobileTicketPhotosNotes). */
  readTicketPhotoBytes?: (storageKey: string) => Promise<Buffer | null>;
  /** Reads an extra-billable campaign item photo by its stored full key (matches extraBillablePhotos). */
  readCampaignItemPhotoBytes?: (storageKey: string) => Promise<Buffer | null>;
  /** Lists snow storm photos for a set of (snowEventId, customerId) pairs (SB5 seam). */
  listSnowStormPhotos?: (
    tx: Reader,
    companyId: string,
    pairs: Array<{ snowEventId: string; customerId: string }>,
  ) => Promise<SnowStormPhotoRecord[]>;
  /** Reads a single snow storm photo record by id (SB5 seam). */
  readSnowStormPhoto?: (
    tx: Reader,
    companyId: string,
    photoId: string,
  ) => Promise<SnowStormPhotoRecord | null>;
}

function splitFullStorageKey(fullKey: string): { bucketName: string; objectName: string } {
  const parts = fullKey.replace(/^\//, "").split("/");
  return { bucketName: parts[0] ?? "", objectName: parts.slice(1).join("/") };
}

function isNotFoundError(err: unknown): boolean {
  if (err instanceof ObjectNotFoundError) return true;
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (code === 404 || code === "404" || code === "ENOENT") return true;
  }
  return false;
}

async function defaultReadTicketPhotoBytes(storageKey: string): Promise<Buffer | null> {
  const bucketId = process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID;
  if (!bucketId || !storageKey) return null;
  try {
    const file = objectStorageClient.bucket(bucketId).file(storageKey);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [bytes] = await file.download();
    return bytes as Buffer;
  } catch (err) {
    if (isNotFoundError(err)) return null;
    throw err;
  }
}

async function defaultReadCampaignItemPhotoBytes(storageKey: string): Promise<Buffer | null> {
  const { bucketName, objectName } = splitFullStorageKey(storageKey);
  if (!bucketName || !objectName) return null;
  try {
    const file = objectStorageClient.bucket(bucketName).file(objectName);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [bytes] = await file.download();
    return bytes as Buffer;
  } catch (err) {
    if (isNotFoundError(err)) return null;
    throw err;
  }
}

async function snowStormPhotosTableExists(tx: Reader): Promise<boolean> {
  const res = await tx.execute(sql`SELECT to_regclass('public.snow_storm_photos') AS reg`);
  const row = (res.rows as Array<{ reg?: string | null }>)[0];
  return Boolean(row?.reg);
}

async function defaultListSnowStormPhotos(
  tx: Reader,
  companyId: string,
  pairs: Array<{ snowEventId: string; customerId: string }>,
): Promise<SnowStormPhotoRecord[]> {
  if (!pairs.length || !(await snowStormPhotosTableExists(tx))) return [];
  const results: SnowStormPhotoRecord[] = [];
  for (const { snowEventId, customerId } of pairs) {
    const res = await tx.execute(sql`
      SELECT id, storage_path, taken_at
      FROM snow_storm_photos
      WHERE company_id = ${companyId}
        AND snow_event_id = ${snowEventId}
        AND customer_id = ${customerId}
      ORDER BY created_at ASC, id ASC
    `);
    for (const r of res.rows as Array<{ id: string; storage_path: string; taken_at?: string | Date | null }>) {
      results.push({
        id: r.id,
        storagePath: r.storage_path,
        takenAt: r.taken_at ? new Date(r.taken_at) : null,
        label: "Storm photo",
      });
    }
  }
  return results;
}

async function defaultReadSnowStormPhoto(
  tx: Reader,
  companyId: string,
  photoId: string,
): Promise<SnowStormPhotoRecord | null> {
  if (!(await snowStormPhotosTableExists(tx))) return null;
  const res = await tx.execute(sql`
    SELECT id, storage_path, taken_at
    FROM snow_storm_photos
    WHERE company_id = ${companyId} AND id = ${photoId}
    LIMIT 1
  `);
  const r = (res.rows as Array<{ id: string; storage_path: string; taken_at?: string | Date | null }>)[0];
  if (!r) return null;
  return {
    id: r.id,
    storagePath: r.storage_path,
    takenAt: r.taken_at ? new Date(r.taken_at) : null,
    label: "Storm photo",
  };
}

function photoImageUrl(invoiceId: string, photoId: string, companyId: string): string {
  return `/api/invoices/${encodeURIComponent(invoiceId)}/photos/${encodeURIComponent(photoId)}/image?company=${encodeURIComponent(companyId)}`;
}

function availablePreviewUrl(
  invoiceId: string,
  sourceType: Exclude<InvoicePhotoSourceType, "upload">,
  sourceRef: string,
  companyId: string,
): string {
  const qs = new URLSearchParams({ sourceType, sourceRef, company: companyId });
  return `/api/invoices/${encodeURIComponent(invoiceId)}/photos/available-preview?${qs.toString()}`;
}

export interface AvailableSourcePhoto {
  sourceType: Exclude<InvoicePhotoSourceType, "upload">;
  sourceRef: string;
  label: string;
  takenAt: Date | null;
}

/**
 * Resolve all photos belonging to this invoice's own line sources (§D):
 * - ticket / ticket_work_line → that ticket's ticket_photos
 * - campaign_item → that item's photos[]
 * - snow_billing_line → that customer's measurement photo from the storm (SB5)
 * - estimate_line → none (estimate photos stay on the estimate)
 */
export async function resolveInvoiceSourcePhotos(
  tx: Reader,
  companyId: string,
  invoiceId: string,
  deps: InvoicePhotoDeps = {},
): Promise<AvailableSourcePhoto[]> {
  const lines = await tx
    .select({ sourceType: invoiceLines.sourceType, sourceId: invoiceLines.sourceId })
    .from(invoiceLines)
    .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoiceId)));

  const ticketIds = new Set<string>();
  const workLineIds: string[] = [];
  const campaignItemIds = new Set<string>();
  const snowBillingLineIds: string[] = [];

  for (const line of lines) {
    if (!line.sourceId) continue;
    if (line.sourceType === "ticket") ticketIds.add(line.sourceId);
    else if (line.sourceType === "ticket_work_line") workLineIds.push(line.sourceId);
    else if (line.sourceType === "campaign_item") campaignItemIds.add(line.sourceId);
    else if (line.sourceType === "snow_billing_line") snowBillingLineIds.push(line.sourceId);
  }

  if (workLineIds.length) {
    const wlRows = await tx
      .select({ ticketId: ticketWorkLines.ticketId })
      .from(ticketWorkLines)
      .where(and(eq(ticketWorkLines.companyId, companyId), inArray(ticketWorkLines.id, workLineIds)));
    for (const r of wlRows) ticketIds.add(r.ticketId);
  }

  const out: AvailableSourcePhoto[] = [];

  if (ticketIds.size) {
    const tPhotos = await tx
      .select({ id: ticketPhotos.id, capturedAt: ticketPhotos.capturedAt })
      .from(ticketPhotos)
      .where(and(eq(ticketPhotos.companyId, companyId), inArray(ticketPhotos.ticketId, [...ticketIds])))
      .orderBy(asc(ticketPhotos.capturedAt), asc(ticketPhotos.id));
    for (const p of tPhotos) {
      out.push({
        sourceType: "ticket_photo",
        sourceRef: p.id,
        label: "Job photo",
        takenAt: p.capturedAt ?? null,
      });
    }
  }

  if (campaignItemIds.size) {
    const items = await tx
      .select({ id: campaignItems.id, photos: campaignItems.photos })
      .from(campaignItems)
      .where(and(eq(campaignItems.companyId, companyId), inArray(campaignItems.id, [...campaignItemIds])));
    for (const item of items) {
      const keys = (item.photos as string[] | null) ?? [];
      const scopeSegment = `extra-billable-photos/${companyId}/${item.id}/`;
      for (const key of keys) {
        if (!key || !key.includes(scopeSegment)) continue;
        out.push({
          sourceType: "campaign_item_photo",
          sourceRef: `${item.id}:${key}`,
          label: "Extra work photo",
          takenAt: null,
        });
      }
    }
  }

  if (snowBillingLineIds.length) {
    const sbRows = await tx
      .select({ snowEventId: snowBillingLines.snowEventId, customerId: snowBillingLines.customerId })
      .from(snowBillingLines)
      .where(and(eq(snowBillingLines.companyId, companyId), inArray(snowBillingLines.id, snowBillingLineIds)));
    const pairMap = new Map<string, { snowEventId: string; customerId: string }>();
    for (const r of sbRows) {
      pairMap.set(`${r.snowEventId}:${r.customerId}`, r);
    }
    if (pairMap.size) {
      const listSnow = deps.listSnowStormPhotos ?? defaultListSnowStormPhotos;
      const stormPhotos = await listSnow(tx, companyId, [...pairMap.values()]);
      for (const sp of stormPhotos) {
        out.push({
          sourceType: "snow_storm_photo",
          sourceRef: sp.id,
          label: sp.label ?? "Storm photo",
          takenAt: sp.takenAt,
        });
      }
    }
  }

  // Deduplicate by (sourceType, sourceRef) preserving order
  const seen = new Set<string>();
  return out.filter((item) => {
    const key = `${item.sourceType}:${item.sourceRef}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Check whether a photo's backing source record still exists (lightweight DB check for drafts). */
async function checkPhotoSourceExists(
  tx: Reader,
  photo: Pick<InvoicePhoto, "companyId" | "sourceType" | "sourceRef">,
  deps: InvoicePhotoDeps = {},
): Promise<boolean> {
  if (photo.sourceType === "upload") return true;
  if (photo.sourceType === "ticket_photo") {
    const [row] = await tx
      .select({ id: ticketPhotos.id })
      .from(ticketPhotos)
      .where(and(eq(ticketPhotos.companyId, photo.companyId), eq(ticketPhotos.id, photo.sourceRef)))
      .limit(1);
    return Boolean(row);
  }
  if (photo.sourceType === "campaign_item_photo") {
    const sep = photo.sourceRef.indexOf(":");
    if (sep <= 0) return false;
    const itemId = photo.sourceRef.slice(0, sep);
    const key = photo.sourceRef.slice(sep + 1);
    const [item] = await tx
      .select({ id: campaignItems.id, photos: campaignItems.photos })
      .from(campaignItems)
      .where(and(eq(campaignItems.companyId, photo.companyId), eq(campaignItems.id, itemId)))
      .limit(1);
    if (!item) return false;
    const keys = (item.photos as string[] | null) ?? [];
    return keys.includes(key) && key.includes(`extra-billable-photos/${photo.companyId}/${itemId}/`);
  }
  if (photo.sourceType === "snow_storm_photo") {
    const readSnow = deps.readSnowStormPhoto ?? defaultReadSnowStormPhoto;
    return Boolean(await readSnow(tx, photo.companyId, photo.sourceRef));
  }
  return false;
}

/**
 * Unified source reader (§B):
 * Reads any invoice photo through its source's existing reader.
 * - mode "screen": JPEG ≤ 1600 px on the long side
 * - mode "pdf": JPEG ≤ 900 px wide
 * Returns null if the backing source is missing (never throws on missing source).
 */
export async function readInvoicePhotoImage(
  photo: Pick<InvoicePhoto, "companyId" | "sourceType" | "sourceRef">,
  options: { mode?: "screen" | "pdf"; deps?: InvoicePhotoDeps; tx?: Reader } = {},
): Promise<{ bytes: Buffer; contentType: "image/jpeg" } | null> {
  const mode = options.mode ?? "screen";
  const deps = options.deps ?? {};
  const reader = options.tx ?? db;
  const objects = deps.objects ?? new PrivateInvoicePhotoObjects();

  let raw: Buffer | null = null;

  if (photo.sourceType === "upload") {
    raw = await objects.readAccepted(photo.sourceRef);
    if (!raw) return null;
    if (mode === "pdf") {
      const pdfBytes = await normalizeImageForPdf(raw);
      return { bytes: pdfBytes, contentType: "image/jpeg" };
    }
    return { bytes: raw, contentType: "image/jpeg" };
  }

  if (photo.sourceType === "ticket_photo") {
    const [row] = await reader
      .select({ storageKey: ticketPhotos.storageKey })
      .from(ticketPhotos)
      .where(and(eq(ticketPhotos.companyId, photo.companyId), eq(ticketPhotos.id, photo.sourceRef)))
      .limit(1);
    if (!row) return null;
    const readTicket = deps.readTicketPhotoBytes ?? defaultReadTicketPhotoBytes;
    raw = await readTicket(row.storageKey);
    if (!raw) return null;
  } else if (photo.sourceType === "campaign_item_photo") {
    const sep = photo.sourceRef.indexOf(":");
    if (sep <= 0) return null;
    const itemId = photo.sourceRef.slice(0, sep);
    const key = photo.sourceRef.slice(sep + 1);
    const scopeSegment = `extra-billable-photos/${photo.companyId}/${itemId}/`;
    if (!key.includes(scopeSegment)) return null;
    const [item] = await reader
      .select({ photos: campaignItems.photos })
      .from(campaignItems)
      .where(and(eq(campaignItems.companyId, photo.companyId), eq(campaignItems.id, itemId)))
      .limit(1);
    const keys = (item?.photos as string[] | null) ?? [];
    if (!item || !keys.includes(key)) return null;
    const readCampaign = deps.readCampaignItemPhotoBytes ?? defaultReadCampaignItemPhotoBytes;
    raw = await readCampaign(key);
    if (!raw) return null;
  } else if (photo.sourceType === "snow_storm_photo") {
    const readSnow = deps.readSnowStormPhoto ?? defaultReadSnowStormPhoto;
    const sp = await readSnow(reader, photo.companyId, photo.sourceRef);
    if (!sp) return null;
    try {
      const file = await new ObjectStorageService().getObjectEntityFile(sp.storagePath, {
        allowInvoicePhoto: true,
      });
      raw = (await file.download())[0] as Buffer;
    } catch (err) {
      if (isNotFoundError(err)) return null;
      throw err;
    }
  } else {
    return null;
  }

  try {
    const normalized =
      mode === "pdf"
        ? await normalizeImageForPdf(raw)
        : (await normalizeUploadedImage(raw)).bytes;
    return { bytes: normalized, contentType: "image/jpeg" };
  } catch (err) {
    logger.warn({ err, sourceType: photo.sourceType }, "Failed to normalize linked invoice photo");
    return null;
  }
}

export async function readInvoicePhotoRows(
  tx: Reader,
  companyId: string,
  invoiceId: string,
): Promise<InvoicePhoto[]> {
  return tx
    .select()
    .from(invoicePhotos)
    .where(and(eq(invoicePhotos.companyId, companyId), eq(invoicePhotos.invoiceId, invoiceId)))
    .orderBy(asc(invoicePhotos.sortOrder), asc(invoicePhotos.createdAt), asc(invoicePhotos.id));
}

export async function listInvoicePhotos(
  companyId: string,
  invoiceId: string,
  deps: InvoicePhotoDeps = {},
): Promise<InvoicePhotosResponseDto> {
  return db.transaction(
    async (tx) => {
      const invoice = requireInvoice(
        (await tx
          .select({ id: invoices.id, status: invoices.status })
          .from(invoices)
          .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId))))[0],
      );
      const rows = await readInvoicePhotoRows(tx, companyId, invoiceId);
      const attachedKeys = new Set(rows.map((r) => `${r.sourceType}:${r.sourceRef}`));

      const photos: InvoicePhotoDto[] = [];
      let missingCount = 0;
      for (const row of rows) {
        const available = await checkPhotoSourceExists(tx, row, deps);
        if (!available) missingCount++;
        photos.push({
          id: row.id,
          companyId: row.companyId,
          invoiceId: row.invoiceId,
          sourceType: row.sourceType,
          sourceRef: row.sourceRef,
          placement: row.placement,
          caption: row.caption,
          sortOrder: row.sortOrder,
          takenAt: row.takenAt ? row.takenAt.toISOString() : null,
          addedById: row.addedById,
          createdAt: row.createdAt.toISOString(),
          url: photoImageUrl(invoiceId, row.id, companyId),
          available,
        });
      }

      const available: InvoiceAvailablePhotoDto[] = [];
      if (invoice.status === "draft") {
        const candidates = await resolveInvoiceSourcePhotos(tx, companyId, invoiceId, deps);
        for (const c of candidates) {
          if (attachedKeys.has(`${c.sourceType}:${c.sourceRef}`)) continue;
          available.push({
            sourceType: c.sourceType,
            sourceRef: c.sourceRef,
            label: c.label,
            takenAt: c.takenAt ? c.takenAt.toISOString() : null,
            url: availablePreviewUrl(invoiceId, c.sourceType, c.sourceRef, companyId),
          });
        }
      }

      return { photos, available, missingCount };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export async function readInvoicePhotoRow(
  companyId: string,
  invoiceId: string,
  photoId: string,
): Promise<InvoicePhoto> {
  return requireInvoice(
    (await db
      .select()
      .from(invoicePhotos)
      .where(
        and(
          eq(invoicePhotos.companyId, companyId),
          eq(invoicePhotos.invoiceId, invoiceId),
          eq(invoicePhotos.id, photoId),
        ),
      ))[0],
  );
}

export interface InvoicePhotoSessionScope {
  companyId: string;
  invoiceId: string;
  userId: string;
  sessionId: string;
}

export async function startInvoicePhotoUpload(
  scope: InvoicePhotoSessionScope,
  raw: InvoicePhotoUploadUrlInput,
  deps: InvoicePhotoDeps = {},
): Promise<{ uploadUrl: string; uploadToken: string }> {
  const input = invoicePhotoUploadUrlSchema.parse(raw);
  const objects = deps.objects ?? new PrivateInvoicePhotoObjects();
  const invoice = requireInvoice(
    (await db
      .select({ id: invoices.id, status: invoices.status })
      .from(invoices)
      .where(and(eq(invoices.companyId, scope.companyId), eq(invoices.id, scope.invoiceId))))[0],
  );
  if (invoice.status !== "draft") throw new InvoiceError(409, "INVOICE_NOT_DRAFT");
  const grant = {
    ...input,
    id: randomUUID(),
    companyId: scope.companyId,
    invoiceId: scope.invoiceId,
    userId: scope.userId,
    expires: Date.now() + 15 * 60_000,
  };
  const { uploadUrl } = await objects.start(grant.id);
  return { uploadUrl, uploadToken: signInvoicePhotoGrant(grant, scope.sessionId) };
}

export async function registerInvoicePhoto(
  scope: InvoicePhotoSessionScope,
  raw: RegisterInvoicePhotoInput,
  deps: InvoicePhotoDeps = {},
): Promise<InvoicePhotosResponseDto> {
  const input = registerInvoicePhotoSchema.parse(raw);
  const objects = deps.objects ?? new PrivateInvoicePhotoObjects();
  const grant = readInvoicePhotoGrant(input.uploadToken, scope.sessionId);
  const matches =
    grant &&
    grant.companyId === scope.companyId &&
    grant.invoiceId === scope.invoiceId &&
    grant.userId === scope.userId;

  let acceptedRelative: string | undefined;
  try {
    await mutateDraft(scope.companyId, scope.invoiceId, async ({ tx, invoice }) => {
      if (!matches || grant.expires < Date.now()) {
        throw new InvoiceError(404, "PHOTO_UPLOAD_EXPIRED");
      }
      const existing = await readInvoicePhotoRows(tx, scope.companyId, scope.invoiceId);
      if (existing.some((p) => p.id === grant.id)) return; // idempotent retry

      const rawBytes = await objects.readUpload(grant);
      const normalized = await normalizeUploadedImage(rawBytes);
      acceptedRelative = invoicePhotoAcceptedPath(randomUUID());
      await objects.save(acceptedRelative, normalized.bytes);

      const placement = input.placement ?? "pages";
      if (placement === "memo") {
        await tx
          .update(invoicePhotos)
          .set({ placement: "pages" })
          .where(
            and(
              eq(invoicePhotos.companyId, scope.companyId),
              eq(invoicePhotos.invoiceId, scope.invoiceId),
              eq(invoicePhotos.placement, "memo"),
            ),
          );
      }

      const nextOrder = (existing.at(-1)?.sortOrder ?? -1) + 1;
      await tx.insert(invoicePhotos).values({
        id: grant.id,
        companyId: scope.companyId,
        invoiceId: scope.invoiceId,
        sourceType: "upload",
        sourceRef: `/objects/${acceptedRelative}`,
        placement,
        caption: input.caption?.trim() || null,
        sortOrder: nextOrder,
        takenAt: normalized.takenAt,
        addedById: scope.userId,
      });

      await tx.insert(invoiceEvents).values({
        companyId: invoice.companyId,
        invoiceId: invoice.id,
        revision: invoice.revision,
        actorId: scope.userId,
        kind: "photo_added",
        detail: { photoId: grant.id, sourceType: "upload", placement },
      });
    });
  } catch (error) {
    if (acceptedRelative) {
      const path = `/objects/${acceptedRelative}`;
      await db
        .transaction(
          async (tx) => {
            const [ref] = await tx
              .select({ id: invoicePhotos.id })
              .from(invoicePhotos)
              .where(and(eq(invoicePhotos.sourceType, "upload"), eq(invoicePhotos.sourceRef, path)))
              .limit(1);
            if (!ref) await objects.remove(acceptedRelative!);
          },
          { isolationLevel: "repeatable read", accessMode: "read only" },
        )
        .catch(() => logger.warn("Invoice photo rollback cleanup failed"));
    }
    throw error;
  } finally {
    if (matches) {
      await removeInvoicePhotoStaging(objects, grant.id).catch(() =>
        logger.warn("Invoice photo staging cleanup failed"),
      );
    }
  }
  return listInvoicePhotos(scope.companyId, scope.invoiceId, deps);
}

export async function attachInvoicePhoto(
  companyId: string,
  userId: string,
  invoiceId: string,
  raw: AttachInvoicePhotoInput,
  deps: InvoicePhotoDeps = {},
): Promise<InvoicePhotosResponseDto> {
  const input = attachInvoicePhotoSchema.parse(raw);
  await mutateDraft(companyId, invoiceId, async ({ tx, invoice }) => {
    const allowed = await resolveInvoiceSourcePhotos(tx, companyId, invoiceId, deps);
    const match = allowed.find(
      (c) => c.sourceType === input.sourceType && c.sourceRef === input.sourceRef,
    );
    if (!match) {
      throw new InvoiceError(403, "PHOTO_SOURCE_NOT_ON_INVOICE");
    }

    const existing = await readInvoicePhotoRows(tx, companyId, invoiceId);
    if (existing.some((p) => p.sourceType === input.sourceType && p.sourceRef === input.sourceRef)) {
      throw new InvoiceError(409, "PHOTO_ALREADY_ATTACHED");
    }

    const placement = input.placement ?? "pages";
    if (placement === "memo") {
      await tx
        .update(invoicePhotos)
        .set({ placement: "pages" })
        .where(
          and(
            eq(invoicePhotos.companyId, companyId),
            eq(invoicePhotos.invoiceId, invoiceId),
            eq(invoicePhotos.placement, "memo"),
          ),
        );
    }

    const nextOrder = (existing.at(-1)?.sortOrder ?? -1) + 1;
    const [inserted] = await tx
      .insert(invoicePhotos)
      .values({
        companyId,
        invoiceId,
        sourceType: input.sourceType,
        sourceRef: input.sourceRef,
        placement,
        caption: input.caption?.trim() || null,
        sortOrder: nextOrder,
        takenAt: match.takenAt,
        addedById: userId,
      })
      .returning();

    await tx.insert(invoiceEvents).values({
      companyId: invoice.companyId,
      invoiceId: invoice.id,
      revision: invoice.revision,
      actorId: userId,
      kind: "photo_attached",
      detail: { photoId: inserted.id, sourceType: input.sourceType, sourceRef: input.sourceRef, placement },
    });
  });
  return listInvoicePhotos(companyId, invoiceId, deps);
}

export async function patchInvoicePhoto(
  companyId: string,
  userId: string,
  invoiceId: string,
  photoId: string,
  raw: PatchInvoicePhotoInput,
  deps: InvoicePhotoDeps = {},
): Promise<InvoicePhotosResponseDto> {
  const input = patchInvoicePhotoSchema.parse(raw);
  await mutateDraft(companyId, invoiceId, async ({ tx, invoice }) => {
    const scope = and(
      eq(invoicePhotos.companyId, companyId),
      eq(invoicePhotos.invoiceId, invoiceId),
      eq(invoicePhotos.id, photoId),
    );
    const existing = requireInvoice((await tx.select().from(invoicePhotos).where(scope))[0]);

    if (input.placement === "memo" && existing.placement !== "memo") {
      await tx
        .update(invoicePhotos)
        .set({ placement: "pages" })
        .where(
          and(
            eq(invoicePhotos.companyId, companyId),
            eq(invoicePhotos.invoiceId, invoiceId),
            eq(invoicePhotos.placement, "memo"),
            ne(invoicePhotos.id, photoId),
          ),
        );
    }

    const patch: Partial<typeof invoicePhotos.$inferInsert> = {};
    if (input.caption !== undefined) patch.caption = input.caption?.trim() || null;
    if (input.placement !== undefined) patch.placement = input.placement;
    if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;

    await tx.update(invoicePhotos).set(patch).where(scope);

    await tx.insert(invoiceEvents).values({
      companyId: invoice.companyId,
      invoiceId: invoice.id,
      revision: invoice.revision,
      actorId: userId,
      kind: "photo_updated",
      detail: { photoId, fields: Object.keys(input) },
    });
  });
  return listInvoicePhotos(companyId, invoiceId, deps);
}

export async function reorderInvoicePhotos(
  companyId: string,
  userId: string,
  invoiceId: string,
  rawIds: string[],
  deps: InvoicePhotoDeps = {},
): Promise<InvoicePhotosResponseDto> {
  const { photoIds } = reorderInvoicePhotosSchema.parse({ photoIds: rawIds });
  await mutateDraft(companyId, invoiceId, async ({ tx, invoice }) => {
    const rows = await readInvoicePhotoRows(tx, companyId, invoiceId);
    const expected = new Set(rows.map((r) => r.id));
    if (photoIds.length !== expected.size || !photoIds.every((id) => expected.delete(id))) {
      throw new InvoiceError(409, "INVALID_PHOTO_ORDER");
    }
    for (const [sortOrder, id] of photoIds.entries()) {
      await tx
        .update(invoicePhotos)
        .set({ sortOrder })
        .where(
          and(
            eq(invoicePhotos.companyId, companyId),
            eq(invoicePhotos.invoiceId, invoiceId),
            eq(invoicePhotos.id, id),
          ),
        );
    }
    await tx.insert(invoiceEvents).values({
      companyId: invoice.companyId,
      invoiceId: invoice.id,
      revision: invoice.revision,
      actorId: userId,
      kind: "photos_reordered",
      detail: { photoIds },
    });
  });
  return listInvoicePhotos(companyId, invoiceId, deps);
}

export async function deleteInvoicePhoto(
  companyId: string,
  userId: string,
  invoiceId: string,
  photoId: string,
  deps: InvoicePhotoDeps = {},
): Promise<InvoicePhotosResponseDto> {
  const objects = deps.objects ?? new PrivateInvoicePhotoObjects();
  let deletedUploadPath: string | null = null;

  await mutateDraft(companyId, invoiceId, async ({ tx, invoice }) => {
    const [deleted] = await tx
      .delete(invoicePhotos)
      .where(
        and(
          eq(invoicePhotos.companyId, companyId),
          eq(invoicePhotos.invoiceId, invoiceId),
          eq(invoicePhotos.id, photoId),
        ),
      )
      .returning();
    requireInvoice(deleted);

    await tx.insert(invoiceEvents).values({
      companyId: invoice.companyId,
      invoiceId: invoice.id,
      revision: invoice.revision,
      actorId: userId,
      kind: "photo_removed",
      detail: { photoId: deleted.id, sourceType: deleted.sourceType },
    });

    if (deleted.sourceType === "upload" && deleted.sourceRef.startsWith("/objects/")) {
      const [stillReferenced] = await tx
        .select({ id: invoicePhotos.id })
        .from(invoicePhotos)
        .where(and(eq(invoicePhotos.sourceType, "upload"), eq(invoicePhotos.sourceRef, deleted.sourceRef)))
        .limit(1);
      if (!stillReferenced) {
        deletedUploadPath = deleted.sourceRef.slice("/objects/".length);
      }
    }
  });

  if (deletedUploadPath) {
    await objects.remove(deletedUploadPath).catch((err) => {
      logger.warn({ err, path: deletedUploadPath }, "Invoice photo upload cleanup failed (non-fatal)");
    });
  }

  return listInvoicePhotos(companyId, invoiceId, deps);
}
