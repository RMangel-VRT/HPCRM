// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({ request: null as unknown as ReturnType<typeof vi.fn> }));
vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  fx.request = vi.fn();
  return { ...real, apiRequest: (...a: unknown[]) => (fx.request as unknown as (...x: unknown[]) => unknown)(...a) };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeCompanyId: "c1", activeRole: "office", accessRole: "office" } }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("@/components/nav/projectCenterRail", () => ({ ProjectCenterRail: () => <nav /> }));

import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import QuickBooksSetup from "./QuickBooksSetup";
import { CONTRACT_ITEM_KEYS, isContractItemKey } from "@/lib/invoices";
import { POSTING_KEYS, POSTING_KEY_META, REVENUE_TRADES, UMBRELLA_KEYS, type PostingKey } from "@shared/estimateSetup";

const item = (key: PostingKey, i: number, linked = false, isActive = POSTING_KEY_META[key].defaultActive) => ({
  id: key,
  key,
  label: POSTING_KEY_META[key].label,
  description: POSTING_KEY_META[key].description,
  qboItemId: linked ? `q${i}` : null,
  qboItemName: linked ? `Item ${key}` : null,
  qboItemType: linked ? "Service" : null,
  incomeAccountName: linked ? "Income Account" : null,
  qboSyncedAt: null,
  sortOrder: i,
  isActive,
  bindingStatus: linked ? "active" : "unlinked",
});

beforeEach(async () => {
  queryClient.clear();
  fx.request.mockReset();
  fx.request.mockImplementation(async (method: string, url: string) => {
    if (method === "POST" && url.includes("/umbrellas/active")) {
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({
      qboWriteEnabled: true,
      items: POSTING_KEYS.map((k, i) => item(k, i, k === "landscape_materials" || k === "grounds_contract")),
    }), { headers: { "Content-Type": "application/json" } });
  });
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

describe("QuickBooks setup trade × type grid", () => {
  it("keeps the 13 estimate keys separate from the 4 contract keys", () => {
    expect(UMBRELLA_KEYS).toHaveLength(13);
    expect(CONTRACT_ITEM_KEYS).toEqual(["grounds_contract", "chemical_contract", "snow_contract", "snow_services"]);
    expect(UMBRELLA_KEYS.some((k) => isContractItemKey(k))).toBe(false);
  });

  it("renders all 6 trade rows, contract cells, Plants fallback sub-row, and posts active toggles", async () => {
    const { hook } = memoryLocation({ path: "/dashboard/estimates/settings/quickbooks" });
    render(<QueryClientProvider client={queryClient}><Router hook={hook}><QuickBooksSetup /></Router></QueryClientProvider>);

    const table = await screen.findByTestId("table-revenue-grid");
    for (const trade of REVENUE_TRADES) {
      expect(within(table).getByTestId(`row-trade-${trade}`)).toBeTruthy();
    }
    for (const k of CONTRACT_ITEM_KEYS) {
      expect(within(table).getByTestId(`row-umbrella-${k}`)).toBeTruthy();
    }
    expect(within(table).getByTestId("row-umbrella-landscape_materials").textContent).toContain("Item landscape_materials");
    expect(within(table).getByTestId("row-umbrella-landscape_materials").textContent).toContain("Income Account");
    expect(within(table).getByTestId("text-plants-status").textContent).toBe("Plants: follows Landscape materials");

    // 10 default active items; landscape_materials, grounds_contract, and plants (via landscape_materials fallback) count as linked = 3 of 10.
    expect(screen.getByTestId("text-progress").textContent).toBe("3 of 10 active linked");

    // Toggle maintenance_labor active switch -> POST /api/qbo/umbrellas/active
    const toggle = within(table).getByTestId("switch-active-maintenance_labor");
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(fx.request).toHaveBeenCalledWith(
        "POST",
        "/api/qbo/umbrellas/active",
        { key: "maintenance_labor", isActive: true },
        expect.anything(),
      );
    });
  });

  it("hides contract cells when omitted by the server (Invoice Center off)", async () => {
    fx.request.mockImplementation(async () => new Response(JSON.stringify({
      qboWriteEnabled: true,
      items: POSTING_KEYS.filter((k) => !isContractItemKey(k)).map((k, i) => item(k, i, k === "plants")),
    }), { headers: { "Content-Type": "application/json" } }));

    const { hook } = memoryLocation({ path: "/dashboard/estimates/settings/quickbooks" });
    render(<QueryClientProvider client={queryClient}><Router hook={hook}><QuickBooksSetup /></Router></QueryClientProvider>);

    const table = await screen.findByTestId("table-revenue-grid");
    for (const k of CONTRACT_ITEM_KEYS) {
      expect(within(table).queryByTestId(`row-umbrella-${k}`)).toBeNull();
    }
    expect(within(table).getByTestId("text-plants-status").textContent).toBe("Plants: its own item");
  });
});
