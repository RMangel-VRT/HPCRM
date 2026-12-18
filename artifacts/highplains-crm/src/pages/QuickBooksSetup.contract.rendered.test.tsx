// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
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
import { UMBRELLA_KEYS } from "@shared/estimateSetup";

const item = (key: string, i: number, linked = false) => ({ id: key, key, label: key, description: null, qboItemId: linked ? `q${i}` : null,
  qboItemName: linked ? `Item ${i}` : null, qboItemType: linked ? "Service" : null, qboSyncedAt: null, sortOrder: i, bindingStatus: linked ? "active" : "unlinked" });

beforeEach(async () => {
  queryClient.clear();
  fx.request.mockReset();
  fx.request.mockImplementation(async () => new Response(JSON.stringify({
    qboWriteEnabled: true,
    items: [...UMBRELLA_KEYS.map((k, i) => item(k, i, i < 2)), ...CONTRACT_ITEM_KEYS.map((k, i) => item(k, 10 + i, k === "grounds_contract"))],
  }), { headers: { "Content-Type": "application/json" } }));
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

describe("QuickBooks setup contract billing group", () => {
  it("keeps the six estimate keys separate from the four contract keys", () => {
    expect(UMBRELLA_KEYS).toHaveLength(6);
    expect(CONTRACT_ITEM_KEYS).toEqual(["grounds_contract", "chemical_contract", "snow_contract", "snow_services"]);
    expect(UMBRELLA_KEYS.some((k) => isContractItemKey(k))).toBe(false);
  });
  it("renders contract keys in a second Contract billing group and counts only the six", async () => {
    const { hook } = memoryLocation({ path: "/dashboard/estimates/settings/quickbooks" });
    render(<QueryClientProvider client={queryClient}><Router hook={hook}><QuickBooksSetup /></Router></QueryClientProvider>);
    const group = await screen.findByTestId("group-contract-billing");
    expect(group.textContent).toContain("Contract billing");
    for (const k of CONTRACT_ITEM_KEYS) expect(within(group).getByTestId(`row-umbrella-${k}`)).toBeTruthy();
    expect(within(group).getByTestId("row-umbrella-grounds_contract").textContent).toContain("Contract - Grounds Maintenance");
    expect(within(group).getByTestId("row-umbrella-snow_services").textContent).toContain("Snow - Per Event");
    const main = screen.getByTestId("card-umbrellas");
    expect(within(main).queryByTestId("row-umbrella-grounds_contract")).toBeNull();
    expect(within(main).getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getByTestId("text-progress").textContent).toBe("2 of 6 linked");
  });
});
