import { useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { File as FileIcon, FileImage, FileText, Map as MapIcon, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import LayerMapViewer from "@/components/LayerMapViewer";
import { DocumentLightbox } from "@/components/customer/documents/DocumentLightbox";
import { documentKind, type CustomerDocumentDto } from "@/components/customer/documents/documentModel";
import { customerPageHref } from "@/components/customer/customerPages";
import { shortDate, shortDateYear } from "@/lib/snow";

export type SnowMapProperty = {
  id: string; name: string; hasSnowMap: boolean;
  settings: { mapRequestedOn: string | null };
  snowMapDocuments?: CustomerDocumentDto[] | null;
};

/** Older fixtures/responses may predate SN7's snowMapDocuments. */
export const snowMapDocs = (p: { snowMapDocuments?: CustomerDocumentDto[] | null }) => p.snowMapDocuments ?? [];
export const hasAnySnowMap = (p: SnowMapProperty) => p.hasSnowMap || snowMapDocs(p).length > 0;
export const snowMapDocumentsHref = (customerId: string) => `${customerPageHref(customerId, "documents")}&filter=snow_map`;

const time = (v: string) => { const n = new Date(v).getTime(); return Number.isFinite(n) ? n : 0; };
const stop = (e: SyntheticEvent) => e.stopPropagation();
const amber = "border-[hsl(var(--est-warn))] text-[hsl(var(--est-warn))] hover:text-[hsl(var(--est-warn))] bg-[hsl(var(--est-warn-bg))]";

/**
 * SN7: Map (drawn snow layers) and PDF (snow_map documents) controls.
 * The wrapper swallows click/pointer/drag events, including those bubbling from
 * portalled popover, lightbox and viewer content, so cards never open or drag.
 */
export function SnowMapButtons({ property, canEdit, size = "sm" }: { property: SnowMapProperty; canEdit: boolean; size?: "sm" | "md" }) {
  const { t } = useTranslation();
  const [, navigate] = useLocation();
  const [viewer, setViewer] = useState(false);
  const mapRef = useRef<HTMLButtonElement>(null);
  const [listOpen, setListOpen] = useState(false);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const docs = [...snowMapDocs(property)].sort((a, b) => time(b.createdAt) - time(a.createdAt));
  const images = docs.filter(d => documentKind(d) === "image");
  const requested = property.settings.mapRequestedOn;
  const dim = size === "md" ? "h-8 min-w-8" : "h-7 min-w-7";

  const openDoc = (d: CustomerDocumentDto) => {
    const kind = documentKind(d);
    if (kind === "image") { setLightbox(Math.max(0, images.findIndex(x => x.id === d.id))); return; }
    // Synchronous inside the click so popup blockers allow it.
    window.open(kind === "pdf" ? d.openUrl : d.downloadUrl, "_blank", "noopener");
  };

  const missingTip = (key: string) => requested ? t("snow.plan.requestedOn", { date: shortDate(requested) }) : t(key);

  const withTip = (tip: string | null, disabled: boolean, node: ReactNode) => {
    if (!tip) return node;
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          {/* Disabled buttons get no pointer/focus events; the span keeps the tooltip discoverable. */}
          {disabled ? <span tabIndex={0} className="inline-flex rounded-md" aria-label={tip}>{node}</span> : node}
        </TooltipTrigger>
        <TooltipContent>{tip}</TooltipContent>
      </Tooltip>
    );
  };

  const base = `${dim} px-1.5 gap-1 text-xs`;

  /* ---------- Map ---------- */
  const mapLabel = t("snow.maps.mapLabel", { name: property.name });
  const mapMissing = !property.hasSnowMap;
  const mapBtn = (
    <Button ref={mapRef} type="button" variant="outline" size="sm" draggable={false} aria-label={mapLabel}
      className={`${base} ${mapMissing ? amber : ""} ${mapMissing && !canEdit ? "pointer-events-none" : ""}`}
      disabled={mapMissing && !canEdit} data-testid={`button-snow-map-${property.id}`} data-state-map={mapMissing ? "missing" : "has"}
      onClick={() => mapMissing ? navigate(`/dashboard/maps?customerId=${encodeURIComponent(property.id)}&tab=edit`) : setViewer(true)}>
      <MapIcon className="h-3.5 w-3.5" />
    </Button>
  );

  /* ---------- PDF ---------- */
  const pdfLabel = t("snow.maps.pdfLabel", { name: property.name });
  const pdfMissing = docs.length === 0;
  const pdfBtn = (
    <Button type="button" variant="outline" size="sm" draggable={false} aria-label={pdfLabel}
      className={`${base} ${pdfMissing ? amber : ""} ${pdfMissing && !canEdit ? "pointer-events-none" : ""}`}
      disabled={pdfMissing && !canEdit} data-testid={`button-snow-pdf-${property.id}`} data-state-pdf={pdfMissing ? "missing" : docs.length > 1 ? "many" : "one"}
      onClick={() => {
        if (pdfMissing) navigate(snowMapDocumentsHref(property.id));
        else if (docs.length === 1) openDoc(docs[0]);
        else setListOpen(o => !o);
      }}>
      <FileText className="h-3.5 w-3.5" />
      {docs.length > 1 && <span className="tabular-nums text-[10.5px] font-semibold" data-testid={`count-snow-pdf-${property.id}`}>{docs.length}</span>}
    </Button>
  );

  return (
    <TooltipProvider delayDuration={200}>
      <span className="inline-flex items-center gap-1" draggable={false} data-testid={`snow-map-buttons-${property.id}`}
        onClick={stop} onPointerDown={stop} onMouseDown={stop} onKeyDown={stop}
        onDragStart={e => { e.preventDefault(); e.stopPropagation(); }}>
        {withTip(mapMissing ? missingTip("snow.maps.noLayers") : null, mapMissing && !canEdit, mapBtn)}
        {docs.length > 1 ? (
          <Popover open={listOpen} onOpenChange={setListOpen}>
            <PopoverTrigger asChild>{pdfBtn}</PopoverTrigger>
            <PopoverContent align="start" className="w-72 p-1" data-testid={`popover-snow-pdfs-${property.id}`}>
              <div className="px-2 pt-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t("snow.maps.files", { count: docs.length })}</div>
              <ul role="list">
                {docs.map(d => {
                  const kind = documentKind(d);
                  const Icon = kind === "pdf" ? FileText : kind === "image" ? FileImage : FileIcon;
                  return (
                    <li key={d.id}>
                      <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => { setListOpen(false); openDoc(d); }} data-testid={`button-snow-pdf-file-${d.id}`}>
                        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{d.name}</span>
                        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{shortDateYear(d.createdAt.slice(0, 10))}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </PopoverContent>
          </Popover>
        ) : withTip(pdfMissing ? missingTip("snow.maps.noPdfs") : null, pdfMissing && !canEdit, pdfBtn)}

        {images.length > 0 && <DocumentLightbox images={images} index={lightbox} onIndexChange={setLightbox} onClose={() => setLightbox(null)} />}

        <Dialog open={viewer} onOpenChange={setViewer}>
          <DialogContent
            className="left-0 top-0 translate-x-0 translate-y-0 data-[state=closed]:slide-out-to-left-0 data-[state=closed]:slide-out-to-top-0 data-[state=open]:slide-in-from-left-0 data-[state=open]:slide-in-from-top-0 w-screen max-w-none h-[100dvh] p-0 gap-0 flex flex-col rounded-none sm:rounded-none border-0 z-[60] [&>button.absolute]:hidden"
            data-testid="snow-map-viewer"
            onCloseAutoFocus={e => { e.preventDefault(); mapRef.current?.focus(); }}
            onClick={stop} onPointerDown={stop} onMouseDown={stop} onKeyDown={stop}
            onDragStart={e => { e.preventDefault(); e.stopPropagation(); }}>
            <div className="flex items-center gap-2 border-b px-4 py-2">
              <MapIcon className="h-4 w-4 text-primary" />
              <DialogTitle className="min-w-0 flex-1 truncate text-base font-semibold" data-testid="text-snow-map-title">{property.name}</DialogTitle>
              <DialogDescription className="sr-only">{mapLabel}</DialogDescription>
              <Button type="button" variant="outline" size="sm" onClick={() => setViewer(false)} data-testid="button-snow-map-close">
                <X className="h-4 w-4 mr-1" />{t("snow.maps.close")}
              </Button>
            </div>
            <div className="relative min-h-0 flex-1">
              {viewer && <LayerMapViewer contained customerId={property.id} initialCategories={["snow"]} onClose={() => setViewer(false)} />}
            </div>
          </DialogContent>
        </Dialog>
      </span>
    </TooltipProvider>
  );
}
