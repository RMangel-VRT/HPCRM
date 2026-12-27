// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import en from "@/i18n/locales/en";
import es from "@/i18n/locales/es";

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn() }));
let language = "en";
let role = "shop_manager";
const lookup = (key: string) => key.split(".").reduce((v: any, s) => v?.[s], language === "es" ? es : en);
const t = (key: string, values?: Record<string, unknown>) => {
  const found = lookup(values?.count === undefined ? key : `${key}_${values.count === 1 ? "one" : "other"}`) ?? key;
  return String(found).replace(/\{\{(\w+)\}\}/g, (_m, name) => String(values?.[name] ?? ""));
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

import ShopBoard from "./ShopBoard";
import ShopJob from "./ShopJob";
import MeterCheck from "./MeterCheck";
import PartsToGet from "./PartsToGet";
import ServiceSchedule from "./ServiceSchedule";
import WorkHistory from "./WorkHistory";
import ServicePlans from "./ServicePlans";
import { equipmentRailSections } from "@/components/equipment/EquipmentRail";
import { useSearchPages } from "@/components/search/searchPages";
import { pageNameKey } from "@/lib/pageName";
import { equipmentRailKey, SHOP_PATHS } from "@/lib/shop";
import { queryClient } from "@/lib/queryClient";

const unit = { id: "truck", name: "Truck 4", equipmentType: "truck", meterType: null, status: "active", snowRole: null,
  year: 2020, make: "Ford", model: "F-250", licensePlate: "ABC-1", description: "2020 Ford F-250 · ABC-1" };
const job = { id: "job1", jobNumber: 1001, equipmentId: "truck", kind: "service", status: "in_shop",
  title: "Service: Oil and filter", note: null, system: null, reportedByName: null, hours: null, vendorName: null,
  vendorCostCents: null, openedOn: "2026-12-20", finishedOn: null, unit, totalCents: 0, daysDown: null,
  partCount: 1, partsHere: false, laborRateCents: null, reading: null, files: [],
  parts: [{ id: "p1", name: "Filter", quantity: 1, unitCostCents: 1200, state: "need" }],
  items: [{ id: "i1", kind: "service", label: "Oil and filter", result: null }, { id: "i2", kind: "check", label: "Tires", result: null }] };
const estimate = { value: 50_400, estimated: true, rate: 20, last: { value: 50_000, readOn: "2026-12-01" } };
const scheduled = { ...unit, meterType: "miles", estimate, needsStart: [{ taskId: "rotate", name: "Tire rotation" }],
  nextService: { dueDate: "2026-01-01", state: "overdue", tasks: [{ taskId: "oil", name: "Oil and filter", dueAt: 55_000 }] } };
let current: any = job;
const answers: Record<string, () => unknown> = {
  "/api/shop/board": () => ({ due: [scheduled], next: [], inShop: [current], waitingParts: [], finished: [] }),
  "/api/shop/jobs/job1": () => current,
  "/api/shop/schedule": () => [scheduled],
  "/api/shop/meter-check": () => ({ lastCheck: { doneOn: "2026-12-01" }, nextDueOn: "2026-12-15",
    units: [{ ...scheduled, lastReading: estimate.last }], stored: [{ ...scheduled, id: "m", name: "Mower 2" }] }),
  "/api/shop/parts": () => [{ ...job.parts[0], jobId: "job1", jobNumber: 1001, jobTitle: job.title, unitName: "Truck 4" }],
  "/api/shop/plans": () => [{ id: "oil", equipmentType: "truck", name: "Oil and filter", everyMeter: 5000, everyMonths: 6, position: 0 }],
};

function show(element: React.ReactNode, path: string, pattern = path) {
  const location = memoryLocation({ path, record: true });
  render(<QueryClientProvider client={queryClient}><Router hook={location.hook} searchHook={location.searchHook}>
    <Route path={pattern}>{element}</Route>
  </Router></QueryClientProvider>);
  return location;
}
const showJob = () => show(<ShopJob />, "/dashboard/equipment/jobs/job1", "/dashboard/equipment/jobs/:id");
const writes = () => apiRequest.mock.calls.filter(([method]) => method !== "GET").map(([method, url, body]) => ({ method, url, body }));

beforeEach(() => {
  language = "en"; role = "shop_manager"; current = structuredClone(job);
  queryClient.clear();
  queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Infinity, queryFn: async () => [] }, mutations: { retry: false } });
  apiRequest.mockImplementation(async (method: string, url: string, body: any) => {
    const path = url.split("?")[0];
    let data: any = path === "/api/shop/history"
      ? { jobs: [{ ...job, status: "done", finishedOn: "2026-12-21", totalCents: 4500 }], total: 1 } : answers[path]?.() ?? [];
    if (method !== "GET") {
      if (url === "/api/shop/jobs/job1") current = { ...current, ...body };
      if (url.endsWith("/items/i1")) current.items[0].result = body.result;
      if (url.endsWith("/items/i2")) current.items[1].result = body.result;
      data = structuredClone(current);
      if (url.endsWith("/finish")) {
        current = { ...current, status: "done", finishedOn: "2026-12-27", reading: body.reading };
        data = { job: current, nextService: scheduled.nextService, followUps: [{ id: "job2", title: "Tires needs work" }] };
      }
    }
    return { status: 200, json: async () => data };
  });
});
afterEach(() => { cleanup(); queryClient.clear(); vi.clearAllMocks(); });

describe.each(["en", "es"])("shop pages in %s", lang => {
  const copy = lang === "es" ? es : en;
  beforeEach(() => { language = lang; });

  it.each([
    ["board", <ShopBoard />, SHOP_PATHS.shop, () => copy.shop.board.title, "column-next"],
    ["meter check", <MeterCheck />, SHOP_PATHS.meter, () => copy.shop.meter.title, "text-stored-mowers"],
    ["parts", <PartsToGet />, SHOP_PATHS.parts, () => copy.shop.rail.parts, "row-part-p1"],
    ["schedule", <ServiceSchedule />, SHOP_PATHS.schedule, () => copy.shop.rail.schedule, "section-needs-start"],
    ["history", <WorkHistory />, SHOP_PATHS.history, () => copy.shop.rail.history, "row-history-job1"],
    ["plans", <ServicePlans />, SHOP_PATHS.plans, () => copy.shop.rail.plans, "card-plan-truck"],
  ])("renders the %s page", async (_name, page, path, title, loaded) => {
    show(page, path as string);
    expect(await screen.findByTestId(loaded as string)).toBeTruthy();
    expect(screen.getByTestId("text-page-title").textContent).toBe((title as () => string)());
  });

  it("shows the job to the shop with every control", async () => {
    showJob();
    expect(await screen.findByText(copy.shop.job.serviceDue)).toBeTruthy();
    expect(screen.getByText(copy.shop.job.lookOver)).toBeTruthy();
    expect(screen.getByTestId("button-finish-job").textContent).toContain(copy.shop.job.finish);
    expect(within(screen.getByTestId("row-item-i1")).getByText(copy.shop.names.oil)).toBeTruthy();
  });

  it("shows office only the outside shop fields and the invoice upload", async () => {
    role = "office";
    showJob();
    const card = await screen.findByTestId("card-outside-invoice");
    expect(within(card).getByText(copy.shop.job.attachInvoice)).toBeTruthy();
    for (const id of ["button-finish-job", "button-add-part", "button-cancel-job", "input-job-reading", "input-note", "input-hours", "card-items-service"]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.queryByText(copy.shop.status.waiting_parts)).toBeNull();
    fireEvent.change(screen.getByTestId("input-vendorCost"), { target: { value: "$120.50" } });
    fireEvent.blur(screen.getByTestId("input-vendorCost"));
    await waitFor(() => expect(writes()).toEqual([{ method: "PATCH", url: "/api/shop/jobs/job1", body: { vendorCostCents: 12050 } }]));
  });
});

describe("working a service job", () => {
  it("saves taps at once and text on leaving, then finishes with the reading", async () => {
    showJob();
    const done = () => within(screen.getByTestId("row-item-i1")).getByText("Done");
    fireEvent.click(await screen.findByText("Done").then(done));
    await waitFor(() => expect(done().getAttribute("aria-pressed")).toBe("true"));

    fireEvent.click(screen.getByTestId("button-finish-job"));
    expect((await screen.findByTestId("text-finish-problem")).textContent).toContain("Enter the reading first.");

    fireEvent.change(screen.getByTestId("input-job-reading"), { target: { value: "50,500" } });
    fireEvent.click(screen.getByTestId("button-finish-job"));
    await waitFor(() => expect(screen.getByTestId("text-finish-problem").textContent).toContain("1 item still to mark."));
    fireEvent.click(within(screen.getByTestId("row-item-i2")).getByText("Needs work"));

    fireEvent.change(screen.getByTestId("input-note"), { target: { value: "Changed oil" } });
    fireEvent.blur(screen.getByTestId("input-note"));
    fireEvent.click(screen.getByTestId("button-finish-job"));
    const notice = await screen.findByTestId("notice-finished");
    expect(notice.textContent).toContain("Truck 4 is updated.");
    expect(notice.textContent).toContain("Tires: needs work");
    expect(writes().map(w => w.url.replace("/api/shop/jobs/job1", ""))).toEqual(["/items/i1", "/items/i2", "", "/finish"]);
    expect(writes().at(-1)!.body).toEqual({ reading: 50_500, confirmJump: false });
    for (const [, , , options] of apiRequest.mock.calls) expect(options).toEqual({ headers: { "X-Company-Id": "company" } });
  });

  it("warns before leaving with typed text that is not saved", async () => {
    const location = showJob();
    fireEvent.change(await screen.findByTestId("input-note"), { target: { value: "half typed" } });
    fireEvent.click(screen.getByText("Shop board", { selector: "a" }));
    expect(await screen.findByText("Leave without saving?")).toBeTruthy();
    expect(location.history!.at(-1)).toBe("/dashboard/equipment/jobs/job1");
    fireEvent.click(screen.getByText("Leave", { selector: "button" }));
    expect(location.history!.at(-1)).toBe(SHOP_PATHS.shop);
  });

  it("keeps a new part unsent until it has a name and the row is left", async () => {
    showJob();
    fireEvent.click(await screen.findByTestId("button-add-part"));
    expect(writes()).toEqual([]);
    fireEvent.change(screen.getByTestId("input-part-name-new"), { target: { value: "Belt" } });
    fireEvent.blur(screen.getByTestId("input-part-name-new"));
    await waitFor(() => expect(writes()).toEqual([{ method: "POST", url: "/api/shop/jobs/job1/parts",
      body: { name: "Belt", quantity: 1, unitCostCents: null, state: "here" } }]));
  });
});

describe("the board", () => {
  it("starts due service for the shop, and not for office", async () => {
    show(<ShopBoard />, SHOP_PATHS.shop);
    expect(await screen.findByTestId("button-start-service-truck")).toBeTruthy();
    cleanup(); queryClient.clear(); role = "office";
    show(<ShopBoard />, SHOP_PATHS.shop);
    await screen.findByTestId("card-due-truck");
    expect(screen.queryByTestId("button-start-service-truck")).toBeNull();
    expect(screen.queryByTestId("banner-meter-check")).toBeNull();
  });
});

describe("Equipment navigation", () => {
  const keys = (who: string) => equipmentRailSections(t, who).flatMap(s => s.items.map(i => i.key));
  it("orders the rail by role", () => {
    expect(keys("shop_manager")).toEqual(["shop", "meter", "parts", "schedule", "history", "list", "replacement", "costs", "plans"]);
    expect(keys("admin")).toEqual(["overview", "list", "renewals", "accounts", "replacement", "costs", "shop", "meter", "parts", "schedule", "history", "plans"]);
    expect(keys("account_manager")).toEqual(keys("admin"));
    expect(keys("office")).toEqual(["overview", "list", "renewals", "accounts", "replacement", "costs", "shop", "schedule", "history", "plans"]);
  });

  it.each(["admin", "office", "shop_manager"])("links each %s rail item to its own page", who => {
    for (const item of equipmentRailSections(t, who).flatMap(s => s.items)) expect(equipmentRailKey(item.href!)).toBe(item.key);
  });

  const app = readFileSync("src/App.tsx", "utf8");
  const route = (path: string) => app.match(new RegExp(`<ProtectedRoute\\s+path="${path}"[^>]*?\\/>`))?.[0] ?? "";
  const all = '["admin", "office", "shop_manager"]';
  const work = '["admin", "shop_manager"]';
  it.each([
    ["shop", "shop", all], ["jobs/:id", "shop", all], ["meter-check", "meter", work], ["parts", "parts", work],
    ["schedule", "schedule", all], ["history", "history", all], ["service-plans", "plans", all],
    ["replacement", "replacement", all], ["costs", "costs", all],
  ])("routes /%s before the unit page, for the right roles", (suffix, key, roles) => {
    const path = `/dashboard/equipment/${suffix}`;
    expect(route(path)).toContain(`allowedRoles={${roles}}`);
    expect(app.indexOf(`path="${path}"`)).toBeLessThan(app.indexOf('path="/dashboard/equipment/:id"'));
    expect(equipmentRailKey(path.replace(":id", "x"))).toBe(key);
    expect(pageNameKey(path, { activeRole: "shop_manager" })).toBe("nav.equipment");
    expect(pageNameKey(path, { activeRole: "admin", isSuperAdminBool: true })).toBe("nav.equipment");
  });
  it("keeps unit pages on the list and leaves old equipment tickets outside", () => {
    expect(equipmentRailKey("/dashboard/equipment/new")).toBe("list");
    expect(equipmentRailKey("/dashboard/equipment/abc")).toBe("list");
    expect(equipmentRailKey("/dashboard/equipment-tickets/abc")).toBeNull();
    expect(app).toContain("equipmentRailKey(location) !== null");
  });
  it.each([
    ["shop_manager", 8], ["admin", 11], ["office", 9], ["field_manager", 0],
  ])("offers %s its Equipment pages in search", (who, count) => {
    const user = { activeRole: who } as never;
    const { result } = renderHook(() => useSearchPages(user));
    const found = result.current.pages.filter(p => p.href.startsWith("/dashboard/equipment/"));
    expect(found).toHaveLength(count);
  });
});
