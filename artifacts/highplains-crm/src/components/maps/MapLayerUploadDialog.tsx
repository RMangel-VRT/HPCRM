import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CustomerMapLayer } from "@shared/schema";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import MapLayerUploadPanel from "./MapLayerUploadPanel";

// Shared helpers keep their ML2/ML3 import path.
export { MAP_LAYER_EDITOR_ROLES, canEditMapLayers, invalidateMapLayerReads, mapLayerUploadErrorMessage } from "./mapLayerClient";

interface Props {
  customerId: string;
  customerName: string;
  layers: CustomerMapLayer[];
  open: boolean;
  onOpenChange(open: boolean): void;
}

/** Property page Add layer: the ML4 card panel in a dialog that cannot close while a save is running. */
export default function MapLayerUploadDialog({ customerId, customerName, layers, open, onOpenChange }: Props) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={next => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col" data-testid="dialog-map-layer-upload"
        onEscapeKeyDown={e => {
          // Esc inside the editor closes only the editor.
          if (saving || (e.target instanceof Element && e.target.closest("[data-testid='map-layer-editor']"))) e.preventDefault();
        }}
        onInteractOutside={e => { if (saving) e.preventDefault(); }}>
        <DialogHeader>
          <DialogTitle>{t("propertyMaps.addMapLayer")}</DialogTitle>
          <DialogDescription>{t("propertyMaps.description")}</DialogDescription>
        </DialogHeader>
        <div className="overflow-y-auto flex-1 pr-1 -mr-1">
          {open && <MapLayerUploadPanel customerId={customerId} customerName={customerName} layers={layers} onSavingChange={setSaving} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}
