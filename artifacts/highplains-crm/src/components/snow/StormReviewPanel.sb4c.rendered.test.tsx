// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { StormReviewPanel } from "./StormReviewPanel";
import type { SnowBillingReview } from "@/lib/snowRun";

let mockUserRole = "admin";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "u1", name: "Tester", role: mockUserRole, activeRole: mockUserRole, activeCompanyId: "c1" },
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === "snow.review.onEveryCheckInvoice") return "On every check invoice:";
      if (key === "snow.review.editWording") return "Edit wording";
      if (key === "snow.review.checksHeading") return "Accumulation checks";
      if (key === "snow.review.checksSubheading") return `${opts?.fee ?? "$75"} each`;
      if (key === "snow.review.checkFeeBadge") return "Check fee";
      return key;
    },
  }),
}));

vi.mock("./SnowPropertyPhotoSlot", () => ({
  SnowPropertyPhotoSlot: ({ customerId, mode }: { customerId: string; mode: string }) => (
    <div data-testid={`mock-photo-slot-${mode}-${customerId}`}>Photo slot ({mode})</div>
  ),
}));

const sampleReview: SnowBillingReview = {
  eventId: "ev1",
  stormDate: "2026-12-05",
  eventStartDateTime: "2026-12-06T00:00:00Z",
  eventEndDateTime: "2026-12-06T19:00:00Z",
  weatherStatus: "done",
  weatherStatusAt: "2026-12-15T15:00:00Z",
  holiday: { isHoliday: false, name: null },
  accumulationCheck: {
    enabled: true,
    cents: 7500,
    scope: "unserviced",
    defaultCents: 7500,
    defaultDetail: "Storm near trigger",
    memo: "Accumulation check: trigger not confirmed to be met upon visit.",
  },
  customers: [
    {
      customerId: "cust-serviced",
      customerName: "Aspen Townhomes",
      termId: "t1",
      seasonLabel: "2026-27 Snow",
      termStatus: "active",
      billingBasis: "time_and_materials",
      serviced: true,
      teamSummary: "Our crew",
      subtotalCents: 30000,
      lines: [
        {
          id: "l1",
          companyId: "c1",
          snowEventId: "ev1",
          customerId: "cust-serviced",
          kind: "service",
          stopId: "s1",
          stopWorkId: null,
          method: "hand",
          rateKey: "rate_hand_shovel",
          termId: "t1",
          description: "Hand shovel",
          detail: null,
          quantity: "4.00",
          unit: "HR",
          rateCents: 7500,
          computedQuantity: "4.00",
          computedRateCents: 7500,
          edited: false,
          included: true,
          flags: [],
          sortOrder: 1,
          amountCents: 30000,
          invoiced: false,
          invoiceId: null,
          invoiceNumber: null,
        },
      ],
    },
  ],
  checks: [
    {
      id: "chk-1",
      companyId: "c1",
      snowEventId: "ev1",
      customerId: "cust-check",
      customerName: "Ute Creek",
      kind: "check",
      stopId: null,
      stopWorkId: null,
      method: null,
      rateKey: null,
      termId: null,
      description: "Accumulation check – Dec 5, 2026",
      detail: "Storm near trigger",
      quantity: "1.00",
      unit: "EA",
      rateCents: 7500,
      computedQuantity: "1.00",
      computedRateCents: 7500,
      edited: false,
      included: true,
      flags: [],
      sortOrder: 2,
      amountCents: 7500,
      invoiced: false,
      invoiceId: null,
      invoiceNumber: null,
    },
  ],
  summary: {
    includedTotalCents: 37500,
    servicedTotalCents: 30000,
    checksTotalCents: 7500,
    includedChecksCount: 1,
    totalChecksCount: 1,
    invoiceableCustomerCount: 2,
    uninvoicedCustomerCount: 2,
    liveInvoiceCount: 0,
    billed: false,
    missingRateCount: 0,
    unparsedMinimumCount: 0,
    holidayApplied: false,
  },
};

beforeEach(() => {
  queryClient.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-Weather-Status": "done" },
      }),
    ),
  );
});

describe("SB4c StormReviewPanel checks section", () => {
  it("shows the fixed check wording note, hides weather on check rows, keeps check-row photo slot, and shows Edit wording for admins only", () => {
    mockUserRole = "admin";
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <StormReviewPanel
          eventId="ev1"
          companyId="c1"
          review={sampleReview}
          isLoading={false}
          isError={false}
          canBill={true}
          photos={[]}
          onRetry={() => {}}
          onBack={() => {}}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("review-checks-memo-note")).toBeTruthy();
    expect(screen.getByTestId("text-check-invoice-memo").textContent).toBe(
      "Accumulation check: trigger not confirmed to be met upon visit.",
    );
    expect(screen.getByTestId("button-edit-check-wording")).toBeTruthy();
    // Check row keeps its photo slot and has NO StormSummaryBox
    expect(screen.getByTestId("mock-photo-slot-check-cust-check")).toBeTruthy();
    expect(screen.queryByTestId("storm-summary-box-cust-check")).toBeNull();

    // Non-admin (office) sees the note, but NOT Edit wording
    mockUserRole = "office";
    rerender(
      <QueryClientProvider client={queryClient}>
        <StormReviewPanel
          eventId="ev1"
          companyId="c1"
          review={sampleReview}
          isLoading={false}
          isError={false}
          canBill={true}
          photos={[]}
          onRetry={() => {}}
          onBack={() => {}}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("review-checks-memo-note")).toBeTruthy();
    expect(screen.queryByTestId("button-edit-check-wording")).toBeNull();
  });
});
