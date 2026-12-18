import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { FileUp, Loader2, Upload, X } from "lucide-react";
import {
  MAP_LAYER_CATALOG, MAP_LAYER_CATEGORIES, MAP_LAYER_PRESET_COLORS,
  type CustomerMapLayer, type MapLayerCategory,
} from "@shared/schema";
import { queryClient } from "@/lib/queryClient";
import { useCustomerScope } from "@/lib/customerScope";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Shared map-layer editor allow-list (same as the server): projected access role admin, office or mapping. */
export const MAP_LAYER_EDITOR_ROLES = ["admin", "office", "mapping"] as const;
export const canEditMapLayers = (accessRole?: string | null) =>
  !!accessRole && (MAP_LAYER_EDITOR_ROLES as readonly string[]).includes(accessRole);

const CATEGORY_LABEL_KEYS: Record<MapLayerCategory, string> = {
  base: "propertyMaps.baseLayers", community: "propertyMaps.communitySeason",
  snow: "propertyMaps.snowSeason", custom: "propertyMaps.customLayers",
};

/** Thrown when the browser PUT to storage fails, so no layer row is written. */
class StorageUploadError extends Error {}

/**
 * One user-facing sentence for a failed upload. API errors arrive as `Error("<status>: <body>")`
 * from apiRequest; the map-layer routes answer `{ code, message }`, so show that message.
 */
export function mapLayerUploadErrorMessage(error: unknown, t: TFunction, fallbackKey = "propertyMaps.layerCreateFailed"): string {
  if (error instanceof StorageUploadError) return t("propertyMaps.fileUploadFailed");
  const raw = error instanceof Error ? error.message : "";
  if (raw === "company-changed") return t("propertyMaps.companyChanged");
  const match = raw.match(/^\d{3}:\s*([\s\S]*)$/);
  if (match) {
    try {
      const body = JSON.parse(match[1]) as { message?: unknown };
      if (typeof body?.message === "string" && body.message.trim()) return body.message.trim();
    } catch { /* not JSON: fall back */ }
  }
  return t(fallbackKey);
}

/** Layer writes change the layer list and the Snow Plan's "has map" state. */
export function invalidateMapLayerReads(customerId: string) {
  void queryClient.invalidateQueries({ queryKey: ["/api/customers", customerId, "map-layers"] });
  void queryClient.invalidateQueries({ queryKey: ["/api/snow/plan"] });
}

const contentTypeFor = (file: File) =>
  file.type || (/\.kmz$/i.test(file.name) ? "application/vnd.google-earth.kmz" : "application/vnd.google-earth.kml+xml");

interface Props {
  customerId: string;
  layers: CustomerMapLayer[];
  open: boolean;
  onOpenChange(open: boolean): void;
}

export default function MapLayerUploadDialog({ customerId, layers, open, onOpenChange }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const scope = useCustomerScope();
  const [category, setCategory] = useState<MapLayerCategory>("community");
  const [layerType, setLayerType] = useState("");
  const [customName, setCustomName] = useState("");
  const [color, setColor] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setCategory("community"); setLayerType(""); setCustomName(""); setColor(""); setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  };
  useEffect(() => { if (!open) reset(); }, [open]);

  const isCustom = category === "custom";
  const trimmedName = customName.trim();
  const existing = isCustom
    ? (trimmedName ? layers.find(l => l.category === "custom" && l.name.trim().toLowerCase() === trimmedName.toLowerCase()) : undefined)
    : (layerType ? layers.find(l => l.category === category && l.layerType === layerType) : undefined);
  const usedColors = new Set(layers.map(l => (l.color ?? "").toUpperCase()));
  // A colour taken after it was picked (list refetch) no longer counts as chosen.
  const chosenColor = color && !usedColors.has(color.toUpperCase()) ? color : "";
  const typeChosen = isCustom ? !!trimmedName : !!layerType;
  const complete = !!file && typeChosen && (!!existing || !!chosenColor);
  const allColorsUsed = MAP_LAYER_PRESET_COLORS.every(c => usedColors.has(c.hex.toUpperCase()));

  const pickType = (value: string) => {
    setLayerType(value);
    const preset = MAP_LAYER_CATALOG.find(l => l.type === value);
    setColor(preset && !usedColors.has(preset.color.toUpperCase()) ? preset.color : "");
  };

  const upload = async () => {
    if (!file || !complete || uploading) return;
    const started = scope.companyId;
    const base = `/api/customers/${customerId}/map-layers`;
    setUploading(true);
    try {
      const urlRes = await scope.request("POST", `${base}/upload-url`, { fileName: file.name, contentType: contentTypeFor(file) });
      scope.assertSameCompany(started);
      const { uploadURL, objectPath } = await urlRes.json() as { uploadURL: string; objectPath: string };
      scope.assertSameCompany(started);
      let put: Response;
      try {
        put = await fetch(uploadURL, { method: "PUT", body: file, headers: { "Content-Type": contentTypeFor(file) } });
      } catch {
        throw new StorageUploadError();
      }
      scope.assertSameCompany(started);
      if (!put.ok) throw new StorageUploadError();
      if (existing) {
        await scope.request("PATCH", `${base}/${existing.id}`, { kmlPath: objectPath });
      } else {
        const preset = MAP_LAYER_CATALOG.find(l => l.type === layerType);
        await scope.request("POST", base, isCustom
          ? { name: trimmedName, layerType: "custom", category: "custom", kmlPath: objectPath, color: chosenColor }
          : { name: trimmedName || preset?.label || layerType, layerType, category, kmlPath: objectPath, color: chosenColor });
      }
      scope.assertSameCompany(started);
      invalidateMapLayerReads(customerId);
      toast({ title: t("propertyMaps.layerUploaded") });
      reset();
      onOpenChange(false);
    } catch (error) {
      toast({ title: mapLayerUploadErrorMessage(error, t), variant: "destructive" });
      // Keep the form and chosen file; clear the input so choosing the same file again still fires.
      if (fileRef.current) fileRef.current.value = "";
    } finally {
      setUploading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!uploading) onOpenChange(next); }}>
      <DialogContent className="max-w-md max-h-[90vh] flex flex-col" data-testid="dialog-map-layer-upload">
        <DialogHeader>
          <DialogTitle>{t("propertyMaps.addMapLayer")}</DialogTitle>
          <DialogDescription>{t("propertyMaps.description")}</DialogDescription>
        </DialogHeader>
        <div className="overflow-y-auto flex-1 space-y-4 pr-1">
          <div className="space-y-2">
            <Label>{t("propertyMaps.layerCategory")}</Label>
            <Select value={category} disabled={uploading}
              onValueChange={v => { setCategory(v as MapLayerCategory); setLayerType(""); setColor(""); }}>
              <SelectTrigger data-testid="select-layer-category"><SelectValue /></SelectTrigger>
              <SelectContent>
                {MAP_LAYER_CATEGORIES.map(c => <SelectItem key={c} value={c}>{t(CATEGORY_LABEL_KEYS[c])}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {!isCustom ? (
            <>
              <div className="space-y-2">
                <Label>{t("propertyMaps.layerType")}</Label>
                <Select value={layerType} onValueChange={pickType} disabled={uploading}>
                  <SelectTrigger data-testid="select-layer-type"><SelectValue placeholder={t("propertyMaps.selectLayerType")} /></SelectTrigger>
                  <SelectContent>
                    {MAP_LAYER_CATALOG.filter(l => l.category === category).map(type => (
                      <SelectItem key={type.type} value={type.type}>
                        <span className="flex items-center gap-2">
                          <span className="w-3 h-3 rounded" style={{ backgroundColor: type.color }} aria-hidden="true" />{type.label}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="map-layer-name">{t("propertyMaps.customName")}</Label>
                <Input id="map-layer-name" data-testid="input-layer-name" value={customName} disabled={uploading}
                  onChange={e => setCustomName(e.target.value)} placeholder={t("propertyMaps.overrideDefault")} />
              </div>
            </>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="map-layer-custom-name">{t("propertyMaps.layerName")} <span className="text-destructive">*</span></Label>
              <Input id="map-layer-custom-name" data-testid="input-custom-layer-name" value={customName} disabled={uploading}
                onChange={e => setCustomName(e.target.value)} placeholder={t("propertyMaps.enterLayerName")} />
            </div>
          )}

          {existing ? (
            <p className="text-sm rounded-md border bg-muted/40 px-3 py-2" data-testid="text-map-layer-replaces">
              {t("propertyMaps.replacesLayer", { name: existing.name })}
            </p>
          ) : (
            <div className="space-y-2">
              <Label>{t("propertyMaps.layerColor")}</Label>
              <div className="flex flex-wrap gap-2">
                {MAP_LAYER_PRESET_COLORS.map(c => {
                  const used = usedColors.has(c.hex.toUpperCase());
                  const selected = chosenColor.toUpperCase() === c.hex.toUpperCase();
                  return (
                    <button key={c.hex} type="button" disabled={used || uploading} onClick={() => setColor(c.hex)}
                      title={c.name} aria-label={c.name} aria-pressed={selected}
                      className={`w-8 h-8 rounded-md border-2 ${selected ? "border-primary ring-2 ring-primary ring-offset-2" : used ? "opacity-30 cursor-not-allowed" : "border-transparent"}`}
                      style={{ backgroundColor: c.hex }} data-testid={`color-${c.hex.slice(1)}`}>
                      {used && <X className="w-4 h-4 mx-auto text-black/50" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
              {allColorsUsed
                ? <p className="text-xs text-destructive">{t("propertyMaps.allColorsInUse")}</p>
                : typeChosen && !chosenColor && <p className="text-xs text-muted-foreground" data-testid="text-pick-color">{t("propertyMaps.pickColor")}</p>}
            </div>
          )}

          <div className="space-y-2">
            <Label>{t("propertyMaps.kmlFile")}</Label>
            <input ref={fileRef} type="file" accept=".kml,.kmz" className="sr-only" tabIndex={-1} aria-hidden="true"
              data-testid="input-layer-file" disabled={uploading}
              onChange={e => { const next = e.target.files?.[0]; if (next) setFile(next); }} />
            <div className="flex items-center gap-2 min-w-0">
              <Button type="button" variant="outline" size="sm" disabled={uploading}
                onClick={() => fileRef.current?.click()} data-testid="button-choose-layer-file">
                <FileUp className="w-4 h-4 mr-2" />{t("propertyMaps.chooseFile")}
              </Button>
              <span className="text-sm truncate min-w-0" data-testid="text-layer-file-name">
                {file ? file.name : <span className="text-muted-foreground">{t("propertyMaps.noFileChosen")}</span>}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">{t("propertyMaps.acceptsKml")}</p>
          </div>
        </div>
        <DialogFooter className="pt-4">
          <Button variant="outline" disabled={uploading} onClick={() => onOpenChange(false)} data-testid="button-cancel-map-layer">
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void upload()} disabled={!complete || uploading} data-testid="button-upload-map-layer">
            {uploading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" /> : <Upload className="w-4 h-4 mr-2" aria-hidden="true" />}
            {uploading ? t("propertyMaps.uploading") : t("propertyMaps.upload")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
