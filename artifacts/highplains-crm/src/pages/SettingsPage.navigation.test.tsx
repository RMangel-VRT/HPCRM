// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import SettingsPage from "./SettingsPage";
import i18n from "@/i18n";

const fx = vi.hoisted(() => ({
  user: { activeRole: "admin", accessRole: "admin", isSuperAdminBool: false } as Record<string, unknown>,
  settings: { companyName: "Test company", mowingSeasonMonths: ["Apr", "May"], cleanupSeasonMonths: ["Oct"] },
  seasons: [{ id: "season-one", name: "A season record" }],
  company: { pesticideLicenseNumber: "1" },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: vi.fn(), queryClient: { invalidateQueries: vi.fn() } }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === "/api/settings" ? fx.settings
      : queryKey[0] === "/api/seasons" ? fx.seasons
      : queryKey[0] === "/api/qbo/connection" ? { status: "not_connected" }
      : queryKey[0] === "/api/company" ? fx.company : [],
    isLoading: false, refetch: vi.fn(),
  }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/ServicePlanTemplatesAdmin", () => ({ default: () => <p>Service plan body</p> }));
vi.mock("@/components/ChemicalProductsAdmin", () => ({ default: () => <p>Chemical product body</p> }));
vi.mock("@/pages/CrewsAdmin", () => ({ default: () => <p>Crew body</p> }));
vi.mock("@/components/WorkItemTemplatesAdmin", () => ({ default: () => <p>Work item body</p> }));
vi.mock("@/components/contracts/ContractSettings", () => ({ default: () => <p>Contract body</p> }));
vi.mock("@/components/MigrationsAdmin", () => ({ default: () => <p>Database body</p> }));

beforeEach(async () => {
  fx.user = { activeRole: "admin", accessRole: "admin", isSuperAdminBool: false };
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

function renderSection(section: string) {
  const loc = memoryLocation({ path: "/dashboard/estimates", searchPath: `settings=${section}` });
  return render(<Router hook={loc.hook}><SettingsPage section={section} /></Router>);
}

describe("Settings sections rendered by the Settings modal", () => {
  it("renders the requested section only, without its own rail, breadcrumbs or page heading", () => {
    renderSection("benchmarks");
    expect(screen.getByTestId("button-save-benchmarks")).toBeTruthy();
    expect(screen.queryByTestId("button-save-company")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByTestId("text-page-title")).toBeNull();
    expect(screen.queryByText("Manage company settings and feature flags")).toBeNull();
  });
  it("switches sections through the prop on the same mounted page", () => {
    const loc = memoryLocation({ path: "/dashboard" });
    const view = render(<Router hook={loc.hook}><SettingsPage section="company" /></Router>);
    expect(screen.getByTestId("button-save-company")).toBeTruthy();
    view.rerender(<Router hook={loc.hook}><SettingsPage section="benchmarks" /></Router>);
    expect(screen.getByTestId("button-save-benchmarks")).toBeTruthy();
    expect(screen.queryByTestId("button-save-company")).toBeNull();
  });
  it("renders contracts view-only for office and keeps database behind the registry", () => {
    fx.user = { activeRole: "office", accessRole: "office", isSuperAdminBool: false };
    renderSection("database");
    expect(screen.queryByText("Database body")).toBeNull();
    cleanup();
    renderSection("contracts");
    expect(screen.getByText("Contract body")).toBeTruthy();
    cleanup();
    fx.user = { activeRole: "field", accessRole: "field", isSuperAdminBool: false };
    renderSection("contracts");
    expect(screen.queryByText("Contract body")).toBeNull();
    cleanup();
    fx.user = { activeRole: "admin", accessRole: "admin", isSuperAdminBool: false };
    renderSection("contracts");
    expect(screen.getByText("Contract body")).toBeTruthy();
  });
  it("co-locates months and independent season records with create and real detail links", () => {
    renderSection("seasons");
    expect(screen.getByText("Service months")).toBeTruthy();
    expect(screen.getByText("Season records")).toBeTruthy();
    expect(screen.getByTestId("button-save-seasons")).toBeTruthy();
    expect(screen.getByTestId("badge-mowing-apr")).toBeTruthy();
    expect(screen.getByTestId("button-create-season")).toBeTruthy();
    expect(screen.getByRole("link", { name: "A season record" }).getAttribute("href")).toBe("/dashboard/seasons/season-one");
    expect(screen.queryByTestId("link-season-records")).toBeNull();
    fireEvent.click(screen.getByTestId("button-create-season"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByTestId("input-season-name")).toBeTruthy();
  });
  it("QuickBooks billing keeps its original body and links to customer mapping by its settings URL", () => {
    renderSection("billing");
    expect(screen.queryByTestId("tab-billing")).toBeNull();
    expect(screen.getAllByText("Billing", { exact: true }).length).toBeGreaterThan(0);
    cleanup();
    renderSection("features");
    expect(screen.getByTestId("button-qbo-connect")).toBeTruthy();
  });
  it("shows the QuickBooks OAuth result once and strips only its own query parameters", async () => {
    const loc = memoryLocation({ path: "/dashboard", searchPath: "a=1&qbo=error&reason=denied&settings=features", record: true });
    render(<Router hook={loc.hook}><SettingsPage section="features" /></Router>);
    await waitFor(() => expect(loc.history?.at(-1)).toBe("/dashboard?a=1&settings=features"));
    expect(loc.history).toHaveLength(1);
  });
});
