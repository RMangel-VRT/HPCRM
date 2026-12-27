import { apiRequest } from "@/lib/queryClient";
import { companyHeaders } from "@/lib/snow";
import { isHeicPhoto } from "@/lib/estimatePhotoUpload";
import type { EquipmentDocumentKind } from "../../../../lib/db/src/equipmentService";

export const EQUIPMENT_FILE_ACCEPT = "image/*,.heic,.heif,.pdf,.doc,.docx,.xls,.xlsx,.txt";

/** iPhone photos become JPEG, which every browser can show. */
async function asViewable(file: File) {
  if (!isHeicPhoto(file)) return file;
  const res = await fetch("/api/convert-heic", {
    method: "POST", credentials: "same-origin", body: file,
    headers: { "Content-Type": file.type || "application/octet-stream" },
  });
  if (!res.ok) throw new Error("This photo could not be read");
  return new File([await res.blob()], file.name.replace(/\.hei[cf]$/i, ".jpg"), { type: "image/jpeg" });
}

/** The private equipment file flow: signed upload, then the record. */
export async function uploadEquipmentFile(
  companyId: string | null | undefined, equipmentId: string, raw: File,
  details?: { jobId: string; documentKind: "photo" | "invoice" } | { documentKind: EquipmentDocumentKind },
) {
  const file = await asViewable(raw);
  const base = `/api/equipment/${equipmentId}/files`;
  const signed = await apiRequest("POST", `${base}/upload-url`, undefined, companyHeaders(companyId));
  const { uploadUrl, storagePath } = await signed.json() as { uploadUrl: string; storagePath: string };
  const contentType = file.type || "application/octet-stream";
  const put = await fetch(uploadUrl, { method: "PUT", body: file, headers: { "Content-Type": contentType } });
  if (!put.ok) throw new Error("The file did not upload");
  const saved = await apiRequest("POST", base, {
    fileName: file.name, fileType: file.type.startsWith("image/") ? "image" : "document", fileSize: file.size,
    storagePath, ...details,
  }, companyHeaders(companyId));
  return saved.json();
}
