import { lazy, Suspense, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle, CheckCircle2, Download, FileText, Info, Loader2, Pencil, Plus, Trash2, Upload, XCircle,
} from "lucide-react";
import {
  CUSTOM_LAYER_COLORS, MAP_LAYER_CATALOG, MAP_LAYER_CATEGORIES,
  type CustomerMapLayer, type MapLayerCategory,
} from "@shared/schema";
import { useCustomerScope } from "@/lib/customerScope";
import { countMapShapes, parseKmlOrKmzBuffer } from "@/lib/kmlFile";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  StorageUploadError, invalidateMapLayerReads, mapLayerContentType, mapLayerErrorCode, mapLayerUploadErrorMessage,
} from "./mapLayerClient";

/**
 * ML4 card-based layer upload panel. Every layer is a card (and a drop target); one inline editor
 * holds a staged file, name and color until Save. Files are read and previewed in the browser first.
 */

// Leaflet loads only when a preview is shown (it needs a browser window at import time).
const MapLayerPreview = lazy(() => import("./MapLayerPreview"));

const CATEGORY_LABEL_KEYS: Record<MapLayerCategory, string> = {
  base: "propertyMaps.baseLayers", community: "propertyMaps.communitySeason",
  snow: "propertyMaps.snowSeason", custom: "propertyMaps.customLayers",
};
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_NAME = 80;

type CatalogEntry = typeof MAP_LAYER_CATALOG[number];
type Target =
  | { kind: "standard"; entry: CatalogEntry }
  | { kind: "custom"; id: string }
  | { kind: "newCustom" };
type Staged =
  | { file: File; status: "reading" }
  | { file: File; status: "error"; reason: string }
  | { file: File; status: "empty" }
  | { file: File; status: "ready"; geoJson: GeoJSON.FeatureCollection; shapes: number };
interface Editor {
  target: Target;
  name: string; color: string;
  /** Values the editor opened (or last saved) with: Cancel reads "Close" while nothing differs. */
  baseName: string; baseColor: string;
  staged: Staged | null;
  fileError: string | null; notice: string | null; error: string | null; saved: string | null;
}

const targetKey = (target: Target) =>
  target.kind === "standard" ? `standard:${target.entry.type}` : target.kind === "custom" ? `custom:${target.id}` : "new";
const time = (value: unknown) => new Date(value as string).getTime() || 0;
const sameHex = (a?: string | null, b?: string | null) => (a ?? "").toUpperCase() === (b ?? "").toUpperCase();
/** Stored name of the file (kmlPath's last segment, without the upload timestamp prefix). */
const fileNameOf = (kmlPath: string) => (kmlPath.split("/").pop() ?? kmlPath).replace(/^\d+_/, "");
const readBuffer = (file: File): Promise<ArrayBuffer> => typeof file.arrayBuffer === "function"
  ? file.arrayBuffer()
  : new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Read failed"));
    reader.readAsArrayBuffer(file);
  });

interface Props {
  customerId: string;
  customerName: string;
  layers: CustomerMapLayer[];
  /** Lets a surrounding dialog refuse to close while a save is running. */
  onSavingChange?(saving: boolean): void;
}

export default function MapLayerUploadPanel({ customerId, customerName, layers, onSavingChange }: Props) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const scope = useCustomerScope();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  /** The last server answer for a saved layer, shown until the refetched list catches up. */
  const [lastSaved, setLastSaved] = useState<CustomerMapLayer | null>(null);
  const busyRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  /** A file already PUT to storage: a retried Save reuses its path instead of uploading again. */
  const uploaded = useRef(new WeakMap<File, string>());
  const busy = saving || deleting;
  const base = `/api/customers/${customerId}/map-layers`;

  const merged = useMemo(() => {
    if (!lastSaved) return layers;
    const index = layers.findIndex(l => l.id === lastSaved.id);
    if (index < 0) return [...layers, lastSaved];
    if (time(layers[index].updatedAt) >= time(lastSaved.updatedAt)) return layers;
    const copy = [...layers]; copy[index] = lastSaved; return copy;
  }, [layers, lastSaved]);
  useEffect(() => {
    if (!lastSaved) return;
    const current = layers.find(l => l.id === lastSaved.id);
    if (current && time(current.updatedAt) >= time(lastSaved.updatedAt)) setLastSaved(null);
  }, [layers, lastSaved]);

  const customLayers = merged.filter(l => l.category === "custom");
  const layerFor = (target: Target): CustomerMapLayer | undefined =>
    target.kind === "standard" ? merged.find(l => l.category === target.entry.category && l.layerType === target.entry.type)
      : target.kind === "custom" ? merged.find(l => l.id === target.id) : undefined;
  const usedCustomColors = (exceptId?: string) =>
    new Set(customLayers.filter(l => l.id !== exceptId).map(l => (l.color ?? "").toUpperCase()));
  const firstFreeColor = () => {
    const used = usedCustomColors();
    return CUSTOM_LAYER_COLORS.find(c => !used.has(c.hex.toUpperCase()))?.hex ?? "";
  };

  useEffect(() => { onSavingChange?.(saving); }, [saving]);
  useEffect(() => {
    if (!saving) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saving]);

  const editorLayer = editor ? layerFor(editor.target) : undefined;
  // A custom layer removed elsewhere closes its editor.
  useEffect(() => {
    if (editor?.target.kind === "custom" && !editorLayer && !busy) setEditor(null);
  }, [editor?.target, editorLayer, busy]);

  const fresh = (target: Target, layer = layerFor(target)): Editor => {
    const name = layer?.name ?? (target.kind === "standard" ? target.entry.label : "");
    const color = target.kind === "standard" ? target.entry.color : layer?.color ?? firstFreeColor();
    return { target, name, color, baseName: name, baseColor: color, staged: null, fileError: null, notice: null, error: null, saved: null };
  };
  const patchEditor = (change: Partial<Editor>) => setEditor(prev => prev && { ...prev, ...change });

  const readStaged = async (file: File) => {
    let next: Staged;
    try {
      const geoJson = await parseKmlOrKmzBuffer(await readBuffer(file));
      const shapes = countMapShapes(geoJson);
      next = shapes > 0 ? { file, status: "ready", geoJson, shapes } : { file, status: "empty" };
    } catch (error) {
      next = { file, status: "error", reason: error instanceof Error ? error.message : String(error) };
    }
    setEditor(prev => prev && prev.staged?.file === file ? { ...prev, staged: next } : prev);
  };

  /** Checks, then reads the first file. Nothing is sent to the server here. */
  const stageFiles = (files: File[]) => {
    const file = files[0];
    if (!file) return;
    const notice = files.length > 1 ? t("propertyMaps.oneFileOnly", { name: file.name }) : null;
    const problem = !/\.km[lz]$/i.test(file.name) ? t("propertyMaps.fileTypeInvalid")
      : file.size > MAX_FILE_BYTES ? t("propertyMaps.fileTooLarge")
      : file.size === 0 ? t("propertyMaps.fileEmpty") : null;
    if (problem) { patchEditor({ staged: null, fileError: problem, notice, error: null, saved: null }); return; }
    patchEditor({ staged: { file, status: "reading" }, fileError: null, notice, error: null, saved: null });
    void readStaged(file);
  };

  const noFreeColor = (target: Target) => target.kind === "newCustom" && !firstFreeColor();

  const openEditor = (target: Target, files?: File[]) => {
    if (busyRef.current) { patchEditor({ notice: t("propertyMaps.waitForUpload") }); return; }
    const same = editor && targetKey(editor.target) === targetKey(target);
    if (same && !files) { setEditor(null); return; }
    if (!same) setEditor(fresh(target));
    if (files?.length && !noFreeColor(target)) stageFiles(files);
  };
  useEffect(() => { editorRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }, [editor && targetKey(editor.target)]);

  const closeEditor = () => { if (!busyRef.current) setEditor(null); };
  const chooseFile = () => fileInput.current?.click();

  const save = async () => {
    if (!editor || busyRef.current) return;
    const { target, staged } = editor;
    const layer = layerFor(target);
    const isCustom = target.kind !== "standard";
    const name = editor.name.trim();
    if (!name || name.length > MAX_NAME) { patchEditor({ error: t("propertyMaps.nameInvalid"), saved: null }); return; }
    if (isCustom && customLayers.some(l => l.id !== layer?.id && l.name.trim().toLowerCase() === name.toLowerCase())) {
      patchEditor({ error: t("propertyMaps.duplicateCustomName", { name }), saved: null }); return;
    }
    const ready = staged?.status === "ready" ? staged : null;
    const nameChanged = !!layer && name !== layer.name;
    const colorChanged = !!layer && isCustom && !sameHex(editor.color, layer.color);
    const started = scope.companyId;
    busyRef.current = true; setSaving(true);
    patchEditor({ error: null, saved: null, notice: null });
    try {
      let kmlPath: string | undefined;
      if (ready) {
        kmlPath = uploaded.current.get(ready.file);
        if (!kmlPath) {
          const contentType = mapLayerContentType(ready.file);
          const urlRes = await scope.request("POST", `${base}/upload-url`, { fileName: ready.file.name, contentType });
          scope.assertSameCompany(started);
          const { uploadURL, objectPath } = await urlRes.json() as { uploadURL: string; objectPath: string };
          scope.assertSameCompany(started);
          let put: Response;
          try {
            put = await fetch(uploadURL, { method: "PUT", body: ready.file, headers: { "Content-Type": contentType } });
          } catch {
            throw new StorageUploadError();
          }
          scope.assertSameCompany(started);
          if (!put.ok) throw new StorageUploadError();
          uploaded.current.set(ready.file, objectPath);
          kmlPath = objectPath;
        }
      }
      let result: CustomerMapLayer | null;
      if (layer) {
        const body: { kmlPath?: string; name?: string; color?: string } = {};
        if (kmlPath) body.kmlPath = kmlPath;
        if (nameChanged) body.name = name;
        if (colorChanged) body.color = editor.color;
        result = await (await scope.request("PATCH", `${base}/${layer.id}`, body)).json().catch(() => null);
      } else {
        const body = target.kind === "standard"
          ? { name, layerType: target.entry.type, category: target.entry.category, kmlPath, color: target.entry.color }
          : { name, layerType: "custom", category: "custom", kmlPath, color: editor.color };
        result = await (await scope.request("POST", base, body)).json().catch(() => null);
      }
      scope.assertSameCompany(started);
      invalidateMapLayerReads(customerId);
      const savedName = result?.name ?? name, savedColor = result?.color ?? editor.color;
      if (result?.id) setLastSaved(result);
      const parts = [
        nameChanged && t("propertyMaps.savedPartName"),
        colorChanged && t("propertyMaps.savedPartColor"),
        ready && t("propertyMaps.savedPartFile", { count: ready.shapes }),
      ].filter(Boolean);
      const message = layer
        ? t("propertyMaps.savedChanges", { parts: parts.join(", ") })
        : t("propertyMaps.savedNew", { name: savedName, count: ready?.shapes ?? 0 });
      setEditor(prev => prev && {
        ...prev,
        target: !layer && isCustom && result?.id ? { kind: "custom", id: result.id } : prev.target,
        name: savedName, color: target.kind === "standard" ? prev.color : savedColor,
        baseName: savedName, baseColor: target.kind === "standard" ? prev.color : savedColor,
        staged: null, fileError: null, notice: null, error: null, saved: message,
      });
    } catch (error) {
      if (!layer && mapLayerErrorCode(error) === "MAP_LAYER_EXISTS" && await recoverExisting(target, name, started)) return;
      patchEditor({ error: `${mapLayerUploadErrorMessage(error, t)} ${t("propertyMaps.nothingChanged")}` });
    } finally {
      busyRef.current = false; setSaving(false);
    }
  };

  /** A create found the layer already there (stale list): reopen as that layer's Edit, keeping the staged file. */
  const recoverExisting = async (target: Target, name: string, started: string | null) => {
    try {
      invalidateMapLayerReads(customerId);
      const list = await scope.getJson<CustomerMapLayer[]>(base);
      scope.assertSameCompany(started);
      const found = target.kind === "standard"
        ? list.find(l => l.category === target.entry.category && l.layerType === target.entry.type)
        : list.find(l => l.category === "custom" && l.name.trim().toLowerCase() === name.toLowerCase());
      if (!found) return false;
      setLastSaved(found);
      setEditor(prev => prev && {
        ...prev,
        target: target.kind === "standard" ? target : { kind: "custom", id: found.id },
        name: found.name, baseName: found.name,
        color: target.kind === "standard" ? prev.color : found.color, baseColor: target.kind === "standard" ? prev.color : found.color,
        error: null, saved: null, notice: t("propertyMaps.addedBySomeoneElse"),
      });
      return true;
    } catch {
      return false;
    }
  };

  const deleteLayer = async () => {
    const layer = editor && layerFor(editor.target);
    if (!layer || busyRef.current) return;
    busyRef.current = true; setDeleting(true);
    try {
      await scope.request("DELETE", `${base}/${layer.id}`);
      invalidateMapLayerReads(customerId);
      if (lastSaved?.id === layer.id) setLastSaved(null);
      setEditor(null);
      toast({ title: t("propertyMaps.layerDeleted") });
    } catch (error) {
      patchEditor({ error: mapLayerUploadErrorMessage(error, t, "propertyMaps.layerDeleteFailed"), saved: null });
    } finally {
      busyRef.current = false; setDeleting(false); setConfirmDelete(false);
    }
  };

  const formatDate = (value: unknown) => {
    const date = new Date(value as string);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(i18n?.language, { month: "short", day: "numeric", year: "numeric" });
  };

  /* ---------- cards ---------- */
  const dragHandlers = (key: string, onFiles: (files: File[]) => void) => ({
    onDragOver: (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); if (dragKey !== key) setDragKey(key); },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragKey(k => (k === key ? null : k));
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault(); e.stopPropagation(); setDragKey(null);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) onFiles(files);
    },
  });

  const card = (target: Target, testId: string, content: {
    layer?: CustomerMapLayer; title: string; color: string; adder?: boolean;
  }) => {
    const key = targetKey(target);
    const open = !!editor && targetKey(editor.target) === key;
    const dragging = dragKey === key;
    const { layer, title, color, adder } = content;
    const dropLabel = adder ? t("propertyMaps.dropToAddCustom") : layer ? t("propertyMaps.dropToReplace") : t("propertyMaps.dropToUpload");
    return (
      <div key={key} data-testid={testId} data-state={adder ? "add" : layer ? "uploaded" : "missing"}
        {...dragHandlers(key, files => openEditor(target, files))}
        className={cn(
          "relative flex items-center gap-3 rounded-lg border p-3 min-w-0 transition-colors",
          layer ? "bg-card border-solid shadow-sm" : "bg-muted border-dashed",
          open && "border-primary bg-primary/5",
          dragging && "border-2 border-dashed border-primary bg-primary/10",
        )}>
        {adder ? <Plus className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
          : layer ? <span className="h-3.5 w-3.5 flex-shrink-0 rounded-full border border-black/10" style={{ backgroundColor: color }} aria-hidden="true" data-testid="dot-filled" />
          : <span className="h-3.5 w-3.5 flex-shrink-0 rounded-full border-2 bg-transparent" style={{ borderColor: color }} aria-hidden="true" data-testid="dot-hollow" />}
        <div className="min-w-0 flex-1">
          <p className={cn("text-sm font-medium truncate", !layer && !adder && "text-muted-foreground")}>{title}</p>
          {adder ? <p className="text-xs text-muted-foreground">{t("propertyMaps.addYourOwnLayer")}</p>
            : layer ? (
              <p className="text-xs text-muted-foreground flex items-center gap-1 min-w-0">
                <CheckCircle2 className="h-3.5 w-3.5 flex-shrink-0 text-[hsl(var(--success))]" aria-hidden="true" />
                <span className="truncate">{t("propertyMaps.uploadedUpdated", { date: formatDate(layer.updatedAt) })}</span>
              </p>
            ) : <p className="text-xs text-[hsl(var(--warning))]">{t("propertyMaps.notUploaded")}</p>}
        </div>
        {adder ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} aria-expanded={open}
            onClick={() => openEditor(target)} data-testid="button-add-custom-layer">
            <Plus className="h-4 w-4 mr-1" aria-hidden="true" />{t("common.add")}
          </Button>
        ) : layer ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} aria-expanded={open}
            aria-label={t("propertyMaps.editLayerNamed", { name: layer.name })}
            onClick={() => openEditor(target)} data-testid={`button-edit-layer-${layer.id}`}>
            <Pencil className="h-4 w-4 mr-1" aria-hidden="true" />{t("common.edit")}
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={busy} aria-expanded={open}
            aria-label={t("propertyMaps.uploadLayerNamed", { name: title })}
            onClick={() => openEditor(target)} data-testid={`button-upload-layer-${target.kind === "standard" ? target.entry.type : "custom"}`}>
            <Upload className="h-4 w-4 mr-1" aria-hidden="true" />{t("propertyMaps.upload")}
          </Button>
        )}
        {dragging && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg bg-background/85 text-sm font-medium text-primary">
            {dropLabel}
          </div>
        )}
      </div>
    );
  };

  /* ---------- editor ---------- */
  const renderEditor = () => {
    if (!editor) return null;
    const { target, staged } = editor;
    const layer = editorLayer;
    const isCustom = target.kind !== "standard";
    const displayColor = target.kind === "standard" ? target.entry.color : editor.color || layer?.color || "#9CA3AF";
    const usedColors = usedCustomColors(layer?.id);
    const blockedNoColor = !layer && noFreeColor(target);
    const ready = staged?.status === "ready";
    const nameTrim = editor.name.trim();
    const nameChanged = !!layer && nameTrim !== layer.name;
    const colorChanged = !!layer && isCustom && !sameHex(editor.color, layer.color);
    const dirty = !!staged || editor.name !== editor.baseName || !sameHex(editor.color, editor.baseColor);
    const canSave = !busy && (!staged || ready) && (layer
      ? ready || nameChanged || colorChanged
      : ready && !!nameTrim && (!isCustom || (!!editor.color && !usedColors.has(editor.color.toUpperCase()))));
    const saveLabel = layer ? t("propertyMaps.saveChanges") : t("propertyMaps.saveLayer");
    const title = layer ? t("propertyMaps.editorEdit", { name: layer.name })
      : target.kind === "standard" ? t("propertyMaps.editorUpload", { name: target.entry.label }) : t("propertyMaps.editorAddCustom");
    const dropDisabled = busy || blockedNoColor;
    const zoneDrag = dragKey === "editor-zone";

    return (
      <div ref={editorRef} role="region" aria-label={title} data-testid="map-layer-editor"
        onKeyDown={e => { if (e.key === "Escape" && !busyRef.current) { e.stopPropagation(); closeEditor(); } }}
        className="rounded-lg border-2 border-primary bg-card p-4 space-y-4 shadow-sm">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 text-base font-semibold min-w-0">
            <span className="h-3.5 w-3.5 flex-shrink-0 rounded-full border border-black/10" style={{ backgroundColor: displayColor }} aria-hidden="true" />
            <span className="truncate" data-testid="text-layer-editor-title">{title}</span>
          </h4>
          <p className="text-xs text-muted-foreground">{t("propertyMaps.editorSubtitle", { customer: customerName, action: saveLabel })}</p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="map-layer-name">{t("propertyMaps.layerName")} <span className="text-destructive" aria-hidden="true">*</span></Label>
          <Input id="map-layer-name" data-testid="input-layer-name" value={editor.name} maxLength={MAX_NAME} required disabled={busy}
            placeholder={isCustom ? t("propertyMaps.enterLayerName") : undefined}
            onChange={e => patchEditor({ name: e.target.value, error: null, saved: null })} />
        </div>

        <div className="space-y-1.5">
          <Label>{t("propertyMaps.layerColor")}</Label>
          {target.kind === "standard" ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="text-standard-color">
              <span className="h-6 w-6 rounded-md border" style={{ backgroundColor: target.entry.color }} aria-hidden="true" />
              {t("propertyMaps.standardLayerColor")}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t("propertyMaps.layerColor")}>
                {CUSTOM_LAYER_COLORS.map(c => {
                  const used = usedColors.has(c.hex.toUpperCase());
                  const selected = sameHex(editor.color, c.hex);
                  return (
                    <button key={c.hex} type="button" disabled={used || busy} title={c.name} aria-label={c.name} aria-pressed={selected}
                      onClick={() => patchEditor({ color: c.hex, error: null, saved: null })}
                      className={cn("h-8 w-8 rounded-md border-2",
                        selected ? "border-primary ring-2 ring-primary ring-offset-2" : "border-border",
                        used && "opacity-30 cursor-not-allowed")}
                      style={{ backgroundColor: c.hex }} data-testid={`color-${c.hex.slice(1)}`}>
                      {used && <XCircle className="mx-auto h-4 w-4 text-black/50" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
              {blockedNoColor && <p className="text-xs text-destructive" data-testid="text-no-custom-colors">{t("propertyMaps.allCustomColorsInUse")}</p>}
            </>
          )}
        </div>

        <div className="space-y-2">
          {layer && (
            <div className="flex items-center gap-3 rounded-md border bg-muted/40 px-3 py-2 min-w-0" data-testid="current-layer-file">
              <FileText className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted-foreground">{t("propertyMaps.currentFile")}</p>
                <p className="text-sm truncate">{fileNameOf(layer.kmlPath)}</p>
                <p className="text-xs text-muted-foreground">{t("propertyMaps.updatedOn", { date: formatDate(layer.updatedAt) })}</p>
              </div>
              <Button asChild size="sm" variant="outline">
                <a href={layer.kmlPath} download={fileNameOf(layer.kmlPath)} data-testid={`button-download-layer-${layer.id}`}>
                  <Download className="h-4 w-4 mr-1" aria-hidden="true" />{t("common.download")}
                </a>
              </Button>
            </div>
          )}

          <div data-testid="dropzone-map-layer" aria-disabled={dropDisabled}
            {...(dropDisabled ? {
              onDragOver: (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); },
              onDrop: (e: DragEvent) => {
                e.preventDefault(); e.stopPropagation();
                if (busyRef.current) patchEditor({ notice: t("propertyMaps.waitForUpload") });
              },
            } : dragHandlers("editor-zone", stageFiles))}
            className={cn("rounded-lg border-2 border-dashed p-5 text-center space-y-2 transition-colors",
              zoneDrag ? "border-primary bg-primary/10" : "border-muted-foreground/30",
              dropDisabled && "opacity-60")}>
            <Upload className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm">{layer ? t("propertyMaps.dropToReplaceCurrent") : t("propertyMaps.dropNewFile")}</p>
            <Button type="button" size="sm" disabled={dropDisabled} onClick={chooseFile}
              className="border border-black/20 text-black hover:opacity-90" style={{ backgroundColor: displayColor }}
              data-testid="button-choose-layer-file">
              {t("propertyMaps.selectFile")}
            </Button>
            <p className="text-xs text-muted-foreground">{t("propertyMaps.fileHint")}</p>
            <input ref={fileInput} type="file" accept=".kml,.kmz" className="sr-only" tabIndex={-1} aria-hidden="true"
              data-testid="input-layer-file" disabled={dropDisabled}
              onChange={e => { const files = Array.from(e.target.files ?? []); e.target.value = ""; stageFiles(files); }} />
          </div>

          {staged && <StagedFile staged={staged} existing={!!layer} color={displayColor} busy={busy}
            onChooseAnother={chooseFile} onRemove={() => patchEditor({ staged: null })} />}
          {editor.fileError && <Line tone="error" testId="text-layer-file-error">{editor.fileError}</Line>}
        </div>

        {editor.notice && <Line tone="info" testId="text-layer-notice">{editor.notice}</Line>}
        {editor.error && <Line tone="error" testId="text-layer-error">{editor.error}</Line>}
        {editor.saved && <Line tone="success" testId="text-layer-saved">{editor.saved}</Line>}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <div>
            {layer && (
              <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={busy}
                onClick={() => setConfirmDelete(true)} data-testid={`button-delete-layer-${layer.id}`}>
                <Trash2 className="h-4 w-4 mr-1" aria-hidden="true" />{t("propertyMaps.deleteLayerButton")}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={closeEditor} data-testid="button-cancel-layer-edit">
              {dirty ? t("common.cancel") : t("common.close")}
            </Button>
            <Button type="button" size="sm" disabled={!canSave} onClick={() => void save()} data-testid="button-save-layer">
              {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" aria-hidden="true" />}
              {saving ? t("propertyMaps.saving") : saveLabel}
            </Button>
          </div>
        </div>
      </div>
    );
  };

  const editorCategory: MapLayerCategory | null = !editor ? null
    : editor.target.kind === "standard" ? editor.target.entry.category : "custom";
  const deleteName = editorLayer?.name ?? "";

  return (
    <div className="space-y-6" data-testid="map-layer-upload-panel"
      onDragOver={e => e.preventDefault()} onDrop={e => e.preventDefault()}>
      {MAP_LAYER_CATEGORIES.map(category => {
        const entries = MAP_LAYER_CATALOG.filter(l => l.category === category);
        const isCustom = category === "custom";
        const count = isCustom ? t("propertyMaps.addedCount", { count: customLayers.length })
          : t("propertyMaps.uploadedCount", { done: entries.filter(e => layerFor({ kind: "standard", entry: e })).length, total: entries.length });
        return (
          <section key={category} className="space-y-3" data-testid={`layer-section-${category}`} aria-labelledby={`layer-section-${category}-title`}>
            <div className="flex items-baseline justify-between gap-2">
              <h3 id={`layer-section-${category}-title`} className="text-sm font-semibold">{t(CATEGORY_LABEL_KEYS[category])}</h3>
              <span className="text-xs text-muted-foreground tabular-nums" data-testid={`text-layer-count-${category}`}>{count}</span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {isCustom ? (
                <>
                  {customLayers.map(l => card({ kind: "custom", id: l.id }, `layer-card-custom-${l.id}`,
                    { layer: l, title: l.name, color: l.color || "#9CA3AF" }))}
                  {card({ kind: "newCustom" }, "layer-card-custom-new", { title: t("propertyMaps.customLayerCard"), color: "", adder: true })}
                </>
              ) : entries.map(entry => {
                const layer = layerFor({ kind: "standard", entry });
                return card({ kind: "standard", entry }, `layer-card-${entry.type}`,
                  { layer, title: layer?.name ?? entry.label, color: entry.color });
              })}
            </div>
            {editorCategory === category && renderEditor()}
          </section>
        );
      })}

      <div className="rounded-lg bg-muted p-4 text-sm space-y-2" data-testid="map-layer-help">
        <p className="flex items-center gap-2 font-medium"><Info className="h-4 w-4" aria-hidden="true" />{t("propertyMaps.helpTitle")}</p>
        <ul className="list-disc pl-6 space-y-1 text-muted-foreground">
          <li>{t("propertyMaps.helpOneLayer")}</li>
          <li>{t("propertyMaps.helpFormats")}</li>
          <li>{t("propertyMaps.helpReplace")}</li>
        </ul>
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={open => { if (!deleting) setConfirmDelete(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("propertyMaps.deleteConfirmTitle", { name: deleteName })}</AlertDialogTitle>
            <AlertDialogDescription>{t("propertyMaps.deleteConfirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={deleting} data-testid="button-confirm-delete-layer"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={e => { e.preventDefault(); void deleteLayer(); }}>
              {deleting && <Loader2 className="h-4 w-4 mr-1 animate-spin" aria-hidden="true" />}
              {t("propertyMaps.deleteLayerButton")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Line({ tone, testId, children }: { tone: "error" | "success" | "info" | "warning"; testId?: string; children: ReactNode }) {
  const Icon = tone === "error" ? XCircle : tone === "success" ? CheckCircle2 : tone === "warning" ? AlertTriangle : Info;
  return (
    <p role={tone === "error" ? "alert" : "status"} data-testid={testId}
      className={cn("flex items-start gap-2 text-sm",
        tone === "error" && "text-destructive",
        tone === "success" && "text-[hsl(var(--success))]",
        tone === "warning" && "text-[hsl(var(--warning))]",
        tone === "info" && "text-muted-foreground")}>
      <Icon className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

function StagedFile({ staged, existing, color, busy, onChooseAnother, onRemove }: {
  staged: Staged; existing: boolean; color: string; busy: boolean; onChooseAnother(): void; onRemove(): void;
}) {
  const { t } = useTranslation();
  const name = <span className="font-medium break-all" data-testid="text-staged-file-name">{staged.file.name}</span>;
  if (staged.status === "reading") {
    return (
      <p className="flex items-center gap-2 text-sm" role="status" data-testid="text-file-reading">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{name}<span className="text-muted-foreground">{t("propertyMaps.readingFile")}</span>
      </p>
    );
  }
  if (staged.status !== "ready") {
    return (
      <div className="space-y-2" data-testid="staged-file-problem">
        <Line tone="error" testId="text-file-read-error">
          {staged.status === "error" ? t("propertyMaps.fileReadFailed", { reason: staged.reason }) : t("propertyMaps.fileNoShapes")}
        </Line>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onChooseAnother} data-testid="button-choose-another-file">
          {t("propertyMaps.chooseAnotherFile")}
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-2" data-testid="staged-file-ready">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm min-w-0">
          <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-[hsl(var(--success))]" aria-hidden="true" />
          {name}
          <span className="text-muted-foreground" data-testid="text-shapes-found">{t("propertyMaps.shapesFound", { count: staged.shapes })}</span>
        </p>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onRemove} data-testid="button-remove-staged-file">
          {t("propertyMaps.removeFile")}
        </Button>
      </div>
      <Suspense fallback={<Skeleton className="h-[170px] w-full" />}>
        <MapLayerPreview geoJson={staged.geoJson} color={color} label={t("propertyMaps.previewLabel")} />
      </Suspense>
      {existing && <Line tone="warning" testId="text-will-replace">{t("propertyMaps.willReplaceFile")}</Line>}
    </div>
  );
}
