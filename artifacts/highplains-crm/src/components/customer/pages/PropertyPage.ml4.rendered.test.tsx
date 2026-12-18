// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Customer } from "@shared/schema";

/* ML4: Property page Add layer opens the card panel in a dialog; the layer table stays as it was. */
const fx = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${Object.values(o).join("|")}` : k), i18n: { language: "en" } }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeRole: "office", accessRole: "office", activeCompanyId: "co1" } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/LayerMapViewer", () => ({ default: () => <div data-testid="layer-map-viewer" /> }));
vi.mock("@/components/CustomerLocationEditor", () => ({ default: () => null }));
vi.mock("@/components/CustomerSchedulingSection", () => ({ default: () => null }));
vi.mock("@/components/customer/SiteDetailsCard", () => ({ default: () => null }));
vi.mock("@/components/customer/documents/MapPdfsCard", () => ({ MapPdfsCard: () => null }));
vi.mock("@/components/maps/MapLayerPreview", () => ({ default: () => null }));
vi.mock("@/lib/queryClient", async original => ({
  ...await original<typeof import("@/lib/queryClient")>(),
  apiRequest: async (method: string, url: string) => {
    fx.calls.push(`${method} ${url}`);
    return new Response(JSON.stringify([{ id: "l1", customerId: "c1", companyId: "co1", category: "snow", layerType: "truck_plow",
      name: "Truck Plow", kmlPath: "/objects/map-layers/co1/c1/x.kml", color: "#FFFF00", isActive: "true", displayOrder: 0, updatedAt: "2026-12-01T00:00:00Z" }]));
  },
}));
import PropertyPage from "./PropertyPage";

const customer = { id: "c1", companyId: "co1", name: "Willow Bend", locationLat: null, locationLng: null } as unknown as Customer;
beforeEach(() => { fx.calls = []; });
afterEach(() => cleanup());

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return render(<PropertyPage customer={customer} canEditLocation canEditLayers canEditCustomer />, { wrapper: wrap });
}

describe("PropertyPage — ML4 Add layer", () => {
  it("Add layer opens the panel dialog for this customer; the layer table and its controls stay", async () => {
    mount();
    expect(await screen.findByTestId("layer-item-l1")).toBeTruthy();
    expect(screen.getByTestId("checkbox-show-layer-l1")).toBeTruthy();
    expect(screen.getByTestId("button-layer-actions-l1")).toBeTruthy();
    expect(screen.queryByTestId("dialog-map-layer-upload")).toBeNull();
    fireEvent.click(screen.getByTestId("button-add-map-layer"));
    const dialog = await screen.findByTestId("dialog-map-layer-upload");
    expect(dialog.className).toContain("max-w-3xl");
    expect(screen.getByText("propertyMaps.addMapLayer")).toBeTruthy();
    expect(screen.getByTestId("layer-card-truck_plow").getAttribute("data-state")).toBe("uploaded");
    fireEvent.click(screen.getByTestId("button-edit-layer-l1"));
    expect(screen.getByTestId("map-layer-editor").textContent).toContain("Willow Bend");
    expect(fx.calls).toEqual(["GET /api/customers/c1/map-layers"]);
  });
});
