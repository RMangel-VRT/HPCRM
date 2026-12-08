// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
const mocks = vi.hoisted(() => ({ api: vi.fn(), fetch: vi.fn(), user: { id: "u", accessRole: "admin", activeCompanyId: "c" } }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.api }));
import { ContractedServicesPdfButton } from "./ContractedServicesPdfButton";
import "@/i18n";
let tab: { opener: unknown; close: ReturnType<typeof vi.fn>; location: { replace: ReturnType<typeof vi.fn> } };
const mount = (termId = "chosen") => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ContractedServicesPdfButton customerId="p" termId={termId} agreementId="a" /></QueryClientProvider>);
};
const oneYear = { years: [{ year: 1, startDate: "2025-11-01", endDate: "2026-10-31", label: "2025–26" }], defaultYear: 1 };
beforeEach(() => {
  mocks.api.mockResolvedValue({ json: async () => ({ parent: false, targets: [{ customerId: "p", customerName: "Property", agreementId: "a" }], ...oneYear }) });
  mocks.fetch.mockResolvedValue({ ok: true, blob: async () => new Blob(["PDF"]) });
  vi.stubGlobal("fetch", mocks.fetch);
  tab = { opener: null, close: vi.fn(), location: { replace: vi.fn() } };
  vi.spyOn(window, "open").mockReturnValue(tab as any);
  URL.createObjectURL = vi.fn(() => "blob:pdf"); URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
describe("season PDF button", () => {
  it("reserves a tab then requests the exact selected season and initiating company", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("button-contracted-services-pdf").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByTestId("button-contracted-services-pdf"));
    expect(window.open).toHaveBeenCalledWith("about:blank", "_blank");
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith("blob:pdf"));
    expect(mocks.fetch).toHaveBeenCalledWith("/api/customers/p/contracted-services.pdf?termId=chosen", expect.objectContaining({ headers: { "X-Company-Id": "c" } }));
  });
  it("closes failed tabs and exposes safe scope errors with the viewed contract-season link", async () => {
    mocks.fetch.mockResolvedValue({ ok: false, json: async () => ({ error: "SCOPE_NEEDS_REVIEW", services: ["Clean-ups"] }) });
    mount("older");
    await waitFor(() => expect(screen.getByTestId("button-contracted-services-pdf").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByTestId("button-contracted-services-pdf"));
    expect((await screen.findByText("Fix the scope first: Clean-ups")).getAttribute("href")).toBe("/dashboard/contracts/a#term-older-scope");
    expect(tab.close).toHaveBeenCalled();
  });
  it("uses a covered child menu and hides unavailable snow-only output", async () => {
    mocks.api.mockResolvedValue({ json: async () => ({ parent: true, targets: [{ customerId: "child", customerName: "Covered child", agreementId: "a" }], ...oneYear }) });
    mount();
    await waitFor(() => expect(screen.getByTestId("button-contracted-services-pdf").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByTestId("button-contracted-services-pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Covered child" }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith("/api/customers/child/contracted-services.pdf?termId=chosen", expect.any(Object)));
    cleanup(); mocks.api.mockResolvedValue({ json: async () => ({ parent: false, targets: [], ...oneYear }) });
    mount("snow");
    await waitFor(() => expect(screen.queryByTestId("button-contracted-services-pdf")).toBeNull());
  });
  it("opens a contract-year menu for multi-year seasons with default marked first and sends &year=N", async () => {
    const twoYears = {
      years: [
        { year: 1, startDate: "2026-11-01", endDate: "2027-10-31", label: "2026–27" },
        { year: 2, startDate: "2027-11-01", endDate: "2028-10-31", label: "2027–28" },
      ],
      defaultYear: 2,
    };
    mocks.api.mockResolvedValue({ json: async () => ({ parent: false, targets: [{ customerId: "p", customerName: "Villas", agreementId: "a" }], ...twoYears }) });
    mount();
    await waitFor(() => expect(screen.getByTestId("button-contracted-services-pdf").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByTestId("button-contracted-services-pdf"));
    const items = screen.getAllByRole("menuitem");
    expect(items.map(i => i.textContent)).toEqual([
      "2027–28 · Nov 1, 2027 – Oct 31, 2028 (current)",
      "2026–27 · Nov 1, 2026 – Oct 31, 2027",
    ]);
    fireEvent.click(items[1]);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith("/api/customers/p/contracted-services.pdf?termId=chosen&year=1", expect.any(Object)));
  });
  it("groups multi-year entries under each property name for parent customers", async () => {
    const twoYears = {
      years: [
        { year: 1, startDate: "2026-11-01", endDate: "2027-10-31", label: "2026–27" },
        { year: 2, startDate: "2027-11-01", endDate: "2028-10-31", label: "2027–28" },
      ],
      defaultYear: 1,
    };
    mocks.api.mockResolvedValue({
      json: async () => ({
        parent: true,
        targets: [
          { customerId: "c1", customerName: "North Building", agreementId: "a" },
          { customerId: "c2", customerName: "South Building", agreementId: "a" },
        ],
        ...twoYears,
      }),
    });
    mount();
    await waitFor(() => expect(screen.getByTestId("button-contracted-services-pdf").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByTestId("button-contracted-services-pdf"));
    const groups = screen.getAllByRole("group");
    expect(groups.map(g => g.getAttribute("aria-label"))).toEqual(["North Building", "South Building"]);
    const items = screen.getAllByRole("menuitem");
    expect(items).toHaveLength(4);
    fireEvent.click(items[3]);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith("/api/customers/c2/contracted-services.pdf?termId=chosen&year=2", expect.any(Object)));
  });
});
