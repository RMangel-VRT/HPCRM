// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
const fixture = vi.hoisted(() => ({ request: vi.fn(), enabled: true }));
vi.mock("@/lib/queryClient", async original => ({
  ...await original<typeof import("@/lib/queryClient")>(), apiRequest: fixture.request,
}));
vi.mock("@/hooks/use-scheduling", () => ({ useSchedulingQueue: () => ({}) }));
vi.mock("@/lib/qboReview", () => ({ useQboReviewCount: () => ({ count: 0 }) }));
vi.mock("@/lib/notifications", () => ({ useMentionsCount: () => ({ count: 0 }) }));
vi.mock("@/components/companyDocuments/companyDocumentsApi", () => ({
  useCompanyDocuments: () => ({ data: [] }), isAttention: () => false,
}));
import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import AppSidebar from "@/components/AppSidebar";
import { InvoicingRail } from "./InvoicingRail";
beforeEach(() => {
  queryClient.clear(); fixture.enabled = true;
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { headers: { "Content-Type": "application/json" } })));
  fixture.request.mockReset().mockImplementation(async (_m: string, url: string) => {
    const data = url === "/api/invoices/feature" ? { enabled: fixture.enabled }
      : url === "/api/invoices" ? [{ id: "draft", status: "draft" }, { id: "issued", status: "issued" }]
      : url === "/api/invoices/jobs/waiting" ? [{ id: "waiting-job" }]
      : url.startsWith("/api/pending-invoices") ? [{ kind: "ticket" }, { kind: "stranded" }, { kind: "campaign_item" }] : [];
    return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function mount(rail = true, role: "admin" | "office" | "field" = "admin", tags: string[] = []) {
  return render(<QueryClientProvider client={queryClient}><TooltipProvider><Router><SidebarProvider>
    <AppSidebar companyId="c1" userId="u1" userRole={role} activeTags={tags} />
    {rail && <InvoicingRail companyId="c1" userId="u1" activeKey="to_invoice" />}
  </SidebarProvider></Router></TooltipProvider></QueryClientProvider>);
}
describe.each(["en", "es"])("IC15 shared invoicing badge in %s", language => {
  beforeEach(async () => { await i18n.changeLanguage(language); });
  it("uses drafts + non-stranded waiting rows + waiting jobs in both rendered surfaces", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("badge-billing-sidebar").textContent).toBe("4"));
    const rail = screen.getByTestId("rail-to_invoice");
    expect(rail.textContent).toContain(language === "en" ? "To invoice" : "Por facturar");
    expect(within(rail).getByText("4")).toBeTruthy();
    expect(within(screen.getByTestId("rail-drafts")).getByText("1")).toBeTruthy();
    for (const call of fixture.request.mock.calls.filter(c => ["/api/invoices", "/api/invoices/jobs/waiting"].includes(c[1])
      || c[1].startsWith("/api/pending-invoices"))) {
      expect(call[3].headers).toEqual({ "X-Company-Id": "c1" });
    }
  });
  it("preserves flag-off legacy counts and never calls flagged invoice data", async () => {
    fixture.enabled = false; mount(false);
    await waitFor(() => expect(screen.getByTestId("badge-billing-sidebar").textContent).toBe("3"));
    expect(fixture.request.mock.calls.some(c => c[1] === "/api/invoices" || c[1] === "/api/invoices/jobs/waiting")).toBe(false);
  });
  it("retains billing-tagged field access gates without loading hidden sidebar badges", () => {
    mount(false, "field", ["billing"]);
    expect(screen.queryByTestId("badge-billing-sidebar")).toBeNull();
    expect(fixture.request.mock.calls.some(c => c[1].startsWith("/api/invoices"))).toBe(false);
  });
});
