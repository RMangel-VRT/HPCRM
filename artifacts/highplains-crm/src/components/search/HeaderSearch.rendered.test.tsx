// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { readFileSync } from "node:fs";
import i18n from "@/i18n";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { openSearch } from "@/lib/openSearch";
import { unsavedGuard } from "@/lib/unsavedGuard";

const fx = vi.hoisted(() => ({
  api: vi.fn(),
  user: {} as Record<string, unknown>,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user, isLoading: false }) }));
vi.mock("@/lib/queryClient", async original => ({
  ...await original<typeof import("@/lib/queryClient")>(),
  apiRequest: (...args: unknown[]) => fx.api(...args),
}));
import HeaderSearch from "./HeaderSearch";

const viewer = (role: string, tags: string[] = []) => ({ id: "u1", activeCompanyId: "co1", activeRole: role, accessRole: role, activeTags: tags, isSuperAdminBool: false });
const customer = { type: "customer", id: "c1", title: "Aspen Ridge HOA", subtitle: "Zed · (303) 555-0142", status: "active", href: "/dashboard/customers/c1", access: "full" };
const ticket = { type: "ticket", id: "t1", title: "Aspen sprinkler", subtitle: "Aspen Ridge HOA", status: "Waiting on parts", href: "/dashboard/tickets/t1" };
const contract = { type: "contract", id: "a1", title: "Aspen Ridge HOA", subtitle: "2026–27", status: "active", line: "landscape", href: "/dashboard/contracts/a1" };
const previewBody = {
  id: "c1", access: "full", name: "Aspen Ridge HOA", address: "1 Main, Parker, CO 80134", isParent: false,
  contact: { name: "Zed", phone: "(303) 555-0142", manager: false }, gateCode: null, openTickets: 2,
  lastContact: null, unavailable: ["contract"],
};
let groups: unknown[] = [], recent: unknown[] = [], preview: unknown = previewBody;
let searchImpl: ((url: URL) => Promise<unknown>) | null = null;

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});
beforeEach(async () => {
  await i18n.changeLanguage("en");
  localStorage.clear();
  fx.user = viewer("admin");
  window.innerWidth = 1280;
  Object.defineProperty(window, "matchMedia", { writable: true, value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  groups = [{ type: "customer", hasMore: true, items: [customer] }, { type: "ticket", hasMore: false, items: [ticket] }, { type: "contract", hasMore: false, items: [contract] }];
  recent = []; preview = previewBody; searchImpl = null;
  fx.api.mockImplementation(async (_method: string, url: string) => {
    const parsed = new URL(url, "http://localhost");
    const body = parsed.pathname === "/api/search" ? (searchImpl ? await searchImpl(parsed) : { groups })
      : parsed.pathname === "/api/search/recent" ? { items: recent }
      : parsed.pathname.startsWith("/api/search/customers/") ? preview
      : { enabled: false };
    return { json: async () => body };
  });
});
afterEach(() => { cleanup(); unsavedGuard.setDirty(false); fx.api.mockReset(); vi.unstubAllGlobals(); });

function mount(extra?: React.ReactNode, path = "/dashboard") {
  const loc = memoryLocation({ path, record: true });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Router hook={loc.hook}><HeaderSearch />{extra}</Router></QueryClientProvider>);
  return loc;
}
const input = () => screen.getByTestId("input-header-search") as HTMLInputElement;
const openWindow = async () => { await userEvent.click(screen.getByTestId("button-header-search")); await screen.findByTestId("dialog-search"); };
const searches = () => fx.api.mock.calls.map(c => String(c[1])).filter(u => u.startsWith("/api/search?"));

describe("opening search", () => {
  it.each([["⌘K", { metaKey: true }], ["Ctrl+K", { ctrlKey: true }]])("%s opens and closes it, even while typing in a field", async (_name, keys) => {
    mount(<input aria-label="field" />);
    const field = screen.getByLabelText("field");
    field.focus();
    // false means the browser's own action was prevented.
    expect(fireEvent.keyDown(field, { key: "k", ...keys })).toBe(false);
    await screen.findByTestId("dialog-search");
    expect(document.activeElement).toBe(input());
    expect(fireEvent.keyDown(input(), { key: "k", ...keys })).toBe(false);
    await waitFor(() => expect(screen.queryByTestId("dialog-search")).toBeNull());
    expect(document.activeElement).toBe(field);
  });
  it("does nothing over another open dialog", () => {
    mount(<Dialog open><DialogContent aria-describedby={undefined}><DialogTitle>Settings</DialogTitle></DialogContent></Dialog>);
    expect(fireEvent.keyDown(document.body, { key: "k", ctrlKey: true })).toBe(true);
    expect(screen.queryByTestId("dialog-search")).toBeNull();
  });
  it("closes on Escape, returns focus, and opens from the dashboard's button", async () => {
    mount();
    const button = screen.getByTestId("button-header-search-icon");
    await userEvent.click(button);
    await screen.findByTestId("dialog-search");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("dialog-search")).toBeNull());
    expect(document.activeElement).toBe(button);
    openSearch();
    await screen.findByTestId("dialog-search");
    const band = readFileSync("src/components/dashboard/CommandBand.tsx", "utf8");
    expect(band).toContain("onClick={openSearch}");
  });
  it.each([["a super admin", { isSuperAdminBool: true }], ["no active company", { activeCompanyId: "" }]])("is absent for %s", (_name, change) => {
    fx.user = { ...viewer("admin"), ...change };
    mount();
    expect(screen.queryByTestId("button-header-search")).toBeNull();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(screen.queryByTestId("dialog-search")).toBeNull();
  });
  it("sits between the breadcrumbs and the bell", () => {
    const header = /<header[\s\S]*?<\/header>/.exec(readFileSync("src/App.tsx", "utf8"))![0];
    expect(header).toMatch(/<AppBreadcrumb \/>[\s\S]*<HeaderSearch \/>[\s\S]*<NotificationsDropdown \/>\s*<TopbarMenus \/>/);
    expect(readFileSync("src/components/nav/TopbarMenus.tsx", "utf8")).not.toContain("button-topbar-tools");
  });
});

describe("before typing", () => {
  it("shows recently opened, then tools, and offers only the viewer's types", async () => {
    localStorage.setItem("recentItems:co1", JSON.stringify([{ type: "customer", id: "c1" }]));
    recent = [customer];
    mount(); await openWindow();
    await screen.findByTestId("search-group-recent");
    expect(fx.api.mock.calls.some(c => c[1] === "/api/search/recent?items=customer%3Ac1")).toBe(true);
    expect(screen.getAllByTestId(/^search-group-/).map(n => n.dataset.testid)).toEqual(["search-group-recent", "search-group-tools"]);
    for (const tool of ["/dashboard/tools/visual-scope", "/dashboard/estimates/catalogs/plants", "/dashboard/tools/crew-worksheets", "/dashboard/snow/new"]) {
      expect(screen.getByTestId(`search-item-page:${tool}`)).toBeTruthy();
    }
    expect(screen.getAllByTestId(/^filter-search-/).map(n => n.textContent)).toEqual(["All", "Customers", "Tickets", "Contracts", "Estimates", "Pages"]);
    expect(searches()).toEqual([]);
  });
  it.each([
    ["field_manager", [], ["All", "Customers", "Tickets", "Pages"], ["/dashboard/tools/crew-worksheets"]],
    ["shop_manager", [], ["All", "Tickets", "Pages"], ["/dashboard/tools/crew-worksheets"]],
  ])("%s gets its own filters and tools", async (role, tags, labels, tools) => {
    fx.user = viewer(role, tags);
    mount(); await openWindow();
    expect(screen.getAllByTestId(/^filter-search-/).map(n => n.textContent)).toEqual(labels);
    expect(within(screen.getByTestId("search-group-tools")).getAllByTestId(/^search-item-/).map(n => n.dataset.testid)).toEqual(tools.map(h => `search-item-page:${h}`));
  });
  it("still works when browser storage is unavailable", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    mount(); await openWindow();
    expect(screen.getByTestId("search-group-tools")).toBeTruthy();
    get.mockRestore();
  });
});

describe("results", () => {
  it("groups results with pages last, marks the text, translates statuses and offers See all", async () => {
    mount(); await openWindow();
    await userEvent.type(input(), "aspen");
    await screen.findByTestId("search-item-customer:c1");
    expect(searches()).toEqual(["/api/search?q=aspen"]);
    expect(within(screen.getByTestId("search-item-customer:c1")).getByText("Aspen", { selector: "mark" })).toBeTruthy();
    expect(screen.getByTestId("search-item-ticket:t1").textContent).toContain("Waiting on parts");
    expect(screen.getByTestId("search-item-contract:a1").textContent).toContain("2026–27 · Landscape");
    expect(screen.getByTestId("search-item-contract:a1").textContent).toContain("Active");
    await userEvent.click(screen.getByTestId("search-see-all-customer"));
    await waitFor(() => expect(searches().at(-1)).toBe("/api/search?q=aspen&type=customer"));
    await userEvent.click(screen.getByTestId("filter-search-page"));
    await userEvent.clear(input()); await userEvent.type(input(), "visual");
    expect(screen.getByTestId("search-item-page:/dashboard/tools/visual-scope")).toBeTruthy();
    expect(searches()).toHaveLength(2);
  });
  it("never shows an older query's results, and keeps failure apart from no matches", async () => {
    mount(); await openWindow();
    await userEvent.type(input(), "aspen");
    await screen.findByTestId("search-item-customer:c1");
    let finish!: (value: unknown) => void;
    searchImpl = () => new Promise(resolve => { finish = resolve; });
    await userEvent.type(input(), "x");
    expect(screen.queryByTestId("search-item-customer:c1")).toBeNull();
    expect(screen.getByTestId("search-loading")).toBeTruthy();
    await waitFor(() => expect(searches().at(-1)).toBe("/api/search?q=aspenx"));
    finish({ groups: [] });
    expect((await screen.findByTestId("search-empty")).textContent).toBe("No matches. Try a phone number, street or invoice number.");
    searchImpl = () => Promise.reject(new Error("500"));
    await userEvent.type(input(), "y");
    await screen.findByTestId("search-failed");
    expect(screen.queryByTestId("search-empty")).toBeNull();
    searchImpl = null;
    await userEvent.click(screen.getByTestId("button-search-retry"));
    await screen.findByTestId("search-item-customer:c1");
  });
  it("cancels the request for an older query", async () => {
    mount(); await openWindow();
    searchImpl = () => new Promise(() => {});
    await userEvent.type(input(), "as");
    await waitFor(() => expect(searches()).toHaveLength(1));
    const signal = fx.api.mock.calls.find(c => String(c[1]) === "/api/search?q=as")![3].signal as AbortSignal;
    await userEvent.type(input(), "p");
    await waitFor(() => expect(signal.aborted).toBe(true));
  });
  it("previews the highlighted customer and marks empty and failed fields differently", async () => {
    const loc = mount(); await openWindow();
    await userEvent.type(input(), "5550142");
    const panel = await screen.findByTestId("preview-customer");
    expect(within(panel).getByRole("link").getAttribute("href")).toBe("tel:3035550142");
    expect(screen.getByTestId("preview-gate").textContent).toContain("None");
    expect(screen.getByTestId("preview-contract").textContent).toContain("Couldn't load");
    expect(screen.getByTestId("preview-tickets").textContent).toContain("2");
    expect(screen.getByTestId("preview-last-contact").textContent).toContain("None");
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
    fireEvent.click(screen.getByTestId("button-copy-phone"));
    await waitFor(() => expect(copy).toHaveBeenCalledWith("(303) 555-0142"));
    await userEvent.click(screen.getByTestId("button-preview-log-call"));
    expect(loc.history.at(-1)).toBe("/dashboard/customers/c1?log=1");
  });
  it.each([["button-preview-open", "/dashboard/customers/c1"], ["button-preview-new-ticket", "/dashboard/tickets/new?customerId=c1"]])("%s goes to %s", async (button, href) => {
    const loc = mount(); await openWindow();
    await userEvent.type(input(), "aspen");
    await userEvent.click(await screen.findByTestId(button));
    expect(loc.history.at(-1)).toBe(href);
  });
  it("moves with the arrows and opens with Enter", async () => {
    const loc = mount(); await openWindow();
    await userEvent.type(input(), "aspen");
    await screen.findByTestId("search-item-customer:c1");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await waitFor(() => expect(screen.getByTestId("search-item-ticket:t1").getAttribute("aria-selected")).toBe("true"));
    expect((await screen.findByTestId("preview-record")).textContent).toContain("Aspen sprinkler");
    await userEvent.keyboard("{Enter}");
    expect(loc.history.at(-1)).toBe("/dashboard/tickets/t1");
    await waitFor(() => expect(screen.queryByTestId("dialog-search")).toBeNull());
  });
  it("asks before leaving unsaved work", async () => {
    const loc = mount(undefined, "/dashboard/customers/c9/edit"); await openWindow();
    await userEvent.type(input(), "aspen");
    unsavedGuard.setDirty(true);
    await userEvent.click(await screen.findByTestId("search-item-ticket:t1"));
    expect(unsavedGuard.getPending()).toBe("/dashboard/tickets/t1");
    expect(loc.history).toEqual(["/dashboard/customers/c9/edit"]);
  });
  it("shows a map-only viewer name, address and Open map", async () => {
    fx.user = viewer("mapping");
    const mapped = { ...customer, subtitle: "1 Main", access: "map", href: "/dashboard/maps?customerId=c1" };
    groups = [{ type: "customer", hasMore: false, items: [mapped] }];
    preview = { id: "c1", access: "map", name: "Aspen Ridge HOA", address: "1 Main" };
    const loc = mount(); await openWindow();
    await userEvent.type(input(), "aspen");
    const panel = await screen.findByTestId("preview-customer");
    expect(panel.querySelector("dl")).toBeNull();
    expect(within(panel).getAllByRole("button")).toHaveLength(1);
    await userEvent.click(screen.getByTestId("button-preview-open-map"));
    expect(loc.history.at(-1)).toBe("/dashboard/maps?customerId=c1");
  });
  it("on a phone shows the customer first, with Back keeping the results; other results open", async () => {
    window.innerWidth = 390;
    const loc = mount(); await openWindow();
    expect(screen.queryByTestId("search-preview")).toBeNull();
    await userEvent.type(input(), "aspen");
    const row = await screen.findByTestId("search-item-customer:c1");
    await userEvent.click(row);
    await screen.findByTestId("preview-customer");
    await userEvent.click(screen.getByTestId("button-preview-back"));
    expect(screen.getByTestId("search-item-customer:c1")).toBe(row);
    await userEvent.click(screen.getByTestId("search-item-ticket:t1"));
    expect(loc.history.at(-1)).toBe("/dashboard/tickets/t1");
  });
  it("is fully translated into Spanish", async () => {
    await i18n.changeLanguage("es");
    mount(); await openWindow();
    await userEvent.type(input(), "aspen");
    await screen.findByTestId("preview-customer");
    const text = screen.getByTestId("dialog-search").textContent!;
    expect(text).toContain("Código del portón");
    expect(text).toContain("No se pudo cargar");
    expect(text).not.toMatch(/headerBar|rfpContracts|contractAttention|topbar\.|nav\./);
  });
});
