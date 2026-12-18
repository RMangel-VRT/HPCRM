import type { Express, Request, Response } from "express";
import { z } from "zod/v4";
import { insertCustomerMapLayerSchema, MAP_LAYER_CATALOG, MAP_LAYER_PRESET_COLORS, type CustomerMapLayer, type InsertCustomerMapLayer } from "@workspace/db";
import type { UserWithContext } from "../auth";
import { storage } from "../storage";
import { ObjectNotFoundError, ObjectStorageService } from "../objectStorage";
import { ObjectAccessGroupType, ObjectPermission, setObjectAclPolicy } from "../objectAcl";

/** Map-layer routes. Reads stay open to the active company; writes follow the shared map-layer editor allow-list. */
export const MAP_LAYER_EDITOR_ROLES = ["admin", "office", "mapping"] as const;
export const canEditMapLayers = (user: Pick<UserWithContext, "accessRole">) =>
  (MAP_LAYER_EDITOR_ROLES as readonly string[]).includes(user.accessRole);

type Scope = { companyId: string; customerId: string };

export interface CustomerMapLayerRepository {
  customerExists(scope: Scope): Promise<boolean>;
  list(scope: Scope): Promise<CustomerMapLayer[]>;
  get(id: string, companyId: string): Promise<CustomerMapLayer | undefined>;
  create(layer: InsertCustomerMapLayer): Promise<CustomerMapLayer>;
  updatePath(id: string, companyId: string, kmlPath: string): Promise<CustomerMapLayer | undefined>;
  remove(id: string, companyId: string): Promise<void>;
}

export const customerMapLayerRepository: CustomerMapLayerRepository = {
  customerExists: async scope => !!await storage.getCustomerById(scope.customerId, scope.companyId),
  list: scope => storage.getCustomerMapLayers(scope.customerId, scope.companyId),
  get: (id, companyId) => storage.getCustomerMapLayerById(id, companyId),
  create: layer => storage.createCustomerMapLayer(layer),
  updatePath: (id, companyId, kmlPath) => storage.updateCustomerMapLayer(id, companyId, { kmlPath }),
  remove: (id, companyId) => storage.deleteCustomerMapLayer(id, companyId),
};

/** Storage for KML/KMZ files: same scoped signing as every other uploader, read through PRIVATE_OBJECT_DIR. */
export class MapLayerObjects {
  private service = new ObjectStorageService();
  async upload(subpath: string) {
    const result = await this.service.getScopedUploadURL(subpath);
    return { uploadURL: result.uploadUrl, objectPath: result.storagePath };
  }
  /** Throws ObjectNotFoundError when the upload never landed; otherwise grants company-member read. */
  async shareWithCompany(objectPath: string, ownerId: string, companyId: string) {
    const file = await this.service.getObjectEntityFile(objectPath);
    await setObjectAclPolicy(file, {
      owner: ownerId, visibility: "private",
      aclRules: [{ group: { type: ObjectAccessGroupType.COMPANY_MEMBER, id: companyId }, permission: ObjectPermission.READ }],
    });
  }
}

class MapLayerError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

const MESSAGES = {
  signIn: "Sign in to continue.",
  noCompany: "Choose a company before working with map layers.",
  companyChanged: "Your active company changed. Reload and try again.",
  forbidden: "You don't have permission to change map layers.",
  customer: "This property wasn't found in your active company. Reload and try again.",
  notFound: "This map layer wasn't found. Reload and try again.",
  fileType: "Choose a .kml or .kmz file.",
  invalid: "Some layer details are missing or don't match. Check the layer type, name and color, then try again.",
  pathInvalid: "The uploaded file doesn't belong to this property. Upload the file again.",
  fileMissing: "The file didn't finish uploading. Try again.",
  failed: "The map layer couldn't be saved. Reload and try again.",
};

const uploadInput = z.object({ fileName: z.string().trim().min(1).max(255), contentType: z.string().max(255).optional() });
const replaceInput = z.object({ kmlPath: z.string() }).strict();

export function mapLayerPathBelongs(kmlPath: string, scope: Scope): boolean {
  const prefix = `/objects/map-layers/${scope.companyId}/${scope.customerId}/`;
  if (!kmlPath.startsWith(prefix)) return false;
  const rest = kmlPath.slice(prefix.length).split("/");
  return rest.every(part => part !== "" && part !== "." && part !== "..");
}

function assertPath(kmlPath: string, scope: Scope) {
  if (!mapLayerPathBelongs(kmlPath, scope)) throw new MapLayerError(400, "MAP_LAYER_PATH_INVALID", MESSAGES.pathInvalid);
}

const colorName = (hex: string) =>
  MAP_LAYER_PRESET_COLORS.find(c => c.hex.toUpperCase() === hex.toUpperCase())?.name ?? hex.toUpperCase();
const layerLabel = (layer: Pick<CustomerMapLayer, "category" | "layerType" | "name">) =>
  layer.category === "custom" ? `"${layer.name}"` : (MAP_LAYER_CATALOG.find(l => l.type === layer.layerType)?.label ?? layer.name);

export function registerCustomerMapLayers(app: Express, dependencies: {
  repository?: CustomerMapLayerRepository; objects?: MapLayerObjects;
} = {}) {
  const repo = dependencies.repository ?? customerMapLayerRepository;
  const objects = dependencies.objects ?? new MapLayerObjects();
  const fail = (res: Response, status: number, code: string, message: string) => { res.status(status).json({ code, message }); };
  const handle = (write: boolean, fn: (req: Request, res: Response, user: UserWithContext, scope: Scope) => Promise<void>) =>
    async (req: Request, res: Response): Promise<void> => {
      if (!req.isAuthenticated?.()) return fail(res, 401, "MAP_LAYER_SIGN_IN", MESSAGES.signIn);
      const user = req.user as UserWithContext;
      if (!user.activeCompanyId) return fail(res, 403, "MAP_LAYER_FORBIDDEN", MESSAGES.noCompany);
      const company = req.get("X-Company-Id");
      if (company && company !== user.activeCompanyId) return fail(res, 409, "MAP_LAYER_COMPANY_CHANGED", MESSAGES.companyChanged);
      if (write && !canEditMapLayers(user)) return fail(res, 403, "MAP_LAYER_FORBIDDEN", MESSAGES.forbidden);
      const scope = { companyId: user.activeCompanyId, customerId: String(req.params.customerId) };
      res.set("Cache-Control", "private, no-store");
      try {
        if (!await repo.customerExists(scope)) return fail(res, 404, "MAP_LAYER_CUSTOMER_NOT_FOUND", MESSAGES.customer);
        await fn(req, res, user, scope);
      } catch (error) {
        if (error instanceof MapLayerError) return fail(res, error.status, error.code, error.message);
        if (error instanceof ObjectNotFoundError) return fail(res, 409, "MAP_LAYER_FILE_MISSING", MESSAGES.fileMissing);
        req.log?.error({ err: error }, "Customer map layer operation failed");
        fail(res, 500, "MAP_LAYER_FAILED", MESSAGES.failed);
      }
    };
  /** The layer must exist in the active company AND belong to the URL's customer. */
  const ownedLayer = async (req: Request, scope: Scope) => {
    const layer = await repo.get(String(req.params.id), scope.companyId);
    if (!layer || layer.customerId !== scope.customerId) throw new MapLayerError(404, "MAP_LAYER_NOT_FOUND", MESSAGES.notFound);
    return layer;
  };

  const root = "/api/customers/:customerId/map-layers";

  app.get(root, handle(false, async (_req, res, _user, scope) => {
    res.json(await repo.list(scope));
  }));

  app.post(`${root}/upload-url`, handle(true, async (req, res, _user, scope) => {
    const input = uploadInput.safeParse(req.body ?? {});
    if (!input.success || !/\.km[lz]$/i.test(input.data.fileName))
      throw new MapLayerError(400, "MAP_LAYER_FILE_TYPE", MESSAGES.fileType);
    // Same sanitizing as before, plus collapsing dot runs: the scoped signer rejects any "..".
    const safeName = input.data.fileName.replace(/[^a-zA-Z0-9.-]/g, "_").replace(/\.{2,}/g, ".");
    res.json(await objects.upload(`map-layers/${scope.companyId}/${scope.customerId}/${Date.now()}_${safeName}`));
  }));

  app.post(root, handle(true, async (req, res, user, scope) => {
    const parsed = insertCustomerMapLayerSchema.safeParse({ ...req.body, customerId: scope.customerId, companyId: scope.companyId });
    if (!parsed.success) throw new MapLayerError(400, "MAP_LAYER_INVALID", MESSAGES.invalid);
    const layer = parsed.data;
    assertPath(layer.kmlPath, scope);
    const existing = await repo.list(scope);
    const duplicate = layer.category === "custom"
      ? existing.find(l => l.category === "custom" && l.name.trim().toLowerCase() === layer.name.trim().toLowerCase())
      : existing.find(l => l.category === layer.category && l.layerType === layer.layerType);
    if (duplicate) throw new MapLayerError(409, "MAP_LAYER_EXISTS",
      `This property already has a ${layerLabel(layer)} layer. Upload to replace it.`);
    const sameColor = existing.find(l => (l.color ?? "").toUpperCase() === layer.color.toUpperCase());
    if (sameColor) throw new MapLayerError(409, "MAP_LAYER_COLOR_IN_USE",
      `${colorName(layer.color)} is already used by ${sameColor.name}. Pick another color.`);
    await objects.shareWithCompany(layer.kmlPath, user.id, scope.companyId);
    res.json(await repo.create(layer));
  }));

  app.patch(`${root}/:id`, handle(true, async (req, res, user, scope) => {
    const parsed = replaceInput.safeParse(req.body ?? {});
    if (!parsed.success) throw new MapLayerError(400, "MAP_LAYER_INVALID", "Only a replacement file can be saved here. Upload the file again.");
    const layer = await ownedLayer(req, scope);
    assertPath(parsed.data.kmlPath, scope);
    // Without the ACL the viewer gets 403 for the replacement file.
    await objects.shareWithCompany(parsed.data.kmlPath, user.id, scope.companyId);
    const updated = await repo.updatePath(layer.id, scope.companyId, parsed.data.kmlPath);
    if (!updated) throw new MapLayerError(404, "MAP_LAYER_NOT_FOUND", MESSAGES.notFound);
    res.json(updated);
  }));

  app.delete(`${root}/:id`, handle(true, async (req, res, _user, scope) => {
    const layer = await ownedLayer(req, scope);
    // The stored file is intentionally left in place (storage cleanup is out of scope).
    await repo.remove(layer.id, scope.companyId);
    res.status(200).send("Deleted");
  }));
}
