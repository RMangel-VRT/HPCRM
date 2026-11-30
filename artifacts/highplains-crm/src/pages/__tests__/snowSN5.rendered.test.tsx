// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";

const fx = vi.hoisted(() => ({
  api: vi.fn(), toast: vi.fn(), role: "admin", qc: null as unknown as QueryClient,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeCompanyId: "co1", activeRole: fx.role, accessRole: fx.role } }) }));
vi.mock("@/hooks/useCustomerContractSummary", () => ({ useSnowCoveredCustomers: () => ({ data: { customerIds: [] } }) }));
vi.mock("@/components/snow/SnowSeasonPicker", () => ({ SnowSeasonPicker: () => null }));
vi.mock("@/lib/queryClient", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  fx.qc = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => null } } });
  return { apiRequest: (...a: unknown[]) => fx.api(...a), queryClient: fx.qc };
});
/* Radix Select doesn't open in jsdom; render a native <select> carrying the trigger's test id. */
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

import NewSnowEvent from "@/pages/NewSnowEvent";
import SnowRunSheet from "@/pages/SnowRunSheet";

const ok = (v: unknown) => Promise.resolve({ text: async () => (v === undefined ? "" : JSON.stringify(v)) });
const stop = (id: string, o: Record<string, unknown> = {}) => ({
  id, teamId: "t2", customerId: `c-${id}`, customerName: `Prop ${id}`, street: "1 Main", city: "Denver", methods: ["hand"],
  scopeNotes: { hand: "front walks" }, priorityTag: null, siteNotes: null, sortOrder: 0, status: "waiting", arrivedAt: null, leftAt: null,
  enteredByOffice: false, skipReason: null, movedFromTeamId: null, oneOff: false, oneOffReason: null, iceMeltLbs: null, unclearTrigger: false, ...o,
});
const team = (id: string, o: Record<string, unknown> = {}) => ({
  id, name: `Team ${id}`, color: "#2f5fd0", kind: "crew", methods: ["hand"], availableMethods: ["hand", "ice_melt"], warnings: [],
  subcontractor: null, hasAppLogin: false, stops: [], belowTrigger: [], progress: { total: 0, done: 0, onSite: 0 }, ...o,
});
const envelope = () => ({
  event: { id: "e1", eventName: "Dec 3 storm", eventStartDateTime: "2026-12-03T10:00:00.000Z", timing: "overnight", triggerInches: 3, status: "draft", seasonId: "s1" },
  companyPhone: "(303) 254-6695", propertyCount: 3, progress: { total: 3, done: 0, onSite: 0 },
  teams: [
    team("t1", { kind: "subcontractor", subcontractor: { hasAppLogin: false }, stops: [stop("p1", { teamId: "t1", methods: ["hand", "ice_melt"], siteNotes: "Gate code 4411" })] }),
    team("t2", {
      stops: [stop("s1"), stop("s2")],
      belowTrigger: [{ customerId: "c-b1", customerName: "Below One", street: null, city: null, methods: ["plow"], scopeNotes: {}, priorityTag: null, siteNotes: null }],
    }),
    team("t3", { methods: [], availableMethods: ["plow"] }),
  ],
});

function mount(path: string, Page: () => ReactElement) {
  const loc = memoryLocation({ path, record: true });
  render(<QueryClientProvider client={fx.qc}><Router hook={loc.hook}><Page /></Router></QueryClientProvider>);
  return loc;
}
const calls = (m: string) => fx.api.mock.calls.filter(c => c[0] === m);

beforeEach(() => {
  fx.role = "admin"; fx.api.mockReset(); fx.toast.mockReset(); fx.qc.clear();
  fx.api.mockImplementation((m: string, url: string) => {
    if (m === "GET" && url.includes("/run-sheets")) return ok(envelope());
    if (m === "GET" && url.startsWith("/api/snow-events?preview=")) return ok(envelope());
    if (m === "POST" && url === "/api/snow-events") return ok({ id: "new1" });
    return ok({});
  });
});
afterEach(() => cleanup());

describe("New Storm Event (SN5)", () => {
  it("previews from the server with numeric inches and posts numeric inches + timing", async () => {
    mount("/dashboard/snow/new", NewSnowEvent);
    fireEvent.change(screen.getByTestId("input-total-inches"), { target: { value: "3.5" } });
    fireEvent.change(screen.getByTestId("select-timing"), { target: { value: "daytime" } });
    await waitFor(() => expect(calls("GET").some(c => String(c[1]).startsWith("/api/snow-events?preview="))).toBe(true), { timeout: 2000 });
    const url = String(calls("GET").filter(c => String(c[1]).startsWith("/api/snow-events?preview=")).at(-1)![1]);
    const json = JSON.parse(decodeURIComponent(url.split("preview=")[1]));
    expect(json).toMatchObject({ timing: "daytime", reportedTotalInches: 3.5 });
    expect(typeof json.eventStartDateTime).toBe("string");
    expect(calls("GET").every(c => (c[3] as { headers: Record<string, string> }).headers["X-Company-Id"] === "co1")).toBe(true);
    expect((await screen.findByTestId("preview-team-t3")).textContent).toMatch(/stays home/i);

    fireEvent.change(screen.getByTestId("select-snow-range"), { target: { value: '2-4"' } });
    fireEvent.click(screen.getByTestId("button-create-event"));
    await waitFor(() => expect(calls("POST").length).toBe(1));
    expect(calls("POST")[0][3]).toEqual({ headers: { "X-Company-Id": "co1" } });
    expect(calls("POST")[0][2]).toMatchObject({ reportedTotalInches: 3.5, timing: "daytime", snowRange: '2-4"' });
  });

  it("blocks non-numeric inches", async () => {
    mount("/dashboard/snow/new", NewSnowEvent);
    fireEvent.change(screen.getByTestId("input-total-inches"), { target: { value: "lots" } });
    expect((screen.getByTestId("button-create-event") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Run sheet page (SN5)", () => {
  it("sends one action per PATCH with the company header and invalidates storm reads", async () => {
    const spy = vi.spyOn(fx.qc, "invalidateQueries");
    mount("/dashboard/snow/e1/teams/t2", SnowRunSheet);
    fireEvent.click(await screen.findByTestId("button-arrive-s1"));
    await waitFor(() => expect(calls("PATCH").length).toBe(1));
    expect(calls("PATCH")[0].slice(1)).toEqual(["/api/snow/run-stops/s1", { action: "arrive" }, { headers: { "X-Company-Id": "co1" } }]);
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ["/api/snow/running"] }));
    expect(spy).toHaveBeenCalledWith({ queryKey: ["/api/snow-events"] });

    fireEvent.click(screen.getByTestId("button-up-s2"));
    await waitFor(() => expect(calls("PATCH").at(-1)![2]).toEqual({ action: "up" }));

    fireEvent.click(screen.getByTestId("button-skip-s1"));
    fireEvent.click(await screen.findByTestId("button-confirm-skip"));
    await waitFor(() => expect(calls("PATCH").at(-1)![2]).toEqual({ action: "skip", reason: "Gate locked / no access" }));
  });

  it("offers moves only to teams whose available methods cover the stop", async () => {
    mount("/dashboard/snow/e1/teams/t2", SnowRunSheet);
    const sel = await screen.findByTestId("select-move-s1");
    const opts = within(sel).getAllByRole("option").map(o => (o as HTMLOptionElement).value).filter(Boolean);
    expect(opts).toEqual(["t1"]);
    fireEvent.change(sel, { target: { value: "t1" } });
    await waitFor(() => expect(calls("PATCH").at(-1)![2]).toEqual({ action: "move", toTeamId: "t1" }));
  });

  it("adds a below-trigger stop anyway with a reason", async () => {
    mount("/dashboard/snow/e1/teams/t2", SnowRunSheet);
    fireEvent.click(await screen.findByTestId("button-add-anyway-c-b1"));
    fireEvent.change(await screen.findByTestId("input-anyway-reason"), { target: { value: "Called in" } });
    fireEvent.click(screen.getByTestId("button-confirm-anyway"));
    await waitFor(() => expect(calls("POST").at(-1)!.slice(1, 3)).toEqual(["/api/snow-events/e1/run-stops", { customerId: "c-b1", teamId: "t2", addAnyway: true, reason: "Called in" }]));
  });

  it("paper team: enter times, copy as text with the company phone, printable sheet with blank times", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    mount("/dashboard/snow/e1/teams/t1", SnowRunSheet);
    expect(await screen.findByTestId("note-paper")).toBeTruthy();
    expect(screen.queryByTestId("button-arrive-p1")).toBeNull();

    fireEvent.click(screen.getByTestId("button-times-p1"));
    fireEvent.change(await screen.findByTestId("input-arrived"), { target: { value: "2026-12-03T05:10" } });
    fireEvent.change(screen.getByTestId("input-left"), { target: { value: "2026-12-03T06:05" } });
    fireEvent.click(screen.getByTestId("button-save-times"));
    await waitFor(() => expect(calls("PATCH").at(-1)![2]).toMatchObject({ action: "times" }));
    const body = calls("PATCH").at(-1)![2] as { arrivedAt: string; leftAt: string };
    expect(Date.parse(body.leftAt) - Date.parse(body.arrivedAt)).toBe(55 * 60000);

    fireEvent.click(screen.getByTestId("button-copy-text"));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const txt = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(txt).toContain("1. Prop p1: Hand (front walks), Ice melt");
    expect(txt).toContain("(303) 254-6695");

    fireEvent.click(screen.getByTestId("button-printable"));
    const sheet = await screen.findByTestId("printable-sheet");
    expect(sheet.textContent).toContain("Prop p1");
    expect(sheet.querySelectorAll("td span.inline-block").length).toBe(3);
    expect(sheet.textContent).toContain("Gate code 4411");
    // The print-only copy lives directly under <body> so @media print can hide the app shell.
    const printOnly = screen.getByTestId("print-sheet");
    expect(printOnly.closest("[data-print-sheet]")?.parentElement).toBe(document.body);
    expect(printOnly.textContent).toContain("Gate code 4411");
  });

  it("field_manager is read only", async () => {
    fx.role = "field_manager";
    mount("/dashboard/snow/e1/teams/t2", SnowRunSheet);
    await screen.findByTestId("row-stop-s1");
    expect(screen.queryByTestId("button-arrive-s1")).toBeNull();
    expect(screen.queryByTestId("button-add-one-off")).toBeNull();
    expect(screen.queryByTestId("button-add-anyway-c-b1")).toBeNull();
  });
});
