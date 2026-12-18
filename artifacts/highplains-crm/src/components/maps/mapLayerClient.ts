import type { TFunction } from "i18next";
import { queryClient } from "@/lib/queryClient";

/** Shared map-layer editor allow-list (same as the server): projected access role admin, office or mapping. */
export const MAP_LAYER_EDITOR_ROLES = ["admin", "office", "mapping"] as const;
export const canEditMapLayers = (accessRole?: string | null) =>
  !!accessRole && (MAP_LAYER_EDITOR_ROLES as readonly string[]).includes(accessRole);

/** Thrown when the browser PUT to storage fails, so no layer row is written. */
export class StorageUploadError extends Error {}

/** API errors arrive as `Error("<status>: <body>")` from apiRequest; map-layer routes answer `{ code, message }`. */
function errorBody(error: unknown): { code?: unknown; message?: unknown } | null {
  const raw = error instanceof Error ? error.message : "";
  const match = raw.match(/^\d{3}:\s*([\s\S]*)$/);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

/** The route's error code (e.g. MAP_LAYER_EXISTS), if the error came from a map-layer route. */
export function mapLayerErrorCode(error: unknown): string | null {
  const code = errorBody(error)?.code;
  return typeof code === "string" ? code : null;
}

/** One user-facing sentence for a failed upload: the server's message when it sent one. */
export function mapLayerUploadErrorMessage(error: unknown, t: TFunction, fallbackKey = "propertyMaps.layerCreateFailed"): string {
  if (error instanceof StorageUploadError) return t("propertyMaps.fileUploadFailed");
  if (error instanceof Error && error.message === "company-changed") return t("propertyMaps.companyChanged");
  const message = errorBody(error)?.message;
  if (typeof message === "string" && message.trim()) return message.trim();
  return t(fallbackKey);
}

/** Layer writes change the layer list and the Snow Plan's "has map" state. */
export function invalidateMapLayerReads(customerId: string) {
  void queryClient.invalidateQueries({ queryKey: ["/api/customers", customerId, "map-layers"] });
  void queryClient.invalidateQueries({ queryKey: ["/api/snow/plan"] });
}

export const mapLayerContentType = (file: File) =>
  file.type || (/\.kmz$/i.test(file.name) ? "application/vnd.google-earth.kmz" : "application/vnd.google-earth.kml+xml");
