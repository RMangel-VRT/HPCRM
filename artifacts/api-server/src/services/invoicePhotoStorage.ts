import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import { INVOICE_PHOTO_MAX_BYTES, invoicePhotoUploadUrlSchema } from "@workspace/db/invoice-contracts";
import { INVOICE_PHOTO_PREFIX, ObjectNotFoundError, ObjectStorageService } from "../objectStorage";
import { InvoiceError } from "./invoiceErrors";
import { ImageNormalizeError, IMAGE_NORMALIZE_ERROR_MESSAGE } from "./imageNormalize";

const grantSchema = invoicePhotoUploadUrlSchema.extend({
  id: z.uuid(),
  companyId: z.string(),
  invoiceId: z.string(),
  userId: z.string(),
  expires: z.number(),
});

export type InvoicePhotoGrant = z.infer<typeof grantSchema>;

export const invoicePhotoStagingPath = (id: string) => `${INVOICE_PHOTO_PREFIX}pending/${id}`;
export const invoicePhotoAcceptedPath = (id: string) => `${INVOICE_PHOTO_PREFIX}accepted/${id}.jpg`;

function mac(payload: string, sessionId: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Session signing is not configured");
  return createHmac("sha256", secret).update(`invoice-photo:${sessionId}:${payload}`).digest("base64url");
}

export function signInvoicePhotoGrant(grant: InvoicePhotoGrant, sessionId: string): string {
  const payload = Buffer.from(JSON.stringify(grant)).toString("base64url");
  return `${payload}.${mac(payload, sessionId)}`;
}

export function readInvoicePhotoGrant(token: string, sessionId: string): InvoicePhotoGrant | null {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined || token.length > 4096) return null;
  const expected = Buffer.from(mac(payload, sessionId));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    return grantSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
  } catch {
    return null;
  }
}

export interface InvoicePhotoObjects {
  start(id: string): Promise<{ uploadUrl: string }>;
  readUpload(grant: InvoicePhotoGrant): Promise<Buffer>;
  readAccepted(objectPath: string): Promise<Buffer | null>;
  save(relativePath: string, bytes: Buffer): Promise<void>;
  remove(relativePath: string): Promise<void>;
}

export class PrivateInvoicePhotoObjects implements InvoicePhotoObjects {
  private readonly objects = new ObjectStorageService();

  async start(id: string) {
    const { uploadUrl } = await this.objects.getScopedUploadURL(invoicePhotoStagingPath(id));
    return { uploadUrl };
  }

  async readUpload(grant: InvoicePhotoGrant): Promise<Buffer> {
    let file;
    try {
      file = await this.objects.getObjectEntityFile(`/objects/${invoicePhotoStagingPath(grant.id)}`, {
        allowInvoicePhoto: true,
      });
    } catch (error) {
      if (error instanceof ObjectNotFoundError) throw new InvoiceError(404, "PHOTO_UPLOAD_MISSING");
      throw error;
    }
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size) > INVOICE_PHOTO_MAX_BYTES) {
      throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
    }
    if (Number(metadata.size) !== grant.fileSize || !metadata.generation) {
      throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
    }
    // Pin verified generation so a second PUT cannot swap in larger bytes.
    const stream = file.bucket.file(file.name, { generation: metadata.generation }).createReadStream();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > grant.fileSize || size > INVOICE_PHOTO_MAX_BYTES) {
        throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
      }
      chunks.push(bytes);
    }
    if (size !== grant.fileSize) {
      throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
    }
    return Buffer.concat(chunks);
  }

  async readAccepted(objectPath: string): Promise<Buffer | null> {
    try {
      const file = await this.objects.getObjectEntityFile(objectPath, { allowInvoicePhoto: true });
      const [bytes] = await file.download();
      return bytes as Buffer;
    } catch (error) {
      if (error instanceof ObjectNotFoundError) return null;
      throw error;
    }
  }

  async save(relativePath: string, bytes: Buffer): Promise<void> {
    await this.objects.saveBufferToPrivatePath(relativePath, bytes, "image/jpeg");
  }

  remove(relativePath: string): Promise<void> {
    return this.objects.deletePrivatePath(relativePath);
  }
}

export const removeInvoicePhotoStaging = (objects: InvoicePhotoObjects, id: string) =>
  objects.remove(invoicePhotoStagingPath(id));
