// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { StormReviewPanel } from "./StormReviewPanel";
import { StormSummaryBox } from "./StormSummaryBox";
import type { SnowBillingReview } from "@/lib/snowRun";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "u1", name: "Randy", role: "admin", activeRole: "admin", activeCompanyId: "c1" },
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === "snow.review.billedQty") return `= ${opts?.qty} ${opts?.unit} billed`;
      if (key === "snow.review.looksRight") return "Looks right";
      if (key === "snow.review.legacyQtyMismatch") {
        return `Quantity was typed directly (${opts?.qty} ${opts?.unit}) and doesn't match the work (${opts?.people} × ${opts?.hours} hr). Set people and hours.`;
      }
      if (key === "snow.review.legacyQtyOneClick") {
        return `Use ${opts?.qty} ${opts?.unit} as ${opts?.people} × ${opts?.hours} hr`;
      }
      if (key === "snow.review.workChangedSinceEdit") return "Work changed since you edited this summary";
      if (key === "snow.review.useNewText") return "Use new text";
      if (key === "snow.review.keepMine") return "Keep mine";
      if (key === "snow.review.addWork") return "Add work";
      if (key === "snow.review.addLine") return "Add a line";
      if (key === "snow.review.flagStormDateChanged") return "Storm date changed — check this line's wording";
      return key;
    },
  }),
}));

vi.mock("./SnowPropertyPhotoSlot", () => ({
  SnowPropertyPhotoSlot: () => <div />,
}));

const reviewFixture: SnowBillingReview = {
  eventId: "ev1",
  stormDate: "2026-12-05",
  eventStartDateTime: "2026-12-06T00:00:00Z",
  eventEndDateTime: "2026-12-06T19:00:00Z",
  weatherStatus: "done",
  weatherStatusAt: "2026-12-16T15:00:00Z",
  holiday: { isHoliday: false, name: null },
  accumulationCheck: { enabled: false, cents: 7500, scope: "unserviced" },
  customers: [
    {
      customerId: "c-aspen",
      customerName: "Aspen Townhomes",
      termId: "t1",
      seasonLabel: "2026-27 Snow",
      termStatus: "active",
      billingBasis: "time_and_materials",
      serviced: true,
      teamSummary: "Our crew",
      primaryStopId: "stop-1",
      subtotalCents: 405000,
      lines: [
        // Legacy hand-edited line where 48 / 8 = 6 (divides evenly -> one-click button!)
        {
          id: "line-legacy-div",
          companyId: "c1",
          snowEventId: "ev1",
          customerId: "c-aspen",
          kind: "service",
          stopId: "stop-1",
          stopWorkId: "work-1",
          method: "hand",
          rateKey: "rate_hand_shovel",
          termId: "t1",
          description: "Hand shovel – 8 people × 4 hr",
          detail: "4 hr on site",
          quantity: "48.00",
          unit: "HR",
          rateCents: 7500,
          computedQuantity: "32.00",
          computedRateCents: 7500,
          edited: true,
          included: true,
          flags: [],
          sortOrder: 1,
          amountCents: 360000,
          invoiced: false,
          invoiceId: null,
          invoiceNumber: null,
          workPeople: 8,
          workHours: 4,
        },
        // Legacy hand-edited line where 40 / 6 does NOT divide on a quarter hour -> no one-click button
        {
          id: "line-legacy-nondiv",
          companyId: "c1",
          snowEventId: "ev1",
          customerId: "c-aspen",
          kind: "service",
          stopId: "stop-1",
          stopWorkId: "work-2",
          method: "hand",
          rateKey: "rate_hand_shovel",
          termId: "t1",
          description: "Hand shovel – 6 people × 4 hr",
          detail: "4 hr on site",
          quantity: "40.00",
          unit: "HR",
          rateCents: 7500,
          computedQuantity: "24.00",
          computedRateCents: 7500,
          edited: true,
          included: true,
          flags: [],
          sortOrder: 2,
          amountCents: 300000,
          invoiced: false,
          invoiceId: null,
          invoiceNumber: null,
          workPeople: 6,
          workHours: 4,
        },
        // 1-hr plow job with 3-hr minimum
        {
          id: "line-plow",
          companyId: "c1",
          snowEventId: "ev1",
          customerId: "c-aspen",
          kind: "service",
          stopId: "stop-1",
          stopWorkId: "work-3",
          method: "plow",
          rateKey: "rate_plow_truck",
          termId: "t1",
          description: "Plow truck – 1 hr",
          detail: "1 hr on site · 3-hr minimum applied",
          quantity: "3.00",
          unit: "HR",
          rateCents: 15000,
          computedQuantity: "3.00",
          computedRateCents: 15000,
          edited: false,
          included: true,
          flags: [],
          sortOrder: 3,
          amountCents: 45000,
          invoiced: false,
          invoiceId: null,
          invoiceNumber: null,
          workPeople: 1,
          workHours: 1,
        },
        // Added line with storm_date_changed flag
        {
          id: "line-added",
          companyId: "c1",
          snowEventId: "ev1",
          customerId: "c-aspen",
          kind: "added",
          stopId: null,
          stopWorkId: null,
          method: null,
          rateKey: null,
          termId: null,
          description: "Extra salt",
          detail: null,
          quantity: "2.00",
          unit: "EA",
          rateCents: 2500,
          computedQuantity: null,
          computedRateCents: null,
          edited: false,
          included: true,
          flags: ["storm_date_changed"],
          sortOrder: 4,
          amountCents: 5000,
          invoiced: false,
          invoiceId: null,
          invoiceNumber: null,
        },
      ],
    },
  ],
  checks: [],
  summary: {
    includedTotalCents: 405000,
    servicedTotalCents: 405000,
    checksTotalCents: 0,
    includedChecksCount: 0,
    totalChecksCount: 0,
    invoiceableCustomerCount: 1,
    uninvoicedCustomerCount: 1,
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

describe("SB4d StormReviewPanel & StormSummaryBox", () => {
  it("renders work inputs, read-only billed qty, legacy one-click fix (48/8=6) vs non-divisible (40/6), Add work, and Looks right", () => {
    render(
      <QueryClientProvider client={queryClient}>
        <StormReviewPanel
          eventId="ev1"
          companyId="c1"
          review={reviewFixture}
          isLoading={false}
          isError={false}
          canBill={true}
          photos={[]}
          onRetry={() => {}}
          onBack={() => {}}
        />
      </QueryClientProvider>,
    );

    // Plow 1 hr with 3-hr minimum shows "= 3 HR billed" and hours input (no people input)
    expect(screen.getByTestId("text-billed-qty-line-plow").textContent).toBe("= 3 HR billed");
    expect(screen.getByTestId("input-work-hours-line-plow")).toBeTruthy();
    expect(screen.queryByTestId("input-work-people-line-plow")).toBeNull();

    // Legacy 48 / 8 = 6 shows yellow note AND one-click button
    expect(screen.getByTestId("legacy-qty-note-line-legacy-div")).toBeTruthy();
    expect(screen.getByTestId("button-legacy-qty-fix-line-legacy-div").textContent).toBe("Use 48 HR as 8 × 6 hr");

    // Legacy 40 / 6 shows yellow note WITHOUT one-click button
    expect(screen.getByTestId("legacy-qty-note-line-legacy-nondiv")).toBeTruthy();
    expect(screen.queryByTestId("button-legacy-qty-fix-line-legacy-nondiv")).toBeNull();

    // Add work button sits next to Add a line
    expect(screen.getByTestId("button-add-work-c-aspen")).toBeTruthy();
    expect(screen.getByTestId("button-add-line-c-aspen")).toBeTruthy();

    // Looks right button clears storm_date_changed
    expect(screen.getByTestId("button-dismiss-date-flag-line-added").textContent).toBe("Looks right");
  });

  it("shows pendingSummaryText callout in StormSummaryBox with Use new text and Keep mine actions", () => {
    const onSave = vi.fn();
    render(
      <StormSummaryBox
        customerId="c-aspen"
        busy={false}
        onSave={onSave}
        weather={{
          id: "w1",
          companyId: "c1",
          snowEventId: "ev1",
          customerId: "c-aspen",
          snowfallStatus: "reported",
          snowfallFlags: [],
          summaryText: "My custom edited summary.",
          generatedSummaryText: "Our crew of 8 cleared walks and entries for 6 hours.",
          pendingSummaryText: "Our crew of 8 cleared walks and entries for 6 hours.",
          summaryEdited: true,
          weatherUpdatedAfterEdit: false,
          fetchedAt: "2026-12-16T15:00:00Z",
        }}
      />,
    );

    expect(screen.getByTestId("pending-summary-c-aspen")).toBeTruthy();
    expect(screen.getByTestId("text-pending-summary-c-aspen").textContent).toContain("for 6 hours");

    fireEvent.click(screen.getByTestId("button-use-new-summary-c-aspen"));
    expect(onSave).toHaveBeenCalledWith("c-aspen", { acceptPendingSummary: true });

    fireEvent.click(screen.getByTestId("button-keep-my-summary-c-aspen"));
    expect(onSave).toHaveBeenCalledWith("c-aspen", { dismissPendingSummary: true });
  });
});
