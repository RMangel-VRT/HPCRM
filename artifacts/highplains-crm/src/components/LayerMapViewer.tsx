import { useState, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCustomerScope } from "@/lib/customerScope";
import { MAP_LAYER_CATALOG, type CustomerMapLayer, type MapLayerCategory } from "@shared/schema";
import { MapContainer, TileLayer, GeoJSON, useMap, ZoomControl, Marker } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { kml as kmlToGeoJsonLib } from "@tmcw/togeojson";
import JSZip from "jszip";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Layers, X, ChevronLeft, ChevronRight, Map as MapIcon, Satellite, LocateFixed } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";

delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png",
  iconUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png",
  shadowUrl: "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png",
});

/** Stored colour, else the shared catalog default for the layer's type, else the given fallback. */
const layerColor = (layer: CustomerMapLayer, fallback: string) =>
  layer.color || MAP_LAYER_CATALOG.find(l => l.type === layer.layerType && l.category === layer.category)?.color || fallback;

interface LayerData {
  layer: CustomerMapLayer;
  /** The file this entry was loaded from; a different current kmlPath means the file was replaced. */
  kmlPath: string;
  geoJson: GeoJSON.FeatureCollection | null;
  loading: boolean;
  error: boolean;
}

interface LayerMapViewerProps {
  contained?: boolean;
  customerId: string;
  initialCenter?: [number, number];
  initialZoom?: number;
  fullScreen?: boolean;
  onClose?: () => void;
  isVisible?: boolean;
  /** CP2 Property: start on the app's light street map instead of satellite. */
  light?: boolean;
  /** Customer location pin. */
  pin?: [number, number] | null;
  /** When provided, the caller owns layer visibility (Property layer table "Show"). */
  shownLayerIds?: Set<string>;
  /** Initial visibility only; all categories remain available in the layer panel. */
  initialCategories?: MapLayerCategory[];
}

function FitBounds({ bounds, fitTrigger }: { bounds: L.LatLngBounds | null; fitTrigger?: number }) {
  const map = useMap();

  useEffect(() => {
    const container = map.getContainer();
    let raf = requestAnimationFrame(() => map.invalidateSize({ animate: false }));
    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    ro.observe(container);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [map]);

  useEffect(() => {
    if (!bounds || !bounds.isValid()) return;
    let cancelled = false;
    let rafId = 0;
    let attempts = 0;

    const tryFit = () => {
      if (cancelled) return;
      map.invalidateSize({ animate: false });
      const size = map.getSize();
      if (size.x > 0 && size.y > 0) {
        map.fitBounds(bounds, { padding: [50, 50] });
        return;
      }
      if (attempts++ < 60) {
        rafId = requestAnimationFrame(tryFit);
      }
    };

    rafId = requestAnimationFrame(tryFit);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [map, bounds, fitTrigger]);

  return null;
}

function LocateMeControl({ active }: { active: boolean }) {
  const map = useMap();
  const markerRef = useRef<L.CircleMarker | null>(null);
  const circleRef = useRef<L.Circle | null>(null);

  useEffect(() => {
    if (!active) {
      if (markerRef.current) { markerRef.current.remove(); markerRef.current = null; }
      if (circleRef.current) { circleRef.current.remove(); circleRef.current = null; }
      return;
    }

    if (!navigator.geolocation) return;

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        const latlng: L.LatLngExpression = [latitude, longitude];

        if (!markerRef.current) {
          markerRef.current = L.circleMarker(latlng, {
            radius: 8,
            color: "#fff",
            weight: 2.5,
            fillColor: "#3b82f6",
            fillOpacity: 1,
          }).addTo(map);
        } else {
          markerRef.current.setLatLng(latlng);
        }

        if (!circleRef.current) {
          circleRef.current = L.circle(latlng, {
            radius: accuracy,
            color: "#3b82f6",
            fillColor: "#3b82f6",
            fillOpacity: 0.12,
            weight: 1,
          }).addTo(map);
        } else {
          circleRef.current.setLatLng(latlng);
          circleRef.current.setRadius(accuracy);
        }

        map.setView(latlng, Math.max(map.getZoom(), 16));
      },
      (err) => console.warn("Geolocation error:", err),
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    );

    return () => {
      if (markerRef.current) { markerRef.current.remove(); markerRef.current = null; }
      if (circleRef.current) { circleRef.current.remove(); circleRef.current = null; }
    };
  }, [map, active]);

  return null;
}

/** Reset fetched geometry and local visibility when the customer or viewer scope changes. */
export default function LayerMapViewer(props: LayerMapViewerProps) {
  const scope = useCustomerScope();
  return <ScopedLayerMapViewer key={`${props.customerId}|${scope.scope.join("|")}`} {...props} />;
}

function ScopedLayerMapViewer({
  contained = false,
  customerId,
  initialCenter = [39.8283, -98.5795],
  initialZoom = 4,
  fullScreen = false,
  onClose,
  isVisible,
  light = false,
  pin = null,
  shownLayerIds,
  initialCategories,
}: LayerMapViewerProps) {
  const [internalEnabledLayers, setEnabledLayers] = useState<Set<string>>(new Set());
  const enabledLayers = shownLayerIds ?? internalEnabledLayers;
  const [layerData, setLayerData] = useState<Map<string, LayerData>>(new Map());
  const [showLayerPanel, setShowLayerPanel] = useState(!shownLayerIds);
  const [bounds, setBounds] = useState<L.LatLngBounds | null>(null);
  const [useSatellite, setUseSatellite] = useState(!light);
  const [fitTrigger, setFitTrigger] = useState(0);
  const [showMyLocation, setShowMyLocation] = useState(false);
  const { toast } = useToast();
  const errorToastFiredRef = useRef(false);
  const initializedLayers = useRef(new Set<string>());
  /** Layer id -> kmlPath last requested; a late response for an older path is ignored. */
  const requestedPaths = useRef(new Map<string, string>());

  useEffect(() => {
    if (isVisible) setFitTrigger(t => t + 1);
  }, [isVisible]);

  // Same company/viewer-scoped key and request as the Property page, so no unscoped cache entry exists.
  const scope = useCustomerScope();
  const { data: mapLayers = [], isLoading: loadingLayers } = useQuery<CustomerMapLayer[]>({
    queryKey: ["/api/customers", customerId, "map-layers", ...scope.scope],
    queryFn: ({ signal }) => scope.getJson<CustomerMapLayer[]>(`/api/customers/${customerId}/map-layers`, signal),
    enabled: scope.enabled,
  });

  const layerVisibilityKey = mapLayers.map(layer => `${layer.id}:${layer.category}`).join("|");
  const initialCategoryKey = initialCategories?.join("|");
  useEffect(() => {
    const fresh = mapLayers.filter(layer => !initializedLayers.current.has(layer.id));
    const present = new Set(mapLayers.map(layer => layer.id));
    setEnabledLayers(previous => {
      const next = new Set([...previous].filter(id => present.has(id)));
      for (const layer of fresh) {
        if (!initialCategories || initialCategories.includes(layer.category)) next.add(layer.id);
      }
      return next;
    });
    initializedLayers.current = present;
  }, [customerId, layerVisibilityKey, initialCategoryKey]);

  useEffect(() => {
    const current = new Map(mapLayers.map(layer => [layer.id, layer]));
    // Drop removed layers; keep loaded entries' metadata (name, colour) in step with the list.
    for (const id of [...requestedPaths.current.keys()]) if (!current.has(id)) requestedPaths.current.delete(id);
    setLayerData(prev => {
      let changed = false;
      const next = new Map<string, LayerData>();
      prev.forEach((data, id) => {
        const layer = current.get(id);
        if (!layer) { changed = true; return; }
        if (layer !== data.layer && layer.kmlPath === data.kmlPath) { changed = true; next.set(id, { ...data, layer }); }
        else next.set(id, data);
      });
      return changed ? next : prev;
    });

    const settle = (layer: CustomerMapLayer, result: Omit<LayerData, "layer" | "kmlPath" | "loading">) => {
      if (requestedPaths.current.get(layer.id) !== layer.kmlPath) return;
      setLayerData(prev => new Map(prev).set(layer.id, { layer, kmlPath: layer.kmlPath, loading: false, ...result }));
    };
    for (const layer of mapLayers) {
      // Fetch new layers and layers whose file was replaced (kmlPath changed).
      if (requestedPaths.current.get(layer.id) === layer.kmlPath) continue;
      requestedPaths.current.set(layer.id, layer.kmlPath);
      setLayerData(prev => new Map(prev).set(layer.id, { layer, kmlPath: layer.kmlPath, geoJson: null, loading: true, error: false }));
      fetchAndParseKmlOrKmz(layer.kmlPath).then(
        geoJson => settle(layer, { geoJson, error: false }),
        error => {
          console.error(`Error loading layer ${layer.id}:`, error);
          settle(layer, { geoJson: null, error: true });
          if (!errorToastFiredRef.current) {
            errorToastFiredRef.current = true;
            toast({
              title: "Some map layers failed to load",
              description: "One or more property layers could not be displayed. Hover the red layer chip for details.",
              variant: "destructive",
            });
          }
        },
      );
    }
  }, [mapLayers]);

  useEffect(() => {
    const allBounds = L.latLngBounds([]);
    layerData.forEach((data) => {
      if (data.geoJson && enabledLayers.has(data.layer.id)) {
        const layer = L.geoJSON(data.geoJson);
        const layerBounds = layer.getBounds();
        if (layerBounds.isValid()) {
          allBounds.extend(layerBounds);
        }
      }
    });
    setBounds(allBounds.isValid() ? allBounds : null);
  }, [layerData, enabledLayers]);

  const toggleLayer = (layerId: string) => {
    setEnabledLayers((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(layerId)) {
        newSet.delete(layerId);
      } else {
        newSet.add(layerId);
      }
      return newSet;
    });
  };

  const baseLayers = mapLayers.filter((l) => l.category === "base");
  const communityLayers = mapLayers.filter((l) => l.category === "community");
  const snowLayers = mapLayers.filter((l) => l.category === "snow");
  const customLayers = mapLayers.filter((l) => l.category === "custom");

  const mapCenter: [number, number] = initialCenter;

  if (loadingLayers) {
    return (
      <div className={fullScreen && !contained ? "fixed inset-0 bg-background z-50" : "absolute inset-0"}>
        <Skeleton className="w-full h-full" />
      </div>
    );
  }

  if (mapLayers.length === 0 && !pin) {
    return (
      <div className={fullScreen && !contained ? "fixed inset-0 bg-background z-50 flex items-center justify-center" : "absolute inset-0 flex items-center justify-center border rounded-md"}>
        {fullScreen && onClose && (
          <div className="absolute top-4 right-4 z-[1000]">
            <Button variant="outline" size="icon" onClick={onClose} data-testid="button-close-map-viewer">
              <X className="w-4 h-4" />
            </Button>
          </div>
        )}
        <div className="text-center text-muted-foreground">
          <Layers className="w-12 h-12 mx-auto mb-2 opacity-50" />
          <p>No map layers uploaded for this property</p>
          {fullScreen && onClose && (
            <Button variant="outline" className="mt-4" onClick={onClose} data-testid="button-back-from-map">
              Back to List
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={fullScreen && !contained ? "fixed inset-0 bg-background z-50" : "absolute inset-0"}>
      {/* Top toolbar - compact horizontal strip */}
      <div className="absolute top-3 left-3 right-3 z-[1000] flex items-center justify-between pointer-events-none">
        {/* Left controls - layers and map type */}
        <div className="flex items-center gap-1 pointer-events-auto">
          <Button
            variant="secondary"
            size="icon"
            className="h-9 w-9 bg-white/90 backdrop-blur-sm text-black shadow-md border-0 hover:bg-white dark:bg-black/80 dark:text-white dark:hover:bg-black"
            onClick={() => setShowLayerPanel(!showLayerPanel)}
            data-testid="button-toggle-layers"
          >
            <Layers className="w-4 h-4" />
          </Button>
          <Button
            variant="secondary"
            size="icon"
            className="h-9 w-9 bg-white/90 backdrop-blur-sm text-black shadow-md border-0 hover:bg-white dark:bg-black/80 dark:text-white dark:hover:bg-black"
            onClick={() => setUseSatellite(!useSatellite)}
            data-testid="button-toggle-satellite"
          >
            {useSatellite ? <MapIcon className="w-4 h-4" /> : <Satellite className="w-4 h-4" />}
          </Button>
          <Button
            variant="secondary"
            size="icon"
            className={`h-9 w-9 backdrop-blur-sm shadow-md border-0 transition-colors ${
              showMyLocation
                ? "bg-blue-500 text-white hover:bg-blue-600"
                : "bg-white/90 text-black hover:bg-white dark:bg-black/80 dark:text-white dark:hover:bg-black"
            }`}
            onClick={() => setShowMyLocation(!showMyLocation)}
            title={showMyLocation ? "Hide my location" : "Show my location"}
            data-testid="button-toggle-my-location"
          >
            <LocateFixed className="w-4 h-4" />
          </Button>
        </div>
        
        {/* Right control - close button */}
        {fullScreen && onClose && (
          <Button 
            variant="secondary"
            size="icon"
            className="h-9 w-9 bg-white/90 backdrop-blur-sm text-black shadow-md border-0 hover:bg-white dark:bg-black/80 dark:text-white dark:hover:bg-black pointer-events-auto"
            onClick={onClose} 
            data-testid="button-close-map-viewer"
          >
            <X className="w-4 h-4" />
          </Button>
        )}
      </div>

      {/* Layer panel - slides down from top */}
      {showLayerPanel && (
        <div className="absolute top-14 left-3 right-3 z-[1000] max-h-[50vh] overflow-auto bg-white/95 backdrop-blur-sm dark:bg-black/90 rounded-lg shadow-lg">
          <div className="p-3 space-y-3">
            {baseLayers.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Base</p>
                <div className="flex flex-wrap gap-2">
                  {baseLayers.map((layer) => {
                    const data = layerData.get(layer.id);
                    const isEnabled = enabledLayers.has(layer.id);
                    return (
                      <button
                        key={layer.id}
                        onClick={() => toggleLayer(layer.id)}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded-full text-xs transition-all ${
                          data?.error
                            ? 'bg-red-100 text-red-800 ring-1 ring-red-300 dark:bg-red-900/40 dark:text-red-200 dark:ring-red-800'
                            : isEnabled
                            ? 'bg-primary text-primary-foreground shadow-sm'
                            : 'bg-muted/50 text-muted-foreground hover:bg-muted'
                        }`}
                        title={data?.error ? "Failed to load this map layer (KML/KMZ could not be fetched or parsed)" : undefined}
                        data-testid={`chip-layer-${layer.id}`}
                      >
                        <div
                          className="w-2.5 h-2.5 rounded-full border border-current/30"
                          style={{ backgroundColor: layerColor(layer, "#FFFFFF") }}
                        />
                        <span className="truncate max-w-[100px]">{layer.name}</span>
                        {data?.loading && <span className="text-[8px]">...</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {communityLayers.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Community</p>
                <div className="flex flex-wrap gap-2">
                  {communityLayers.map((layer) => {
                    const data = layerData.get(layer.id);
                    const isEnabled = enabledLayers.has(layer.id);
                    return (
                      <button
                        key={layer.id}
                        onClick={() => toggleLayer(layer.id)}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded-full text-xs transition-all ${
                          data?.error
                            ? 'bg-red-100 text-red-800 ring-1 ring-red-300 dark:bg-red-900/40 dark:text-red-200 dark:ring-red-800'
                            : isEnabled
                            ? 'bg-primary text-primary-foreground shadow-sm'
                            : 'bg-muted/50 text-muted-foreground hover:bg-muted'
                        }`}
                        title={data?.error ? "Failed to load this map layer (KML/KMZ could not be fetched or parsed)" : undefined}
                        data-testid={`chip-layer-${layer.id}`}
                      >
                        <div
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: layerColor(layer, "#22c55e") }}
                        />
                        <span className="truncate max-w-[100px]">{layer.name}</span>
                        {data?.loading && <span className="text-[8px]">...</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {snowLayers.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Snow</p>
                <div className="flex flex-wrap gap-2">
                  {snowLayers.map((layer) => {
                    const data = layerData.get(layer.id);
                    const isEnabled = enabledLayers.has(layer.id);
                    return (
                      <button
                        key={layer.id}
                        onClick={() => toggleLayer(layer.id)}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded-full text-xs transition-all ${
                          data?.error
                            ? 'bg-red-100 text-red-800 ring-1 ring-red-300 dark:bg-red-900/40 dark:text-red-200 dark:ring-red-800'
                            : isEnabled
                            ? 'bg-primary text-primary-foreground shadow-sm'
                            : 'bg-muted/50 text-muted-foreground hover:bg-muted'
                        }`}
                        title={data?.error ? "Failed to load this map layer (KML/KMZ could not be fetched or parsed)" : undefined}
                        data-testid={`chip-layer-${layer.id}`}
                      >
                        <div
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: layerColor(layer, "#3b82f6") }}
                        />
                        <span className="truncate max-w-[100px]">{layer.name}</span>
                        {data?.loading && <span className="text-[8px]">...</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {customLayers.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Custom</p>
                <div className="flex flex-wrap gap-2">
                  {customLayers.map((layer) => {
                    const data = layerData.get(layer.id);
                    const isEnabled = enabledLayers.has(layer.id);
                    return (
                      <button
                        key={layer.id}
                        onClick={() => toggleLayer(layer.id)}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded-full text-xs transition-all ${
                          data?.error
                            ? 'bg-red-100 text-red-800 ring-1 ring-red-300 dark:bg-red-900/40 dark:text-red-200 dark:ring-red-800'
                            : isEnabled
                            ? 'bg-primary text-primary-foreground shadow-sm'
                            : 'bg-muted/50 text-muted-foreground hover:bg-muted'
                        }`}
                        title={data?.error ? "Failed to load this map layer (KML/KMZ could not be fetched or parsed)" : undefined}
                        data-testid={`chip-layer-${layer.id}`}
                      >
                        <div
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: layerColor(layer, "#6b7280") }}
                        />
                        <span className="truncate max-w-[100px]">{layer.name}</span>
                        {data?.loading && <span className="text-[8px]">...</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <MapContainer
        center={mapCenter}
        zoom={initialZoom}
        maxZoom={21}
        zoomControl={false}
        style={{ height: "100%", width: "100%" }}
        className="z-0 [&_.leaflet-control-zoom]:!left-3 [&_.leaflet-control-zoom]:!bottom-3 [&_.leaflet-control-zoom]:!top-auto"
      >
        <ZoomControl position="bottomleft" />
        {useSatellite ? (
          <TileLayer
            attribution='&copy; Google Maps'
            url="https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}"
            maxZoom={21}
          />
        ) : (
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            maxZoom={19}
          />
        )}
        <FitBounds bounds={bounds} fitTrigger={fitTrigger} />
        <LocateMeControl active={showMyLocation} />
        {pin && <Marker position={pin} />}

        {Array.from(layerData.values()).map((data) => {
          if (!data.geoJson || !enabledLayers.has(data.layer.id)) return null;
          const isOutlineOnly = data.layer.layerType === "community_outline";
          return (
            <GeoJSON
              // GeoJSON reads `data` only on mount: a replaced file needs a new key.
              key={`${data.layer.id}:${data.kmlPath}`}
              data={data.geoJson}
              style={{
                color: layerColor(data.layer, "#3388ff"),
                weight: isOutlineOnly ? 3 : 2,
                opacity: 1,
                fillOpacity: isOutlineOnly ? 0 : 0.3,
              }}
            />
          );
        })}
      </MapContainer>
    </div>
  );
}

function isZip(buf: ArrayBuffer): boolean {
  const view = new Uint8Array(buf);
  if (view.length < 4) return false;
  return (
    view[0] === 0x50 &&
    view[1] === 0x4b &&
    (view[2] === 0x03 || view[2] === 0x05) &&
    (view[3] === 0x04 || view[3] === 0x06)
  );
}

function parseKmlString(kmlText: string): GeoJSON.FeatureCollection {
  const parser = new DOMParser();
  const doc = parser.parseFromString(kmlText, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new Error("Invalid KML: XML parser error");
  }
  return kmlToGeoJsonLib(doc) as GeoJSON.FeatureCollection;
}

async function fetchAndParseKmlOrKmz(url: string): Promise<GeoJSON.FeatureCollection> {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) {
    throw new Error(`Failed to fetch layer: ${response.status} ${response.statusText}`);
  }
  const buf = await response.arrayBuffer();

  if (isZip(buf)) {
    const zip = await JSZip.loadAsync(buf);
    let kmlEntry: JSZip.JSZipObject | null = null;
    zip.forEach((_path, entry) => {
      if (kmlEntry || entry.dir) return;
      if (/\.kml$/i.test(entry.name)) kmlEntry = entry;
    });
    if (!kmlEntry) {
      throw new Error("KMZ archive contains no .kml file");
    }
    const kmlText = await (kmlEntry as JSZip.JSZipObject).async("string");
    return parseKmlString(kmlText);
  }

  const kmlText = new TextDecoder("utf-8").decode(buf);
  return parseKmlString(kmlText);
}
