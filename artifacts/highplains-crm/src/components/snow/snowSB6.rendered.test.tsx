// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { QueryClientProvider, useQuery, type QueryClient } from "@tanstack/react-query";

const fx = vi.hoisted(() => ({
  api: vi.fn(), toast: vi.fn(), role: "admin", qc: null as unknown as QueryClient,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeCompanyId: "co1", activeRole: fx.role, accessRole: fx.role } }) }));
vi.mock("@/components/snow/SnowSeasonPicker", () => ({ SnowSeasonPicker: () => null }));
vi.mock("./SnowPropertyPhotoSlot", () => ({ SnowPropertyPhotoSlot: () => null }));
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
import { OneOffDialog } from "./runSheetBits";
import { StopWorkLanes } from "./StopWorkLanes";
import { StormReviewPanel } from "./StormReviewPanel";
import type { RunStop, RunTeam, SnowBillingReview } from "@/lib/snowRun";

const ok = (v: unknown) => Promise.resolve({ text: async () => (v === undefined ? "" : JSON.stringify(v)) });
const calls = (m: string) => fx.api.mock.calls.filter(c => c[0] === m);
const wrap = (node: ReactNode) => render(<QueryClientProvider client={fx.qc}>{node}</QueryClientProvider>);

const stop = (over: Partial<RunStop> = {}): RunStop => ({
  id: "s1", teamId: null, customerId: "c1", customerName: "Aspen", street: null, city: null, methods: ["hand"],
  scopeNotes: {}, priorityTag: null, siteNotes: null, sortOrder: 0, status: "done", arrivedAt: null, leftAt: null,
  enteredByOffice: true, skipReason: null, movedFromTeamId: null, oneOff: true, oneOffReason: "x", iceMeltLbs: null,
  unclearTrigger: false, work: [], suggestedHours: null, ...over,
});
const team = (stops: RunStop[] = [], over: Partial<RunTeam> = {}): RunTeam => ({
  id: "our_crew", name: "Our crew", color: null, kind: "our_crew", methods: [], availableMethods: ["hand", "snowblower", "atv", "plow", "skid", "ice_melt"],
  warnings: [], subcontractor: null, hasAppLogin: false, stops, belowTrigger: [], progress: { total: stops.length, done: 0, onSite: 0 }, ...over,
});

beforeEach(() => { fx.role = "admin"; fx.api.mockReset(); fx.qc.clear(); });
afterEach(() => cleanup());

describe("SB6 property card", () => {
  it("shows a row per service with pounds once, and asks before removing recorded work", async () => {
    fx.api.mockImplementation(() => ok({ ok: true }));
    const card = stop({ methods: ["hand", "ice_melt"], iceMeltLbs: "400", work: [{ id: "w1", method: "hand", people: 8, hours: 3.5 }] });
    wrap(<StopWorkLanes companyId="co1" teams={[team([card])]} allTeams={[team([card])]} canEdit logMode />);
    expect(screen.getByTestId("row-work-s1-hand")).toBeTruthy();
    expect(screen.getByTestId("row-work-s1-ice_melt")).toBeTruthy();
    expect(screen.getByTestId("input-work-hours-s1-ice_melt")).toBeTruthy();
    expect(screen.getAllByTestId("input-stop-ice-s1")).toHaveLength(1);
    expect(screen.getByTestId("text-pounds-only-s1")).toBeTruthy();
    expect(screen.queryByTestId("badge-needs-hours-s1-ice_melt")).toBeNull();
    fireEvent.click(screen.getByTestId("button-remove-service-s1-hand"));
    expect(calls("PATCH")).toHaveLength(0);
    fireEvent.click(await screen.findByTestId("button-confirm-remove"));
    await waitFor(() => expect(calls("PATCH")[0]?.[2]).toEqual({ action: "services", methods: ["ice_melt"] }));
  });

  it("keeps a pounds row without the service, flags unrecorded services and hides the last Remove", () => {
    const orphan = stop({ iceMeltLbs: "10" });
    const single = stop({ id: "s2", oneOff: false });
    wrap(<StopWorkLanes companyId="co1" teams={[team([orphan, single])]} allTeams={[]} canEdit logMode />);
    expect(screen.getByTestId("row-work-s1-ice_melt")).toBeTruthy();
    expect(screen.getByTestId("badge-needs-hours-s1-hand").textContent).toBe("Needs hours");
    expect(screen.queryByTestId("button-remove-service-s2-hand")).toBeNull();
    expect(screen.queryByTestId("button-remove-property-s2")).toBeNull();
    expect(screen.getByTestId("button-add-service-s2-ice_melt")).toBeTruthy();
  });
});

describe("SB6 add dialog", () => {
  const plan = { properties: [
    { id: "c1", needs: [{ method: "hand" }, { method: "atv" }, { method: "ice_melt" }] },
    { id: "c2", needs: [{ method: "plow" }] },
  ] };
  function setup(logMode: boolean, seasonTeam: RunTeam) {
    fx.api.mockImplementation((m: string, url: string) => {
      if (url.startsWith("/api/snow/plan")) return ok(plan);
      if (url.startsWith("/api/customers/search")) return ok([
        { id: "c1", name: "Aspen", city: "Aurora", active: "true" }, { id: "c2", name: "Birch", city: "Aurora", active: "true" }]);
      return ok({});
    });
    wrap(<OneOffDialog open onOpenChange={() => {}} eventId="e1" companyId="co1" seasonId="season" teams={[seasonTeam]} logMode={logMode} />);
  }
  async function pick(id: "c1" | "c2") {
    fireEvent.change(screen.getByTestId("input-one-off-search"), { target: { value: "xx" } });
    fireEvent.click(await screen.findByTestId(`option-one-off-${id}`));
  }
  const box = (m: string) => screen.getByTestId(`checkbox-one-off-${m}`) as HTMLInputElement;

  it("pre-ticks from the plan, pairs shovel with ice melt and respects an untick", async () => {
    setup(true, team([], { id: "t1", name: "Walks", kind: "crew", availableMethods: ["hand", "plow"] }));
    await pick("c1");
    await waitFor(() => expect(box("hand").checked).toBe(true));
    expect(box("atv").checked).toBe(true);
    expect(box("ice_melt").checked).toBe(true);
    expect(box("plow").checked).toBe(false);
    fireEvent.click(box("ice_melt"));
    fireEvent.click(box("hand"));
    fireEvent.click(box("hand"));
    expect(box("hand").checked).toBe(true);
    expect(box("ice_melt").checked).toBe(false);
    expect(screen.getByTestId("text-one-off-billing-lines").textContent).toBe("Creates 2 billing lines: Hand shovel, ATV");

    // A property whose plan has no ice melt does not get it with the shovel.
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    await pick("c2");
    await waitFor(() => expect(box("plow").checked).toBe(true));
    fireEvent.click(box("hand"));
    expect(box("ice_melt").checked).toBe(false);

    // Returning to the first property keeps the ticks made by hand.
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    await pick("c1");
    expect(box("ice_melt").checked).toBe(false);
  });

  it("offers only the team's services in run-sheet mode, without numbers, and sends every tick", async () => {
    setup(false, team([], { id: "t1", name: "Walks", kind: "crew", availableMethods: ["hand"] }));
    await pick("c1");
    fireEvent.change(screen.getByTestId("select-one-off-team"), { target: { value: "t1" } });
    await waitFor(() => expect(box("hand").checked).toBe(true));
    expect(screen.queryByTestId("checkbox-one-off-atv")).toBeNull();
    expect(screen.getByTestId("one-off-services").querySelectorAll('input[type="number"]')).toHaveLength(0);
    const confirm = screen.getByTestId("button-confirm-one-off") as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("input-one-off-reason"), { target: { value: "Called in" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(calls("POST")[0]?.[2]).toEqual({ customerId: "c1", teamId: "t1", reason: "Called in",
      services: [{ method: "hand" }, { method: "ice_melt" }] }));
  });
});

describe("SB6 Done servicing", () => {
  function mount(entryMode: "log" | "run_sheets") {
    const event = { id: "e1", eventName: "Storm", eventStartDateTime: "2026-12-02T11:30:00.000Z", snowRange: '2-4"',
      reportedTotalInches: "2.5", triggerInches: 2.5, timing: "overnight", entryMode, status: "draft", seasonId: "season" };
    const stops = [stop(), stop({ id: "s2", customerId: "c2", customerName: "Birch", status: "waiting" })];
    fx.api.mockImplementation((_m: string, url: string) => {
      if (url === "/api/snow-events/e1") return ok(event);
      if (url === "/api/snow-events/e1/run-sheets") return ok({ event, companyPhone: null, propertyCount: 2,
        progress: { total: 2, done: 1, onSite: 0 }, teams: [team(stops)] });
      return ok([]);
    });
    const loc = memoryLocation({ path: "/dashboard/snow/e1" });
    wrap(<Router hook={loc.hook}><Route path="/dashboard/snow/:id" component={SnowEventDetail} /></Router>);
  }
  async function openStep2() {
    fireEvent.click(await screen.findByTestId("step-tab-work"));
    await waitFor(() => expect(screen.getByTestId("text-property-count").textContent).toBe("1"));
    return screen.getByTestId("button-done-servicing") as HTMLButtonElement;
  }

  it("is blocked by a waiting stop in log mode", async () => {
    mount("log");
    expect((await openStep2()).disabled).toBe(true);
    expect(screen.getByTestId("text-step2-bar").textContent).toBe("Add hours or remove: Birch");
  });

  it("is not blocked in run-sheet mode and lists unrecorded services", async () => {
    mount("run_sheets");
    const done = await openStep2();
    expect(done.disabled).toBe(false);
    fireEvent.click(done);
    expect((await screen.findByTestId("lock-unrecorded-list")).textContent).toContain("Aspen: Hand shovel");
  });
});

describe("SB6 Review", () => {
  const review = (missing: boolean): SnowBillingReview => ({
    eventId: "e1", stormDate: "2026-12-02", holiday: { isHoliday: false, name: null },
    accumulationCheck: { enabled: false, cents: 7500, scope: "unserviced" }, checks: [],
    customers: [{ customerId: "c1", customerName: "Aspen", termId: "t", seasonLabel: "2026-27", termStatus: "active",
      billingBasis: "time_and_materials", serviced: true, teamSummary: null, primaryStopId: "s1", subtotalCents: 100,
      lines: [{ id: "l1", companyId: "co1", snowEventId: "e1", customerId: "c1", termId: "t", kind: "added", stopWorkId: null,
        stopId: null, method: null, rateKey: null, description: "Extra", detail: null, quantity: "1", unit: "EA", rateCents: 100,
        computedQuantity: null, computedRateCents: null, edited: false, included: true, flags: [], sortOrder: 0, amountCents: 100 }],
      missingServices: missing ? [{ stopId: "s1", method: "atv", stopWorkId: null, suggestedHours: 1.25, onlyService: false }] : [] }],
    summary: { includedTotalCents: 100, servicedTotalCents: 100, checksTotalCents: 0, includedChecksCount: 0, totalChecksCount: 0,
      invoiceableCustomerCount: 1, uninvoicedCustomerCount: 1, liveInvoiceCount: 0, missingRateCount: 0, unparsedMinimumCount: 0,
      holidayApplied: false, missingServiceCount: missing ? 1 : 0 },
  });

  it("shows Needs hours, saves only on request and enables Create once resolved", async () => {
    let resolved = false;
    fx.api.mockImplementation((m: string, url: string) => {
      if (m === "POST" && url.endsWith("/billing/work")) { resolved = true; return ok(review(false)); }
      if (url.endsWith("/billing")) return ok(review(!resolved));
      return Promise.resolve({ ok: true, text: async () => "[]" });
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]")));
    function Harness() {
      const q = useQuery({ queryKey: ["/api/snow-events", "e1", "billing"],
        queryFn: async () => review(!resolved) });
      return <StormReviewPanel eventId="e1" companyId="co1" review={q.data} isLoading={q.isLoading} isError={false}
        canBill photos={[]} onRetry={() => {}} onBack={() => {}} />;
    }
    wrap(<Harness />);
    const row = await screen.findByTestId("missing-service-s1-atv");
    expect(within(row).getByText("Needs hours")).toBeTruthy();
    expect(screen.getByTestId("review-missing-hours-status").textContent).toContain("1 service needs hours");
    const createButton = () => screen.getByTestId("button-create-snow-invoices") as HTMLButtonElement;
    expect(createButton().disabled).toBe(true);
    const hours = screen.getByTestId("input-missing-hours-s1-atv") as HTMLInputElement;
    expect(hours.value).toBe("1.25");
    fireEvent.blur(hours);
    expect(calls("POST")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("button-save-missing-s1-atv"));
    await waitFor(() => expect(calls("POST")[0]?.[2]).toEqual({ stopId: "s1", method: "atv", people: 1, hours: 1.25 }));
    await waitFor(() => expect(createButton().disabled).toBe(false));
    vi.unstubAllGlobals();
  });
});
