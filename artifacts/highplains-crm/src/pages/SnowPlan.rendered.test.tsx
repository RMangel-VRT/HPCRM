// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const { snowJson, toast } = vi.hoisted(() => ({ snowJson: vi.fn(), toast: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u", activeCompanyId: "co", activeRole: "admin", accessRole: "admin" } }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/components/LayerMapViewer", () => ({ default: (p: any) => <div data-testid="layer-map-viewer" data-categories={(p.initialCategories ?? []).join(",")} /> }));
vi.mock("@/lib/snow", async original => ({
  ...(await original<typeof import("@/lib/snow")>()),
  snowJson: (...args: unknown[]) => snowJson(...args),
  useSnowSeason: () => ({ companyId: "co", param: "s1", isLoading: false, data: {
    season: { id: "s1", name: "Winter", startDate: "2026-10-01", endDate: "2027-05-31" },
    seasons: [{ id: "s1", name: "Winter", startDate: "2026-10-01", endDate: "2027-05-31" }],
  } }),
}));

import SnowPlan from "./SnowPlan";
import { planSaveQueues } from "@/components/snow/PlanDrawer";
import { snowPlanKey } from "@/lib/snowPlan";

const baseNeed = { id: "n1", method: "hand", teamId: "old", triggerOverrideInches: null, overrideReason: null, scopeNote: null, effectiveTrigger: 1, validTeam: true };
function snapshot(needs: any[]) {
  return {
    today: "2026-11-29", asOf: "2026-11-29", unassignedPeople: [],
    readiness: { assignedNeeds: 1, totalNeeds: 1, missingTeam: 0, triggers: 0, map: 0, equipment: 0 },
    properties: [{ id: "p1", name: "Alpha", street: "", city: "", areas: ["snow_walks"], hasSnowMap: true, issues: [],
      contract: { agreementId: "a1", termId: "t1", label: "Winter", snowTriggers: "At 1 inch", snowWalksInches: 1, snowDrivesInches: 2 },
      settings: { priorityTag: null, mapRequestedOn: null, notes: null }, needs: structuredClone(needs) }],
    teams: ["old", "new"].map((id, sortOrder) => ({ id, name: id, sortOrder, methods: ["hand"], kind: "crew", leaderPersonId: null,
      members: [], equipment: [], warnings: [], color: "blue", stops: needs.some(n => n.teamId === id) ? [{ customerId: "p1", sortOrder: 0 }] : [] })),
  };
}
const transfer = () => ({ effectAllowed: "", setData: vi.fn(), getData: () => "p1" });
beforeEach(() => vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))));
afterEach(() => { cleanup(); planSaveQueues.clear(); snowJson.mockReset(); toast.mockReset(); vi.unstubAllGlobals(); });

describe("SnowPlan snow map buttons", () => {
  it("renders on stop, queue and table placements without opening the drawer or starting a drag", async () => {
    const data: any = snapshot([baseNeed, { ...baseNeed, id: "n9", method: "plow", teamId: null, validTeam: false }]);
    data.teams.forEach((tm: any) => tm.methods = ["hand", "plow"]);
    snowJson.mockImplementation(method => Promise.resolve(method === "GET" ? data : { ok: true }));
    const open = vi.fn(); vi.stubGlobal("open", open);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/plan" });
    render(<QueryClientProvider client={qc}><Router hook={hook} searchHook={searchHook}><SnowPlan /></Router></QueryClientProvider>);
    const card = await screen.findByTestId("card-stop-old-p1");
    expect(screen.getAllByTestId("button-snow-map-p1")).toHaveLength(2); // stop card + queue card
    const btn = card.querySelector('[data-testid="button-snow-map-p1"]') as HTMLElement;
    expect(btn.getAttribute("draggable")).toBe("false");
    const dt = transfer();
    fireEvent.pointerDown(btn);
    fireEvent.dragStart(btn, { dataTransfer: dt });
    expect(dt.setData).not.toHaveBeenCalled();
    fireEvent.click(btn);
    expect(screen.queryByTestId("drawer-plan-property")).toBeNull();
    expect(screen.getByTestId("layer-map-viewer").getAttribute("data-categories")).toBe("snow");
    expect(screen.getByTestId("text-snow-map-title").textContent).toBe("Alpha");
    fireEvent.click(screen.getByTestId("button-snow-map-close"));
    expect(screen.queryByTestId("snow-map-viewer")).toBeNull();
    expect(screen.queryByTestId("drawer-plan-property")).toBeNull();
    fireEvent.click(card.querySelector('[data-testid="button-snow-pdf-p1"]') as HTMLElement);
    expect(screen.queryByTestId("drawer-plan-property")).toBeNull();
    fireEvent.click(screen.getByTestId("button-lens-props"));
    expect(screen.getByText("snow.plan.snowMaps")).toBeTruthy();
    expect(screen.getByTestId("cell-snow-maps-p1").querySelector('[data-testid="button-snow-pdf-p1"]')).toBeTruthy();
    qc.clear();
  });
});

describe("SnowPlan read-after-write barrier", () => {
  it("drags the exact chip need ID when a property has the same method on two teams", async () => {
    const rows = [baseNeed, { ...baseNeed, id: "n2", teamId: "new", scopeNote: "Back" }];
    const data = snapshot(rows);
    data.teams.push({ ...data.teams[0], id: "third", name: "third", stops: [] });
    snowJson.mockImplementation(method => Promise.resolve(method === "GET" ? data : { ok: true }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/plan" });
    render(<QueryClientProvider client={qc}><Router hook={hook} searchHook={searchHook}><SnowPlan /></Router></QueryClientProvider>);
    const chip = await screen.findByTestId("chip-stop-new-p1-hand");
    const dt = transfer();
    fireEvent.dragStart(chip, { dataTransfer: dt });
    fireEvent.drop(screen.getByTestId("lane-third"), { dataTransfer: dt });
    await waitFor(() => expect(snowJson.mock.calls.find(c => c[0] === "PATCH")?.[1]).toBe("/api/snow/plan/needs/n2/team?season=s1"));
    fireEvent.click(screen.getByTestId("button-lens-props"));
    const table = screen.getByTestId("table-plan-properties");
    expect(table.textContent).toContain("old");
    expect(table.textContent).toContain("new");
    expect(table.textContent).toContain("Back");
    qc.clear();
  });
  it.each(["queue", "old"])("whole cards move only %s source rows and skip destination-owned services", async source => {
    const data = snapshot([
      baseNeed, { ...baseNeed, id: "n2", teamId: "new" },
      { ...baseNeed, id: "n3", method: "plow", teamId: source === "queue" ? null : "old", validTeam: source !== "queue" },
      { ...baseNeed, id: "n4", method: "skid", teamId: null, validTeam: false },
    ]);
    data.teams.forEach(team => team.methods = ["hand", "plow", "skid"]);
    snowJson.mockImplementation(method => Promise.resolve(method === "GET" ? data : { ok: true }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/plan" });
    render(<QueryClientProvider client={qc}><Router hook={hook} searchHook={searchHook}><SnowPlan /></Router></QueryClientProvider>);
    const card = await screen.findByTestId(source === "queue" ? "card-queue-p1" : "card-stop-old-p1");
    const dt = transfer();
    fireEvent.dragStart(card, { dataTransfer: dt });
    fireEvent.drop(screen.getByTestId("lane-new"), { dataTransfer: dt });
    await waitFor(() => expect(snowJson.mock.calls.filter(c => c[0] === "PUT")).toHaveLength(1));
    const payload = snowJson.mock.calls.find(c => c[0] === "PUT")![3] as any;
    expect(payload.needs.map((n: any) => [n.method, n.teamId])).toEqual([
      ["hand", "old"], ["hand", "new"], ["plow", "new"], ["skid", source === "queue" ? "new" : null],
    ]);
    qc.clear();
  });
  it("shows owned equipment's vehicle details beneath its crew-facing name", async () => {
    const data = snapshot([baseNeed]);
    Object.assign(data.teams[0], { equipment: [{ id: "assignment", equipmentId: "truck", name: "Plow 3",
      ownership: "owned", status: "active", year: 2017, make: "Chevrolet", model: "2500", licensePlate: "ABC-123" }] });
    snowJson.mockResolvedValue(data);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/plan" });
    render(<QueryClientProvider client={qc}><Router hook={hook} searchHook={searchHook}><SnowPlan /></Router></QueryClientProvider>);
    expect(await screen.findByText("Plow 3")).toBeTruthy();
    expect(screen.getByText("2017 Chevrolet 2500 · ABC-123")).toBeTruthy();
    qc.clear();
  });

  it.each([false, true])("blocks stale drawer/card writes through delayed refresh (failed refresh: %s)", async failRefresh => {
    let persisted = [structuredClone(baseNeed)];
    let finishGet!: (v: unknown) => void;
    let failGet!: (e: Error) => void;
    let gets = 0;
    snowJson.mockImplementation((method, _url, _company, body) => {
      if (method === "PATCH") {
        persisted = persisted.map(n => ({ ...n, teamId: body.teamId }));
        return Promise.resolve({ ok: true });
      }
      if (method === "PUT") { persisted = structuredClone(body.needs); return Promise.resolve({ ok: true }); }
      if (++gets === 1) return Promise.resolve(snapshot(persisted));
      return new Promise((resolve, reject) => { finishGet = resolve; failGet = reject; });
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/plan" });
    render(<QueryClientProvider client={qc}><Router hook={hook} searchHook={searchHook}><SnowPlan /></Router></QueryClientProvider>);
    const chip = await screen.findByTestId("chip-stop-old-p1-hand");
    const dt = transfer();
    fireEvent.dragStart(chip, { dataTransfer: dt });
    fireEvent.drop(screen.getByTestId("lane-new"), { dataTransfer: dt });
    await waitFor(() => expect(gets).toBe(2));
    expect(persisted[0].teamId).toBe("new"); // PATCH already committed; old board still visible.
    fireEvent.click(screen.getByTestId("card-stop-old-p1"));
    expect(screen.queryByTestId("drawer-plan-property")).toBeNull();
    expect(screen.getByTestId("card-stop-old-p1").getAttribute("draggable")).toBe("false");
    fireEvent.dragStart(screen.getByTestId("card-stop-old-p1"), { dataTransfer: dt });
    fireEvent.drop(screen.getByTestId("lane-old"), { dataTransfer: dt });
    expect(snowJson.mock.calls.filter(c => c[0] === "PUT")).toHaveLength(0);
    if (failRefresh) {
      await act(async () => { failGet(new Error("Temporary read failure")); });
      await waitFor(() => expect(qc.getQueryState(snowPlanKey("co", "s1"))?.status).toBe("error"));
      expect(screen.queryByTestId("drawer-plan-property")).toBeNull();
      // A retry may fetch, but must not enable editing before it succeeds.
      void qc.refetchQueries({ queryKey: snowPlanKey("co", "s1") });
      await waitFor(() => expect(gets).toBe(3));
    }
    await act(async () => { finishGet(snapshot(persisted)); });
    const freshCard = await screen.findByTestId("card-stop-new-p1");
    await waitFor(() => expect(freshCard.getAttribute("draggable")).toBe("true"));
    fireEvent.click(freshCard);
    expect(await screen.findByTestId("drawer-plan-property")).toBeTruthy();
    fireEvent.change(screen.getByTestId("input-note-hand"), { target: { value: "New scope note" } });
    fireEvent.blur(screen.getByTestId("input-note-hand"));
    await waitFor(() => expect(snowJson.mock.calls.filter(c => c[0] === "PUT")).toHaveLength(1));
    expect(persisted[0]).toMatchObject({ teamId: "new", scopeNote: "New scope note" });
    // Finish the final drawer invalidation to leave no hanging work.
    await waitFor(() => expect(gets).toBe(failRefresh ? 4 : 3));
    await act(async () => { finishGet(snapshot(persisted)); });
    qc.clear();
  });
});
