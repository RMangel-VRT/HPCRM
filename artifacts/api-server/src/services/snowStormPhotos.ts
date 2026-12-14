import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  customers,
  invoiceEvents,
  invoiceLines,
  invoicePhotos,
  invoices,
  snowBillingLines,
  snowEvents,
  snowRunStops,
  snowStormPhotos,
  snowPhotoPatchInput,
  snowPhotoRegisterInput,
  snowPhotoUploadUrlInput,
  type SnowStormPhoto,
} from "@workspace/db";
import type { z } from "zod/v4";
import { db, type AppTransaction } from "../db";
import { logger } from "../lib/logger";
import { normalizeUploadedImage } from "./imageNormalize";
import { mutateDraft } from "./invoices";
import { appendStormLog, eventScope } from "./snowRuns";
import { lockSnowCompany, SnowError } from "./snowTeams";
import {
  PrivateSnowPhotoObjects,
  readSnowPhotoGrant,
  removeSnowPhotoStaging,
  signSnowPhotoGrant,
  snowPhotoAcceptedPath,
  snowPhotoRelativePathFromObjectPath,
  type SnowPhotoObjects,
} from "./snowStormPhotoStorage";

type Reader = typeof db | AppTransaction;

export interface SnowStormPhotoDto {
  id: string;
  companyId: string;
  snowEventId: string;
  customerId: string;
  mimeType: "image/jpeg";
  fileSize: number;
  originalFileName: string | null;
  caption: string | null;
  takenAt: string;
  uploadedById: string | null;
  createdAt: string;
  url: string;
  invoiceIssued: boolean;
}

export interface SnowPhotoSessionScope {
  companyId: string;
  eventId: string;
  userId: string;
  sessionId: string;
}

export interface SnowStormPhotoDeps {
  objects?: SnowPhotoObjects;
}

export function formatDefaultSnowPhotoCaption(takenAt: Date): string {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Denver",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return `Snow measured on site, ${fmt.format(takenAt)}`;
}

function stormPhotoUrl(eventId: string, photoId: string, companyId: string): string {
  return `/api/snow-events/${encodeURIComponent(eventId)}/photos/${encodeURIComponent(photoId)}?company=${encodeURIComponent(companyId)}`;
}

function toDto(row: SnowStormPhoto, invoiceIssued: boolean): SnowStormPhotoDto {
  return {
    id: row.id,
    companyId: row.companyId,
    snowEventId: row.snowEventId,
    customerId: row.customerId,
    mimeType: "image/jpeg",
    fileSize: row.fileSize,
    originalFileName: row.originalFileName ?? null,
    caption: row.caption ?? null,
    takenAt: row.takenAt.toISOString(),
    uploadedById: row.uploadedById ?? null,
    createdAt: row.createdAt.toISOString(),
    url: stormPhotoUrl(row.snowEventId, row.id, row.companyId),
    invoiceIssued,
  };
}

async function requireStormAnyState(tx: Reader, companyId: string, eventId: string, lock = false) {
  const q = tx.select().from(snowEvents).where(eventScope(companyId, eventId));
  const [event] = lock ? await q.for("update") : await q;
  if (!event) throw new SnowError(404, "Snow event not found");
  return event;
}

async function isCustomerOnStorm(
  tx: Reader,
  companyId: string,
  eventId: string,
  customerId: string,
): Promise<boolean> {
  const [stop] = await tx
    .select({ id: snowRunStops.id })
    .from(snowRunStops)
    .where(
      and(
        eq(snowRunStops.companyId, companyId),
        eq(snowRunStops.snowEventId, eventId),
        eq(snowRunStops.customerId, customerId),
      ),
    )
    .limit(1);
  if (stop) return true;

  const [line] = await tx
    .select({ id: snowBillingLines.id })
    .from(snowBillingLines)
    .where(
      and(
        eq(snowBillingLines.companyId, companyId),
        eq(snowBillingLines.snowEventId, eventId),
        eq(snowBillingLines.customerId, customerId),
      ),
    )
    .limit(1);
  return Boolean(line);
}

async function loadCustomerStormInvoiceStates(
  tx: Reader,
  companyId: string,
  eventId: string,
  customerIds?: string[],
): Promise<Map<string, { draftInvoiceIds: string[]; hasIssuedInvoice: boolean }>> {
  const result = new Map<string, { draftInvoiceIds: string[]; hasIssuedInvoice: boolean }>();
  if (customerIds && customerIds.length === 0) return result;

  const billingRows = await tx
    .select({ id: snowBillingLines.id, customerId: snowBillingLines.customerId })
    .from(snowBillingLines)
    .where(
      and(
        eq(snowBillingLines.companyId, companyId),
        eq(snowBillingLines.snowEventId, eventId),
        ...(customerIds ? [inArray(snowBillingLines.customerId, customerIds)] : []),
      ),
    );
  if (!billingRows.length) return result;

  const invRows = await tx
    .select({
      invoiceId: invoices.id,
      status: invoices.status,
      customerId: invoices.customerId,
    })
    .from(invoiceLines)
    .innerJoin(
      invoices,
      and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.companyId, companyId)),
    )
    .where(
      and(
        eq(invoiceLines.companyId, companyId),
        eq(invoiceLines.sourceType, "snow_billing_line"),
        eq(invoiceLines.live, true),
        inArray(invoiceLines.sourceId, billingRows.map((b) => b.id)),
        inArray(invoices.status, ["draft", "issued"]),
      ),
    );

  for (const r of invRows) {
    const entry = result.get(r.customerId) ?? { draftInvoiceIds: [], hasIssuedInvoice: false };
    if (r.status === "issued") {
      entry.hasIssuedInvoice = true;
    } else if (r.status === "draft" && !entry.draftInvoiceIds.includes(r.invoiceId)) {
      entry.draftInvoiceIds.push(r.invoiceId);
    }
    result.set(r.customerId, entry);
  }
  return result;
}

async function syncPhotoToDraftInvoices(
  tx: AppTransaction,
  companyId: string,
  userId: string,
  draftInvoiceIds: string[],
  action:
    | { type: "upsert"; photo: SnowStormPhoto; previousPhotoId: string | null }
    | { type: "caption"; photoId: string; caption: string | null }
    | { type: "remove"; photoId: string },
): Promise<void> {
  for (const invoiceId of draftInvoiceIds) {
    await mutateDraft(
      companyId,
      invoiceId,
      async ({ tx: innerTx, invoice }) => {
        if (action.type === "upsert") {
          const refsToRemove = action.previousPhotoId
            ? [action.previousPhotoId, action.photo.id]
            : [action.photo.id];
          await innerTx
            .delete(invoicePhotos)
            .where(
              and(
                eq(invoicePhotos.companyId, companyId),
                eq(invoicePhotos.invoiceId, invoice.id),
                eq(invoicePhotos.sourceType, "snow_storm_photo"),
                inArray(invoicePhotos.sourceRef, refsToRemove),
              ),
            );
          await innerTx
            .update(invoicePhotos)
            .set({ placement: "pages" })
            .where(
              and(
                eq(invoicePhotos.companyId, companyId),
                eq(invoicePhotos.invoiceId, invoice.id),
                eq(invoicePhotos.placement, "memo"),
              ),
            );
          const [last] = await innerTx
            .select({ order: sql<number>`coalesce(max(${invoicePhotos.sortOrder}), -1)` })
            .from(invoicePhotos)
            .where(and(eq(invoicePhotos.companyId, companyId), eq(invoicePhotos.invoiceId, invoice.id)));
          const [inserted] = await innerTx
            .insert(invoicePhotos)
            .values({
              companyId,
              invoiceId: invoice.id,
              sourceType: "snow_storm_photo",
              sourceRef: action.photo.id,
              placement: "memo",
              caption: action.photo.caption,
              sortOrder: (last?.order ?? -1) + 1,
              takenAt: action.photo.takenAt,
              addedById: userId,
            })
            .returning();
          await innerTx.insert(invoiceEvents).values({
            companyId,
            invoiceId: invoice.id,
            revision: invoice.revision,
            actorId: userId,
            kind: "photo_attached",
            detail: {
              photoId: inserted.id,
              sourceType: "snow_storm_photo",
              sourceRef: action.photo.id,
              placement: "memo",
            },
          });
        } else if (action.type === "caption") {
          await innerTx
            .update(invoicePhotos)
            .set({ caption: action.caption })
            .where(
              and(
                eq(invoicePhotos.companyId, companyId),
                eq(invoicePhotos.invoiceId, invoice.id),
                eq(invoicePhotos.sourceType, "snow_storm_photo"),
                eq(invoicePhotos.sourceRef, action.photoId),
              ),
            );
        } else if (action.type === "remove") {
          const removed = await innerTx
            .delete(invoicePhotos)
            .where(
              and(
                eq(invoicePhotos.companyId, companyId),
                eq(invoicePhotos.invoiceId, invoice.id),
                eq(invoicePhotos.sourceType, "snow_storm_photo"),
                eq(invoicePhotos.sourceRef, action.photoId),
              ),
            )
            .returning({ id: invoicePhotos.id });
          if (removed.length > 0) {
            await innerTx.insert(invoiceEvents).values({
              companyId,
              invoiceId: invoice.id,
              revision: invoice.revision,
              actorId: userId,
              kind: "photo_removed",
              detail: { sourceType: "snow_storm_photo", sourceRef: action.photoId },
            });
          }
        }
      },
      tx,
    );
  }
}

export async function listSnowStormPhotos(
  companyId: string,
  eventId: string,
  connection: Reader = db,
): Promise<SnowStormPhotoDto[]> {
  await requireStormAnyState(connection, companyId, eventId, false);
  const rows = await connection
    .select()
    .from(snowStormPhotos)
    .where(and(eq(snowStormPhotos.companyId, companyId), eq(snowStormPhotos.snowEventId, eventId)))
    .orderBy(asc(snowStormPhotos.createdAt), asc(snowStormPhotos.id));
  if (!rows.length) return [];
  const states = await loadCustomerStormInvoiceStates(
    connection,
    companyId,
    eventId,
    rows.map((r) => r.customerId),
  );
  return rows.map((row) => toDto(row, states.get(row.customerId)?.hasIssuedInvoice ?? false));
}

export async function startSnowStormPhotoUpload(
  scope: SnowPhotoSessionScope,
  raw: z.infer<typeof snowPhotoUploadUrlInput>,
  deps: SnowStormPhotoDeps = {},
): Promise<{ uploadUrl: string; uploadToken: string }> {
  const input = snowPhotoUploadUrlInput.parse(raw);
  const objects = deps.objects ?? new PrivateSnowPhotoObjects();

  await requireStormAnyState(db, scope.companyId, scope.eventId, false);

  const onStorm = await isCustomerOnStorm(db, scope.companyId, scope.eventId, input.customerId);
  if (!onStorm) {
    throw new SnowError(422, "Customer is not on this storm");
  }

  const states = await loadCustomerStormInvoiceStates(db, scope.companyId, scope.eventId, [input.customerId]);
  if (states.get(input.customerId)?.hasIssuedInvoice) {
    throw new SnowError(409, "Cannot change photo after this property's snow invoice is issued");
  }

  const grant = {
    ...input,
    id: randomUUID(),
    companyId: scope.companyId,
    snowEventId: scope.eventId,
    userId: scope.userId,
    expires: Date.now() + 15 * 60_000,
  };
  const { uploadUrl } = await objects.start(grant.id);
  return { uploadUrl, uploadToken: signSnowPhotoGrant(grant, scope.sessionId) };
}

export async function registerSnowStormPhoto(
  scope: SnowPhotoSessionScope,
  raw: z.infer<typeof snowPhotoRegisterInput>,
  deps: SnowStormPhotoDeps = {},
): Promise<SnowStormPhotoDto> {
  const input = snowPhotoRegisterInput.parse(raw);
  const objects = deps.objects ?? new PrivateSnowPhotoObjects();
  const grant = readSnowPhotoGrant(input.uploadToken, scope.sessionId);
  const matches =
    grant &&
    grant.companyId === scope.companyId &&
    grant.snowEventId === scope.eventId &&
    grant.userId === scope.userId;

  if (!matches || grant.expires < Date.now()) {
    throw new SnowError(404, "Photo upload expired. Please try again.");
  }

  let acceptedRelative: string | undefined;
  let oldRelativeToDelete: string | null = null;
  let savedRow: SnowStormPhoto | undefined;

  try {
    // Read & normalize before acquiring DB locks so slow HEIC conversion doesn't hold locks.
    const rawBytes = await objects.readUpload(grant);
    const normalized = await normalizeUploadedImage(rawBytes);
    const takenAt = normalized.takenAt ?? new Date();
    const originalFileName = input.originalFileName ?? grant.originalFileName ?? null;
    const caption =
      input.caption !== undefined
        ? (input.caption?.trim() || null)
        : formatDefaultSnowPhotoCaption(takenAt);

    acceptedRelative = snowPhotoAcceptedPath(randomUUID());
    await objects.save(acceptedRelative, normalized.bytes);

    savedRow = await db.transaction(async (tx) => {
      await lockSnowCompany(tx, scope.companyId);
      await requireStormAnyState(tx, scope.companyId, scope.eventId, true);

      const onStorm = await isCustomerOnStorm(tx, scope.companyId, scope.eventId, grant.customerId);
      if (!onStorm) {
        throw new SnowError(422, "Customer is not on this storm");
      }

      const states = await loadCustomerStormInvoiceStates(tx, scope.companyId, scope.eventId, [grant.customerId]);
      const customerState = states.get(grant.customerId);
      if (customerState?.hasIssuedInvoice) {
        throw new SnowError(409, "Cannot change photo after this property's snow invoice is issued");
      }

      const [existing] = await tx
        .select()
        .from(snowStormPhotos)
        .where(
          and(
            eq(snowStormPhotos.companyId, scope.companyId),
            eq(snowStormPhotos.snowEventId, scope.eventId),
            eq(snowStormPhotos.customerId, grant.customerId),
          ),
        )
        .for("update");

      const previousPhotoId = existing?.id ?? null;
      if (existing) {
        oldRelativeToDelete = snowPhotoRelativePathFromObjectPath(existing.storageObjectPath);
        await tx
          .delete(snowStormPhotos)
          .where(and(eq(snowStormPhotos.companyId, scope.companyId), eq(snowStormPhotos.id, existing.id)));
      }

      const [inserted] = await tx
        .insert(snowStormPhotos)
        .values({
          companyId: scope.companyId,
          snowEventId: scope.eventId,
          customerId: grant.customerId,
          storageObjectPath: `/objects/${acceptedRelative}`,
          mimeType: "image/jpeg",
          fileSize: normalized.bytes.length,
          originalFileName,
          caption,
          takenAt,
          uploadedById: scope.userId,
        })
        .returning();

      if (customerState?.draftInvoiceIds.length) {
        await syncPhotoToDraftInvoices(tx, scope.companyId, scope.userId, customerState.draftInvoiceIds, {
          type: "upsert",
          photo: inserted,
          previousPhotoId,
        });
      }

      const [customer] = await tx
        .select({ name: customers.name })
        .from(customers)
        .where(and(eq(customers.companyId, scope.companyId), eq(customers.id, grant.customerId)));
      const label = customer?.name ?? grant.customerId;
      const filePart = originalFileName ? ` (${originalFileName})` : "";
      await appendStormLog(
        tx,
        scope.companyId,
        scope.eventId,
        scope.userId,
        `${label} \u00b7 ${existing ? "replaced" : "added"} measurement photo${filePart}`,
      );

      return inserted;
    });
  } catch (error) {
    if (acceptedRelative) {
      await objects.remove(acceptedRelative).catch(() =>
        logger.warn("Snow storm photo rollback cleanup failed"),
      );
    }
    throw error;
  } finally {
    await removeSnowPhotoStaging(objects, grant.id).catch(() =>
      logger.warn("Snow storm photo staging cleanup failed"),
    );
  }

  if (oldRelativeToDelete) {
    await objects.remove(oldRelativeToDelete).catch(() =>
      logger.warn("Snow storm photo replacement cleanup failed"),
    );
  }

  return toDto(savedRow!, false);
}

export async function patchSnowStormPhotoCaption(
  companyId: string,
  eventId: string,
  photoId: string,
  userId: string,
  raw: z.infer<typeof snowPhotoPatchInput>,
): Promise<SnowStormPhotoDto> {
  const input = snowPhotoPatchInput.parse(raw);
  const nextCaption = input.caption?.trim() || null;

  const updated = await db.transaction(async (tx) => {
    await lockSnowCompany(tx, companyId);
    await requireStormAnyState(tx, companyId, eventId, true);

    const scope = and(
      eq(snowStormPhotos.companyId, companyId),
      eq(snowStormPhotos.snowEventId, eventId),
      eq(snowStormPhotos.id, photoId),
    );
    const [existing] = await tx.select().from(snowStormPhotos).where(scope).for("update");
    if (!existing) throw new SnowError(404, "Measurement photo not found");

    const states = await loadCustomerStormInvoiceStates(tx, companyId, eventId, [existing.customerId]);
    const customerState = states.get(existing.customerId);
    if (customerState?.hasIssuedInvoice) {
      throw new SnowError(409, "Cannot change photo after this property's snow invoice is issued");
    }

    const [row] = await tx
      .update(snowStormPhotos)
      .set({ caption: nextCaption })
      .where(scope)
      .returning();

    if (customerState?.draftInvoiceIds.length) {
      await syncPhotoToDraftInvoices(tx, companyId, userId, customerState.draftInvoiceIds, {
        type: "caption",
        photoId: row.id,
        caption: nextCaption,
      });
    }

    const [customer] = await tx
      .select({ name: customers.name })
      .from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.id, existing.customerId)));
    await appendStormLog(
      tx,
      companyId,
      eventId,
      userId,
      `${customer?.name ?? existing.customerId} \u00b7 updated measurement photo caption`,
    );

    return row;
  });

  return toDto(updated, false);
}

export async function deleteSnowStormPhoto(
  companyId: string,
  eventId: string,
  photoId: string,
  userId: string,
  deps: SnowStormPhotoDeps = {},
): Promise<void> {
  const objects = deps.objects ?? new PrivateSnowPhotoObjects();
  let relativeToDelete: string | null = null;

  await db.transaction(async (tx) => {
    await lockSnowCompany(tx, companyId);
    await requireStormAnyState(tx, companyId, eventId, true);

    const scope = and(
      eq(snowStormPhotos.companyId, companyId),
      eq(snowStormPhotos.snowEventId, eventId),
      eq(snowStormPhotos.id, photoId),
    );
    const [existing] = await tx.select().from(snowStormPhotos).where(scope).for("update");
    if (!existing) throw new SnowError(404, "Measurement photo not found");

    const states = await loadCustomerStormInvoiceStates(tx, companyId, eventId, [existing.customerId]);
    const customerState = states.get(existing.customerId);
    if (customerState?.hasIssuedInvoice) {
      throw new SnowError(409, "Cannot change photo after this property's snow invoice is issued");
    }

    if (customerState?.draftInvoiceIds.length) {
      await syncPhotoToDraftInvoices(tx, companyId, userId, customerState.draftInvoiceIds, {
        type: "remove",
        photoId: existing.id,
      });
    }

    await tx.delete(snowStormPhotos).where(scope);
    relativeToDelete = snowPhotoRelativePathFromObjectPath(existing.storageObjectPath);

    const [customer] = await tx
      .select({ name: customers.name })
      .from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.id, existing.customerId)));
    await appendStormLog(
      tx,
      companyId,
      eventId,
      userId,
      `${customer?.name ?? existing.customerId} \u00b7 removed measurement photo`,
    );
  });

  if (relativeToDelete) {
    await objects.remove(relativeToDelete).catch(() =>
      logger.warn("Snow storm photo delete object cleanup failed"),
    );
  }
}

export async function readSnowStormPhotoImage(
  companyId: string,
  eventId: string,
  photoId: string,
  deps: SnowStormPhotoDeps = {},
): Promise<{ bytes: Buffer; contentType: "image/jpeg" }> {
  const objects = deps.objects ?? new PrivateSnowPhotoObjects();
  const [row] = await db
    .select()
    .from(snowStormPhotos)
    .where(
      and(
        eq(snowStormPhotos.companyId, companyId),
        eq(snowStormPhotos.snowEventId, eventId),
        eq(snowStormPhotos.id, photoId),
      ),
    )
    .limit(1);
  if (!row) throw new SnowError(404, "Measurement photo not found");
  const bytes = await objects.readAccepted(row.storageObjectPath);
  if (!bytes) throw new SnowError(404, "Measurement photo file not found");
  return { bytes, contentType: "image/jpeg" };
}
