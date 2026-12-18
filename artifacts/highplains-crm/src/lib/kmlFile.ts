import { kml as kmlToGeoJsonLib } from "@tmcw/togeojson";
import JSZip from "jszip";

/** Shared KML/KMZ reader: the map viewer (fetched files) and the upload panel (local files) parse the same way. */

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

/** A .kml (text) or .kmz (zip holding a .kml) buffer as GeoJSON. Throws with a short reason when it can't be read. */
export async function parseKmlOrKmzBuffer(buf: ArrayBuffer): Promise<GeoJSON.FeatureCollection> {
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

/** Number of features that have a geometry (areas, lines or points). */
export function countMapShapes(fc: GeoJSON.FeatureCollection): number {
  return fc.features.filter(f => f.geometry != null).length;
}
