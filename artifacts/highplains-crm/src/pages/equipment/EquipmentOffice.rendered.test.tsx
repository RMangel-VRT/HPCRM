// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import en from "@/i18n/locales/en";
import es from "@/i18n/locales/es";

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn() }));
let language = "en";
let role = "admin";
const lookup = (key: string) => key.split(".").reduce((v: any, s) => v?.[s], language === "es" ? es : en);
const missing: string[] = [];
const t = (key: string, values?: Record<string, unknown>) => {
  const found = lookup(values?.count === undefined ? key : `${key}_${values.count === 1 ? "one" : "other"}`) ?? lookup(key);
  if (found === undefined) missing.push(key);
  return String(found ?? key).replace(/\{\{(\w+)\}\}/g, (_m, name) => String(values?.[name] ?? ""));
};
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t, i18n: { language } }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({
  user: { id: "actor", activeCompanyId: "company", activeRole: role, accessRole: role },
}) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/queryClient", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return { queryClient: new QueryClient(), apiRequest: (...args: unknown[]) => apiRequest(...args) };
});

import EquipmentOverview from "./EquipmentOverview";
import EquipmentRenewals from "./EquipmentRenewals";
import EquipmentAccounts from "./EquipmentAccounts";
import EquipmentCosts from "./EquipmentCosts";
import EquipmentReplacement from "./EquipmentReplacement";
import EquipmentList from "@/pages/EquipmentList";
import EquipmentDetail from "@/pages/EquipmentDetail";
import { queryClient } from "@/lib/queryClient";

const truck = {
  id: "truck", name: "Truck 4", equipmentType: "truck", status: "active", snowRole: "plow_truck", licensePlate: "ABC-1",
  year: 2020, make: "Ford", model: "F-250", description: "2020 Ford F-250", serialNumber: "VIN1", tollOnAccount: true,
  registrationExpiration: "2020-01-01T00:00:00.000Z", currentValueCents: 500_000, openJobCount: 0,
};
const sold = { ...truck, id: "sold", name: "Old mower", equipmentType: "mower", status: "retired", licensePlate: null, snowRole: null };
const policy = { carrier: "Carrier", number: "P-1", expiresOn: "2099-01-01", daysLeft: 9000, platedUnits: 1,
  document: { id: "d", name: "Policy", expiresOn: "2099-01-01" } };
const suggestion = { verdict: "replace", points: 3, reasons: [{ code: "down", days: 12 }], missing: [] };
const registration = { unit: truck, expiresOn: "2020-01-01", daysLeft: -100 };
const costRow = (unit: typeof truck | typeof sold, over: Record<string, unknown>) => ({
  unit, meterType: "miles", totalCents: 0, ourShopCents: 0, outsideCents: 0, repairCents: 0, serviceCents: 0, daysDown: 0,
  costPerUseCents: null, ...over,
});
const planRow = (unit: typeof truck, over: Record<string, unknown>) => ({
  unit, suggestion, repairCents: 123_00, currentValueCents: 500_000, shopOpinion: "replace", decision: null, decidedOn: null,
  ...over,
});
const answers: Record<string, unknown> = {
  "/api/equipment-costs": {
    range: { key: "12m", from: "2025-12-27", to: "2026-12-26" }, shopRateCents: 4500,
    units: [
      costRow(truck, { totalCents: 30_000, ourShopCents: 20_000, outsideCents: 10_000, repairCents: 30_000, daysDown: 12,
        costPerUseCents: 42 }),
      costRow(sold, { totalCents: 10_000, ourShopCents: 10_000, serviceCents: 10_000, daysDown: 1 }),
    ],
  },
  "/api/equipment-replacement": {
    units: [planRow(truck, {}), planRow({ ...truck, id: "bare", name: "Truck 9" }, {
      suggestion: { verdict: "new", points: 0, reasons: [], missing: ["value", "year"] }, currentValueCents: null,
      shopOpinion: null, decision: "replace", decidedOn: "2026-03-01",
    })],
  },
  "/api/equipment-overview": {
    totals: { fleet: 1, down: 0, overdue: 0, spentCents: 12_300 },
    needs: { registrations: [registration], policy: null, tollGaps: [{ unit: sold, stillOn: true }],
      missing: [{ unit: truck, missing: ["fuelCard"] }], replacements: [{ unit: truck, suggestion, shopOpinion: "replace" }] },
    down: [], pulse: { openJobs: 0, finished30: 2, lastMeterCheck: null, nextMeterCheck: "2099-01-01" },
  },
  "/api/equipment-renewals": { registrations: [registration], policy, tollGaps: [] },
  "/api/equipment-accounts": { policy, toll: { accountNumber: "A1", platesOn: [truck], platesNotOn: [] },
    units: [{ ...truck, tollTransponder: null, fuelCard: null }], shopRateCents: 4500, meterCheckDays: 14 },
  "/api/equipment": [truck, sold],
  "/api/equipment/truck": truck,
  "/api/equipment/truck/files": [],
  "/api/equipment/truck/linked-tickets": [],
  "/api/equipment/truck/summary": { meterType: "miles", estimate: null, nextService: null, tasks: [],
    figures: { totalCents: 12_300, repairCents: 12_300, daysDown: 12 }, suggestion,
    snowTeams: [{ team: "Team North", season: "Winter" }], shopOpinionByName: null },
  "/api/shop/settings": { autoPolicyCarrier: "Carrier", autoPolicyNumber: "P-1", policyDocument: policy.document },
  "/api/shop/board": { due: [], next: [], inShop: [], waitingParts: [], finished: [] },
  "/api/shop/schedule": [],
  "/api/shop/history": { jobs: [], total: 0 },
};

function show(element: React.ReactNode, path: string, pattern = path.split("?")[0]) {
  const location = memoryLocation({ path, record: true });
  render(<QueryClientProvider client={queryClient}><Router hook={location.hook} searchHook={location.searchHook}>
    <Route path={pattern}>{element}</Route>
  </Router></QueryClientProvider>);
  return location;
}
const showUnit = (tab = "overview") => show(<EquipmentDetail />, "/dashboard/equipment/truck", "/dashboard/equipment/:id");

beforeEach(() => {
  language = "en"; role = "admin"; missing.length = 0;
  queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Infinity,
    queryFn: async ({ queryKey }) => answers[queryKey.join("/")] ?? [] }, mutations: { retry: false } });
  apiRequest.mockImplementation(async (_method: string, url: string) => ({ status: 200, json: async () => answers[url.split("?")[0]] ?? {} }));
});
afterEach(() => { cleanup(); queryClient.clear(); vi.clearAllMocks(); });

/** The text of the next file handed to the browser. */
function captureCsv() {
  let blob: Blob | undefined;
  URL.createObjectURL = vi.fn((value: Blob | MediaSource) => { blob = value as Blob; return "blob:csv"; });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  return () => new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob!);
  });
}

const openTab = (name: string) => {
  fireEvent.mouseDown(screen.getByTestId(`tab-${name}`), { button: 0 });
};

describe.each(["en", "es"])("equipment office pages in %s", lang => {
  const copy = lang === "es" ? es : en;
  beforeEach(() => { language = lang; });

  it("lists what needs the office, in order", async () => {
    show(<EquipmentOverview />, "/dashboard/equipment/overview");
    const needs = await screen.findByTestId("overview-needs");
    await within(needs).findByTestId("need-registration-truck");
    expect([...needs.querySelectorAll("[data-testid^='need-']")].map(n => n.getAttribute("data-testid")))
      .toEqual(["need-registration-truck", "need-toll-sold", "need-missing-truck", "need-replace-truck"]);
    expect(screen.getByTestId("stat-spent").closest("a")?.getAttribute("href")).toBe("/dashboard/equipment/costs");
    expect(within(screen.getByTestId("need-replace-truck")).getByRole("link").getAttribute("href"))
      .toBe("/dashboard/equipment/replacement");
    expect(screen.getByTestId("stat-fleet").closest("a")).toBeTruthy();
    expect(screen.getByTestId("text-page-title").textContent).toBe(copy.eqo.overview.title);
    expect(missing).toEqual([]);
  });

  it("shows renewals and accounts", async () => {
    show(<EquipmentRenewals />, "/dashboard/equipment/renewals");
    expect(await screen.findByTestId("button-renew-truck")).toBeTruthy();
    expect(screen.getByTestId("row-renewal-policy")).toBeTruthy();
    cleanup();
    show(<EquipmentAccounts />, "/dashboard/equipment/accounts");
    expect(await screen.findByTestId("row-account-truck")).toBeTruthy();
    expect(missing).toEqual([]);
  });

  it("totals the costs, marks retired units and downloads them", async () => {
    const csv = captureCsv();
    show(<EquipmentCosts />, "/dashboard/equipment/costs");
    await screen.findByTestId("cost-truck");
    expect(screen.getByTestId("text-page-title").textContent)
      .toBe(copy.eqo.costs.headline["12m"].replace("{{amount}}", "$400.00"));
    expect(screen.getByText(/Truck 4 .*75%/)).toBeTruthy();
    expect(screen.getByTestId("bar-sold").textContent).toContain(copy.equipment.statusLabels.retired);
    expect(screen.getByTestId("cost-truck").textContent).toContain("$0.42 / ");
    expect(screen.getByTestId("cost-sold").textContent).toContain(copy.eqo.costs.noData);
    expect(screen.getByTestId("text-shop-rate").textContent).toContain("$45.00");
    fireEvent.click(screen.getByTestId("button-csv"));
    const lines = (await csv()).split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("Truck 4");
    expect(lines[1]).toContain("300.00,200.00,100.00,300.00,0.00,12,0.42");
    expect(missing).toEqual([]);
  });

  it("explains each suggestion, and lets only the office decide", async () => {
    const csv = captureCsv();
    show(<EquipmentReplacement />, "/dashboard/equipment/replacement");
    const row = await screen.findByTestId("replace-truck");
    expect(screen.getByTestId("text-page-title").textContent).toBe(copy.eqo.plan.ready_one.replace("{{count}}", "1"));
    expect(row.textContent).toContain(copy.eqo.reason.down.replace("{{days}}", "12"));
    expect(row.textContent).toContain(copy.eqo.opinion.replace);
    expect(within(screen.getByTestId("replace-bare")).getByRole("link", { name: copy.eqo.replacement.add_value })
      .getAttribute("href")).toBe("/dashboard/equipment/bare?tab=paperwork");
    expect(screen.getByTestId("select-decision-bare").textContent).toBe(copy.eqo.decision.replace.replace("{{year}}", "2027"));
    expect(screen.getByTestId("expected-mower").textContent).toContain("3,000");
    fireEvent.click(screen.getByTestId("button-csv"));
    const text = await csv();
    for (const part of [copy.eqo.reason.down.replace("{{days}}", "12"), copy.eqo.opinion.replace,
      copy.eqo.replacement.notDecided, copy.eqo.replacement.add_year]) expect(text).toContain(part);
    cleanup(); queryClient.clear(); role = "shop_manager";
    show(<EquipmentReplacement />, "/dashboard/equipment/replacement");
    await screen.findByTestId("replace-truck");
    expect(screen.queryByTestId("select-decision-truck")).toBeNull();
    expect(screen.getByTestId("replace-bare").textContent).toContain(copy.eqo.decision.replace.replace("{{year}}", "2027"));
    expect(missing).toEqual([]);
  });

  it("hides retired units by default and keeps paperwork to the office", async () => {
    show(<EquipmentList />, "/dashboard/equipment");
    expect(await screen.findByTestId("row-equipment-truck")).toBeTruthy();
    expect(screen.queryByTestId("row-equipment-sold")).toBeNull();
    expect(screen.getByRole("button", { name: copy.eqo.list.paperwork })).toBeTruthy();
    cleanup(); role = "shop_manager";
    show(<EquipmentList />, "/dashboard/equipment");
    await screen.findByTestId("row-equipment-truck");
    expect(screen.queryByRole("button", { name: copy.eqo.list.paperwork })).toBeNull();
    expect(missing).toEqual([]);
  });

  it.each([
    ["admin", ["registration", "toll", "purchase", "identification", "fuel"], true, true],
    ["office", ["registration", "toll", "purchase", "identification", "fuel"], true, false],
    ["shop_manager", ["identification", "fuel"], false, false],
  ])("offers %s only its own edits and actions", async (who, cards, sells, deletes) => {
    role = who;
    showUnit();
    await screen.findByTestId("card-last-12");
    expect(!!screen.queryByTestId("button-retire")).toBe(sells);
    expect(!!screen.queryByTestId("button-delete")).toBe(deletes);
    expect(!!screen.queryByTestId("button-edit-opinion")).toBe(who !== "office");
    openTab("paperwork");
    await screen.findByTestId("card-registration");
    for (const card of ["registration", "toll", "purchase", "identification", "fuel"]) {
      expect(!!screen.queryByTestId(`button-edit-${card}`)).toBe(cards.includes(card));
    }
    expect(missing).toEqual([]);
  });

  it("warns about snow teams and E-470 before retiring", async () => {
    showUnit();
    await screen.findByTestId("card-last-12");
    fireEvent.click(screen.getByTestId("button-retire"));
    expect(screen.getByTestId("text-retire-snow").textContent).toContain("Team North");
    expect(screen.getByTestId("text-retire-toll")).toBeTruthy();
    expect(missing).toEqual([]);
  });
});

it("saves only the fields that changed", async () => {
  showUnit();
  await screen.findByTestId("card-last-12");
  openTab("paperwork");
  fireEvent.click(await screen.findByTestId("button-edit-fuel"));
  fireEvent.change(screen.getByTestId("field-fuelCard"), { target: { value: "Card 11" } });
  fireEvent.click(screen.getByTestId("button-save-fields"));
  await waitFor(() => expect(apiRequest.mock.calls.filter(([m]) => m === "PATCH").map(c => [c[1], c[2]]))
    .toEqual([["/api/equipment/truck", { fuelCard: "Card 11" }]]));
});
