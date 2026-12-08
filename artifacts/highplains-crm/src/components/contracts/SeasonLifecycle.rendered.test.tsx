// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import type { ContractDetail, DetailTerm } from "./contractTypes";
import { IntegrityGroup } from "./IntegrityPanel";

const fx = vi.hoisted(() => ({
  api: vi.fn(),
  toast: vi.fn(),
  role: "admin",
}));

vi.mock("@/lib/queryClient", () => ({
  apiRequest: (...a: unknown[]) => fx.api(...a),
  queryClient: { invalidateQueries: vi.fn() },
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "u1", name: "Randy", activeCompanyId: "company", activeRole: fx.role } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/hooks/useScopeCalendar", () => ({ useScopeCalendar: () => ({ entries: [], isError: false, refetch: vi.fn() }) }));
vi.mock("@/components/customerWizard/CustomerActivationDialog", () => ({
  useCustomerActivation: () => ({ prompt: vi.fn(), dialog: null }),
}));
vi.mock("@/components/contracts/contractIntegrity", async (orig) => ({
  ...(await orig<typeof import("@/components/contracts/contractIntegrity")>()),
  useContractIntegrity: () => ({ data: { companyDay: "2026-12-08", count: 0, items: [] }, isLoading: false, isError: false, refetch: vi.fn() }),
}));

import { ContractView } from "@/pages/ContractPage";

const term = (id: string, overrides: Partial<DetailTerm> = {}): DetailTerm => ({
  id, agreementId: "ag1", seasonLabel: "2026", line: "landscape", form: "ours",
  startDate: "2026-03-01", endDate: "2026-11-30", status: "lost", displayStatus: "lost",
  editable: false, allowedMoves: [], annualPriceCents: 120000, feesAnnualCents: 0,
  contractTotalCents: 120000, paymentSchedule: "pattern", paymentPattern: null,
  snowPricing: null, snowFlatPriceCents: null, needsReview: false, reviewNote: null,
  scope: [], rates: [], billingMonths: [], documents: [], history: [],
  ...overrides,
} as DetailTerm);

const detail = (overrides: Partial<ContractDetail> = {}): ContractDetail => ({
  id: "ag1", customerId: "c1", customer: { id: "c1", name: "Tanglewood", address: "123 Main" },
  line: "landscape", form: "ours", currentTermId: "t-current", companyDay: "2026-12-08",
  terms: [
    term("t-current", { seasonLabel: "2027", startDate: "2027-03-01", endDate: "2027-11-30", status: "signed", displayStatus: "signed", editable: true }),
    term("t-lost", { seasonLabel: "2026", startDate: "2026-03-01", endDate: "2026-11-30", status: "lost", displayStatus: "lost" }),
  ],
  ...overrides,
} as ContractDetail);

function mount(d: ContractDetail, hash = "#term-t-lost") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Router hook={memoryLocation({ path: "/dashboard/contracts/ag1" }).hook}>
        <ContractView detail={d} initialHash={hash} />
      </Router>
    </QueryClientProvider>,
  );
}

afterEach(() => { cleanup(); });
beforeEach(() => {
  fx.role = "admin";
  fx.api.mockReset();
  fx.toast.mockReset();
  fx.api.mockResolvedValue({ json: async () => ({ auditTermId: "t-current" }) });
});

describe("CI4 Restore & Delete season UI", () => {
  it("shows Restore as worked season and Delete season for admin on a started lost season, and submits restore", async () => {
    mount(detail());
    const btn = screen.getByTestId("button-season-actions") as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(screen.getByTestId("button-restore-worked")).toBeTruthy();
    expect(screen.getByTestId("button-delete-season")).toBeTruthy();

    fireEvent.click(screen.getByTestId("button-restore-worked"));
    expect(screen.getByTestId("text-restore-worked-description").textContent).toBe(
      "This marks the season signed so its months count in billing history and revenue. Afterwards, record Not renewing or End season early if it applies.",
    );
    fireEvent.change(screen.getByTestId("input-restore-worked-reason"), { target: { value: "Worked full 2026 season" } });
    fireEvent.click(screen.getByTestId("button-confirm-restore-worked"));

    await waitFor(() => expect(fx.api).toHaveBeenCalledWith(
      "POST", "/api/contract-center/terms/t-lost/restore-worked",
      { reason: "Worked full 2026 season" }, { headers: { "X-Company-Id": "company" } },
    ));
  });

  it("shows Delete season dialog copy and displays server refusal message verbatim", async () => {
    fx.api.mockImplementation((method: string) =>
      method === "DELETE"
        ? Promise.reject(new Error('409: {"message":"Cannot delete a season that has been invoiced."}'))
        : Promise.resolve({ json: async () => ({ auditTermId: "t-current" }) }),
    );
    mount(detail());
    fireEvent.click(screen.getByTestId("button-season-actions"));
    fireEvent.click(screen.getByTestId("button-delete-season"));
    expect(screen.getByTestId("text-delete-season-description").textContent).toBe(
      "Only for a season that was never worked. It is removed with its payment schedule. This can't be undone.",
    );
    fireEvent.change(screen.getByTestId("input-delete-season-reason"), { target: { value: "Duplicate season" } });
    fireEvent.click(screen.getByTestId("button-confirm-delete-season"));

    const err = await screen.findByTestId("error-delete-season");
    expect(err.textContent).toBe("Cannot delete a season that has been invoiced.");
  });

  it("hides Restore and Delete actions for non-admin users", () => {
    fx.role = "office";
    mount(detail());
    expect((screen.getByTestId("button-season-actions") as HTMLButtonElement).disabled).toBe(true);
  });

  it("hides Restore on a cancelled season that has not started yet, while keeping Delete available", () => {
    mount(detail({
      terms: [
        term("t-current", { status: "signed", displayStatus: "signed", editable: true }),
        term("t-future", { seasonLabel: "2027", startDate: "2027-03-01", endDate: "2027-11-30", status: "cancelled", displayStatus: "cancelled" }),
      ],
    }), "#term-t-future");
    fireEvent.click(screen.getByTestId("button-season-actions"));
    expect(screen.queryByTestId("button-restore-worked")).toBeNull();
    expect(screen.getByTestId("button-delete-season")).toBeTruthy();
  });

  it("shows the restore/delete hint on worked_excluded rows in IntegrityGroup and has Spanish translations", () => {
    render(
      <Router hook={memoryLocation({ path: "/dashboard/contracts" }).hook}>
        <IntegrityGroup query={{
          isLoading: false, isError: false, refetch: vi.fn(),
          data: {
            companyDay: "2026-12-08", count: 1,
            items: [{
              id: "worked:t1", kind: "worked_excluded", agreementId: "ag1", termId: "t1",
              customerId: "c1", customerName: "Tanglewood", seasonLabel: "2026",
              startDate: "2026-03-01", endDate: "2026-11-30", excluded: true,
            }],
          },
        }} />
      </Router>,
    );
    expect(screen.getByTestId("text-integrity-detail-worked:t1").textContent).toBe(
      "Restore as worked season, or delete it if it was never worked.",
    );
    expect(i18n.t("contractIntegrity.workedHint", { lng: "es" })).not.toBe("contractIntegrity.workedHint");
    expect(i18n.t("seasonLifecycle.restoreDescription", { lng: "es" })).not.toBe("seasonLifecycle.restoreDescription");
    expect(i18n.t("seasonLifecycle.deleteDescription", { lng: "es" })).not.toBe("seasonLifecycle.deleteDescription");
  });
});
