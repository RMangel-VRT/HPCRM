// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LayerMapViewer from "./LayerMapViewer";

const fx = vi.hoisted(() => ({ fit: vi.fn(), layers: [
  { id: "snow", customerId: "property", category: "snow", name: "Plow", kmlPath: "/snow", layerType: "truck_plow" },
  { id: "grounds", customerId: "property", category: "base", name: "Grounds", kmlPath: "/grounds", layerType: "base" },
] }));
const mockMap = { getContainer: () => document.body, invalidateSize: vi.fn(), getSize: () => ({ x: 800, y: 600 }), fitBounds: fx.fit };
vi.mock("react-leaflet", () => ({
  MapContainer: ({ children }: any) => <div>{children}</div>,
  TileLayer: () => null, GeoJSON: () => null, ZoomControl: () => null, Marker: () => null,
  useMap: () => mockMap,
}));
vi.mock("@/lib/customerScope", () => ({ useCustomerScope: () => ({
  enabled: true, scope: ["company", "user"], getJson: async () => fx.layers,
}) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
beforeEach(() => {
  fx.fit.mockClear();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => setTimeout(fn, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(
    `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><Point><coordinates>-105,${url === "/snow" ? 40 : 50},0</coordinates></Point></Placemark></Document></kml>`,
  )));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each([true, false])("initial snow-only categories=%s determines visibility and fitted bounds, with manual choices retained", async snowOnly => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><LayerMapViewer customerId="property" initialCategories={snowOnly ? ["snow"] : undefined} /></QueryClientProvider>);
  await waitFor(() => expect(fx.fit).toHaveBeenCalled());
  expect(screen.getByTestId("chip-layer-snow").className).toContain("bg-primary");
  expect(screen.getByTestId("chip-layer-grounds").className.includes("bg-primary")).toBe(!snowOnly);
  const bounds = fx.fit.mock.calls.at(-1)![0];
  expect(bounds.getSouth()).toBe(40);
  expect(bounds.getNorth()).toBe(snowOnly ? 40 : 50);
  fireEvent.click(screen.getByTestId("chip-layer-grounds"));
  expect(screen.getByTestId("chip-layer-grounds").className.includes("bg-primary")).toBe(snowOnly);
  await act(async () => { qc.setQueryData(["/api/customers", "property", "map-layers", "company", "user"], fx.layers.map(l => ({ ...l }))); });
  expect(screen.getByTestId("chip-layer-grounds").className.includes("bg-primary")).toBe(snowOnly);
  qc.clear();
});

it("preserves caller-owned layer visibility over initial category defaults", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><LayerMapViewer customerId="property"
    initialCategories={["snow"]} shownLayerIds={new Set(["grounds"])} /></QueryClientProvider>);
  await waitFor(() => expect(fx.fit).toHaveBeenCalled());
  expect(fx.fit.mock.calls.at(-1)![0].getSouth()).toBe(50);
  expect(fx.fit.mock.calls.at(-1)![0].getNorth()).toBe(50);
  qc.clear();
});

it("refetches a layer whose kmlPath changed and drops layers removed from the list", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><LayerMapViewer customerId="property" /></QueryClientProvider>);
  await waitFor(() => expect(fx.fit).toHaveBeenCalled());
  const fetched = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(c => c[0]);
  expect(fetched().sort()).toEqual(["/grounds", "/snow"]);
  fx.fit.mockClear();
  await act(async () => {
    qc.setQueryData(["/api/customers", "property", "map-layers", "company", "user"],
      [{ ...fx.layers[0], kmlPath: "/snow-v2" }]);
  });
  await waitFor(() => expect(fetched()).toContain("/snow-v2"));
  expect(fetched().filter(u => u === "/snow")).toHaveLength(1);
  expect(screen.queryByTestId("chip-layer-grounds")).toBeNull();
  // The replacement file (north 50 in the fixture) now drives the fitted bounds; the removed layer no longer does.
  await waitFor(() => expect(fx.fit).toHaveBeenCalled());
  const bounds = fx.fit.mock.calls.at(-1)![0];
  expect(bounds.getSouth()).toBe(50);
  expect(bounds.getNorth()).toBe(50);
  qc.clear();
});
