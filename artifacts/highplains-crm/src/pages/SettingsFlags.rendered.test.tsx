// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({
  user: { id: "u1", activeCompanyId: "c1", accessRole: "admin", activeRole: "admin", activeTags: [], isSuperAdminBool: false } as Record<string, unknown>,
  calls: [] as { method: string; url: string; body: unknown; headers?: Record<string, string> }[],
  flags: { c1: '{"invoiceCenter":false,"futureFlag":"keep"}', c2: '{"invoiceCenter":true}' } as Record<string, string>,
}));
vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  return { ...real, apiRequest: async (method: string, url: string, body?: unknown, opts?: { headers?: Record<string, string> }) => {
    fx.calls.push({ method, url, body, headers: opts?.headers });
    const company = opts?.headers?.["X-Company-Id"] ?? "";
    const payload = url === "/api/settings" ? { id: company, companyId: company, featureFlags: fx.flags[company] ?? null, mowingSeasonMonths: [], cleanupSeasonMonths: [] } : [];
    return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
  } };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));

import { queryClient } from "@/lib/queryClient";
import SettingsPage from "./SettingsPage";

afterEach(() => { cleanup(); queryClient.clear(); onlineManager.setOnline(true); fx.calls = []; fx.user = { ...fx.user, activeCompanyId: "c1" }; });
const tree = () => {
  const { hook } = memoryLocation({ path: "/dashboard/settings/features" });
  return <QueryClientProvider client={queryClient}><Router hook={hook}><SettingsPage section="features" /></Router></QueryClientProvider>;
};

describe("Settings feature flags", () => {
  it("keeps a paused save bound to the company where the user submitted it", async () => {
    const view = render(tree());
    const sw = await screen.findByTestId("switch-invoice-center");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(sw);
    onlineManager.setOnline(false);
    fireEvent.click(screen.getByTestId("button-save-features"));
    await waitFor(() => expect(queryClient.getMutationCache().getAll().some(m => m.state.isPaused)).toBe(true));
    queryClient.setQueryData(["/api/settings", "c2", "u1"], { id: "c2", companyId: "c2", featureFlags: fx.flags.c2, mowingSeasonMonths: [], cleanupSeasonMonths: [] });
    fx.user = { ...fx.user, activeCompanyId: "c2" };
    view.rerender(tree());
    await act(async () => { onlineManager.setOnline(true); });
    await waitFor(() => expect(fx.calls.some(c => c.method === "PATCH")).toBe(true));
    const patch = fx.calls.find(c => c.method === "PATCH")!;
    expect(patch.headers).toMatchObject({ "X-Company-Id": "c1" });
    expect(JSON.parse((patch.body as { featureFlags: string }).featureFlags)).toEqual({ invoiceCenter: true, futureFlag: "keep" });
  });
  it("saves invoiceCenter for the captured company and keeps unknown flags", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(tree());
    const sw = await screen.findByTestId("switch-invoice-center");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(sw);
    fireEvent.click(screen.getByTestId("button-save-features"));
    await waitFor(() => expect(fx.calls.some((c) => c.method === "PATCH")).toBe(true));
    const patch = fx.calls.find((c) => c.method === "PATCH")!;
    expect(patch.headers).toMatchObject({ "X-Company-Id": "c1" });
    expect(JSON.parse((patch.body as { featureFlags: string }).featureFlags)).toEqual({ invoiceCenter: true, futureFlag: "keep" });
  });

  it("after a company switch, the old company's edited flags are never saved", async () => {
    const view = render(tree());
    const sw = await screen.findByTestId("switch-invoice-center");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(sw); // edited c1 to on, unsaved
    fx.user = { ...fx.user, activeCompanyId: "c2" };
    view.rerender(tree());
    await waitFor(() => expect(fx.calls.some((c) => c.method === "GET" && c.headers?.["X-Company-Id"] === "c2")).toBe(true));
    await waitFor(() => expect(screen.getByTestId("switch-invoice-center").getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(screen.getByTestId("button-save-features"));
    await waitFor(() => expect(fx.calls.some((c) => c.method === "PATCH")).toBe(true));
    const patch = fx.calls.find((c) => c.method === "PATCH")!;
    expect(patch.headers).toMatchObject({ "X-Company-Id": "c2" });
    expect(JSON.parse((patch.body as { featureFlags: string }).featureFlags)).toEqual({ invoiceCenter: true });
    fx.user = { ...fx.user, activeCompanyId: "c1" };
  });
});
