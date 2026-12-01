// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import i18n from "@/i18n";
import { UnsortedCandidatesPanel } from "./UnsortedCandidatesPanel";
import CustomerConversationsSection from "./CustomerConversationsSection";

const fx = vi.hoisted(() => ({
  api: vi.fn(),
  toast: vi.fn(),
  companyId: "co" as string | null,
  workspace: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "viewer", activeCompanyId: fx.companyId, activeRole: "admin" } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/lib/queryClient", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }),
    apiRequest: (...args: unknown[]) => fx.api(...args),
  };
});
vi.mock("./ConversationsWorkspace", () => ({
  default: (props: { customerId: string; filter: string; onFilterChange: (filter: string) => void }) => {
    fx.workspace(props);
    return <button data-testid="workspace" onClick={() => props.onFilterChange("unsorted")}>{props.filter}</button>;
  },
}));

const ok = (value: unknown) => ({ ok: true, json: async () => value });
const candidate = { id: "email/1", subject: "Gate access", fromName: "Test sender", fromAddress: "sender@example.test", receivedAt: "2026-11-01T12:00:00Z" };
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
const open = () => fireEvent.click(screen.getByTestId("button-unsorted-candidates-toggle"));
beforeEach(() => {
  queryClient.clear();
  fx.api.mockReset();
  fx.toast.mockReset();
  fx.workspace.mockClear();
  fx.companyId = "co";
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("extracted customer Unsorted suggestions", () => {
  it("loads only when expanded with a company, preserving scoped keys, URL and content", async () => {
    fx.api.mockResolvedValue(ok([candidate]));
    wrap(<UnsortedCandidatesPanel customerId="customer/a b" />);
    expect(fx.api).not.toHaveBeenCalled();
    expect(screen.getByTestId("button-unsorted-candidates-toggle").getAttribute("aria-expanded")).toBe("false");
    open();
    expect(await screen.findByTestId("card-unsorted-candidate-email/1")).toBeTruthy();
    expect(screen.getByText("Gate access")).toBeTruthy();
    expect(screen.getByText("Test sender <sender@example.test>")).toBeTruthy();
    expect(fx.api).toHaveBeenCalledWith(
      "GET", "/api/unsorted-emails?candidateCustomerId=customer%2Fa%20b&status=pending&limit=20",
      undefined, expect.objectContaining({ headers: { "X-Company-Id": "co" }, signal: expect.any(AbortSignal) }),
    );
    const query = queryClient.getQueryCache().find({ queryKey: ["/api/unsorted-emails", "candidate", "customer/a b", "co", "viewer", "admin"], exact: true });
    expect(query?.options).toEqual(expect.objectContaining({ staleTime: 30_000 }));
    open();
    expect(screen.queryByTestId("card-unsorted-candidate-email/1")).toBeNull();
  });

  it("routes to the same customer and refreshes all four existing query prefixes", async () => {
    let finishRoute!: (value: unknown) => void;
    let routed = false;
    fx.api.mockImplementation((method: string) => method === "GET"
      ? Promise.resolve(ok(routed ? [] : [candidate]))
      : new Promise(resolve => { finishRoute = resolve; }));
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    wrap(<UnsortedCandidatesPanel customerId="customer-1" />);
    open();
    fireEvent.click(await screen.findByTestId("button-route-candidate-email/1"));
    await waitFor(() => expect((screen.getByTestId("button-route-candidate-email/1") as HTMLButtonElement).disabled).toBe(true));
    expect(fx.api).toHaveBeenCalledWith("POST", "/api/unsorted-emails/email%2F1/route", { customerId: "customer-1" },
      expect.objectContaining({ headers: { "X-Company-Id": "co" } }));
    routed = true;
    finishRoute(ok({}));
    await waitFor(() => expect(fx.toast).toHaveBeenCalledWith({ title: i18n.t("emailTracking.routedSuccessfully") }));
    expect(invalidate.mock.calls.map(([options]) => options?.queryKey)).toEqual([
      ["/api/unsorted-emails"],
      ["/api/unsorted-emails", "candidate", "customer-1"],
      ["/api/customers", "customer-1", "communications"],
      ["/api/conversations"],
    ]);
    expect(await screen.findByTestId("text-unsorted-candidates-empty")).toHaveProperty("textContent", i18n.t("emailTracking.unsortedCandidatesEmpty"));
  });

  it("keeps the candidate and shows the existing error toast after failed routing", async () => {
    fx.api.mockImplementation((method: string) => method === "GET"
      ? Promise.resolve(ok([candidate])) : Promise.reject(new Error("routing failed")));
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    wrap(<UnsortedCandidatesPanel customerId="customer-1" />);
    open();
    fireEvent.click(await screen.findByTestId("button-route-candidate-email/1"));
    await waitFor(() => expect(fx.toast).toHaveBeenCalledWith({ title: i18n.t("emailTracking.routeEmailError"), variant: "destructive" }));
    expect(screen.getByTestId("card-unsorted-candidate-email/1")).toBeTruthy();
    expect((screen.getByTestId("button-route-candidate-email/1") as HTMLButtonElement).disabled).toBe(false);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("preserves the empty result on candidate query failure", async () => {
    fx.api.mockRejectedValue(new Error("query failed"));
    wrap(<UnsortedCandidatesPanel customerId="customer-1" />);
    open();
    expect(await screen.findByTestId("text-unsorted-candidates-empty")).toHaveProperty("textContent", i18n.t("emailTracking.unsortedCandidatesEmpty"));
    expect(fx.toast).not.toHaveBeenCalled();
  });

  it("does not query without an active company", () => {
    fx.companyId = null;
    wrap(<UnsortedCandidatesPanel customerId="customer-1" />);
    open();
    expect(fx.api).not.toHaveBeenCalled();
  });

  it("keeps customer Threads candidates conditional and the workspace customer-scoped", () => {
    const ui = (showCandidates: boolean) => <QueryClientProvider client={queryClient}>
      <CustomerConversationsSection customerId="customer-1" showCandidates={showCandidates} />
    </QueryClientProvider>;
    const view = render(ui(false));
    expect(screen.queryByTestId("card-unsorted-candidates")).toBeNull();
    expect(fx.workspace).toHaveBeenLastCalledWith(expect.objectContaining({ customerId: "customer-1", filter: "all" }));
    view.rerender(ui(true));
    expect(screen.getByTestId("card-unsorted-candidates")).toBeTruthy();
    fireEvent.click(screen.getByTestId("workspace"));
    expect(screen.getByTestId("workspace").textContent).toBe("all");
    expect(fx.api).not.toHaveBeenCalled();
  });
});
