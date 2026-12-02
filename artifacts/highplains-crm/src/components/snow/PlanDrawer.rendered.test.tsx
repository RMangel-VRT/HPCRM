// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { useState } from "react";

const { toast, snowJson } = vi.hoisted(() => ({ toast: vi.fn(), snowJson: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/components/LayerMapViewer", () => ({ default: () => <div data-testid="layer-map-viewer" /> }));
vi.mock("@/lib/snow", async orig => ({ ...(await orig<typeof import("@/lib/snow")>()), snowJson: (...a: unknown[]) => snowJson(...a) }));

import { PlanDrawer, planSaveQueues, planWritesBlocked, usePlanWritesBlocked } from "./PlanDrawer";
import { wholeCardMethods } from "@/lib/snowPlan";

const property = {
  id: "c1", name: "Legends", street: "", city: "",
  contract: { agreementId: "a1", termId: "t1", label: "Snow 2026-27", snowTriggers: "2 in walks", snowWalksInches: 2, snowDrivesInches: 4 },
  areas: ["snow_walks", "snow_drives"], needs: [], settings: { priorityTag: null, mapRequestedOn: null, notes: null }, hasSnowMap: false, issues: [],
} as any;
const team = { id: "tm1", name: "HPB", methods: ["hand", "plow"], members: [], equipment: [], warnings: [], stops: [] } as any;

function mount(opts: { current?: boolean; prop?: any; updatedAt?: number; teams?: any[] } = {}) {
  const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/plan" });
  const qc = new QueryClient();
  const utils = render(
    <QueryClientProvider client={qc}><Router hook={hook} searchHook={searchHook}>
      <PlanDrawer scope={{ companyId: "co", seasonId: "s1" }} property={opts.prop ?? property} teams={opts.teams ?? [team]} today="2026-11-12" canEdit
        isCurrent={() => opts.current ?? true} dataUpdatedAt={opts.updatedAt ?? 0} stashKey="co|s1|c1" onClose={() => {}} />
    </Router></QueryClientProvider>);
  return utils;
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => { vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))); });
afterEach(() => { cleanup(); planSaveQueues.clear(); toast.mockReset(); snowJson.mockReset(); });

describe("PlanDrawer autosave", () => {
  it("edits multiple team notes with a shared trigger, adds/removes rows and rejects duplicate picks locally", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    const other = { ...team, id: "tm2", name: "Second" };
    const rows = [{ id: "h", method: "hand", teamId: "tm1", scopeNote: "Front", triggerOverrideInches: null, overrideReason: null }];
    snowJson.mockResolvedValue({ ok: true });
    mount({ prop: { ...property, needs: rows }, teams: [team, other] });
    fireEvent.click(screen.getByTestId("add-team-hand"));
    expect(screen.getByTestId("error-need-hand").textContent).toBe("snow.plan.drawer.emptyTeam");
    expect(snowJson).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId("select-team-hand-1"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Second" }));
    await flush();
    fireEvent.change(screen.getByTestId("input-note-hand-1"), { target: { value: "Back" } });
    fireEvent.blur(screen.getByTestId("input-note-hand-1"));
    await flush();
    const payload = snowJson.mock.calls.at(-1)![3] as any;
    expect(payload.needs.map((n: any) => [n.teamId, n.scopeNote])).toEqual([["tm1", "Front"], ["tm2", "Back"]]);
    expect(screen.queryByTestId("add-team-hand")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("select-team-hand-1"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "HPB" }));
    expect(screen.getByTestId("error-need-hand").textContent).toBe("snow.plan.drawer.duplicateTeam");
    fireEvent.click(screen.getByTestId("remove-team-hand-1"));
    await flush();
    expect(screen.queryByTestId("input-note-hand-1")).toBeNull();
    expect((screen.getByTestId("input-note-hand") as HTMLInputElement).value).toBe("Front");
  });
  it("a conflict restores every saved team row and keeps typed notes by need identity", async () => {
    const rows = [
      { id: "h1", method: "hand", teamId: "tm1", scopeNote: "Front", triggerOverrideInches: null, overrideReason: null },
      { id: "h2", method: "hand", teamId: "tm2", scopeNote: "Back", triggerOverrideInches: null, overrideReason: null },
    ];
    const second = { ...team, id: "tm2", name: "Second" };
    snowJson.mockRejectedValue(new Error('409: {"message":"Team capability changed"}'));
    mount({ prop: { ...property, needs: rows }, teams: [team, second] });
    fireEvent.change(screen.getByTestId("input-note-hand-1"), { target: { value: "Typed back note" } });
    // Removing the second row saves immediately and fails; the old second row must return.
    fireEvent.click(screen.getByTestId("remove-team-hand-1"));
    await flush();
    expect(screen.getByTestId("select-team-hand").textContent).toContain("HPB");
    expect(screen.getByTestId("select-team-hand-1").textContent).toContain("Second");
    expect((screen.getByTestId("input-note-hand") as HTMLInputElement).value).toBe("Front");
    expect((screen.getByTestId("input-note-hand-1") as HTMLInputElement).value).toBe("Typed back note");
  });
  it("restores newly saved rows by local identity before their database IDs have refetched", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    snowJson.mockResolvedValue({ ok: true });
    mount({ teams: [team, { ...team, id: "tm2", name: "Second" }, { ...team, id: "tm3", name: "Third" }] });
    const pick = async (testId: string, name: string) => {
      fireEvent.keyDown(screen.getByTestId(testId), { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name }));
      await flush();
    };
    fireEvent.click(screen.getByTestId("check-need-hand")); await flush();
    await pick("select-team-hand", "HPB");
    fireEvent.click(screen.getByTestId("add-team-hand"));
    await pick("select-team-hand-1", "Second");
    fireEvent.change(screen.getByTestId("input-note-hand-1"), { target: { value: "Back" } });
    fireEvent.blur(screen.getByTestId("input-note-hand-1")); await flush();
    snowJson.mockRejectedValue(new Error('409: {"message":"Team changed"}'));
    fireEvent.change(screen.getByTestId("input-note-hand-1"), { target: { value: "Latest typed back" } });
    await pick("select-team-hand-1", "Third");
    expect(screen.getByTestId("select-team-hand").textContent).toContain("HPB");
    expect(screen.getByTestId("select-team-hand-1").textContent).toContain("Second");
    expect((screen.getByTestId("input-note-hand-1") as HTMLInputElement).value).toBe("Latest typed back");
  });
  it("serializes saves: a second change waits and sends the latest full set", async () => {
    let release!: () => void;
    snowJson.mockImplementationOnce(() => new Promise(r => { release = () => r({ ok: true }); })).mockResolvedValue({ ok: true });
    mount();
    fireEvent.click(screen.getByTestId("check-need-hand"));
    fireEvent.click(screen.getByTestId("check-need-plow"));
    expect(snowJson).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });
    await flush();
    expect(snowJson).toHaveBeenCalledTimes(2);
    const body = snowJson.mock.calls[1][3] as { needs: { method: string }[] };
    expect(body.needs.map(n => n.method)).toEqual(["hand", "plow"]);
    expect(snowJson.mock.calls[1][1]).toBe("/api/snow/plan/needs/c1?season=s1");
  });

  it("an override without a reason is not sent and the draft survives reopening", async () => {
    snowJson.mockResolvedValue({ ok: true });
    const { unmount } = mount();
    fireEvent.click(screen.getByTestId("check-need-hand"));
    await flush();
    snowJson.mockClear();
    fireEvent.change(screen.getByTestId("input-trigger-hand"), { target: { value: "3" } });
    fireEvent.blur(screen.getByTestId("input-trigger-hand"));
    expect(snowJson).not.toHaveBeenCalled();
    expect(screen.getByTestId("error-need-hand").textContent).toBe("snow.plan.drawer.reasonRequired");
    unmount();
    mount({ updatedAt: Date.now() + 1e6 });
    expect((screen.getByTestId("input-trigger-hand") as HTMLInputElement).value).toBe("3");
  });

  it("a 409 shows the server text and reverts without an optimistic change", async () => {
    snowJson.mockRejectedValue(new Error('409: {"message":"HPB doesn\'t run ATV"}'));
    mount();
    fireEvent.click(screen.getByTestId("check-need-hand"));
    await flush();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "HPB doesn't run ATV", variant: "destructive" }));
    expect(screen.getByTestId("check-need-hand").getAttribute("data-state")).toBe("unchecked");
  });

  it("no toasts after the company/season changed", async () => {
    snowJson.mockRejectedValue(new Error("500: boom"));
    mount({ current: false });
    fireEvent.click(screen.getByTestId("check-need-hand"));
    await flush();
    expect(toast).not.toHaveBeenCalled();
  });

  it("requested map with no map: shared map buttons replace the Maps link and keep Mark requested hidden", () => {
    mount({ prop: { ...property, settings: { ...property.settings, mapRequestedOn: "2026-11-10" } } });
    expect(screen.queryByTestId("button-map-received")).toBeNull();
    expect(screen.queryByTestId("link-manage-map")).toBeNull();
    expect(screen.getByTestId("button-snow-map-c1").getAttribute("aria-label")).toBe("snow.maps.mapLabel");
    expect(screen.getByTestId("button-snow-pdf-c1").getAttribute("data-state-pdf")).toBe("missing");
    expect(screen.getByTestId("text-map-received-hint")).toBeTruthy();
    expect(screen.queryByTestId("button-map-requested")).toBeNull();
    expect(screen.queryByTestId("button-clear-request")).toBeNull();
    expect(screen.getByTestId("link-open-contract").getAttribute("href")).toBe("/dashboard/contracts/a1#term-t1");
  });
  it("clear request shows when only a snow map document exists", () => {
    const doc = { id: "d1", name: "Plow map", mimeType: "application/pdf", fileType: "pdf", createdAt: "2026-11-01T00:00:00Z", openUrl: "/o/d1", downloadUrl: "/dl/d1" };
    mount({ prop: { ...property, snowMapDocuments: [doc], settings: { ...property.settings, mapRequestedOn: "2026-11-10" } } });
    expect(screen.getByTestId("button-clear-request")).toBeTruthy();
    expect(screen.getByTestId("status-map-on-file") ?? null).toBeTruthy();
  });
});

describe("PlanDrawer close and reopen", () => {
  it("close then board move cannot overtake pending PUTs or the resulting projection refresh", async () => {
    const releases: (() => void)[] = [];
    let persisted: any[] = [];
    snowJson.mockImplementation((method, _url, _company, body) => {
      if (method === "PATCH") {
        persisted = persisted.map(n => n.method === "hand" ? { ...n, teamId: "new-team" } : n);
        return Promise.resolve({ ok: true });
      }
      return new Promise(r => releases.push(() => { persisted = body.needs; r({ ok: true }); }));
    });
    function Journey() {
      const [open, setOpen] = useState(true);
      const [updatedAt, setUpdatedAt] = useState(0);
      const blocked = usePlanWritesBlocked("co|s1|", updatedAt);
      return <>
        <button data-testid="board-move" disabled={blocked} onClick={() => {
          if (!planWritesBlocked("co|s1|", updatedAt)) void snowJson("PATCH", "/api/snow/plan/needs/hand/team", "co", { teamId: "new-team" });
        }}>Move chip</button>
        <button data-testid="refresh-board" onClick={() => setUpdatedAt(Date.now() + 100)}>Refetch completed</button>
        {open && <PlanDrawer scope={{ companyId: "co", seasonId: "s1" }} property={property} teams={[team]} today="2026-11-12"
          canEdit isCurrent={() => true} dataUpdatedAt={updatedAt} stashKey="co|s1|c1" onClose={() => setOpen(false)} />}
      </>;
    }
    const { hook, searchHook } = memoryLocation({ path: "/dashboard/snow/plan" });
    render(<QueryClientProvider client={new QueryClient()}><Router hook={hook} searchHook={searchHook}><Journey /></Router></QueryClientProvider>);
    fireEvent.click(screen.getByTestId("check-need-hand"));
    fireEvent.click(screen.getByTestId("check-need-plow"));
    fireEvent.click(screen.getByTestId("button-drawer-done"));
    expect(screen.queryByTestId("drawer-plan-property")).toBeNull();
    fireEvent.click(screen.getByTestId("board-move"));
    expect(snowJson).toHaveBeenCalledTimes(1);
    await act(async () => { releases[0](); }); await flush();
    expect(snowJson).toHaveBeenCalledTimes(2);
    expect(persisted.map(n => n.method)).toEqual(["hand"]);
    fireEvent.click(screen.getByTestId("board-move"));
    expect(snowJson).toHaveBeenCalledTimes(2);
    await act(async () => { releases[1](); }); await flush();
    expect(persisted.map(n => n.method)).toEqual(["hand", "plow"]);
    // Even after both saves, a whole-card payload must not use the stale board response.
    expect((screen.getByTestId("board-move") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("refresh-board"));
    fireEvent.click(screen.getByTestId("board-move"));
    await flush();
    expect(snowJson).toHaveBeenCalledTimes(3);
    expect(persisted.find(n => n.method === "hand").teamId).toBe("new-team");
    expect(persisted.map(n => n.method)).toEqual(["hand", "plow"]);
  });

  it("an older 409 cannot revert newer corrections that are queued and then saved", async () => {
    let rejectFirst!: (e: Error) => void;
    let finishLatest!: () => void;
    let persisted: any[] = [];
    snowJson.mockImplementationOnce(() => new Promise((_r, reject) => { rejectFirst = reject; }))
      .mockImplementationOnce((_method, _url, _company, body) => new Promise(r => {
        finishLatest = () => { persisted = body.needs; r({ ok: true }); };
      }));
    mount({ prop: { ...property, needs: [{ id: "h", method: "hand", teamId: "tm1", triggerOverrideInches: null, overrideReason: null, scopeNote: null }] } });
    fireEvent.click(screen.getByTestId("check-need-plow")); // Older PUT still has the now-invalid hand team.
    fireEvent.click(screen.getByTestId("check-need-hand")); // Correction removes that invalid need.
    fireEvent.click(screen.getByTestId("check-need-ice_melt"));
    await act(async () => { rejectFirst(new Error('409: {"message":"Team capability changed"}')); }); await flush();
    expect(snowJson).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("check-need-hand").getAttribute("data-state")).toBe("unchecked");
    expect(screen.getByTestId("check-need-plow").getAttribute("data-state")).toBe("checked");
    expect(screen.getByTestId("check-need-ice_melt").getAttribute("data-state")).toBe("checked");
    await act(async () => { finishLatest(); }); await flush();
    expect(persisted.map(n => n.method)).toEqual(["plow", "ice_melt"]);
    expect(screen.getByTestId("check-need-hand").getAttribute("data-state")).toBe("unchecked");
    expect(screen.getByTestId("check-need-plow").getAttribute("data-state")).toBe("checked");
    expect(screen.getByTestId("check-need-ice_melt").getAttribute("data-state")).toBe("checked");
    expect(screen.getByTestId("text-save-state").textContent).toBe("snow.plan.drawer.savesAsYouGo");
  });

  it("a reopened panel joins the same queue: the newer set is sent only after the older one", async () => {
    const releases: (() => void)[] = [];
    snowJson.mockImplementation(() => new Promise(r => releases.push(() => r({ ok: true }))));
    const first = mount();
    fireEvent.click(screen.getByTestId("check-need-hand"));
    expect(snowJson).toHaveBeenCalledTimes(1);
    first.unmount();
    mount({ updatedAt: Date.now() + 1e6 });
    expect(screen.getByTestId("check-need-hand").getAttribute("data-state")).toBe("checked");
    expect(screen.getByTestId("text-save-state").textContent).toBe("snow.plan.drawer.saving");
    fireEvent.click(screen.getByTestId("check-need-plow"));
    expect(snowJson).toHaveBeenCalledTimes(1);
    await act(async () => { releases[0](); });
    await flush();
    expect(snowJson).toHaveBeenCalledTimes(2);
    expect((snowJson.mock.calls[1][3] as any).needs.map((n: any) => n.method)).toEqual(["hand", "plow"]);
    await act(async () => { releases[1](); });
    await flush();
    expect(screen.getByTestId("text-save-state").textContent).toBe("snow.plan.drawer.savesAsYouGo");
  });

  it("a failed save keeps the draft across reopen with an accurate Not saved status", async () => {
    snowJson.mockRejectedValue(new Error("500: boom"));
    const first = mount();
    fireEvent.click(screen.getByTestId("check-need-hand"));
    await flush();
    first.unmount();
    mount({ updatedAt: Date.now() + 1e6 });
    expect(screen.getByTestId("check-need-hand").getAttribute("data-state")).toBe("checked");
    expect(screen.getByTestId("text-save-state").textContent).toBe("snow.plan.drawer.notSaved");
    snowJson.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByTestId("check-need-plow"));
    await flush();
    expect(screen.getByTestId("text-save-state").textContent).toBe("snow.plan.drawer.savesAsYouGo");
  });
});

describe("whole card", () => {
  it("moves only source-lane needs the destination runs, else the dragged set for the 409", () => {
    const p = { needs: [{ id: "h", method: "hand", teamId: "x" }, { id: "p", method: "plow", teamId: null }, { id: "a", method: "atv", teamId: "x" }] } as any;
    expect(wholeCardMethods(p, { id: "tm1", methods: ["hand", "plow"] } as any, "x")).toEqual(["h"]);
    expect(wholeCardMethods(p, { id: "tm1", methods: ["skid"] } as any, "x")).toEqual(["h", "a"]);
  });
});
