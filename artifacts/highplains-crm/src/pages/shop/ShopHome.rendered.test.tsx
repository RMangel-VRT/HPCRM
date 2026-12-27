// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import en from "@/i18n/locales/en";
import es from "@/i18n/locales/es";

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn() }));
let language = "en";
const lookup = (key: string) => key.split(".").reduce((v: any, s) => v?.[s], language === "es" ? es : en);
const t = (key: string, values?: Record<string, unknown>) => {
  const found = lookup(values?.count === undefined ? key : `${key}_${values.count === 1 ? "one" : "other"}`) ?? key;
  return String(found).replace(/\{\{(\w+)\}\}/g, (_m, name) => String(values?.[name] ?? ""));
};
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t, i18n: { language } }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({
  user: { id: "actor", activeCompanyId: "company", activeRole: "shop_manager", accessRole: "shop_manager" },
}) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/queryClient", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return { queryClient: new QueryClient(), apiRequest: (...args: unknown[]) => apiRequest(...args) };
});

import LegacyEquipmentTicketRedirect from "@/pages/LegacyEquipmentTicketRedirect";
import { UnitJobHistory, UnitOpenJobs } from "@/components/equipment/UnitJobs";
import ShopHome, { doNext } from "./ShopHome";
import { queryClient } from "@/lib/queryClient";

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const unit = (id: string, extra: object = {}) => ({
  id, name: `Unit ${id}`, equipmentType: "truck", meterType: "miles", status: "active", snowRole: null,
  year: 2020, make: "Ford", model: "F-250", licensePlate: null, description: "2020 Ford F-250", ...extra,
});
const job = (id: string, extra: object = {}) => ({
  id, jobNumber: 1001, equipmentId: id, kind: "repair", status: "next", title: `Work ${id}`, openedOn: day(-3),
  startedOn: null, finishedOn: null, hours: null, totalCents: 0, partsHere: false, unit: unit(id), ...extra,
});
const due = (id: string, offset: number, state: string) => ({
  ...unit(id), nextService: { dueDate: day(offset), state, tasks: [{ taskId: "oil", name: "Oil and filter", dueAt: null }] },
});
const board = {
  due: [due("late", -5, "overdue"), due("soon", 6, "soon")],
  next: [
    job("plain"), job("down", { unit: unit("down", { status: "out_of_service" }) }),
    job("snow", { unit: unit("snow", { snowRole: "plow_truck" }) }),
  ],
  inShop: [job("bay", { status: "in_shop" })],
  waitingParts: [job("arrived", { status: "waiting_parts", partsHere: true }), job("waiting", { status: "waiting_parts" })],
  finished: [job("f1", { status: "done", finishedOn: day(-2), hours: 1.5 }), job("f2", { status: "done", finishedOn: day(-1), hours: 2 })],
};
const answers: Record<string, unknown> = {
  "/api/shop/board": board,
  "/api/shop/schedule": [30, 20, 60, 40, 50].map(offset => due(`c${offset}`, offset, "ok")),
  "/api/shop/meter-check": { lastCheck: { doneOn: day(-20) }, nextDueOn: day(-6), units: [unit("a"), unit("b")], stored: [] },
  "/api/shop/parts": [
    { id: "p1", name: "Starter", state: "need", unitName: "Unit waiting" },
    { id: "p2", name: "Belt", state: "ordered", unitName: "Unit waiting" },
    { id: "p3", name: "Filter", state: "here", unitName: "Unit arrived" },
  ],
  "/api/shop/history": { jobs: [job("h1", { status: "done", finishedOn: "2026-03-09", hours: 2.5, totalCents: 41_250 })], total: 1 },
};
const fetchTickets = vi.fn(async () => new Response(JSON.stringify([
  { id: "t1", title: "Fix the shop door", dueDate: null, completedAt: null },
  { id: "t2", title: "Already done", completedAt: "2026-01-01T00:00:00Z" },
])));

function show(element: React.ReactNode, path: string, pattern = path) {
  const location = memoryLocation({ path, record: true });
  render(<QueryClientProvider client={queryClient}><Router hook={location.hook} searchHook={location.searchHook}>
    <Route path={pattern}>{element}</Route>
  </Router></QueryClientProvider>);
  return location;
}

beforeEach(() => {
  language = "en";
  queryClient.clear();
  queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Infinity, queryFn: async () => [] }, mutations: { retry: false } });
  vi.stubGlobal("fetch", fetchTickets);
  apiRequest.mockImplementation(async (_method: string, url: string) => ({ status: 200, json: async () => answers[url.split("?")[0]] }));
});
afterEach(() => { cleanup(); queryClient.clear(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("orders Do next and leaves out what the shop cannot act on", () => {
  const keys = doNext(board as never).map(item => item.type === "job" ? item.job.id : item.unit.id);
  expect(keys).toEqual(["arrived", "bay", "late", "snow", "down", "soon"]);
});

describe.each(["en", "es"])("shop home in %s", lang => {
  const copy = lang === "es" ? es : en;
  beforeEach(() => { language = lang; });

  it("shows every card", async () => {
    show(<ShopHome />, "/dashboard");
    expect(screen.getByTestId("text-page-title").textContent).toBe(copy.shop.home.title);
    const next = await screen.findByTestId("next-job-arrived");
    expect(next.textContent).toContain(copy.shop.signal.partsIn);
    expect(within(next).getByRole("link", { name: copy.shop.home.open }).getAttribute("href")).toBe("/dashboard/equipment/jobs/arrived");
    expect(within(screen.getByTestId("next-job-bay")).getByRole("link", { name: copy.shop.home.continue })).toBeTruthy();
    expect(screen.getByTestId("button-start-service-late")).toBeTruthy();

    // The next four beyond 14 days, soonest first.
    await waitFor(() => expect(screen.getAllByTestId(/^coming-/).map(row => row.getAttribute("data-testid")))
      .toEqual(["coming-c20", "coming-c30", "coming-c40", "coming-c50"]));

    const meter = screen.getByTestId("home-meter-check");
    await waitFor(() => expect(within(meter).getByRole("link", { name: copy.shop.meter.start })).toBeTruthy());
    expect(meter.textContent).toContain(t("shop.meter.unitsToRead", { count: 2 }));

    const parts = screen.getByTestId("home-parts");
    await within(parts).findByText("Starter");
    expect(within(parts).queryByText("Filter")).toBeNull();
    expect(within(parts).getByRole("link", { name: copy.shop.home.seeAll })).toBeTruthy();

    const todos = screen.getByTestId("home-todos");
    expect((await within(todos).findByText("Fix the shop door")).getAttribute("href")).toBe("/dashboard/tickets/t1");
    expect(within(todos).queryByText("Already done")).toBeNull();
    expect(within(todos).queryByRole("checkbox")).toBeNull();

    expect(screen.getByTestId("text-jobs-finished").textContent).toBe("2");
    expect(screen.getByTestId("text-shop-hours").textContent).toBe("3.5");

    fireEvent.click(screen.getByTestId("button-log-problem"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("lists a unit's open and finished shop jobs", async () => {
    show(<><UnitOpenJobs equipmentId="bay" /><UnitJobHistory equipmentId="bay" /></>, "/dashboard/equipment/bay");
    expect(await screen.findByTestId("row-unit-job-bay")).toBeTruthy();
    const finished = await screen.findByTestId("row-unit-job-h1");
    expect(finished.textContent).toContain("412");
    expect(screen.queryByTestId("row-unit-job-plain")).toBeNull();
    expect(screen.getByText(`${copy.equipment.openJobs} (1)`)).toBeTruthy();
  });
});

describe("old equipment ticket links", () => {
  const open = () => show(<LegacyEquipmentTicketRedirect />, "/dashboard/equipment-tickets/old1", "/dashboard/equipment-tickets/:id");

  it("open the matching job", async () => {
    answers["/api/shop/legacy-tickets/old1"] = { jobId: "job9" };
    const location = open();
    await waitFor(() => expect(location.history!.at(-1)).toBe("/dashboard/equipment/jobs/job9"));
  });

  it("open the board when there is no matching job", async () => {
    apiRequest.mockRejectedValue(new Error('404: {"message":"Job not found"}'));
    const location = open();
    await waitFor(() => expect(location.history!.at(-1)).toBe("/dashboard/equipment/shop"));
  });
});

it("leaves no client use of the old endpoints, and only the shop manager gets the home", () => {
  const read = (file: string) => readFileSync(`src/${file}`, "utf8");
  for (const file of ["pages/TicketsList.tsx", "components/TicketListView.tsx", "pages/MyTickets.tsx",
    "pages/FieldHomeDashboard.tsx", "pages/EquipmentList.tsx", "pages/EquipmentDetail.tsx"]) {
    expect(read(file)).not.toMatch(/equipment-tickets|EquipmentTicket/);
  }
  expect(read("pages/Dashboard.tsx")).toContain('user?.activeRole === "shop_manager"');
  const newTicket = read("pages/NewTicket.tsx");
  expect(newTicket).not.toContain("equipmentId");
  expect(newTicket).toContain('href="/dashboard/equipment/shop"');
});
