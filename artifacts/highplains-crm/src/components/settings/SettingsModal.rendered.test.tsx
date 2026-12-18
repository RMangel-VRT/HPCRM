// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { Route, Router, Switch } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const fx = vi.hoisted(() => ({
  user: { id: "u1", activeCompanyId: "c1", activeRole: "admin", accessRole: "admin", isSuperAdminBool: false, activeTags: [] as string[] } as Record<string, unknown>,
  estimatesMounts: 0,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user, isLoading: false }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@assets/LOGO_-_SPREAD-06_1773353516653.png", () => ({ default: "logo.png" }));
vi.mock("@/lib/invoices", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/invoices")>(),
  useInvoiceCenterFeature: () => ({ enabled: false, isLoading: false }),
}));
// SettingsPage sections have their own rendered tests; here they only need to show which section is open.
vi.mock("@/pages/SettingsPage", () => ({
  default: ({ section, readOnly }: { section: string; readOnly?: boolean }) => <p data-testid="settings-section" data-readonly={String(!!readOnly)}>{section}</p>,
}));
const wording = (key: string, label: string) => ({
  key, label, group: "estimates", placeholders: ["customerName"], isCustom: false, updatedAt: null, updatedBy: null,
  wording: { subject: `${label} subject`, preview: "Preview", eyebrow: "Estimate", headline: "Hello", intro: "Intro", closing: "Thanks" },
  defaults: { subject: `${label} subject`, preview: "Preview", eyebrow: "Estimate", headline: "Hello", intro: "Intro", closing: "Thanks" },
});
const calendar = {
  entries: [{ id: "c1", serviceKey: "cleanups", kind: "round", position: 1, name: "Spring clean-up", opensMd: "03-01", dueMd: "04-15", inStandard: true, pattern: null, includes: null, updatedAt: "x" }],
  usage: [],
};
vi.mock("@/lib/queryClient", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/queryClient")>();
  return {
    ...actual,
    apiRequest: (...args: Parameters<typeof actual.apiRequest>) => args[0] === "GET" && args[1] === "/api/service-calendar"
      ? Promise.resolve({ json: async () => calendar } as Response) : actual.apiRequest(...args),
  };
});
vi.mock("@workspace/api-client-react", async importOriginal => ({
  ...await importOriginal<typeof import("@workspace/api-client-react")>(),
  listEmailWording: async () => [wording("estimate", "Estimate sent"), wording("estimate_revised", "Estimate revised")],
  previewEmailWording: () => new Promise(() => {}),
  getWorkCompletedEmailRule: async () => ({ rule: null }),
}));

import i18n from "@/i18n";
import AppSidebar from "@/components/AppSidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SettingsRedirect } from "@/components/nav/QueryPreservingRedirect";
import { unsavedGuard } from "@/lib/unsavedGuard";
import SettingsModal from "./SettingsModal";

function EstimatesPage() {
  useEffect(() => { fx.estimatesMounts += 1; }, []);
  return <h1 data-testid="page-estimates">Estimates</h1>;
}

function mount(path: string, search = "") {
  const loc = memoryLocation({ path, searchPath: search, record: true });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => null } } });
  const view = render(
    <QueryClientProvider client={qc}><TooltipProvider><Router hook={loc.hook} searchHook={loc.searchHook}>
      <SidebarProvider>
        <AppSidebar userRole={fx.user.activeRole as never} activeTags={fx.user.activeTags as string[]} isSuperAdmin={!!fx.user.isSuperAdminBool} companyId="c1" userId="u1" />
        <SettingsModal />
        <Switch>
          <Route path="/dashboard/estimates" component={EstimatesPage} />
          <Route path="/dashboard/settings/email-wording" component={SettingsRedirect} />
          <Route path="/dashboard"><p data-testid="page-dashboard">Dashboard</p></Route>
        </Switch>
      </SidebarProvider>
    </Router></TooltipProvider></QueryClientProvider>,
  );
  return { loc, view };
}
const modal = () => screen.queryByTestId("settings-modal");
const last = (loc: ReturnType<typeof memoryLocation>) => loc.history?.at(-1);

beforeEach(() => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  fx.user = { id: "u1", activeCompanyId: "c1", activeRole: "admin", accessRole: "admin", isSuperAdminBool: false, activeTags: [] };
  fx.estimatesMounts = 0;
});
afterEach(() => { cleanup(); unsavedGuard.setDirty(false); unsavedGuard.clearPending(); });

describe("Settings modal", { timeout: 20_000 }, () => {
  it("opens from the sidebar Settings item over Estimates, which stays mounted", async () => {
    const { loc } = mount("/dashboard/estimates", "tab=open");
    const item = screen.getByTestId("nav-settings");
    expect(item.getAttribute("href")).toBe("/dashboard/settings");
    fireEvent.click(item);
    await waitFor(() => expect(modal()).toBeTruthy());
    expect(last(loc)).toBe("/dashboard/estimates?tab=open&settings=company");
    expect(loc.history).toHaveLength(2);
    expect(screen.getByTestId("page-estimates")).toBeTruthy();
    expect(fx.estimatesMounts).toBe(1);
    expect(await within(modal()!).findByTestId("settings-section")).toHaveProperty("textContent", "company");
    expect(within(modal()!).getByTestId("rail-company").getAttribute("aria-current")).toBe("page");
    expect(item.closest("[data-active]")?.getAttribute("data-active")).toBe("true");

    // Switching pages replaces the history entry.
    fireEvent.click(within(modal()!).getByTestId("rail-seasons"));
    await waitFor(() => expect(last(loc)).toBe("/dashboard/estimates?tab=open&settings=seasons"));
    expect(loc.history).toHaveLength(2);
    expect(fx.estimatesMounts).toBe(1);
  });

  it.each([["en", "Close settings", "Settings"], ["es", "Cerrar configuración", "Configuración"]])("labels the close button and profile item in %s", async (lng, close, profile) => {
    await i18n.changeLanguage(lng);
    try {
      mount("/dashboard/estimates", "settings=company");
      await waitFor(() => expect(modal()).toBeTruthy());
      expect(within(modal()!).getByRole("button", { name: close })).toBeTruthy();
      expect(i18n.t("profile.settings")).toBe(profile);
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("closes on Escape, restores the URL and returns focus to the Settings item", async () => {
    const { loc } = mount("/dashboard/estimates");
    const item = screen.getByTestId("nav-settings");
    item.focus();
    fireEvent.click(item);
    await waitFor(() => expect(modal()).toBeTruthy());
    fireEvent.keyDown(modal()!, { key: "Escape" });
    await waitFor(() => expect(modal()).toBeNull());
    expect(last(loc)).toBe("/dashboard/estimates");
    expect(screen.getByTestId("page-estimates")).toBeTruthy();
    expect(fx.estimatesMounts).toBe(1);
    await waitFor(() => expect(document.activeElement).toBe(item));
  });

  it("opens from the profile menu on the viewer's default page", async () => {
    fx.user = { ...fx.user, activeRole: "office", accessRole: "office" };
    const { loc } = mount("/dashboard/estimates");
    const trigger = screen.getByTestId("button-profile-menu");
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByTestId("menu-profile-settings"));
    await waitFor(() => expect(last(loc)).toBe("/dashboard/estimates?settings=documents"));
    expect(await screen.findByTestId("settings-section")).toHaveProperty("textContent", "documents");
  });

  it("redirects the old Email wording URL into the modal and shows Email wording", async () => {
    const { loc } = mount("/dashboard/settings/email-wording", "from=mail");
    await waitFor(() => expect(last(loc)).toBe("/dashboard?from=mail&settings=email-wording"));
    expect(screen.getByTestId("page-dashboard")).toBeTruthy();
    expect(await within(modal()!).findByTestId("page-email-wording", {}, { timeout: 10_000 })).toBeTruthy();
  });

  it("sends office from a forbidden page to their default page", async () => {
    fx.user = { ...fx.user, activeRole: "office", accessRole: "office" };
    const { loc } = mount("/dashboard/estimates", "settings=features");
    await waitFor(() => expect(last(loc)).toBe("/dashboard/estimates?settings=documents"));
    expect(await screen.findByTestId("settings-section")).toHaveProperty("textContent", "documents");
    expect(within(modal()!).queryByTestId("rail-features")).toBeNull();
  });

  it("shows a field manager their pages, with Crews view-only behind a lock", async () => {
    fx.user = { ...fx.user, activeRole: "field_manager", accessRole: "field_manager" };
    const { loc } = mount("/dashboard/estimates");
    fireEvent.click(screen.getByTestId("nav-settings"));
    await waitFor(() => expect(last(loc)).toBe("/dashboard/estimates?settings=seasons"));
    const dialog = modal()!;
    for (const key of ["seasons", "crews", "subcontractors", "service-plans", "work-item-templates", "chemical-products", "service-calendar", "notification-templates"])
      expect(within(dialog).getByTestId(`rail-${key}`), key).toBeTruthy();
    for (const key of ["company", "documents", "benchmarks", "contracts", "email-wording", "billing", "features", "database"])
      expect(within(dialog).queryByTestId(`rail-${key}`), key).toBeNull();
    // Field managers change nothing today, so every visible page carries the lock.
    expect(within(dialog).getByTestId("rail-locked-crews")).toBeTruthy();
    expect(within(dialog).getByTestId("rail-locked-seasons")).toBeTruthy();

    fireEvent.click(within(dialog).getByTestId("rail-crews"));
    await waitFor(() => expect(last(loc)).toBe("/dashboard/estimates?settings=crews"));
    const section = await within(modal()!).findByTestId("settings-section");
    expect(section.textContent).toBe("crews");
    expect(section.getAttribute("data-readonly")).toBe("true");
    expect(within(modal()!).getByTestId("settings-used-by").textContent).toContain("Scheduling");
    expect(within(modal()!).getByTestId("settings-used-by").textContent).toContain("Routes");
    expect(within(modal()!).getByTestId("settings-view-only").textContent).toBe("View only. Admins and office can change this.");
  });

  it("shows office editors no lock or view-only bar on pages they can change", async () => {
    fx.user = { ...fx.user, activeRole: "office", accessRole: "office" };
    mount("/dashboard/estimates", "settings=crews");
    const section = await screen.findByTestId("settings-section");
    expect(section.getAttribute("data-readonly")).toBe("false");
    expect(within(modal()!).queryByTestId("rail-locked-crews")).toBeNull();
    expect(within(modal()!).queryByTestId("settings-view-only")).toBeNull();
    expect(within(modal()!).getByTestId("settings-used-by")).toBeTruthy();
    expect(within(modal()!).getByTestId("rail-locked-documents")).toBeTruthy();
  });

  it("shows admins every page without locks", async () => {
    mount("/dashboard/estimates", "settings=crews");
    await screen.findByTestId("settings-section");
    expect(within(modal()!).queryAllByTestId(/^rail-locked-/)).toHaveLength(0);
    expect(within(modal()!).queryByTestId("settings-view-only")).toBeNull();
  });

  it("opens Settings for a billing-tagged field user on their billing pages", async () => {
    fx.user = { ...fx.user, activeRole: "field", accessRole: "field", activeTags: ["billing"] };
    const { loc } = mount("/dashboard/estimates");
    const trigger = screen.getByTestId("button-profile-menu");
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByTestId("menu-profile-settings"));
    await waitFor(() => expect(last(loc)).toBe("/dashboard/estimates?settings=documents"));
    const dialog = modal()!;
    expect(within(dialog).getByTestId("rail-documents")).toBeTruthy();
    expect(within(dialog).getByTestId("rail-email-wording")).toBeTruthy();
    expect(within(dialog).getByTestId("rail-qbo-customers")).toBeTruthy();
    expect(within(dialog).queryByTestId("rail-crews")).toBeNull();
    expect((await within(dialog).findByTestId("settings-section")).getAttribute("data-readonly")).toBe("true");
  });

  it("opens nothing for a field user", async () => {
    fx.user = { ...fx.user, activeRole: "field", accessRole: "field" };
    const { loc } = mount("/dashboard/estimates", "settings=company");
    await waitFor(() => expect(last(loc)).toBe("/dashboard/estimates"));
    expect(modal()).toBeNull();
    expect(screen.queryByTestId("nav-settings")).toBeNull();
    expect(screen.queryByTestId("menu-profile-settings")).toBeNull();
  });

  it("asks before leaving dirty Email wording; cancel stays, discard switches", async () => {
    const { loc } = mount("/dashboard/estimates", "settings=email-wording");
    const dialog = await waitFor(() => { const m = modal(); if (!m) throw new Error("closed"); return m; });
    const subject = await within(dialog).findByTestId("input-wording-subject", {}, { timeout: 10_000 });
    fireEvent.change(subject, { target: { value: "Changed subject" } });
    await waitFor(() => expect(unsavedGuard.isDirty()).toBe(true));

    fireEvent.click(within(dialog).getByTestId("rail-seasons"));
    const confirm = await screen.findByTestId("dialog-email-wording-confirm");
    expect(last(loc)).toBe("/dashboard/estimates?settings=email-wording");
    fireEvent.click(within(confirm).getByTestId("button-confirm-cancel"));
    await waitFor(() => expect(screen.queryByTestId("dialog-email-wording-confirm")).toBeNull());
    expect(last(loc)).toBe("/dashboard/estimates?settings=email-wording");
    expect((within(modal()!).getByTestId("input-wording-subject") as HTMLInputElement).value).toBe("Changed subject");

    fireEvent.click(within(modal()!).getByTestId("rail-seasons"));
    fireEvent.click(within(await screen.findByTestId("dialog-email-wording-confirm")).getByTestId("button-confirm-ok"));
    await waitFor(() => expect(last(loc)).toBe("/dashboard/estimates?settings=seasons"));
    expect(await screen.findByTestId("settings-section")).toHaveProperty("textContent", "seasons");
    expect(unsavedGuard.isDirty()).toBe(false);
    expect(fx.estimatesMounts).toBe(1);
  });

  it("asks before closing dirty Email wording; discard closes the modal", async () => {
    const { loc } = mount("/dashboard/estimates", "settings=email-wording");
    const subject = await screen.findByTestId("input-wording-subject", {}, { timeout: 10_000 });
    fireEvent.change(subject, { target: { value: "Changed subject" } });
    await waitFor(() => expect(unsavedGuard.isDirty()).toBe(true));
    await act(async () => { fireEvent.keyDown(modal()!, { key: "Escape" }); });
    const confirm = await screen.findByTestId("dialog-email-wording-confirm");
    expect(modal()).toBeTruthy();
    fireEvent.click(within(confirm).getByTestId("button-confirm-ok"));
    await waitFor(() => expect(modal()).toBeNull());
    expect(last(loc)).toBe("/dashboard/estimates");
  });

  it("asks before switching away from dirty Service calendar; leave switches, stay keeps the edit", async () => {
    const { loc } = mount("/dashboard/estimates", "settings=service-calendar");
    const name = await screen.findByTestId("input-name-cleanups-round-0", {}, { timeout: 10_000 });
    fireEvent.change(name, { target: { value: "Spring" } });
    await waitFor(() => expect(unsavedGuard.isDirty()).toBe(true));
    fireEvent.click(within(modal()!).getByTestId("rail-email-wording"));
    fireEvent.click(await screen.findByTestId("button-stay"));
    expect(last(loc)).toBe("/dashboard/estimates?settings=service-calendar");
    expect((screen.getByTestId("input-name-cleanups-round-0") as HTMLInputElement).value).toBe("Spring");
    fireEvent.click(within(modal()!).getByTestId("rail-email-wording"));
    fireEvent.click(await screen.findByTestId("button-leave"));
    await waitFor(() => expect(last(loc)).toBe("/dashboard/estimates?settings=email-wording"));
    expect(await within(modal()!).findByTestId("page-email-wording", {}, { timeout: 10_000 })).toBeTruthy();
    expect(fx.estimatesMounts).toBe(1);
  });
});
