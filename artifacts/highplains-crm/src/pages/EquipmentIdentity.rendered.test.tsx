// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import en from "@/i18n/locales/en";
import es from "@/i18n/locales/es";

const { apiRequest, snowJson } = vi.hoisted(() => ({ apiRequest: vi.fn(), snowJson: vi.fn() }));
let language = "en";
vi.mock("react-i18next", () => ({ useTranslation: () => ({
  t: (key: string) => key.split(".").reduce((value: any, segment) => value?.[segment], language === "es" ? es : en) ?? key,
}) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({
  user: { id: "actor", activeCompanyId: "company", activeRole: "admin", accessRole: "admin" },
}) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/queryClient", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return { queryClient: new QueryClient(), apiRequest: (...args: unknown[]) => apiRequest(...args) };
});
vi.mock("@/lib/snow", async original => ({
  ...await original<typeof import("@/lib/snow")>(),
  snowJson: (...args: unknown[]) => snowJson(...args),
  useSnowSeason: () => ({ companyId: "company", param: "season", isLoading: false, data: {
    season: { id: "season", name: "Winter", startDate: "2026-10-01", endDate: "2027-05-31" },
    seasons: [{ id: "season", name: "Winter", startDate: "2026-10-01", endDate: "2027-05-31" }],
  } }),
}));

import EquipmentDetail from "./EquipmentDetail";
import NewEquipment from "./NewEquipment";
import EquipmentList from "./EquipmentList";
import SnowEquipment from "./SnowEquipment";
import SnowTeams from "./SnowTeams";
import { queryClient } from "@/lib/queryClient";

const truck = { id: "truck", name: "Plow 3", equipmentType: "truck", status: "retired", companyId: "company",
  year: 2017, make: "Chevrolet", model: "2500", licensePlate: "ABC-123", snowRole: "plow_truck",
  registrationExpiration: "2027-10-31T00:00:00.000Z", insuranceExpiration: "2027-11-07T00:00:00.000Z",
  purchaseDate: "2028-02-29T00:00:00.000Z", warrantyExpiration: "2027-03-14T00:00:00.000Z", notes: "Keep",
  currentMileage: null, currentHours: null, assignedToId: null, openJobCount: 0, profilePhotoPath: null };
let stored = { ...truck };
function show(component: React.ReactNode, path = "/dashboard/equipment/truck") {
  const { hook, searchHook } = memoryLocation({ path });
  return render(<QueryClientProvider client={queryClient}><Router hook={hook} searchHook={searchHook}>
    {path === "/dashboard/equipment/truck" ? <Route path="/dashboard/equipment/:id">{component}</Route> : component}
  </Router></QueryClientProvider>);
}
beforeEach(() => {
  language = "en"; stored = { ...truck };
  queryClient.clear();
  queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Infinity, queryFn: async ({ queryKey }) => {
    if (queryKey[0] === "/api/equipment") return queryKey.length === 2 ? stored : queryKey.length === 1 ? [stored] : [];
    return [];
  } }, mutations: { retry: false } });
  queryClient.setQueryData(["/api/equipment", "truck"], stored);
  queryClient.setQueryData(["/api/equipment"], [stored]);
  apiRequest.mockImplementation(async (method, url, payload) => {
    if (method === "PATCH" && url === "/api/equipment/truck") stored = { ...stored, ...payload };
    if (url === "/api/equipment/truck/summary") return { json: async () => ({ meterType: "miles", tasks: [], snowTeams: [],
      figures: { totalCents: 0, repairCents: 0, daysDown: 0 }, suggestion: { verdict: "new", reasons: [], missing: [] } }) };
    if (url.startsWith("/api/shop/history")) return { json: async () => ({ jobs: [], total: 0 }) };
    if (url.startsWith("/api/shop/board")) return { json: async () => ({ next: [], inShop: [], waitingParts: [] }) };
    if (url.startsWith("/api/shop/schedule")) return { json: async () => [] };
    return { json: async () => stored };
  });
  snowJson.mockImplementation(async (_method, url) => url === "/api/snow/equipment" ? [stored] : []);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => { cleanup(); queryClient.clear(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("equipment identifiers and dates", () => {
  it("keeps calendar days through the card dialogs and sends only what changed", async () => {
    stored = { ...truck, status: "active" };
    queryClient.setQueryData(["/api/equipment", "truck"], stored);
    let view = show(<EquipmentDetail />);
    expect(await screen.findByTestId("text-equipment-name")).toHaveProperty("textContent", "Plow 3");
    expect(screen.getByText("2017 Chevrolet 2500 · ABC-123")).toBeTruthy();
    const patches = () => apiRequest.mock.calls.filter(args => args[0] === "PATCH").map(args => [args[1], args[2]]);

    fireEvent.click(screen.getByTestId("button-edit"));
    expect(screen.getByText(en.equipment.nameTruckIdHelp)).toBeTruthy();
    // DatePickerField's actual trigger renders the selected local calendar day.
    expect(screen.getByTestId("field-warrantyExpiration").textContent).toContain("Mar 14, 2027");
    fireEvent.change(screen.getByTestId("field-name"), { target: { value: "Truck 14" } });
    fireEvent.click(screen.getByTestId("button-save-fields"));
    await waitFor(() => expect(patches()).toEqual([["/api/equipment/truck", { name: "Truck 14" }]]));
    await waitFor(() => expect(screen.getByTestId("text-equipment-name").textContent).toBe("Truck 14"));

    view.unmount();
    view = show(<EquipmentDetail />);
    fireEvent.mouseDown(screen.getByTestId("tab-paperwork"), { button: 0 });
    for (const [card, id, label] of [["registration", "field-registrationExpiration", "Oct 31, 2027"],
      ["purchase", "field-purchaseDate", "Feb 29, 2028"]]) {
      fireEvent.click(await screen.findByTestId(`button-edit-${card}`));
      expect(screen.getByTestId(id).textContent).toContain(label);
      // Saving an unchanged card writes nothing, so no date can drift.
      fireEvent.click(screen.getByTestId("button-save-fields"));
    }
    expect(patches()).toHaveLength(1);
  });

  it.each(["en", "es"])("labels the new-equipment form in %s without changing required-name behavior", async lang => {
    language = lang;
    show(<NewEquipment />, "/dashboard/equipment/new");
    const copy = lang === "es" ? es : en;
    expect(screen.getByText(`${copy.equipment.nameTruckId} *`)).toBeTruthy();
    expect(screen.getByText(copy.equipment.nameTruckIdHelp)).toBeTruthy();
    fireEvent.submit(screen.getByTestId("input-name").closest("form")!);
    await waitFor(() => expect(screen.getByText("Name is required")).toBeTruthy());
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it("shows the crew name with the unit's own details in the Equipment list", () => {
    // Sold or retired units are out of the default list.
    queryClient.setQueryData(["/api/equipment"], [{ ...stored, status: "active" }]);
    show(<EquipmentList />, "/dashboard/equipment");
    const link = screen.getByTestId("link-equipment-truck");
    expect(link.textContent).toBe("Plow 3");
    expect(within(link.parentElement!).getByText("2017 Chevrolet 2500 · ABC-123")).toBeTruthy();
  });

  it("shows the same identity in the Snow owned-equipment row", async () => {
    show(<SnowEquipment />, "/dashboard/snow/equipment");
    const row = await screen.findByTestId("row-our-truck");
    expect(within(row).getByText("Plow 3")).toBeTruthy();
    expect(within(row).getByText("2017 Chevrolet 2500 · ABC-123")).toBeTruthy();
  });

  it("shows owned equipment detail on Snow team cards without changing rental identity", async () => {
    snowJson.mockImplementation(async (_method, url) => {
      if (url === "/api/snow/equipment") return [stored];
      if (url.startsWith("/api/snow/teams")) return [{ id: "team", name: "Crew", kind: "crew", color: null,
        methods: ["plow"], members: [], leaderPersonId: null, subcontractor: null, stops: [], warnings: [],
        equipment: [{ ...stored, equipmentId: stored.id, ownership: "owned" },
          { id: "rental", name: "Season rental", ownership: "rental", snowRole: "plow_truck", status: "active", rentalTo: null }] }];
      return [];
    });
    show(<SnowTeams />, "/dashboard/snow/teams");
    expect(await screen.findByText("2017 Chevrolet 2500 · ABC-123")).toBeTruthy();
    expect(screen.getByText("Plow 3")).toBeTruthy();
    expect(screen.getByText("Season rental")).toBeTruthy();
  });
});
