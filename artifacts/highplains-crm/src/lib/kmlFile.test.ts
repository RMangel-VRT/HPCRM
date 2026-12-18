// @vitest-environment jsdom
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { countMapShapes, parseKmlOrKmzBuffer } from "./kmlFile";

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
  <Placemark><name>Area</name><Polygon><outerBoundaryIs><LinearRing>
    <coordinates>-104.9,39.7 -104.8,39.7 -104.8,39.8 -104.9,39.7</coordinates>
  </LinearRing></outerBoundaryIs></Polygon></Placemark>
  <Placemark><name>Path</name><LineString><coordinates>-104.9,39.7 -104.8,39.8</coordinates></LineString></Placemark>
  <Placemark><name>Pin</name><Point><coordinates>-104.85,39.75</coordinates></Point></Placemark>
  <Placemark><name>No geometry</name></Placemark>
</Document></kml>`;
const buffer = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

describe("kmlFile", () => {
  it("parses a KML string and counts only features with geometry", async () => {
    const fc = await parseKmlOrKmzBuffer(buffer(KML));
    expect(fc.type).toBe("FeatureCollection");
    expect(countMapShapes(fc)).toBe(3);
  });
  it("parses a zipped KMZ", async () => {
    const zip = new JSZip();
    zip.file("images/readme.txt", "x");
    zip.file("doc.kml", KML);
    const kmz = await zip.generateAsync({ type: "arraybuffer" });
    expect(countMapShapes(await parseKmlOrKmzBuffer(kmz))).toBe(3);
  });
  it("keeps the existing error messages", async () => {
    await expect(parseKmlOrKmzBuffer(buffer("<kml><Document>"))).rejects.toThrow("Invalid KML: XML parser error");
    const zip = new JSZip(); zip.file("a.txt", "x");
    await expect(parseKmlOrKmzBuffer(await zip.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("KMZ archive contains no .kml file");
  });
  it("counts zero shapes for an empty document", async () => {
    expect(countMapShapes(await parseKmlOrKmzBuffer(buffer(`<kml xmlns="http://www.opengis.net/kml/2.2"><Document/></kml>`)))).toBe(0);
  });
});
