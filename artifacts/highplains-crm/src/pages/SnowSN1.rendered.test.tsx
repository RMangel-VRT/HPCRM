// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

let user: Record<string, unknown> = {};
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o?.name ? `${k}:${o.name}` : k) }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));

import { queryClient } from "@/lib/queryClient";
import { SNOW_QUERY_OPTIONS, invalidateEquipmentProjections, companyHeaders, seasonEquipmentPayload, seasonParamFrom, snowRailKey, withSeason, endsBeforeSeason } from "@/lib/snow";
import { SnowRail } from "@/components/snow/SnowRail";
import SnowEquipment from "./SnowEquipment";

const app = readFileSync(path.resolve(process.cwd(), "src/App.tsx"), "utf8");

describe("SN1 routes", () => {
  it("registers fixed Snow paths before the event detail :id route", () => {
    const detail = app.indexOf('path="/dashboard/snow/:id"');
    for (const p of ["new", "plan", "teams", "people", "equipment"]) {
      const i = app.indexOf(`path="/dashboard/snow/${p}"`);
      expect(i).toBeGreaterThan(-1);
      expect(i).toBeLessThan(detail);
    }
    expect(app).toContain("snowRailKey(location) !== null");
  });
  it("maps every Snow path to a rail key and ignores other paths", () => {
    expect(snowRailKey("/dashboard/snow")).toBe("events");
    expect(snowRailKey("/dashboard/snow/new")).toBe("events");
    expect(snowRailKey("/dashboard/snow/abc-123")).toBe("events");
    expect(snowRailKey("/dashboard/snow/equipment")).toBe("equipment");
    expect(snowRailKey("/dashboard/snow/plan?season=s1")).toBe("plan");
    expect(snowRailKey("/dashboard/snowfall")).toBeNull();
    expect(snowRailKey("/dashboard/equipment")).toBeNull();
  });
});

describe("URL season", () => {
  it("reads and preserves ?season", () => {
    expect(seasonParamFrom("?season=s2&x=1")).toBe("s2");
    expect(seasonParamFrom("")).toBeNull();
    expect(withSeason("/dashboard/snow/new", "s2")).toBe("/dashboard/snow/new?season=s2");
    expect(withSeason("/dashboard/snow", null)).toBe("/dashboard/snow");
  });
  it("rail links carry the explicit season", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/plan?season=s2" });
    render(<Router hook={hook} searchHook={searchHook}><SnowRail activeKey="plan" /></Router>);
    expect(screen.getByTestId("rail-snow-equipment").getAttribute("href")).toBe("/dashboard/snow/equipment?season=s2");
    expect(screen.getByTestId("rail-snow-plan").getAttribute("aria-current")).toBe("page");
  });
});

describe("season equipment payload", () => {
  it("normalizes blanks to null, drops rental fields for subcontractors, links a subcontractor only for subcontractor rows", () => {
    const base = { name: " Rental skid ", makeModel: "", snowRole: "skid_loader" as const, rentalVendor: "  ", rentalRate: "$1,850 / month", rentalFrom: "", rentalTo: "2027-02-28", subcontractorId: "sub1", notes: "  " };
    expect(seasonEquipmentPayload({ ...base, ownership: "rental" })).toEqual({
      name: "Rental skid", makeModel: null, snowRole: "skid_loader", ownership: "rental", rentalVendor: null, rentalRate: "$1,850 / month",
      rentalFrom: null, rentalTo: "2027-02-28", subcontractorId: null, notes: null });
    const sub = seasonEquipmentPayload({ ...base, ownership: "subcontractor" });
    expect(sub.rentalRate).toBeNull(); expect(sub.rentalTo).toBeNull(); expect(sub.subcontractorId).toBe("sub1");
    expect(endsBeforeSeason({ ownership: "rental", rentalTo: "2027-02-28" }, { id: "s", name: "x", startDate: "2026-11-01", endDate: "2027-03-31" })).toBe(true);
  });
});

describe("SnowEquipment page", () => {
  const calls: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
  const seasons = { c1: { id: "s1", name: "2026-27", startDate: "2026-11-01", endDate: "2027-03-31" }, c2: { id: "s9", name: "Other", startDate: "2026-11-01", endDate: "2027-03-31" } };
  beforeEach(() => {
    calls.length = 0;
    queryClient.clear();
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      const method = init.method ?? "GET";
      calls.push({ method, url, headers, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const co = headers["X-Company-Id"] as "c1" | "c2";
      let data: unknown = {};
      if (url.startsWith("/api/snow/season?") || url === "/api/snow/season") data = { season: seasons[co], seasons: [seasons[co]] };
      else if (url === "/api/snow/equipment") data = co === "c1" ? [
        { id: "e1", name: "2015 Ford", equipmentType: "truck", status: "in_repair", make: "Ford", model: "F-250", snowRole: "plow_truck" },
        { id: "e2", name: "Truck 12", equipmentType: "truck", status: "active", make: null, model: null, snowRole: null },
      ] : [];
      else if (url.startsWith("/api/snow/season-equipment") && method === "GET") data = co === "c1" ? [
        { id: "r1", companyId: "c1", seasonId: "s1", name: "Rental skid", makeModel: "CAT", snowRole: "skid_loader", ownership: "rental", rentalVendor: "Front Range", rentalRate: "$1", rentalFrom: "2026-12-01", rentalTo: "2027-02-28", subcontractorId: null, notes: null },
      ] : [];
      else if ((url.startsWith("/api/snow/teams") || url === "/api/subcontractors") && method === "GET") data = [];
      return new Response(JSON.stringify(data), { status: 200 });
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const mount = () => {
    const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/equipment" });
    return render(<QueryClientProvider client={queryClient}><Router hook={hook} searchHook={searchHook}><SnowEquipment /></Router></QueryClientProvider>);
  };

  it("shows our snow equipment with warn status, Open only for admin/office, and the late-rental flag", async () => {
    user = { id: "u1", activeCompanyId: "c1", activeRole: "admin", accessRole: "admin" };
    mount();
    await screen.findByTestId("row-our-e1");
    expect(screen.queryByTestId("row-our-e2")).toBeNull();
    expect(screen.getByTestId("status-our-e1").textContent).toContain("in_repair");
    expect(screen.getByTestId("link-open-e1")).toBeTruthy();
    expect(await screen.findByTestId("text-ends-early-r1")).toBeTruthy();
  });

  it("field managers view read-only without Open links", async () => {
    user = { id: "u2", activeCompanyId: "c1", activeRole: "field_manager", accessRole: "field_manager" };
    mount();
    await screen.findByTestId("row-our-e1");
    expect(screen.queryByTestId("link-open-e1")).toBeNull();
    expect(screen.queryByTestId("button-add-season-equipment")).toBeNull();
  });

  it("saves edits to the initiating company and season", async () => {
    user = { id: "u1", activeCompanyId: "c1", activeRole: "admin", accessRole: "admin" };
    mount();
    fireEvent.click(await screen.findByTestId("button-edit-season-r1"));
    fireEvent.change(screen.getByTestId("input-rental-rate"), { target: { value: "  " } });
    fireEvent.click(screen.getByTestId("button-save-season"));
    await waitFor(() => expect(calls.some(c => c.method === "PATCH")).toBe(true));
    const patch = calls.find(c => c.method === "PATCH")!;
    expect(patch.url).toBe("/api/snow/season-equipment/r1?season=s1");
    expect(patch.headers["X-Company-Id"]).toBe("c1");
    expect(patch.body).toMatchObject({ rentalRate: null, subcontractorId: null, snowRole: "skid_loader" });
  });

  it("closes the dialog when the company switches", async () => {
    user = { id: "u1", activeCompanyId: "c1", activeRole: "admin", accessRole: "admin" };
    const view = mount();
    fireEvent.click(await screen.findByTestId("button-edit-season-r1"));
    expect(screen.getByTestId("dialog-season-equipment")).toBeTruthy();
    user = { id: "u1", activeCompanyId: "c2", activeRole: "admin", accessRole: "admin" };
    const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/equipment" });
    await act(async () => {
      view.rerender(<QueryClientProvider client={queryClient}><Router hook={hook} searchHook={searchHook}><SnowEquipment /></Router></QueryClientProvider>);
    });
    await waitFor(() => expect(screen.queryByTestId("dialog-season-equipment")).toBeNull());
  });
});

describe("SN1 cache freshness", () => {
  it("Snow queries are finitely stale and refetch on revisit", () => {
    expect(Number.isFinite(SNOW_QUERY_OPTIONS.staleTime)).toBe(true);
    expect(SNOW_QUERY_OPTIONS.refetchOnMount).toBe(true);
    const page = readFileSync(path.resolve(process.cwd(), "src/pages/SnowEquipment.tsx"), "utf8");
    expect(page.match(/\.\.\.SNOW_QUERY_OPTIONS/g)?.length).toBe(4);
    expect(readFileSync(path.resolve(process.cwd(), "src/lib/snow.ts"), "utf8")).toMatch(/enabled: !!companyId,\s*\.\.\.SNOW_QUERY_OPTIONS/);
  });
  it("equipment saves mark both the Equipment cache and the Snow projection stale (role round-trip)", async () => {
    queryClient.clear();
    queryClient.setQueryData(["/api/snow/equipment", "c1"], []);
    queryClient.setQueryData(["/api/snow/teams", "c1", "s1"], []);
    queryClient.setQueryData(["/api/equipment"], []);
    queryClient.setQueryData(["/api/equipment", "e1"], {});
    invalidateEquipmentProjections(queryClient);
    for (const k of [["/api/snow/equipment", "c1"], ["/api/snow/teams", "c1", "s1"], ["/api/equipment"], ["/api/equipment", "e1"]])
      expect(queryClient.getQueryState(k)?.isInvalidated).toBe(true);
    // The Add page saves itself; every other equipment write goes through the shared hook.
    const source = (file: string) => readFileSync(path.resolve(process.cwd(), `src/${file}`), "utf8");
    expect(source("pages/NewEquipment.tsx")).toContain("invalidateEquipmentProjections(queryClient)");
    expect(source("lib/equipmentOffice.ts")).toContain("useRefreshShop()");
    expect(source("lib/shop.ts")).toContain("invalidateEquipmentProjections(");
    expect(source("pages/EquipmentDetail.tsx")).toContain("useEquipmentWrite(");
    for (const file of ["pages/NewEquipment.tsx", "lib/equipmentOffice.ts"])
      expect(source(file)).toContain("companyHeaders(user?.activeCompanyId)");
    expect(companyHeaders("c1")).toEqual({ headers: { "X-Company-Id": "c1" } });
    expect(companyHeaders(null)).toBeUndefined();
  });
});
