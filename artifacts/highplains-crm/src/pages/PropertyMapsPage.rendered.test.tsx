// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/* ML3/ML4: Maps page editing for the shared map-layer editors, card upload panel in the Edit tab, deep link. */
const fx = vi.hoisted(() => ({
  role: "admin",
  calls: [] as string[],
  responses: {} as Record<string, { status: number; body: unknown }>,
  toast: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: "en" } }) }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "u1", activeRole: fx.role, accessRole: fx.role, activeCompanyId: "co1" } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/components/LayerMapViewer", () => ({
  default: (p: { fullScreen?: boolean; customerId: string }) => <div data-testid="layer-map-viewer" data-customer={p.customerId} data-full-screen={String(!!p.fullScreen)} />,
}));
vi.mock("@/lib/queryClient", async original => ({
  ...await original<typeof import("@/lib/queryClient")>(),
  apiRequest: async (method: string, url: string) => {
    fx.calls.push(`${method} ${url}`);
    const r = fx.responses[`${method} ${url}`];
    if (!r) return new Response("[]");
    if (r.status >= 400) throw new Error(`${r.status}: ${typeof r.body === "string" ? r.body : JSON.stringify(r.body)}`);
    return new Response(JSON.stringify(r.body));
  },
}));
import PropertyMapsPage from "./PropertyMapsPage";

const customer = (id: string, name: string, active = "true") => ({
  id, name, active, street: "1 Main St", city: "Denver", state: "CO", zip: "80202",
});
const layer = { id: "l1", customerId: "c1", companyId: "co1", category: "snow", layerType: "truck_plow", name: "Truck Plow",
  kmlPath: "/objects/map-layers/co1/c1/x.kml", color: "#FFFF00", isActive: "true", displayOrder: 0 };

function mount(path = "/dashboard/maps") {
  const [pathname, search = ""] = path.split("?");
  const loc = memoryLocation({ path: pathname, searchPath: search } as Parameters<typeof memoryLocation>[0]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => {
    const url = String(queryKey[0]);
    fx.calls.push(`GET ${url}`);
    if (url === "/api/customers" && queryKey.length === 1) return { customers: [customer("c1", "Aspen Ridge"), customer("c2", "Birch Court")], total: 2 };
    return [];
  } } } });
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}><Router hook={loc.hook} searchHook={loc.searchHook}>{children}</Router></QueryClientProvider>
  );
  return { ...render(<PropertyMapsPage />, { wrapper: wrap }), loc };
}

beforeEach(() => {
  fx.role = "admin"; fx.calls = []; fx.toast.mockReset();
  fx.responses = { "GET /api/customers/c1/map-layers": { status: 200, body: [layer] } };
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const openFromList = async (id = "c1") => fireEvent.click(await screen.findByTestId(`card-customer-map-${id}`));

describe("PropertyMapsPage — ML3 editing", () => {
  it.each(["admin", "office", "mapping"])("%s gets the View / Edit Layers tabs", async role => {
    fx.role = role;
    mount();
    await openFromList();
    expect(screen.getByTestId("tab-view-map")).toBeTruthy();
    expect(screen.getByTestId("tab-edit-layers")).toBeTruthy();
  });

  it.each(["field", "crew_supervisor"])("%s keeps the full-screen read-only viewer with no tabs", async role => {
    fx.role = role;
    mount();
    await openFromList();
    expect(screen.getByTestId("layer-map-viewer").getAttribute("data-full-screen")).toBe("true");
    expect(screen.queryByTestId("tab-edit-layers")).toBeNull();
    expect(screen.queryByTestId("tab-view-map")).toBeNull();
    expect(screen.queryByTestId("button-add-map-layer")).toBeNull();
  });

  it("Edit tab shows the card panel inline (no dialog, no Add layer button)", async () => {
    fx.role = "office";
    mount("/dashboard/maps?customerId=c1&tab=edit");
    expect((await screen.findByTestId("tab-edit-layers")).getAttribute("aria-selected")).toBe("true");
    const card = await screen.findByTestId("layer-card-truck_plow");
    await waitFor(() => expect(card.getAttribute("data-state")).toBe("uploaded"));
    expect(card.textContent).toContain("Truck Plow");
    expect(screen.getByTestId("layer-card-mowing").getAttribute("data-state")).toBe("missing");
    expect(screen.getByTestId("map-layer-upload-panel").parentElement!.className).toContain("max-w-3xl");
    expect(screen.queryByTestId("button-add-map-layer")).toBeNull();
    expect(screen.queryByTestId("dialog-map-layer-upload")).toBeNull();
  });

  it("delete is confirmed in the panel; a failure shows the server's message inline", async () => {
    fx.responses["DELETE /api/customers/c1/map-layers/l1"] = { status: 409, body: { code: "X", message: "This layer is in use." } };
    mount("/dashboard/maps?customerId=c1&tab=edit");
    fireEvent.click(await screen.findByTestId("button-edit-layer-l1"));
    fireEvent.click(screen.getByTestId("button-delete-layer-l1"));
    expect(fx.calls).not.toContain("DELETE /api/customers/c1/map-layers/l1");
    fireEvent.click(await screen.findByTestId("button-confirm-delete-layer"));
    expect((await screen.findByTestId("text-layer-error")).textContent).toBe("This layer is in use.");
    expect(fx.calls.filter(c => c.startsWith("DELETE"))).toEqual(["DELETE /api/customers/c1/map-layers/l1"]);
    expect(fx.toast).not.toHaveBeenCalled();
  });

  it("deep link without tab=edit opens the View tab", async () => {
    mount("/dashboard/maps?customerId=c1");
    expect((await screen.findByTestId("tab-view-map")).getAttribute("aria-selected")).toBe("true");
    expect(fx.calls).not.toContain("GET /api/customers/c1");
  });

  it("deep link to a customer outside the loaded list fetches it by id and opens the Edit tab", async () => {
    fx.responses["GET /api/customers/c9"] = { status: 200, body: customer("c9", "Cedar Park", "false") };
    mount("/dashboard/maps?customerId=c9&tab=edit");
    expect((await screen.findByTestId("text-customer-name")).textContent).toBe("Cedar Park");
    expect(fx.calls).toContain("GET /api/customers/c9");
    expect(screen.getByTestId("tab-edit-layers").getAttribute("aria-selected")).toBe("true");
  });

  it("tab=edit is ignored for non-editors", async () => {
    fx.role = "field";
    mount("/dashboard/maps?customerId=c1&tab=edit");
    expect(await screen.findByTestId("layer-map-viewer")).toBeTruthy();
    expect(screen.queryByTestId("tab-edit-layers")).toBeNull();
  });

  it("deep link 404 stays on the list and shows the not-found toast", async () => {
    fx.responses["GET /api/customers/missing"] = { status: 404, body: "Customer not found" };
    mount("/dashboard/maps?customerId=missing&tab=edit");
    await waitFor(() => expect(fx.toast).toHaveBeenCalledWith({ title: "propertyMaps.propertyNotFound", variant: "destructive" }));
    expect(fx.toast).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("card-customer-map-c1")).toBeTruthy();
    expect(screen.queryByTestId("text-customer-name")).toBeNull();
  });
});

describe("PropertyMapsPage — links that arrive while the page is open (header search)", () => {
  const title = (name: string) => waitFor(() => expect(screen.getByTestId("text-customer-name").textContent).toBe(name));
  it("switches from one customer to another, and reopens after Close", async () => {
    const { loc } = mount("/dashboard/maps?customerId=c1");
    await title("Aspen Ridge");
    act(() => loc.navigate("/dashboard/maps?customerId=c2"));
    await title("Birch Court");
    fireEvent.click(screen.getByTestId("button-back-to-list"));
    await screen.findByTestId("input-search-property");
    act(() => loc.navigate("/dashboard/maps?customerId=c2"));
    await title("Birch Court");
    fireEvent.click(screen.getByTestId("button-back-to-list"));
    act(() => loc.navigate("/dashboard/maps?customerId=c1"));
    await title("Aspen Ridge");
  });
  it("ignores a late answer for an earlier link, and works for the read-only viewer", async () => {
    fx.role = "field";
    fx.responses["GET /api/customers/x1"] = { status: 200, body: customer("x1", "Late Lane") };
    const { loc } = mount("/dashboard/maps?customerId=x1");
    act(() => loc.navigate("/dashboard/maps?customerId=c2"));
    await screen.findByTestId("layer-map-viewer");
    await act(async () => {});
    expect(screen.getByTestId("layer-map-viewer").getAttribute("data-customer")).toBe("c2");
  });
});
