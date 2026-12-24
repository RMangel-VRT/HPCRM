import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Route, Router, Switch } from "wouter";
import { canViewBilling } from "@/lib/billing";

vi.mock("wouter", async original => ({
  ...await original<typeof import("wouter")>(),
  Redirect: ({ to }: { to: string }) => <div data-redirect={to} />,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { activeRole: "admin", isSuperAdminBool: false } }) }));
import { OperationsRedirect, PlantPaletteRedirect, ProjectsInProgressRedirect, QueryPreservingRedirect, SeasonsRedirect } from "./QueryPreservingRedirect";

const app = readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");
const getRoute = (path: string) => app.match(new RegExp(`<ProtectedRoute\\s+path="${path}"[\\s\\S]*?\\/>`))?.[0] ?? "";

describe("shell routes and permission boundaries", () => {
  it("redirects both retired URLs to Routes while preserving the query string", () => {
    for (const path of ["/dashboard/schedule", "/dashboard/scheduler"])
      expect(app).toContain(`<Route path="${path}">\n          <QueryPreservingRedirect to="/dashboard/routes" />\n        </Route>`);
    expect(getRoute("/dashboard/routes")).toContain('allowedRoles={["admin", "office", "field_manager", "irrigation_manager"]}');
    expect(getRoute("/dashboard/scheduling")).not.toContain("irrigation_manager");
    const html = renderToStaticMarkup(<Router ssrPath="/dashboard/scheduler?service=mowing"><QueryPreservingRedirect to="/dashboard/routes" /></Router>);
    expect(html).toContain('/dashboard/routes?service=mowing');
  });
  it("gives all signed-in recipients Mentions without broadening any other route", () => {
    expect(getRoute("/dashboard/mentions")).toBe('<ProtectedRoute path="/dashboard/mentions" component={MentionsPage} />');
    expect(getRoute("/dashboard/notifications")).toContain('allowedRoles={["admin", "office", ...allFieldRoles]}');
    expect(getRoute("/dashboard/communications/:tab?")).not.toContain("crew_supervisor");
    // One bell carries mentions; the separate mentions button is gone.
    expect(app).toMatch(/<NotificationsDropdown \/>\s*<TopbarMenus \/>/);
    expect(app).not.toContain("MentionsDropdown");
  });
  it("registers all canonical plant pages with unchanged admin/office gates before Estimates", () => {
    const base = "/dashboard/estimates/catalogs/plants";
    for (const [suffix, component] of [["", "PlantLibrary"], ["/matches", "PlantMatches"], ["/palettes", "PlantPaletteRedirect"], ["/palettes/:id", "PlantPaletteRedirect"]]) {
      const route = getRoute(`${base}${suffix}`);
      expect(route).toContain(`component={${component}}`);
      expect(route).toContain('allowedRoles={["admin", "office"]}');
      expect(app.indexOf(route)).toBeLessThan(app.indexOf('path="/dashboard/estimates"'));
    }
    expect(app).toContain("isEstimatesHubPage(location)");
  });

  // Build the Switch from the actual legacy declarations, preserving their order,
  // so broad aliases or a misplaced fallback cannot silently shadow detail routes.
  const legacyDeclarations = [...app.matchAll(/<Route path="(\/dashboard\/tools\/plant[^"]+)"(?: component=\{(PlantPaletteRedirect)\} \/>)?(?:>\s*<QueryPreservingRedirect to="([^"]+)" \/>\s*<\/Route>)?/g)];
  const legacyCases = [
    ["/plant-library", ""],
    ["/plant-library/library", ""],
    ["/plant-library/matches", "/matches"],
    ["/plant-matches", "/matches"],
    ["/plant-library/palettes", ""],
    ["/plant-palette", ""],
    ["/plant-library/palettes/palette-42", ""],
    ["/plant-palette/palette-42", ""],
    ["/plant-palette/id%20with%26reserved%2Fparts", ""],
  ];
  it.each(legacyCases)("legacy %s resolves to the canonical destination with the raw query", (suffix, destination) => {
    const path = `/dashboard/tools${suffix}`;
    const search = "customerId=one&filter=a%26b%3Dc%23d&space=a%20b&plus=a%2Bb&repeat=1&repeat=2";
    const html = renderToStaticMarkup(<Router hook={() => [path, () => {}]} searchHook={() => search}>
      <Switch>
        {legacyDeclarations.map(([, from, detail, to]) => <Route key={from} path={from}>
          {detail ? <PlantPaletteRedirect /> : <QueryPreservingRedirect to={to} />}
        </Route>)}
        <Route><div>Wrong fallback</div></Route>
      </Switch>
    </Router>);
    expect(legacyDeclarations).toHaveLength(8);
    expect(html).toContain(`data-redirect="/dashboard/estimates/catalogs/plants${destination}?${search.replace(/&/g, "&amp;")}"`);
    expect(html).not.toContain("Wrong fallback");
    expect(app.indexOf('path="/dashboard/tools/plant-palette/:id"')).toBeLessThan(app.indexOf('path="/dashboard/tools/plant-palette"'));
    expect(app.indexOf('path="/dashboard/tools/plant-library/palettes/:id"')).toBeLessThan(app.indexOf('path="/dashboard/tools/plant-library"'));
    expect(app.indexOf('path="/dashboard/tools/plant-library"')).toBeLessThan(app.indexOf('path="/dashboard/tools"'));
  });

  it("plant frontend links use canonical paths; API URLs remain separate", () => {
    const toolsSource = readFileSync(new URL("../../pages/ToolsPage.tsx", import.meta.url), "utf8");
    expect(toolsSource).not.toMatch(/\/dashboard\/tools\/plant-(?:library|matches|palette)/);
    expect(toolsSource).not.toContain("/palettes");
    expect(toolsSource).not.toContain("/api/plant-palettes");
    expect(toolsSource).not.toContain("/dashboard/tools/proposals");
    expect(app).not.toContain('import("@/pages/PlantPalette');
    expect(app).not.toContain('import("@/pages/ProposalMaker');
    expect(app).not.toContain('import("@/pages/ProposalDraft');
    expect(app).not.toContain('import("@/pages/ProposalVersion');
    expect(getRoute("/dashboard/tools/proposals")).toContain("component={LegacyProposalRedirect}");
    expect(getRoute("/dashboard/tools/proposals/:id")).toContain("component={LegacyProposalRedirect}");
    // The canonical link now lives in header search; the Tools menu is gone.
    const tools = readFileSync(new URL("../search/searchPages.ts", import.meta.url), "utf8");
    expect(tools).toContain('href: "/dashboard/estimates/catalogs/plants"');
    expect(tools).not.toContain("/dashboard/tools/plant-library");
  });
  it("protects Invoicing with unchanged billing access and redirects the old route with its query", () => {
    expect(getRoute("/dashboard/invoicing")).toContain("component={BillingPage} access={canViewBilling}");
    expect(app).toContain('<Route path="/dashboard/billing">');
    expect(app).toContain('<QueryPreservingRedirect to="/dashboard/invoicing" />');
    const html = renderToStaticMarkup(
      <Router ssrPath="/dashboard/billing" ssrSearch="x=1&encoded=a%26b">
        <QueryPreservingRedirect to="/dashboard/invoicing" />
      </Router>,
    );
    expect(html).toContain('data-redirect="/dashboard/invoicing?x=1&amp;encoded=a%26b"');
  });
  it("retires Projects in progress: its old URL redirects to the Project Center's Needs Billing view", () => {
    expect(app).toContain('<Route path="/dashboard/invoicing/projects" component={ProjectsInProgressRedirect} />');
    expect(app).not.toContain("ProjectsInProgressPage");
    expect(app.indexOf('path="/dashboard/invoicing/projects"')).toBeLessThan(app.indexOf('path="/dashboard/invoicing" '));
    const html = renderToStaticMarkup(
      <Router ssrPath="/dashboard/invoicing/projects">
        <Switch><Route path="/dashboard/invoicing/projects" component={ProjectsInProgressRedirect} /></Switch>
      </Router>,
    );
    expect(html).toContain('data-redirect="/dashboard/projects?view=needs_billing"');
  });
  it("registers the Project Center for admin and office only", () => {
    expect(getRoute("/dashboard/projects")).toBe('<ProtectedRoute path="/dashboard/projects" component={ProjectCenterPage} allowedRoles={["admin", "office"]} />');
    expect(app).toContain('location === "/dashboard/projects"');
  });
  it("crew supervisor ticket breadcrumbs return to the permitted My Tickets route", () => {
    const detail = readFileSync(new URL("../../pages/TicketDetail.tsx", import.meta.url), "utf8");
    expect(detail).toContain('isFieldRole || currentUser?.activeRole === "crew_supervisor" ? "/dashboard/tickets/my"');
    expect(detail.match(/const rolesWithoutCustomerAccess = \[([^\]]+)\]/)?.[1]).toContain('"crew_supervisor"');
  });
  it("unifies the shell without broadening allFieldRoles", () => {
    expect(app).not.toContain("FieldAppLayout");
    const field = /const allFieldRoles = (\[[^\]]+\])/.exec(app)![1];
    expect(field).not.toContain("crew_supervisor");
    for (const path of ["/dashboard/tickets/my", "/dashboard/tickets/:id"]) {
      const predicate = /access=\{\(viewer\) => (.*?)\}/.exec(getRoute(path))![1];
      const access = new Function("viewer", "canViewBilling", "allFieldRoles", `return ${predicate.replace(/ as typeof allFieldRoles\[number\]/g, "")}`);
      expect(access({ activeRole: "crew_supervisor" }, canViewBilling, [])).toBe(true);
      expect(access({ activeRole: "mapping" }, canViewBilling, [])).toBe(false);
      expect(access({ activeRole: "mapping", activeTags: ["billing"] }, canViewBilling, [])).toBe(true);
    }
    expect(getRoute("/dashboard")).not.toContain("crew_supervisor");
    expect(getRoute("/dashboard/notifications")).not.toContain("crew_supervisor");
  });
  it("checklists is registered before the campaign id route with the old tab's roles", () => {
    expect(app.indexOf('path="/dashboard/campaigns/checklists"')).toBeLessThan(app.indexOf('path="/dashboard/campaigns/:id"'));
    expect(getRoute("/dashboard/campaigns/checklists")).toContain('allowedRoles={["admin", "office", "field_manager", "chemical_manager"]}');
    expect(getRoute("/dashboard/operations")).toContain('allowedRoles={["admin", "office", "field_manager", "chemical_manager"]}');
  });
  it.each(["", "customerId=abc&tab=services&filter=a%20b", "q=a%26b%3Dc%23d"])("Operations preserves its query string %s", search => {
    const html = renderToStaticMarkup(<Router ssrSearch={search}><OperationsRedirect /></Router>);
    expect(html).toContain(`data-redirect="/dashboard/campaigns${search ? `?${search.replace(/&/g, "&amp;")}` : ""}"`);
  });
  it("existing mailbox alias preserves email deep-link parameters", () => {
    const html = renderToStaticMarkup(<Router ssrSearch="mailboxId=one"><QueryPreservingRedirect to="/dashboard/settings/shared-mailboxes" /></Router>);
    expect(html).toContain("/dashboard/settings/shared-mailboxes?mailboxId=one");
  });
  it.each(["", "year=2026&filter=a%26b%3Dc%23d"])("old Seasons list opens Settings › Seasons with intact query %s", search => {
    const html = renderToStaticMarkup(<Router ssrPath="/dashboard/seasons" ssrSearch={search}><SeasonsRedirect /></Router>);
    expect(html).toContain(`data-redirect="/dashboard?${search ? `${search.replace(/&/g, "&amp;")}&amp;` : ""}settings=seasons"`);
    expect(getRoute("/dashboard/seasons")).toContain("component={SeasonsRedirect}");
    expect(getRoute("/dashboard/seasons")).toContain("access={hasSettingsPages}");
    expect(getRoute("/dashboard/seasons/:id")).toContain("component={SeasonDetail}");
    const detail = readFileSync(new URL("../../pages/SeasonDetail.tsx", import.meta.url), "utf8");
    expect(detail).toContain('href: "/dashboard/settings/seasons"');
    expect(detail).toContain('openSettings("seasons", e.currentTarget)');
  });
  it("extracts checklists logic without behavioral changes", () => {
    const page = readFileSync(new URL("../../pages/ServiceChecklistsPage.tsx", import.meta.url), "utf8");
    expect(page).toContain('queryKey: ["/api/operations/customer-service-summaries"]');
    expect(page).toContain('queryKey: ["/api/customers", customerId, "annual-service-rollup"]');
    expect(page).toContain('data-testid="select-filter-checklist-status"');
  });
});
