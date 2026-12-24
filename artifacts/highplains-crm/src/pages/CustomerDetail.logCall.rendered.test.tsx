// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/* Header search "Log a call": ?log=1 opens the existing dialog once. */
const fx = vi.hoisted(() => ({ role: "admin", data: {} as Record<string, unknown> }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeRole: fx.role, accessRole: fx.role, activeCompanyId: "co1" } }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (s: string) => s, i18n: { language: "en" } }) }));
vi.mock("@tanstack/react-query", async original => ({
  ...await original<typeof import("@tanstack/react-query")>(),
  useQuery: (o: any) => {
    const k = (o.queryKey as unknown[]).filter(x => typeof x === "string" && x !== "" && !["co1", "u1", fx.role].includes(x)).join("|");
    return { data: o.enabled === false ? undefined : fx.data[k], isLoading: false, error: null, refetch: vi.fn() };
  },
}));
vi.mock("@/components/LayerMapViewer", () => ({ default: () => null }));
vi.mock("@/components/CustomerLocationEditor", () => ({ default: () => null }));
vi.mock("@/components/CustomerSchedulingSection", () => ({ default: () => null }));
vi.mock("@/components/TicketListView", () => ({ default: () => <div data-testid="ticket-list-stub" /> }));
vi.mock("@/components/conversations/CustomerConversationsSection", () => ({ default: () => <div data-testid="comms-stub" /> }));
vi.mock("@/components/contracts/CustomerContracts", () => ({ CustomerContracts: () => <div data-testid="contracts-stub" /> }));
vi.mock("@/components/customer/dashboard/CustomerDashboard", async o => ({ ...await o<object>(), default: (p: any) => <div data-testid="dashboard-stub" data-pm={p.pmCompany ? 1 : 0} data-mgr={p.pmManager ? 1 : 0} /> }));
vi.mock("@/components/qbo/QboCustomerCard", () => ({ default: () => <div data-testid="qbo-stub" />, cardState: (c: any) => (c?.reviews ? "linked" : "error") }));
vi.mock("@/components/customerWizard/FinishSetupBanner", () => ({ FinishSetupBanner: () => null, useSetupMissingFields: () => ({ enabled: false, isLoading: false, isError: false, fields: [], refetch: () => {} }) }));
import CustomerDetail from "./CustomerDetail";
vi.mock("@/components/customer/communications/LogCommunicationForm", () => ({ default: () => <div data-testid="comm-form-stub" /> }));

const customer = { id: "c1", companyId: "co1", name: "Willow Bend", status: "active", isParent: "false", tags: [] };
afterEach(cleanup);

function open(path: string, role = "admin") {
  fx.role = role;
  fx.data = { "/api/customers|c1": customer };
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(window, "matchMedia", { writable: true, value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
  const loc = memoryLocation({ path, record: true });
  render(<QueryClientProvider client={new QueryClient()}><Router hook={loc.hook} searchHook={loc.searchHook}><CustomerDetail /></Router></QueryClientProvider>);
  return loc;
}

describe("log=1 on the customer page", () => {
  it.each(["admin", "office"])("opens Log communication once for %s and replaces the URL", async role => {
    const loc = open("/dashboard/customers/c1?log=1", role);
    expect(await screen.findByTestId("dialog-log-comm")).toBeTruthy();
    // Replaced, not pushed: refresh and Back land on the clean address.
    await waitFor(() => expect(loc.history).toEqual(["/dashboard/customers/c1"]));
  });
  it.each(["field_manager", "chemical_manager"])("only removes it for %s", async role => {
    const loc = open("/dashboard/customers/c1?log=1", role);
    await waitFor(() => expect(loc.history).toEqual(["/dashboard/customers/c1"]));
    expect(screen.queryByTestId("dialog-log-comm")).toBeNull();
  });
  it("survives the legacy tab clean-up", async () => {
    const loc = open("/dashboard/customers/c1?tab=overview&log=1");
    expect(await screen.findByTestId("dialog-log-comm")).toBeTruthy();
    await waitFor(() => expect(loc.history.at(-1)).not.toContain("log="));
    expect(loc.history.at(-1)).toContain("tab=dashboard");
    expect(loc.history).toHaveLength(1);
  });
});
