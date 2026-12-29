// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SnowGuideDetailDto, SnowGuideListDto, SnowGuideListRow } from "../../../../lib/db/src/snowGuideContracts";

const fx = vi.hoisted(() => ({ api: vi.fn(), role: "admin" }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeCompanyId: "co1", activeRole: fx.role } }) }));
vi.mock("@/components/snow/SnowSeasonPicker", () => ({ SnowSeasonPicker: () => null }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...a: unknown[]) => fx.api(...a) }));

import SnowGuide from "./SnowGuide";
import SnowGuideProperty from "./SnowGuideProperty";

const season = { id: "s1", name: "2026-27", startDate: "2026-10-01", endDate: "2027-05-31" };
const storm = (n: number, hand: number) => ({
  customerId: "c1", source: "crm" as const, eventId: `e${n}`, stormDate: `2025-12-0${n}`, snowfallIn: 3,
  quantities: { hand }, amountCents: 1, invoiceNumbers: [],
});
const detail = (over: Partial<SnowGuideDetailDto> = {}): SnowGuideDetailDto => ({
  season, asOf: "2026-12-01", customer: { id: "c1", name: "Aspen" }, billingBasis: "time_and_materials",
  contract: { agreementId: "a1", termId: "t1", label: "2026-27 Snow" },
  rates: [{ rateKey: "rate_hand_shovel", label: "Hand", priceCents: 7500 }],
  storms: [storm(1, 40), storm(2, 44), storm(3, 52)], guide: null, previous: null, sheetBlock: "not_approved", ...over,
});
const approved = (hand: number) => ({
  lightMaxHandHours: null, approvedAt: "2026-11-01T00:00:00Z", approvedByName: "Randy",
  standards: [{ level: "full" as const, band: "2_4" as const, measure: "hand" as const, quantity: hand, source: "manual" as const, stormsUsed: null }],
});

function serve(body: unknown) {
  fx.api.mockImplementation(async (_method: string, url: string) => ({
    text: async () => JSON.stringify(url.startsWith("/api/snow/season") ? { season, seasons: [season] } : body),
  }));
}
function show(path: string, node: ReactNode) {
  const { hook } = memoryLocation({ path, static: false });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><Router hook={hook}>{node}</Router></QueryClientProvider>);
}
const property = () => show("/dashboard/snow/guide/c1", <Route path="/dashboard/snow/guide/:customerId" component={SnowGuideProperty} />);
const puts = () => fx.api.mock.calls.filter(c => c[0] === "PUT");

beforeEach(() => { fx.role = "admin"; fx.api.mockReset(); });
afterEach(() => cleanup());

const row = (customerId: string, status: SnowGuideListRow["status"], enoughHistory: boolean): SnowGuideListRow => ({
  customerId, name: customerId, storms: enoughHistory ? 3 : 0, billingBasis: "time_and_materials", status, enoughHistory, changeSuggested: false, sheetBlock: status === "approved" ? null : "not_approved",
  fullPrices: { under_2: { cents: null, missingRate: false }, "2_4": { cents: 12300, missingRate: false }, "4_6": { cents: null, missingRate: true }, "6_plus": { cents: null, missingRate: false } },
});

describe("SG2 and SG4 storm guide pages", () => {
  const list: SnowGuideListDto = { season, asOf: "2026-12-01", tolerancePct: 20,
    properties: [row("done", "approved", true), row("half", "draft", true), row("new", "not_set", false)] };

  it("filters the list and offers the tolerance setting to admins only", async () => {
    serve(list);
    show("/dashboard/snow/guide", <SnowGuide />);
    await screen.findByTestId("row-guide-done");
    expect(screen.getByTestId("row-guide-done").textContent).toContain("$123.00");
    expect(screen.getByTestId("row-guide-done").textContent).toContain("Missing rate");
    fireEvent.click(screen.getByTestId("filter-needs"));
    expect(screen.queryByTestId("row-guide-done")).toBeNull();
    expect(screen.getByTestId("row-guide-half")).toBeTruthy();
    fireEvent.click(screen.getByTestId("filter-history"));
    expect(screen.queryByTestId("row-guide-half")).toBeNull();
    expect(screen.getByTestId("row-guide-new")).toBeTruthy();
    expect(screen.getByTestId("input-guide-tolerance")).toBeTruthy();
    cleanup();
    fx.role = "office";
    show("/dashboard/snow/guide", <SnowGuide />);
    await screen.findByTestId("row-guide-done");
    expect(screen.queryByTestId("input-guide-tolerance")).toBeNull();
  });

  it("prefills suggestions, prices them, and saves only when asked", async () => {
    serve(detail());
    property();
    const input = await screen.findByTestId("input-full|2_4|hand") as HTMLInputElement;
    expect(input.value).toBe("44");
    expect(screen.getByTestId("price-full-2_4").textContent).toBe("$3,300.00");
    expect(screen.getByTestId("storms-full-4_6").textContent).toContain("Not enough storms yet");
    expect(screen.queryByTestId("guide-level-switch")).toBeNull();
    fireEvent.focus(screen.getByTestId("guide-dot-crm-e1-0"));
    expect(screen.getByTestId("guide-tooltip").textContent).toContain("3 in, $3,000.00, CRM");
    expect(puts()).toHaveLength(0);
    fireEvent.click(screen.getByTestId("button-approve-guide"));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0][2]).toEqual({ lightMaxHandHours: null, approve: true, standards: [{ level: "full", band: "2_4", measure: "hand", quantity: 44 }] });
  });

  it("shows both values for a changed suggestion and warns before an edit clears approval", async () => {
    serve(detail({ guide: approved(30) }));
    property();
    expect((await screen.findByTestId("guide-change-banner")).textContent).toContain("approved 30, history now suggests 44");
    expect(screen.queryByTestId("text-edit-warning")).toBeNull();
    expect((screen.getByTestId("button-approve-guide") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("input-full|2_4|hand"), { target: { value: "32" } });
    expect(screen.getByTestId("text-edit-warning")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-save-guide"));
    expect(puts()).toHaveLength(0);
    fireEvent.click(await screen.findByTestId("button-confirm-save"));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0][2]).toMatchObject({ approve: false });
  });

  it("keeps last season's values and shows no price for a flat rate", async () => {
    serve(detail({ billingBasis: "flat_rate", rates: null, previous: { season: { id: "s0", name: "2025-26" }, lightMaxHandHours: 12, standards: approved(30).standards } }));
    property();
    fireEvent.click(await screen.findByTestId("button-keep-previous"));
    expect((screen.getByTestId("input-full|2_4|hand") as HTMLInputElement).value).toBe("30");
    expect((screen.getByTestId("input-cutoff") as HTMLInputElement).value).toBe("12");
    expect(screen.queryByTestId("price-full-2_4")).toBeNull();
    expect(screen.queryByTestId("guide-chart")).toBeNull();
  });

  it("previews and downloads the customer sheet, or says why it can't", async () => {
    serve(detail());
    property();
    expect((await screen.findByTestId("sheet-reason-c1")).textContent).toBe("Not available until this season's guide is approved.");
    expect((screen.getByTestId("button-sheet-preview") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("button-sheet-download-c1") as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    const url = "/api/snow/guide/c1/customer-sheet?season=s1";
    serve(detail({ guide: approved(44), sheetBlock: null }));
    const json = fx.api.getMockImplementation()!;
    fx.api.mockImplementation(async (method: string, path: string) => path.includes("customer-sheet")
      ? new Response("%PDF", { headers: { "Content-Type": "application/pdf" } }) : json(method, path));
    URL.createObjectURL = vi.fn(() => "blob:sheet"); URL.revokeObjectURL = vi.fn();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    property();
    fireEvent.click(await screen.findByTestId("button-sheet-preview"));
    expect((await screen.findByTestId("frame-pdf")).getAttribute("src")).toBe("blob:sheet");
    expect(fx.api.mock.calls.find(c => c[1] === url)?.[3]).toMatchObject({ headers: { "X-Company-Id": "co1" } });
    fireEvent.click(screen.getByTestId("button-pdf-close"));
    fireEvent.click(screen.getByTestId("button-sheet-download-c1"));
    await waitFor(() => expect(clicked).toHaveBeenCalled());
    expect(fx.api.mock.calls.some(c => c[1] === `${url}&download=1`)).toBe(true);
    clicked.mockRestore();
  });

  it("offers Download on the list for approved properties only", async () => {
    serve({ season, asOf: "2026-12-01", tolerancePct: 20,
      properties: [row("done", "approved", true), { ...row("unpriced", "approved", true), sheetBlock: "no_price" }, row("half", "draft", true)] });
    show("/dashboard/snow/guide", <SnowGuide />);
    expect((await screen.findByTestId("button-sheet-download-done") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("button-sheet-download-unpriced") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("sheet-reason-unpriced").textContent).toContain("no part of the guide has a price");
    expect(screen.queryByTestId("button-sheet-download-half")).toBeNull();
    expect(screen.queryByTestId("button-sheet-preview")).toBeNull();
  });
});
