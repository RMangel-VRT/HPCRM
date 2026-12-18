import { useEffect, useMemo } from "react";
import { GeoJSON, MapContainer, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

/** Fits once the container has a size (the editor may still be laying out, e.g. inside an opening dialog). */
function Fit({ bounds }: { bounds: L.LatLngBounds }) {
  const map = useMap();
  useEffect(() => {
    let raf = 0, attempts = 0;
    const tryFit = () => {
      map.invalidateSize({ animate: false });
      const size = map.getSize();
      if (size.x > 0 && size.y > 0) { map.fitBounds(bounds, { padding: [16, 16], maxZoom: 19, animate: false }); return; }
      if (attempts++ < 60) raf = requestAnimationFrame(tryFit);
    };
    raf = requestAnimationFrame(tryFit);
    return () => cancelAnimationFrame(raf);
  }, [map, bounds]);
  return null;
}

/** Small, non-interactive satellite preview of a file's shapes in the layer's color. */
export default function MapLayerPreview({ geoJson, color, label }: { geoJson: GeoJSON.FeatureCollection; color: string; label: string }) {
  const bounds = useMemo(() => L.geoJSON(geoJson).getBounds(), [geoJson]);
  return (
    <div className="h-[170px] w-full overflow-hidden rounded-md border" role="img" aria-label={label} data-testid="map-layer-preview">
      <MapContainer
        center={bounds.isValid() ? bounds.getCenter() : [39.8283, -98.5795]}
        zoom={bounds.isValid() ? 16 : 4}
        maxZoom={21}
        style={{ height: "100%", width: "100%" }}
        className="z-0"
        zoomControl={false} attributionControl={false}
        dragging={false} scrollWheelZoom={false} doubleClickZoom={false} touchZoom={false} boxZoom={false} keyboard={false}
      >
        <TileLayer url="https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}" maxZoom={21} />
        {bounds.isValid() && <Fit bounds={bounds} />}
        <GeoJSON data={geoJson} style={{ color, weight: 2, opacity: 1, fillOpacity: 0.3 }}
          pointToLayer={(_f, latlng) => L.circleMarker(latlng, { radius: 5, color, weight: 2, fillOpacity: 0.8 })} />
      </MapContainer>
    </div>
  );
}
