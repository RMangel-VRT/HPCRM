// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import "@/i18n";
import TieOutPage from "./TieOut";

const user = vi.hoisted(() => ({ current: { id: "u1", activeCompanyId: "c1", activeRole: "admin", activeTags: [] as string[] } }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: user.current }) }));
vi.mock("@/components/invoices/InvoicingRail", () => ({ InvoicingLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const base = {
  month: "2026-11", connected: true, loadedAt: "2026-12-01T15:00:00Z", hasQboIncome: true, unknown: [], outside: [], accounts: [],
  discount: { crmCents: 0, status: "not_compared", accountId: null, name: null, qboCents: null, unreconciled: [] },
};
const account = { accountId: "80", name: "Landscape Income", crmCents: 1000, qboCents: 1500, lines: [], unreconciled: [] };
let report: object = base;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => new Response(JSON.stringify(
  String(url).includes("/feature") ? { enabled: true } : init?.method === "POST" ? {} : report),
  { headers: { "Content-Type": "application/json" } }));
const show = () => render(<QueryClientProvider client={queryClient}><TieOutPage /></QueryClientProvider>);

beforeEach(() => { queryClient.clear(); fetchMock.mockClear(); user.current.activeRole = "admin"; vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Tie-out page", () => {
  it("shows a year that is not loaded differently from a loaded month with no income", async () => {
    report = { ...base, loadedAt: null, hasQboIncome: false, accounts: [{ ...account, qboCents: null }] };
    show();
    expect(await screen.findByTestId("state-not-loaded")).toBeTruthy();
    expect(screen.queryByTestId("state-no-income")).toBeNull();
    expect(screen.queryByTestId("difference-80")).toBeNull();
    cleanup(); queryClient.clear();
    report = { ...base, hasQboIncome: false, accounts: [{ ...account, qboCents: 0 }] };
    show();
    expect(await screen.findByTestId("state-no-income")).toBeTruthy();
    expect(screen.queryByTestId("state-not-loaded")).toBeNull();
    expect(screen.getByTestId("difference-80").textContent).toContain("10.00");
  });

  it("explains a difference and keeps refresh admin-only", async () => {
    report = { ...base, accounts: [account] };
    show();
    fireEvent.click(await screen.findByTestId("button-difference-80"));
    expect(screen.getByTestId("panel-difference").textContent).toContain("entries made in QuickBooks");
    fireEvent.click(screen.getByTestId("button-tie-out-refresh"));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) =>
      String(url).includes("/api/revenue/qbo/refresh") && init?.method === "POST")).toBe(true));
    cleanup(); queryClient.clear(); user.current.activeRole = "office";
    report = { ...base, connected: false };
    show();
    expect(await screen.findByTestId("state-not-connected")).toBeTruthy();
    expect(screen.queryByTestId("button-tie-out-refresh")).toBeNull();
  });
});
