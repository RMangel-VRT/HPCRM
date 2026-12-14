import { Storage, File } from "@google-cloud/storage";
import { Response } from "express";
import { randomUUID } from "crypto";
import {
  ObjectAclPolicy,
  ObjectPermission,
  canAccessObject,
  getObjectAclPolicy,
  setObjectAclPolicy,
} from "./objectAcl";

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";

export const objectStorageClient = new Storage({
  credentials: {
    audience: "replit",
    subject_token_type: "access_token",
    token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
    type: "external_account",
    credential_source: {
      url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
      format: {
        type: "json",
        subject_token_field_name: "access_token",
      },
    },
    universe_domain: "googleapis.com",
  },
  projectId: "",
});

export class ObjectNotFoundError extends Error {
  constructor() {
    super("Object not found");
    this.name = "ObjectNotFoundError";
    Object.setPrototypeOf(this, ObjectNotFoundError.prototype);
  }
}

export class ObjectStorageService {
  constructor() {}

  getPublicObjectSearchPaths(): Array<string> {
    const pathsStr = process.env.PUBLIC_OBJECT_SEARCH_PATHS || "";
    const paths = Array.from(
      new Set(
        pathsStr
          .split(",")
          .map((path) => path.trim())
          .filter((path) => path.length > 0)
      )
    );
    if (paths.length === 0) {
      throw new Error(
        "PUBLIC_OBJECT_SEARCH_PATHS not set. Create a bucket in 'Object Storage' " +
          "tool and set PUBLIC_OBJECT_SEARCH_PATHS env var (comma-separated paths)."
      );
    }
    return paths;
  }

  getPrivateObjectDir(): string {
    const dir = process.env.PRIVATE_OBJECT_DIR || "";
    if (!dir) {
      throw new Error(
        "PRIVATE_OBJECT_DIR not set. Create a bucket in 'Object Storage' " +
          "tool and set PRIVATE_OBJECT_DIR env var."
      );
    }
    return dir;
  }

  async searchPublicObject(filePath: string): Promise<File | null> {
    for (const searchPath of this.getPublicObjectSearchPaths()) {
      const fullPath = `${searchPath}/${filePath}`;
      if (this.isReservedEstimatePath(fullPath)) continue;

      const { bucketName, objectName } = parseObjectPath(fullPath);
      const bucket = objectStorageClient.bucket(bucketName);
      const file = bucket.file(objectName);

      const [exists] = await file.exists();
      if (exists) {
        return file;
      }
    }

    return null;
  }

  async downloadObject(file: File, res: Response, cacheTtlSec: number = 3600) {
    try {
      const [metadata] = await file.getMetadata();
      const aclPolicy = await getObjectAclPolicy(file);
      const isPublic = aclPolicy?.visibility === "public";
      res.set({
        "Content-Type": metadata.contentType || "application/octet-stream",
        "Content-Length": metadata.size,
        "Cache-Control": `${
          isPublic ? "public" : "private"
        }, max-age=${cacheTtlSec}`,
      });

      const stream = file.createReadStream();

      stream.on("error", (err) => {
        console.error("Stream error:", err);
        if (!res.headersSent) {
          res.status(500).json({ error: "Error streaming file" });
        }
      });

      stream.pipe(res);
    } catch (error) {
      console.error("Error downloading file:", error);
      if (!res.headersSent) {
        res.status(500).json({ error: "Error downloading file" });
      }
    }
  }

  async getObjectEntityUploadURL(): Promise<string> {
    const privateObjectDir = this.getPrivateObjectDir();
    if (!privateObjectDir) {
      throw new Error(
        "PRIVATE_OBJECT_DIR not set. Create a bucket in 'Object Storage' " +
          "tool and set PRIVATE_OBJECT_DIR env var."
      );
    }

    const objectId = randomUUID();
    const fullPath = `${privateObjectDir}/uploads/${objectId}`;

    const { bucketName, objectName } = parseObjectPath(fullPath);

    return signObjectURL({
      bucketName,
      objectName,
      method: "PUT",
      ttlSec: 900,
    });
  }

  async getScopedUploadURL(scopedSubpath: string): Promise<{ uploadUrl: string; storagePath: string }> {
    const privateObjectDir = this.getPrivateObjectDir();
    if (!privateObjectDir) {
      throw new Error(
        "PRIVATE_OBJECT_DIR not set. Create a bucket in 'Object Storage' " +
          "tool and set PRIVATE_OBJECT_DIR env var."
      );
    }
    const cleaned = scopedSubpath.replace(/^\/+/, "");
    if (cleaned.includes("..") || cleaned.startsWith(ESTIMATE_ISSUED_PDF_PREFIX) || cleaned.startsWith(INVOICE_ISSUED_PDF_PREFIX)) {
      throw new Error("Invalid scoped upload path");
    }
    const dir = privateObjectDir.endsWith("/") ? privateObjectDir.slice(0, -1) : privateObjectDir;
    const fullPath = `${dir}/${cleaned}`;
    const { bucketName, objectName } = parseObjectPath(fullPath);
    const uploadUrl = await signObjectURL({ bucketName, objectName, method: "PUT", ttlSec: 900 });
    const storagePath = `/objects/${cleaned}`;
    return { uploadUrl, storagePath };
  }

  async getObjectEntityFile(objectPath: string, options?: { allowEstimatePhoto?: boolean; allowInvoicePhoto?: boolean; allowSnowPhoto?: boolean; allowIssuedEstimatePdf?: boolean; allowIssuedInvoicePdf?: boolean; allowStatementPdf?: boolean }): Promise<File> {
    if (!objectPath.startsWith("/objects/")) {
      throw new ObjectNotFoundError();
    }

    const parts = objectPath.slice(1).split("/");
    if (parts.length < 2) {
      throw new ObjectNotFoundError();
    }

    const entityId = parts.slice(1).join("/");
    // Estimate, invoice, and snow photo uploads have dedicated, row-scoped readers.
    // Legacy registration and generic object routes cannot claim these paths.
    if (isEstimatePhotoObject(objectPath) && !options?.allowEstimatePhoto) throw new ObjectNotFoundError();
    if (isInvoicePhotoObject(objectPath) && !options?.allowInvoicePhoto) throw new ObjectNotFoundError();
    if (isSnowPhotoObject(objectPath) && !options?.allowSnowPhoto) throw new ObjectNotFoundError();
    if (entityId.startsWith(ESTIMATE_ISSUED_PDF_PREFIX) && !options?.allowIssuedEstimatePdf) throw new ObjectNotFoundError();
    if (entityId.startsWith(INVOICE_ISSUED_PDF_PREFIX) && !options?.allowIssuedInvoicePdf) throw new ObjectNotFoundError();
    if (entityId.startsWith("statements/") && !options?.allowStatementPdf) throw new ObjectNotFoundError();
    let entityDir = this.getPrivateObjectDir();
    if (!entityDir.endsWith("/")) {
      entityDir = `${entityDir}/`;
    }
    const objectEntityPath = `${entityDir}${entityId}`;
    const { bucketName, objectName } = parseObjectPath(objectEntityPath);
    const bucket = objectStorageClient.bucket(bucketName);
    const objectFile = bucket.file(objectName);
    const [exists] = await objectFile.exists();
    if (!exists) {
      throw new ObjectNotFoundError();
    }
    return objectFile;
  }

  /** Ticket completion uploads use the default bucket, not the private-directory prefix. */
  getTicketCompletionPhotoFile(key: string): File {
    const bucket = process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID;
    if (!bucket || !key.startsWith("ticket-photos/")) throw new ObjectNotFoundError();
    return objectStorageClient.bucket(bucket).file(key);
  }

  normalizeObjectEntityPath(rawPath: string): string {
    if (!rawPath.startsWith("https://storage.googleapis.com/")) {
      return rawPath;
    }

    const url = new URL(rawPath);
    const rawObjectPath = url.pathname;

    let objectEntityDir = this.getPrivateObjectDir();
    if (!objectEntityDir.endsWith("/")) {
      objectEntityDir = `${objectEntityDir}/`;
    }

    if (!rawObjectPath.startsWith(objectEntityDir)) {
      return rawObjectPath;
    }

    const entityId = rawObjectPath.slice(objectEntityDir.length);
    return `/objects/${entityId}`;
  }

  async trySetObjectEntityAclPolicy(
    rawPath: string,
    aclPolicy: ObjectAclPolicy
  ): Promise<string> {
    const normalizedPath = this.normalizeObjectEntityPath(rawPath);
    if (!normalizedPath.startsWith("/")) {
      return normalizedPath;
    }

    const objectFile = await this.getObjectEntityFile(normalizedPath);
    await setObjectAclPolicy(objectFile, aclPolicy);
    return normalizedPath;
  }

  async canAccessObjectEntity({
    userId,
    objectFile,
    requestedPermission,
  }: {
    userId?: string;
    objectFile: File;
    requestedPermission?: ObjectPermission;
  }): Promise<boolean> {
    return canAccessObject({
      userId,
      objectFile,
      requestedPermission: requestedPermission ?? ObjectPermission.READ,
    });
  }

  async saveBufferToPrivatePath(relativePath: string, buffer: Buffer, contentType: string): Promise<string> {
    const privateDir = this.getPrivateObjectDir();
    const fullPath = privateDir.endsWith("/")
      ? `${privateDir}${relativePath}`
      : `${privateDir}/${relativePath}`;
    const { bucketName, objectName } = parseObjectPath(fullPath);
    const bucket = objectStorageClient.bucket(bucketName);
    await bucket.file(objectName).save(buffer, { contentType });
    return fullPath;
  }

  async downloadByPath(fullGcsPath: string): Promise<Buffer> {
    if (this.isReservedEstimatePath(fullGcsPath)) throw new ObjectNotFoundError();
    const { bucketName, objectName } = parseObjectPath(fullGcsPath);
    const bucket = objectStorageClient.bucket(bucketName);
    const [data] = await bucket.file(objectName).download();
    return data as Buffer;
  }

  private isReservedEstimatePath(fullGcsPath: string): boolean {
    const directory = process.env.PRIVATE_OBJECT_DIR?.replace(/^\/|\/$/g, "");
    const path = fullGcsPath.replace(/^\//, "");
    return !!directory && [ESTIMATE_PHOTO_PREFIX, INVOICE_PHOTO_PREFIX, SNOW_PHOTO_PREFIX, ESTIMATE_ISSUED_PDF_PREFIX, INVOICE_ISSUED_PDF_PREFIX].some(prefix => path.startsWith(`${directory}/${prefix}`));
  }

  /** Only for newly allocated private paths whose owner is rolling back a write. */
  async deletePrivatePath(relativePath: string): Promise<void> {
    if (!relativePath || relativePath.startsWith("/") || relativePath.split("/").some(p => !p || p === "." || p === ".."))
      throw new Error("Invalid private path");
    const fullPath = `${this.getPrivateObjectDir().replace(/\/$/, "")}/${relativePath}`;
    const { bucketName, objectName } = parseObjectPath(fullPath);
    await objectStorageClient.bucket(bucketName).file(objectName).delete({ ignoreNotFound: true });
  }
}

export const ESTIMATE_PHOTO_PREFIX = "estimate-version-photos/";
export const INVOICE_PHOTO_PREFIX = "invoice-photos/";
export const SNOW_PHOTO_PREFIX = "snow-photos/";
export const ESTIMATE_ISSUED_PDF_PREFIX = "estimate-issued-pdfs/";
export const INVOICE_ISSUED_PDF_PREFIX = "invoices/";
export const isEstimatePhotoObject = (path: string) => path.startsWith(`/objects/${ESTIMATE_PHOTO_PREFIX}`);
export const isInvoicePhotoObject = (path: string) => path.startsWith(`/objects/${INVOICE_PHOTO_PREFIX}`);
export const isSnowPhotoObject = (path: string) => path.startsWith(`/objects/${SNOW_PHOTO_PREFIX}`);

function parseObjectPath(path: string): {
  bucketName: string;
  objectName: string;
} {
  if (!path.startsWith("/")) {
    path = `/${path}`;
  }
  const pathParts = path.split("/");
  if (pathParts.length < 3) {
    throw new Error("Invalid path: must contain at least a bucket name");
  }

  const bucketName = pathParts[1];
  const objectName = pathParts.slice(2).join("/");

  return {
    bucketName,
    objectName,
  };
}

export async function signObjectURL({
  bucketName,
  objectName,
  method,
  ttlSec,
}: {
  bucketName: string;
  objectName: string;
  method: "GET" | "PUT" | "DELETE" | "HEAD";
  ttlSec: number;
}): Promise<string> {
  const request = {
    bucket_name: bucketName,
    object_name: objectName,
    method,
    expires_at: new Date(Date.now() + ttlSec * 1000).toISOString(),
  };
  const response = await fetch(
    `${REPLIT_SIDECAR_ENDPOINT}/object-storage/signed-object-url`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
    }
  );
  if (!response.ok) {
    throw new Error(
      `Failed to sign object URL, errorcode: ${response.status}, ` +
        `make sure you're running on Replit`
    );
  }

  const { signed_url: signedURL } = await response.json();
  return signedURL;
}
