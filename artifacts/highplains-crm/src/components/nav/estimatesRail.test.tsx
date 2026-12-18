// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route, Router, Switch, useLocation, useParams } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ProtectedRoute } from "@/lib/protected-route";
import { WorkPageLayout } from "./WorkPageLayout";
import * as estimatesRail from "./estimatesRail";
import { PLANT_LIBRARY_PATH, plantRailKey, isEstimatesHubPage } from "./estimatesRail";
import { ProjectCenterRail } from "./projectCenterRail";
import { workPage } from "./workNav";
import { PlantPaletteRedirect } from "./QueryPreservingRedirect";
import "@/i18n";

let role = "admin";
let narrow = false;
// No active company, so the menu's count query stays idle.
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeRole: role, accessRole: role } }) }));
const withQuery = (ui: ReactNode) => <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>;
beforeEach(() => {
  role = "admin";
  narrow = false;
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: narrow, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const app = readFileSync(`${process.cwd()}/src/App.tsx`, "utf8");
const plantRoutes = [...app.matchAll(/<ProtectedRoute path="(\/dashboard\/estimates\/catalogs\/plants[^"]*)" component=\{(\w+)\} allowedRoles=\{(\[[^\]]+\])\} \/>/g)]
  .map(([, path, name, roles]) => ({
    path, roles: JSON.parse(roles) as ["admin", "office"],
    Page: name === "PlantPaletteRedirect" ? PlantPaletteRedirect : () => <p data-testid="plant-route-content">{name}:{useParams().id ?? "list"}</p>,
  }));
function RoutedPlants() {
  const [path] = useLocation();
  return <WorkPageLayout path={path}><Switch>
    {plantRoutes.map(({ path, roles, Page }) => <ProtectedRoute key={path} path={path} component={Page} allowedRoles={roles} />)}
    <Route path="/access-denied"><p>Access denied</p></Route>
    <Route><p>Wrong fallback</p></Route>
  </Switch></WorkPageLayout>;
}

describe("plants inside the Project Center menu", () => {
  it.each(["admin", "office", "field", "field_manager", "chemical_manager", "irrigation_manager",
    "shop_manager", "landscape_supervisor", "crew_supervisor", "mapping"])("canonical routing and authorization remain intact for %s", viewer => {
    role = viewer;
    expect(plantRoutes).toHaveLength(4);
    for (const [suffix, page] of [["", "PlantLibrary:list"], ["/matches", "PlantMatches:list"],
      ["/palettes", "PlantLibrary:list"], ["/palettes/palette-42", "PlantLibrary:list"]]) {
      const loc = memoryLocation({ path: `${PLANT_LIBRARY_PATH}${suffix}` });
      render(withQuery(<Router hook={loc.hook}><RoutedPlants /></Router>));
      if (["admin", "office"].includes(viewer)) {
        expect(screen.getByTestId("plant-route-content").textContent).toBe(page);
        expect(screen.getAllByRole("navigation")).toHaveLength(1);
      } else {
        expect(screen.getByText("Access denied")).toBeTruthy();
        expect(screen.queryByTestId("plant-route-content")).toBeNull();
        expect(screen.queryByRole("navigation")).toBeNull();
      }
      cleanup();
    }
  });
  it.each([false, true])("all plant destinations remain reachable; narrow=%s", isNarrow => {
    narrow = isNarrow;
    const loc = memoryLocation({ path: PLANT_LIBRARY_PATH, record: true });
    render(withQuery(<Router hook={loc.hook}><ProjectCenterRail activeKey="library" /></Router>));
    expect(screen.getByTestId("flow-plant_library").getAttribute("href")).toBe(PLANT_LIBRARY_PATH);
    expect(screen.queryByTestId("flow-palettes")).toBeNull();
    for (const [key, suffix] of [["library", ""], ["matches", "/matches"]]) {
      const link = screen.getByTestId(`flow-${key}`);
      expect(link.getAttribute("href")).toBe(`${PLANT_LIBRARY_PATH}${suffix}`);
      expect(link.className.includes("flow-rail__tool--indented")).toBe(!isNarrow);
      fireEvent.click(link);
      expect(loc.history.at(-1)).toBe(`${PLANT_LIBRARY_PATH}${suffix}`);
    }
    expect(screen.getAllByRole("link").filter(l => l.hasAttribute("aria-current"))).toEqual([screen.getByTestId("flow-library")]);
    expect(screen.getByTestId("flow-plant_library").hasAttribute("aria-current")).toBe(false);
    expect(screen.getByTestId("flow-labor_rates").getAttribute("href")).toBe("/dashboard/estimates/settings/rates");
    expect(screen.getByTestId("flow-quickbooks").getAttribute("href")).toBe("/dashboard/estimates/settings/quickbooks");
    if (isNarrow) expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
    else expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
    if (isNarrow) expect(screen.getByTestId("flow-rail-pills").firstElementChild?.className).toContain("overflow-x-auto");
    else expect(screen.getByRole("heading", { name: "Catalog" })).toBeTruthy();
  });

  it.each(["admin", "office"])("%s gets exactly one Project Center menu on every plant page", viewer => {
    role = viewer;
    for (const isNarrow of [false, true]) {
      narrow = isNarrow;
      for (const [suffix, active] of [["", "library"], ["/matches", "matches"]]) {
        const path = `${PLANT_LIBRARY_PATH}${suffix}`;
        render(withQuery(<Router><WorkPageLayout path={path}><p>Unchanged content</p></WorkPageLayout></Router>));
        expect(isEstimatesHubPage(path)).toBe(true);
        expect(workPage(path)).toBeUndefined();
        expect(screen.getAllByRole("navigation")).toHaveLength(1);
        expect(screen.getByRole("navigation", { name: "Project Center navigation" })).toBeTruthy();
        expect(screen.getAllByText("Unchanged content")).toHaveLength(1);
        expect(screen.getAllByRole("link").filter(l => l.hasAttribute("aria-current"))).toEqual([screen.getByTestId(`flow-${active}`)]);
        for (const key of ["all", "hardscape", "plant_library", "estimates"]) {
          expect(screen.getByTestId(`flow-${key}`).hasAttribute("aria-current")).toBe(false);
        }
        cleanup();
      }
    }
  });

  it.each(["field", "field_manager", "chemical_manager", "irrigation_manager", "shop_manager", "landscape_supervisor", "crew_supervisor", "mapping"])("%s gains no plant rail", viewer => {
    role = viewer;
    render(withQuery(<Router><WorkPageLayout path={PLANT_LIBRARY_PATH}>Denied route content</WorkPageLayout></Router>));
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it.each(["/dashboard/estimates", "/dashboard/estimates/catalogs/hardscape", "/dashboard/estimates/settings/rates",
    "/dashboard/tools/plant-library", "/dashboard/tools/plant-palette/id", `${PLANT_LIBRARY_PATH}/unknown`,
    `${PLANT_LIBRARY_PATH}/palettes/id/unknown`])("does not take layout ownership of %s", path => {
    expect(plantRailKey(path)).toBeUndefined();
    render(<WorkPageLayout path={path}>Own layout</WorkPageLayout>);
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});

describe("the Estimates menu is retired", () => {
  const src = `${process.cwd()}/src`;
  const read = (rel: string) => readFileSync(`${src}/${rel}`, "utf8");
  // Every page that used the old Estimates menu, with the Project Center key it now highlights.
  const formerPages: [string, string][] = [
    ["pages/EstimatesBoardPage.tsx", '<ProjectCenterRail activeKey={stage ?? "estimates"} />'],
    ["pages/EstimateBuilderList.tsx", '<ProjectCenterRail activeKey={status ? LIST_STATUS_RAIL_KEY[status] : "estimates"} />'],
    ["pages/HardscapeCatalog.tsx", '<ProjectCenterRail activeKey="hardscape" />'],
    ["pages/IrrigationCatalog.tsx", '<ProjectCenterRail activeKey="irrigation" />'],
    ["pages/ServicesCatalog.tsx", '<ProjectCenterRail activeKey="services" />'],
    ["pages/EquipmentFeesCatalog.tsx", '<ProjectCenterRail activeKey="equipment_fees" />'],
    ["pages/LaborRatesPreview.tsx", '<ProjectCenterRail activeKey="labor_rates" />'],
    ["pages/QuickBooksSetup.tsx", '<ProjectCenterRail activeKey="quickbooks" />'],
    ["components/nav/WorkPageLayout.tsx", "<ProjectCenterRail activeKey={plantKey} />"],
  ];
  it.each(formerPages)("%s renders the Project Center menu with its key", (file, usage) => {
    const code = read(file);
    expect(code).toMatch(/import \{ ProjectCenterRail \} from "(\.\/|@\/components\/nav\/)projectCenterRail"/);
    expect(code).toContain(usage);
  });
  it("the component is gone while its shared helpers remain", () => {
    expect("EstimatesRail" in estimatesRail).toBe(false);
    for (const helper of ["estimatesRailSections", "plantRailKey", "isEstimatesHubPage", "ESTIMATE_BUILDER_LIST_PATH", "PLANT_LIBRARY_PATH"]) {
      expect(helper in estimatesRail).toBe(true);
    }
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
      .flatMap(e => e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []);
    const users = walk(src).filter(f => !f.endsWith("estimatesRail.test.tsx") && /\bEstimatesRail\b/.test(readFileSync(f, "utf8")));
    expect(users).toEqual([]);
  });
});
