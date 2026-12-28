// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";

const fx = vi.hoisted(() => ({
  api: vi.fn(), toast: vi.fn(), role: "admin", qc: null as unknown as QueryClient,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeCompanyId: "co1", activeRole: fx.role, accessRole: fx.role } }) }));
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
import NewSnowEvent from "@/pages/NewSnowEvent";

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
  fx.api.mockReset();
  fx.toast.mockReset();
  fx.qc.clear();
});
afterEach(() => cleanup());

describe("SB1 Storm four-step flow & log mode", () => {
  it("NewSnowEvent lets office select log mode and sends entryMode: 'log'", async () => {
    fx.api.mockImplementation((m: string, url: string) => {
      if (m === "POST" && url === "/api/snow-events") return ok({ id: "e-log" });
      return ok({});
    });
    const loc = memoryLocation({ path: "/dashboard/snow/new", record: true });
    render(<QueryClientProvider client={fx.qc}><Router hook={loc.hook}><NewSnowEvent /></Router></QueryClientProvider>);

    fireEvent.change(screen.getByTestId("select-snow-range"), { target: { value: '2-4"' } });
    fireEvent.click(screen.getByTestId("radio-entry-mode-log"));
    fireEvent.click(screen.getByTestId("button-create-event"));

    await waitFor(() => expect(calls("POST").length).toBe(1));
    expect(calls("POST")[0][2]).toMatchObject({ entryMode: "log", snowRange: '2-4"' });
    expect(calls("POST")[0][3]).toEqual({ headers: { "X-Company-Id": "co1" } });
  });

  it("renders the four-step bar, retires Affected Properties & Generate Tickets, and completes Dec 2 Aspen fixture", async () => {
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
      status: "draft",
      seasonId: "s1",
      measurementNotes: null,
      eventNotes: null,
    };
    let stopState: Record<string, unknown> = {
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
      status: "waiting",
      arrivedAt: null,
      leftAt: null,
      enteredByOffice: false,
      skipReason: null,
      movedFromTeamId: "t-juan",
      oneOff: true,
      oneOffReason: "Logged by office",
      iceMeltLbs: null,
      unclearTrigger: false,
      work: [],
      suggestedHours: null,
    };

    const makeEnvelope = () => ({
      event: eventState,
      companyPhone: "(303) 254-6695",
      propertyCount: 1,
      progress: { total: 1, done: stopState.status === "done" ? 1 : 0, onSite: 0 },
      teams: [
        {
          id: "our_crew",
          name: "Our crew",
          color: null,
          kind: "our_crew",
          methods: ["hand"],
          availableMethods: ["hand", "snowblower", "atv", "plow", "skid", "ice_melt"],
          warnings: [],
          subcontractor: null,
          hasAppLogin: false,
          stops: [stopState],
          belowTrigger: [],
          progress: { total: 1, done: stopState.status === "done" ? 1 : 0, onSite: 0 },
        },
        {
          id: "t-juan",
          name: "Juan's Snow Team (sub)",
          color: "#2f5fd0",
          kind: "subcontractor",
          methods: [],
          availableMethods: ["hand", "ice_melt"],
          warnings: [],
          subcontractor: { hasAppLogin: false },
          hasAppLogin: false,
          stops: [],
          belowTrigger: [],
          progress: { total: 0, done: 0, onSite: 0 },
        },
      ],
    });

    fx.api.mockImplementation((m: string, url: string, body?: Record<string, unknown>) => {
      if (m === "GET" && url === "/api/snow-events/e-dec2") return ok(eventState);
      if (m === "GET" && url === "/api/snow-events/e-dec2/run-sheets") return ok(makeEnvelope());
      if (m === "GET" && url === "/api/snow-events/e-dec2/log") return ok([]);
      if (m === "GET" && url.startsWith("/api/snow-events?preview=")) return ok(makeEnvelope());
      if (m === "PATCH" && url === "/api/snow-events/e-dec2") {
        eventState = { ...eventState, ...body };
        return ok(eventState);
      }
      if (m === "PATCH" && url === "/api/snow/run-stops/stop-aspen") {
        if (body?.action === "work") {
          stopState = {
            ...stopState,
            status: "done",
            enteredByOffice: true,
            work: [{ id: "w1", method: body.method, people: body.people, hours: body.hours }],
          };
        } else if (body?.action === "services") {
          stopState = { ...stopState, methods: body.methods };
        } else if (body?.action === "ice") {
          stopState = { ...stopState, iceMeltLbs: String(body.lbs) };
        }
        return ok({ ok: true });
      }
      if (m === "POST" && url === "/api/snow-events/e-dec2/lock") {
        eventState = { ...eventState, status: "locked" };
        return ok(eventState);
      }
      return ok({});
    });

    mountDetail("/dashboard/snow/e-dec2");

    // Step bar renders with 4 steps; Review & Invoice disabled while open
    expect(await screen.findByTestId("storm-step-bar")).toBeTruthy();
    expect((screen.getByTestId("step-tab-review") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("step-tab-invoice") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("callout-small-storm")).toBeTruthy();

    // Affected Properties & Generate Tickets are retired
    expect(screen.queryByTestId("button-generate-tickets")).toBeNull();
    expect(screen.queryByTestId("button-add-properties")).toBeNull();

    // Save storm and continue -> Step 2
    fireEvent.click(screen.getByTestId("button-save-continue"));
    expect(await screen.findByTestId("step-panel-work")).toBeTruthy();

    // Only populated lane ("Our crew") is shown in log mode
    expect(screen.getByTestId("lane-our_crew")).toBeTruthy();
    expect(screen.queryByTestId("lane-t-juan")).toBeNull();
    expect(screen.getByTestId("text-moved-from-stop-aspen").textContent).toContain("Moved from Juan's Snow Team (sub) for this storm only");

    // Done servicing is disabled until at least one stop is done
    expect((screen.getByTestId("button-done-servicing") as HTMLButtonElement).disabled).toBe(true);

    // Enter 8 people, 6 hours, 400 lb ice melt
    const peopleInput = screen.getByTestId("input-work-people-stop-aspen-hand");
    const hoursInput = screen.getByTestId("input-work-hours-stop-aspen-hand");
    // Pounds live on the ice melt row, so add that service first
    fireEvent.click(screen.getByTestId("button-add-service-stop-aspen-ice_melt"));
    const iceInput = await screen.findByTestId("input-stop-ice-stop-aspen");

    fireEvent.change(peopleInput, { target: { value: "8" } });
    fireEvent.change(hoursInput, { target: { value: "6" } });
    fireEvent.blur(hoursInput);

    await waitFor(() => expect(calls("PATCH").some(c => c[1] === "/api/snow/run-stops/stop-aspen" && (c[2] as { action?: string }).action === "work")).toBe(true));
    expect(calls("PATCH").find(c => (c[2] as { action?: string })?.action === "work")!.slice(1)).toEqual([
      "/api/snow/run-stops/stop-aspen",
      { action: "work", method: "hand", people: 8, hours: 6 },
      { headers: { "X-Company-Id": "co1" } },
    ]);

    await waitFor(() => expect((iceInput as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(iceInput, { target: { value: "400" } });
    fireEvent.blur(iceInput);
    await waitFor(() => expect(calls("PATCH").some(c => (c[2] as { action?: string })?.action === "ice")).toBe(true));

    // Step 2 displays the exact Aspen summary
    await waitFor(() => {
      expect(screen.getByTestId("text-stop-summary-stop-aspen").textContent).toBe("Our crew \u00b7 Hand \u00b7 8 people \u00b7 6 hr \u00b7 400 lb");
    });

    // Done servicing is now enabled -> lock confirmation wording -> advances to Step 3 ("Coming next")
    await waitFor(() => expect((screen.getByTestId("button-done-servicing") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("button-done-servicing"));
    expect(await screen.findByText("Finishing locks the stops and hours")).toBeTruthy();

    fireEvent.click(screen.getByTestId("button-confirm-lock"));
    await waitFor(() => expect(calls("POST").some(c => c[1] === "/api/snow-events/e-dec2/lock")).toBe(true));
    expect(await screen.findByTestId("step-panel-review")).toBeTruthy();
    expect(screen.getByTestId("step-panel-review").textContent).toContain("Create snow invoices");
  });
});
