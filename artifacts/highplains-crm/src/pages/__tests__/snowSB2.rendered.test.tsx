// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";

const fx = vi.hoisted(() => ({
  api: vi.fn(), toast: vi.fn(), role: "admin", tags: [] as string[], qc: null as unknown as QueryClient,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "u1", activeCompanyId: "co1", activeRole: fx.role, accessRole: fx.role, activeTags: fx.tags } }),
}));
vi.mock("@/components/snow/SnowSeasonPicker", () => ({ SnowSeasonPicker: () => null }));
vi.mock("@/lib/queryClient", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  fx.qc = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => null } } });
  return { apiRequest: (...a: unknown[]) => fx.api(...a), queryClient: fx.qc };
});
vi.mock("@/components/ui/select", () => {
  const find = (children: ReactNode, name: string): ReactElement<Record<string, unknown>> | null => {
    let hit: ReactElement<Record<string, unknown>> | null = null;
    Children.forEach(children, c => { if (!hit && isValidElement(c) && (c.type as { displayName?: string }).displayName === name) hit = c as ReactElement<Record<string, unknown>>; });
    return hit;
  };
  const SelectTrigger = () => null; SelectTrigger.displayName = "T";
  const SelectContent = ({ children }: { children: ReactNode }) => <>{children}</>; SelectContent.displayName = "C";
  const Select = ({ value, onValueChange, children, disabled }: { value?: string; onValueChange?: (v: string) => void; children: ReactNode; disabled?: boolean }) => {
    const trig = find(children, "T"); const content = find(children, "C");
    return (
      <select data-testid={trig?.props["data-testid"] as string} value={value ?? ""} disabled={disabled} onChange={e => onValueChange?.(e.target.value)}>
        <option value="" />{content?.props.children as ReactNode}
      </select>
    );
  };
  return {
    Select, SelectTrigger, SelectContent,
    SelectValue: () => null,
    SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
  };
});

import SnowEventDetail from "@/pages/SnowEventDetail";
import type { SnowBillingReview } from "@/lib/snowRun";

const ok = (v: unknown) => Promise.resolve({ text: async () => (v === undefined ? "" : JSON.stringify(v)) });
const calls = (m: string) => fx.api.mock.calls.filter(c => c[0] === m);

function mountDetail(path: string) {
  const loc = memoryLocation({ path, record: true });
  render(
    <QueryClientProvider client={fx.qc}>
      <Router hook={loc.hook}>
        <Route path="/dashboard/snow/:id" component={SnowEventDetail} />
      </Router>
    </QueryClientProvider>,
  );
  return loc;
}

beforeEach(() => {
  fx.role = "admin";
  fx.tags = [];
  fx.api.mockReset();
  fx.toast.mockReset();
  fx.qc.clear();
});
afterEach(() => cleanup());

describe("SB2 — Step 1 Accumulation check card & Step 3 Review UI", () => {
  it("renders Step 1 Accumulation check card, saves settings, locks + builds, and renders Aspen $4,220 + editable lines + untickable checks on Step 3", async () => {
    let eventState: Record<string, unknown> = {
      id: "e-dec2",
      eventName: "Dec 2 storm",
      eventStartDateTime: "2026-12-02T11:30:00.000Z",
      eventEndDateTime: null,
      snowRange: '2-4"',
      reportedTotalInches: "2.5",
      triggerInches: 2.5,
      timing: "overnight",
      entryMode: "log",
      accumulationCheckEnabled: false,
      accumulationCheckCents: null,
      accumulationCheckScope: "unserviced",
      status: "draft",
      seasonId: "s1",
      measurementNotes: null,
      eventNotes: null,
    };

    let reviewState: SnowBillingReview = {
      eventId: "e-dec2",
      stormDate: "2026-12-02",
      holiday: { isHoliday: false, name: null },
      accumulationCheck: { enabled: true, cents: 7500, scope: "unserviced" as const },
      customers: [
        {
          customerId: "c-aspen",
          customerName: "Aspen Townhomes",
          termId: "t-aspen",
          seasonLabel: "2027 snow contract",
          termStatus: "signed",
          billingBasis: "time_and_materials" as const,
          serviced: true,
          teamSummary: "Our crew, 8 people",
          subtotalCents: 422000,
          lines: [
            {
              id: "ln-hand",
              companyId: "co1",
              snowEventId: "e-dec2",
              customerId: "c-aspen",
              termId: "t-aspen",
              kind: "service" as const,
              stopWorkId: "w1",
              stopId: "stop-aspen",
              method: "hand" as const,
              rateKey: "rate_hand_shovel",
              description: "Hand shovel \u2013 8 people \u00d7 6 hr",
              detail: "6 hr on site",
              quantity: "48.00",
              unit: "HR",
              rateCents: 7500,
              computedQuantity: "48.00",
              computedRateCents: 7500,
              edited: false,
              included: true,
              flags: [] as string[],
              sortOrder: 0,
              amountCents: 360000,
            },
            {
              id: "ln-melt",
              companyId: "co1",
              snowEventId: "e-dec2",
              customerId: "c-aspen",
              termId: "t-aspen",
              kind: "ice_melt" as const,
              stopWorkId: null,
              stopId: "stop-aspen",
              method: null,
              rateKey: "rate_ice_melt",
              description: "Ice melt \u2013 400 lb",
              detail: "400 lb applied",
              quantity: "400.00",
              unit: "LB",
              rateCents: 155,
              computedQuantity: "400.00",
              computedRateCents: 155,
              edited: false,
              included: true,
              flags: [] as string[],
              sortOrder: 1,
              amountCents: 62000,
            },
          ],
        },
        {
          customerId: "c-flat",
          customerName: "Flatirons Flat Rate",
          termId: "t-flat",
          seasonLabel: "2027 snow contract",
          termStatus: "signed",
          billingBasis: "flat_rate" as const,
          serviced: true,
          teamSummary: "Our crew, 2 people",
          subtotalCents: 0,
          lines: [],
        },
      ],
      checks: [
        {
          id: "ln-chk-1",
          companyId: "co1",
          snowEventId: "e-dec2",
          customerId: "c-college",
          customerName: "College Hills",
          termId: null,
          kind: "check" as const,
          stopWorkId: null,
          stopId: null,
          method: null,
          rateKey: null,
          description: "Accumulation check \u2013 Dec 2, 2026",
          detail: "Storm near the trigger depth; property checked and measured, no service needed",
          quantity: "1.00",
          unit: "EA",
          rateCents: 7500,
          computedQuantity: "1.00",
          computedRateCents: 7500,
          edited: false,
          included: true,
          flags: [] as string[],
          sortOrder: 0,
          amountCents: 7500,
        },
      ],
      summary: {
        includedTotalCents: 429500,
        servicedTotalCents: 422000,
        checksTotalCents: 7500,
        includedChecksCount: 1,
        totalChecksCount: 1,
        invoiceableCustomerCount: 2,
        missingRateCount: 0,
        unparsedMinimumCount: 0,
        holidayApplied: false,
      },
    };

    const envelope = {
      event: eventState,
      companyPhone: "(303) 254-6695",
      propertyCount: 1,
      progress: { total: 1, done: 1, onSite: 0 },
      teams: [{
        id: "our_crew",
        name: "Our crew",
        color: null,
        kind: "our_crew",
        methods: ["hand"],
        availableMethods: ["hand", "snowblower", "atv", "plow", "skid", "ice_melt"],
        warnings: [],
        subcontractor: null,
        hasAppLogin: false,
        stops: [{
          id: "stop-aspen",
          teamId: null,
          customerId: "c-aspen",
          customerName: "Aspen Townhomes",
          street: "100 Aspen Way",
          city: "Aurora",
          methods: ["hand"],
          scopeNotes: {},
          priorityTag: null,
          siteNotes: null,
          sortOrder: 0,
          status: "done",
          arrivedAt: null,
          leftAt: null,
          enteredByOffice: true,
          skipReason: null,
          movedFromTeamId: null,
          oneOff: true,
          oneOffReason: "Logged by office",
          iceMeltLbs: "400",
          unclearTrigger: false,
          work: [{ id: "w1", method: "hand", people: 8, hours: 6 }],
          suggestedHours: null,
        }],
        belowTrigger: [],
        progress: { total: 1, done: 1, onSite: 0 },
      }],
    };

    fx.api.mockImplementation((m: string, url: string, body?: Record<string, unknown>) => {
      if (m === "GET" && url === "/api/snow-events/e-dec2") return ok(eventState);
      if (m === "GET" && url === "/api/snow-events/e-dec2/run-sheets") return ok(envelope);
      if (m === "GET" && url === "/api/snow-events/e-dec2/log") return ok([]);
      if (m === "GET" && url.startsWith("/api/snow-events?preview=")) return ok(envelope);
      if (m === "GET" && url === "/api/snow-events/e-dec2/billing") return ok(reviewState);
      if (m === "PATCH" && url === "/api/snow-events/e-dec2") {
        eventState = { ...eventState, ...body };
        return ok(eventState);
      }
      if (m === "POST" && url === "/api/snow-events/e-dec2/lock") {
        eventState = { ...eventState, status: "locked" };
        return ok(eventState);
      }
      if (m === "POST" && url === "/api/snow-events/e-dec2/billing/build") return ok(reviewState);
      if (m === "PATCH" && url === "/api/snow-events/e-dec2/billing/lines/ln-hand") {
        const nextRate = (body?.rateCents as number | undefined) ?? 7500;
        const nextQty = (body?.quantity as string | undefined) ?? "48.00";
        const edited = nextRate !== 7500 || nextQty !== "48.00";
        const amount = Math.round(Number(nextQty) * nextRate);
        reviewState = {
          ...reviewState,
          customers: reviewState.customers.map(c => c.customerId === "c-aspen" ? {
            ...c,
            subtotalCents: amount + 62000,
            lines: c.lines.map(l => l.id === "ln-hand" ? { ...l, rateCents: nextRate, quantity: nextQty, edited, amountCents: amount } : l),
          } : c),
          summary: {
            ...reviewState.summary,
            servicedTotalCents: amount + 62000,
            includedTotalCents: amount + 62000 + reviewState.summary.checksTotalCents,
          },
        };
        return ok(reviewState.customers[0].lines[0]);
      }
      if (m === "PATCH" && url === "/api/snow-events/e-dec2/billing/lines/ln-chk-1") {
        const inc = Boolean(body?.included);
        reviewState = {
          ...reviewState,
          checks: reviewState.checks.map(c => ({ ...c, included: inc })),
          summary: {
            ...reviewState.summary,
            checksTotalCents: inc ? 7500 : 0,
            includedChecksCount: inc ? 1 : 0,
            includedTotalCents: reviewState.summary.servicedTotalCents + (inc ? 7500 : 0),
            invoiceableCustomerCount: inc ? 2 : 1,
          },
        };
        return ok(reviewState.checks[0]);
      }
      if (m === "POST" && url === "/api/snow-events/e-dec2/billing/lines") {
        const added = {
          id: "ln-added-1",
          companyId: "co1",
          snowEventId: "e-dec2",
          customerId: String(body?.customerId),
          termId: null,
          kind: "added" as const,
          stopWorkId: null,
          stopId: null,
          method: null,
          rateKey: null,
          description: String(body?.description),
          detail: null,
          quantity: "2.00",
          unit: String(body?.unit ?? "HR"),
          rateCents: Number(body?.rateCents ?? 0),
          computedQuantity: null,
          computedRateCents: null,
          edited: false,
          included: true,
          flags: [] as string[],
          sortOrder: 2,
          amountCents: 20000,
        };
        reviewState = {
          ...reviewState,
          customers: reviewState.customers.map(c => c.customerId === "c-aspen" ? {
            ...c, lines: [...c.lines, added] as typeof c.lines,
          } : c),
        };
        return ok(added);
      }
      if (m === "DELETE" && url === "/api/snow-events/e-dec2/billing/lines/ln-added-1") {
        reviewState = {
          ...reviewState,
          customers: reviewState.customers.map(c => c.customerId === "c-aspen" ? {
            ...c, lines: c.lines.filter(l => l.id !== "ln-added-1"),
          } : c),
        };
        return ok(undefined);
      }
      return ok({});
    });

    mountDetail("/dashboard/snow/e-dec2");

    // Step 1 shows Accumulation check fee card with default $75 and reported depth
    expect(await screen.findByTestId("card-accumulation-check")).toBeTruthy();
    expect(screen.getByTestId("callout-accumulation-check").textContent).toContain('2.5"');
    expect((screen.getByTestId("input-accumulation-check-fee") as HTMLInputElement).value).toBe("75");

    // Enable accumulation check and save Step 1
    fireEvent.click(screen.getByTestId("switch-accumulation-check"));
    fireEvent.click(screen.getByTestId("button-save-continue"));

    await waitFor(() => expect(calls("PATCH").some(c => c[1] === "/api/snow-events/e-dec2")).toBe(true));
    expect(calls("PATCH").find(c => c[1] === "/api/snow-events/e-dec2")![2]).toMatchObject({
      accumulationCheckEnabled: true,
      accumulationCheckCents: 7500,
      accumulationCheckScope: "unserviced",
    });

    // Step 2 -> Lock & build -> Step 3 Review
    expect(await screen.findByTestId("step-panel-work")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-done-servicing"));
    fireEvent.click(await screen.findByTestId("button-confirm-lock"));

    await waitFor(() => expect(calls("POST").some(c => c[1] === "/api/snow-events/e-dec2/billing/build")).toBe(true));
    expect(await screen.findByTestId("step-panel-review")).toBeTruthy();

    // Fourth tile & green box show $4,295.00 ($4,220 Aspen + $75 College Hills check)
    expect(screen.getByTestId("text-to-bill-total").textContent).toBe("$4,295.00");
    expect(screen.getByTestId("text-review-total").textContent).toBe("$4,295.00");
    expect(screen.getByTestId("review-holiday-status").textContent).toContain("Not a holiday");
    expect(screen.getByTestId("review-rates-status").textContent).toContain("Every rate found");
    expect(screen.getByTestId("badge-flat-rate-c-flat").textContent).toContain("Flat rate (monthly)");

    // Disabled "Create snow invoices (2)" with "Coming next"
    const createBtn = screen.getByTestId("button-create-snow-invoices") as HTMLButtonElement;
    expect(createBtn.disabled).toBe(true);
    expect(createBtn.textContent).toContain("Create snow invoices (2)");
    expect(createBtn.textContent).toContain("Coming next");

    // Untick College Hills accumulation check -> total drops to $4,220.00
    fireEvent.click(screen.getByTestId("checkbox-check-line-c-college"));
    await waitFor(() => expect(screen.getByTestId("text-review-total").textContent).toBe("$4,220.00"));
    expect(screen.getByTestId("text-check-amount-c-college").textContent).toContain("not charged");

    // Edit hand shovel rate to $80 -> shows "Edited · was 48 HR × $75.00" and restore button
    const rateInput = screen.getByTestId("input-line-rate-ln-hand");
    fireEvent.change(rateInput, { target: { value: "80.00" } });
    fireEvent.blur(rateInput);
    expect(await screen.findByTestId("text-line-edited-ln-hand")).toBeTruthy();
    expect(screen.getByTestId("text-line-edited-ln-hand").textContent).toContain("Edited");
    expect(screen.getByTestId("text-line-edited-ln-hand").textContent).toContain("48 HR");

    // Restore button resets edited state
    fireEvent.click(screen.getByTestId("button-restore-line-ln-hand"));
    await waitFor(() => expect(screen.queryByTestId("text-line-edited-ln-hand")).toBeNull());

    // Add and remove a custom line
    fireEvent.click(screen.getByTestId("button-add-line-c-aspen"));
    fireEvent.change(screen.getByTestId("input-add-line-desc-c-aspen"), { target: { value: "Haul-off" } });
    fireEvent.change(screen.getByTestId("input-add-line-qty-c-aspen"), { target: { value: "2" } });
    fireEvent.change(screen.getByTestId("input-add-line-rate-c-aspen"), { target: { value: "100.00" } });
    fireEvent.click(screen.getByTestId("button-submit-add-line-c-aspen"));

    expect(await screen.findByTestId("billing-line-row-ln-added-1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-delete-line-ln-added-1"));
    await waitFor(() => expect(screen.queryByTestId("billing-line-row-ln-added-1")).toBeNull());
  });
});
