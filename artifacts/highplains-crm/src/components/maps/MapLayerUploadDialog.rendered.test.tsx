// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import type { CustomerMapLayer } from "@shared/schema";

/* ML4: the dialog is a thin wrapper around the card panel (Property page Add layer); shared helpers keep their exports. */
const fx = vi.hoisted(() => ({
  calls: [] as string[],
  putGate: null as Promise<void> | null,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${Object.values(o).join("|")}` : k), i18n: { language: "en" } }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeRole: "office", accessRole: "office", activeCompanyId: "co1" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/kmlFile", () => ({
  parseKmlOrKmzBuffer: async () => ({ type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [0, 0] } }] }),
  countMapShapes: () => 1,
}));
vi.mock("./MapLayerPreview", () => ({ default: () => <div data-testid="map-layer-preview" /> }));
vi.mock("@/lib/queryClient", async original => ({
  ...await original<typeof import("@/lib/queryClient")>(),
  apiRequest: async (method: string, url: string, body?: unknown) => {
    fx.calls.push(`${method} ${url}`);
    if (url.endsWith("/upload-url")) return new Response(JSON.stringify({ uploadURL: "https://storage.test/put", objectPath: "/objects/map-layers/co1/c1/1_zone.kml" }));
    return new Response(JSON.stringify({ ...(body as object), id: "n1", updatedAt: "2026-12-18T00:00:00Z" }));
  },
}));
import MapLayerUploadDialog, { canEditMapLayers, mapLayerUploadErrorMessage } from "./MapLayerUploadDialog";

const layer = { id: "l1", customerId: "c1", companyId: "co1", category: "community", layerType: "mowing", name: "Mowing Zones",
  kmlPath: "/objects/map-layers/co1/c1/old.kml", color: "#00FF00", isActive: "true", displayOrder: 0,
  createdAt: new Date(), updatedAt: new Date() } as CustomerMapLayer;

let onOpenChange: ReturnType<typeof vi.fn<(open: boolean) => void>>;
beforeEach(() => {
  fx.calls = []; fx.putGate = null; onOpenChange = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async () => { if (fx.putGate) await fx.putGate; return new Response(null, { status: 200 }); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = () => render(<MapLayerUploadDialog customerId="c1" customerName="Aspen Ridge" layers={[layer]} open onOpenChange={onOpenChange} />);

describe("MapLayerUploadDialog", () => {
  it("shows the card panel with the Add Map Layer title", () => {
    open();
    expect(screen.getByTestId("dialog-map-layer-upload")).toBeTruthy();
    expect(screen.getByText("propertyMaps.addMapLayer")).toBeTruthy();
    expect(screen.getByTestId("map-layer-upload-panel")).toBeTruthy();
    expect(screen.getByTestId("layer-card-mowing").getAttribute("data-state")).toBe("uploaded");
  });

  it("Esc inside the editor closes only the editor; Esc elsewhere closes the dialog", () => {
    open();
    fireEvent.click(screen.getByTestId("button-upload-layer-native_grass"));
    expect(screen.getByTestId("text-layer-editor-title").textContent).toContain("Native Grass Areas");
    fireEvent.keyDown(screen.getByTestId("input-layer-name"), { key: "Escape" });
    expect(screen.queryByTestId("map-layer-editor")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId("button-upload-layer-native_grass"), { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("cannot be closed while a save is running", async () => {
    let release!: () => void;
    fx.putGate = new Promise<void>(r => { release = r; });
    open();
    fireEvent.click(screen.getByTestId("button-upload-layer-native_grass"));
    fireEvent.change(screen.getByTestId("input-layer-file"), { target: { files: [new File(["<kml/>"], "zone.kml")] } });
    await screen.findByTestId("staged-file-ready");
    fireEvent.click(screen.getByTestId("button-save-layer"));
    await waitFor(() => expect(screen.getByTestId("button-save-layer").textContent).toBe("propertyMaps.saving"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await screen.findByTestId("text-layer-saved");
    expect(fx.calls).toEqual(["POST /api/customers/c1/map-layers/upload-url", "POST /api/customers/c1/map-layers"]);
  });

  it("keeps exporting the shared helpers", () => {
    const t = ((k: string) => k) as unknown as TFunction;
    expect(canEditMapLayers("mapping")).toBe(true);
    expect(canEditMapLayers("field")).toBe(false);
    expect(mapLayerUploadErrorMessage(new Error(`409: ${JSON.stringify({ code: "X", message: "Server says no." })}`), t)).toBe("Server says no.");
    expect(mapLayerUploadErrorMessage(new Error("500: Internal Server Error"), t)).toBe("propertyMaps.layerCreateFailed");
  });
});
