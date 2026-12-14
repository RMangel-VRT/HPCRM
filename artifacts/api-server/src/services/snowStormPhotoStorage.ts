import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import { SNOW_PHOTO_MAX_BYTES, snowPhotoUploadUrlInput } from "@workspace/db";
import { ObjectNotFoundError, ObjectStorageService, SNOW_PHOTO_PREFIX } from "../objectStorage";
import { ImageNormalizeError, IMAGE_NORMALIZE_ERROR_MESSAGE } from "./imageNormalize";
import { SnowError } from "./snowTeams";

const grantSchema = snowPhotoUploadUrlInput.extend({
  id: z.uuid(),
  companyId: z.string(),
  snowEventId: z.string(),
  userId: z.string(),
  expires: z.number(),
});

export type SnowPhotoGrant = z.infer<typeof grantSchema>;

export const snowPhotoStagingPath = (id: string) => `${SNOW_PHOTO_PREFIX}pending/${id}`;
export const snowPhotoAcceptedPath = (id: string) => `${SNOW_PHOTO_PREFIX}accepted/${id}.jpg`;

export function snowPhotoRelativePathFromObjectPath(objectPath: string): string | null {
  const prefix = `/objects/${SNOW_PHOTO_PREFIX}`;
  if (!objectPath.startsWith(prefix)) return null;
  return objectPath.slice("/objects/".length);
}

function mac(payload: string, sessionId: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Session signing is not configured");
  return createHmac("sha256", secret).update(`snow-photo:${sessionId}:${payload}`).digest("base64url");
}

export function signSnowPhotoGrant(grant: SnowPhotoGrant, sessionId: string): string {
  const payload = Buffer.from(JSON.stringify(grant)).toString("base64url");
  return `${payload}.${mac(payload, sessionId)}`;
}

export function readSnowPhotoGrant(token: string, sessionId: string): SnowPhotoGrant | null {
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

export interface SnowPhotoObjects {
  start(id: string): Promise<{ uploadUrl: string }>;
  readUpload(grant: SnowPhotoGrant): Promise<Buffer>;
  readAccepted(objectPath: string): Promise<Buffer | null>;
  save(relativePath: string, bytes: Buffer): Promise<void>;
  remove(relativePath: string): Promise<void>;
}

export class PrivateSnowPhotoObjects implements SnowPhotoObjects {
  private readonly objects = new ObjectStorageService();

  async start(id: string) {
    const { uploadUrl } = await this.objects.getScopedUploadURL(snowPhotoStagingPath(id));
    return { uploadUrl };
  }

  async readUpload(grant: SnowPhotoGrant): Promise<Buffer> {
    let file;
    try {
      file = await this.objects.getObjectEntityFile(`/objects/${snowPhotoStagingPath(grant.id)}`, {
        allowSnowPhoto: true,
      });
    } catch (error) {
      if (error instanceof ObjectNotFoundError) throw new SnowError(404, "Uploaded photo not found");
      throw error;
    }
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size) > SNOW_PHOTO_MAX_BYTES) {
      throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
    }
    if (Number(metadata.size) !== grant.size || !metadata.generation) {
      throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
    }
    const stream = file.bucket.file(file.name, { generation: metadata.generation }).createReadStream();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > grant.size || size > SNOW_PHOTO_MAX_BYTES) {
        throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
      }
      chunks.push(bytes);
    }
    if (size !== grant.size) {
      throw new ImageNormalizeError(415, IMAGE_NORMALIZE_ERROR_MESSAGE);
    }
    return Buffer.concat(chunks);
  }

  async readAccepted(objectPath: string): Promise<Buffer | null> {
    try {
      const file = await this.objects.getObjectEntityFile(objectPath, { allowSnowPhoto: true });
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

export const removeSnowPhotoStaging = (objects: SnowPhotoObjects, id: string) =>
  objects.remove(snowPhotoStagingPath(id));
