// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { SnowGuideStrip } from "./SnowGuideStrip";
import { StormReviewPanel } from "./StormReviewPanel";
import type { SnowBillingGuide, SnowBillingReview } from "@/lib/snowRun";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${Object.values(o).join(" ")}` : key) }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeRole: "admin" } }) }));
vi.mock("./StormSummaryBox", () => ({ StormSummaryBox: () => null }));
afterEach(cleanup);

const above: SnowBillingGuide = {
  invoiced: false, seasonId: "s1", status: "above", band: "2_4", level: "full", availableLevels: ["light", "full"],
  inches: 3, stormsUsed: 38, guideCents: 75000, lowCents: 60000, highCents: 90000, billCents: 91000, percentDiff: 21,
  reason: "drifting", note: null, printOnInvoice: true, reasonNeeded: false, sentence: "Exact sentence.",
};
function show(guide: SnowBillingGuide) {
  const onSave = vi.fn();
  render(<SnowGuideStrip customerId="c1" customerName="Aspen" guide={guide} disabled={false} canOpenGuide onSave={onSave} />);
  return onSave;
}

describe("SnowGuideStrip", () => {
  it("shows the comparison, the sentence and saves each choice", () => {
    const onSave = show(above);
    expect(screen.getByTestId("guide-badge-c1").textContent).toContain("guide.above 21");
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("$910.00");
    expect(screen.getByTestId("guide-range-c1").textContent).toContain("$600.00");
    expect(screen.getByTestId("guide-link-c1").getAttribute("href")).toBe("/dashboard/snow/guide/c1?season=s1");
    expect(screen.getByTestId("guide-sentence-c1").textContent).toContain("Exact sentence.");
    expect(screen.queryByText("snow.review.guide.reason_less_work")).toBeNull();
    fireEvent.click(screen.getByTestId("guide-level-light-c1"));
    fireEvent.change(screen.getByTestId("guide-reason-c1"), { target: { value: "ice" } });
    fireEvent.change(screen.getByTestId("guide-note-c1"), { target: { value: " back lot " } });
    fireEvent.blur(screen.getByTestId("guide-note-c1"));
    fireEvent.click(screen.getByTestId("guide-tell-c1"));
    expect(onSave.mock.calls.map(c => c[0])).toEqual([{ level: "light" }, { reason: "ice" }, { note: "back lot" }, { printOnInvoice: false }]);
  });

  it("offers less work below the range and never offers to tell the customer", () => {
    show({ ...above, status: "below", billCents: 50000, percentDiff: -33, reason: null, reasonNeeded: true, sentence: null, printOnInvoice: false });
    expect(screen.getByTestId("guide-badge-c1").textContent).toContain("guide.below 33");
    expect(screen.getByText("snow.review.guide.reason_less_work")).toBeTruthy();
    expect(screen.getByTestId("guide-needed-c1")).toBeTruthy();
    expect(screen.queryByTestId("guide-tell-c1")).toBeNull();
  });

  it("is one quiet line without a guide for the storm size", () => {
    show({ ...above, status: "no_guide", availableLevels: [], guideCents: null, lowCents: null, highCents: null, reason: null, sentence: null });
    expect(screen.getByTestId("guide-quiet-c1").textContent).toContain("no_guide");
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByTestId("guide-reason-c1")).toBeNull();
  });
});

const review = (guide: SnowBillingGuide): SnowBillingReview => ({
  eventId: "e1", stormDate: "2026-12-02", holiday: { isHoliday: false, name: null },
  accumulationCheck: { enabled: false, cents: 7500, scope: "unserviced" }, checks: [],
  customers: [{ customerId: "c1", customerName: "Aspen", termId: "t1", seasonLabel: "2026-27", termStatus: "active",
    billingBasis: "time_and_materials", serviced: true, teamSummary: null, lines: [], subtotalCents: 91000, guide }],
  summary: { includedTotalCents: 91000, servicedTotalCents: 91000, checksTotalCents: 0, includedChecksCount: 0, totalChecksCount: 0,
    invoiceableCustomerCount: 1, uninvoicedCustomerCount: 1, missingRateCount: 0, unparsedMinimumCount: 0, holidayApplied: false,
    guideReasonNeededCount: guide.reasonNeeded ? 1 : 0, guideTotalCents: guide.guideCents ?? 0 },
});
const panel = (guide: SnowBillingGuide) => render(<QueryClientProvider client={queryClient}>
  <StormReviewPanel eventId="e1" companyId={null} review={review(guide)} isLoading={false} isError={false} canBill
    photos={[]} onRetry={() => {}} onBack={() => {}} />
</QueryClientProvider>);

describe("Review totals with the storm guide", () => {
  const button = () => screen.getByTestId("button-create-snow-invoices") as HTMLButtonElement;

  it("blocks invoicing while a bill needs a reason and shows the guide total", () => {
    panel({ ...above, reason: null, reasonNeeded: true, sentence: null, printOnInvoice: false });
    expect(screen.getByTestId("guide-row-c1")).toBeTruthy();
    expect(screen.getByTestId("review-guide-reason-status").textContent).toContain("needReasonCount 1");
    expect(screen.getByTestId("text-review-guide-total").textContent).toContain("$750.00");
    expect(button().disabled).toBe(true);
  });

  it("allows it once explained, and shows no total when no guide applies", () => {
    panel(above);
    expect(button().disabled).toBe(false);
    cleanup();
    panel({ ...above, status: "no_guide", guideCents: null, lowCents: null, highCents: null, availableLevels: [] });
    expect(screen.queryByTestId("text-review-guide-total")).toBeNull();
    expect(button().disabled).toBe(false);
  });
});
