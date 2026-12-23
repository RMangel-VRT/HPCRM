// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { readFileSync } from "node:fs";
import i18n from "@/i18n";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BreadcrumbsProvider, useSetBreadcrumbs } from "@/hooks/use-breadcrumbs";
import type { NavRole, NavUser } from "@/components/nav/navConfig";
import type { Notification } from "@/lib/notifications";

const fx = vi.hoisted(() => ({
  api: vi.fn(),
  user: { id: "u1", name: "Mike", activeCompanyId: "co1", activeRole: "admin", accessRole: "admin", activeTags: [] as string[], isSuperAdminBool: false },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user, isLoading: false }) }));
vi.mock("@/lib/queryClient", async original => ({
  ...await original<typeof import("@/lib/queryClient")>(),
  apiRequest: (...args: unknown[]) => fx.api(...args),
}));
import AppBreadcrumb from "./AppBreadcrumb";
import NotificationsDropdown from "./NotificationsDropdown";
import TopbarMenus, { customerIdFromLocation, withCustomer } from "./nav/TopbarMenus";
import { pageNameKey } from "@/lib/pageName";

const row = (id: string, type: string, isRead = false): Notification => ({
  id, type, ticketId: `t-${id}`, message: `Message ${id}`, isRead, createdAt: "2026-12-20T12:00:00Z",
});
let rows: Notification[] = [];

beforeAll(() => {
  // Radix menus measure and capture pointers; jsdom lacks these.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(async () => {
  await i18n.changeLanguage("en");
  fx.user = { id: "u1", name: "Mike", activeCompanyId: "co1", activeRole: "admin", accessRole: "admin", activeTags: [], isSuperAdminBool: false };
  rows = [row("m1", "mentioned"), row("o1", "overdue"), row("c1", "completed"), row("c2", "due_tomorrow"), row("r1", "completed", true)];
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  fx.api.mockImplementation(async (method: string, url: string) => {
    const parsed = new URL(url, "http://localhost");
    if (method === "GET" && parsed.pathname.startsWith("/api/customers/")) {
      return { json: async () => ({ id: "cust-1", name: "Aspen Ridge HOA" }) };
    }
    const matches = (n: Notification) => parsed.searchParams.has("type")
      ? n.type === parsed.searchParams.get("type")
      : !parsed.searchParams.has("exclude") || n.type !== parsed.searchParams.get("exclude");
    if (method === "GET") {
      const filtered = rows.filter(matches);
      return { json: async () => structuredClone(parsed.pathname.endsWith("unread-count") ? { count: filtered.filter(n => !n.isRead).length } : filtered) };
    }
    rows = rows.map(n => url.includes(`/${n.id}/`) ? { ...n, isRead: true } : n);
    return { json: async () => ({}) };
  });
});
afterEach(() => { cleanup(); fx.api.mockReset(); vi.unstubAllGlobals(); });

function mount(content: React.ReactNode, path = "/dashboard") {
  const loc = memoryLocation({ path, record: true });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><Router hook={loc.hook}><TooltipProvider><BreadcrumbsProvider>{content}</BreadcrumbsProvider></TooltipProvider></Router></QueryClientProvider>);
  return { loc, client };
}

describe("page name in the bar", () => {
  const admin: NavUser = { activeRole: "admin" };
  it.each([
    ["/dashboard", "nav.dashboard"],
    ["/dashboard/tickets/abc", "nav.tickets"],
    ["/dashboard/estimates/builder/e1", "nav.projectCenter"],
    ["/dashboard/settings/crews", "nav.settings"],
    ["/dashboard/customers/map", "nav.maps"],
    ["/dashboard/tools/visual-scope/d1", "topbar.visualScope"],
    ["/dashboard/tools/crew-worksheets", "topbar.crewWorksheets"],
    ["/dashboard/notifications", "nav.notifications"],
    ["/dashboard/equipment-tickets/x", "nav.equipment"],
    ["/dashboard/something-new", "nav.dashboard"],
  ])("names %s from the navigation or section default", (path, key) => {
    expect(pageNameKey(path, admin)).toBe(key);
  });
  it("uses only sidebar items the viewer can see, then the section default", () => {
    // Field roles have no Settings item but can still land on the notifications page.
    expect(pageNameKey("/dashboard/notifications", { activeRole: "field" as NavRole })).toBe("nav.notifications");
    expect(pageNameKey("/dashboard/tickets/abc", null)).toBe("nav.dashboard");
  });
  it("shows the page name when the page publishes no breadcrumbs", () => {
    mount(<AppBreadcrumb />, "/dashboard/tickets/my");
    expect(screen.getByTestId("text-header-page-name").textContent).toBe("Tickets");
  });
  it("shows published breadcrumbs unchanged, with only the current page on phones", async () => {
    function Page() {
      useSetBreadcrumbs([{ label: "Project Center", href: "/dashboard/projects" }, { label: "Requests", href: "/dashboard/projects/requests" }, { label: "Patio rebuild" }]);
      return null;
    }
    mount(<><AppBreadcrumb /><Page /></>, "/dashboard/projects/requests/t1");
    const crumbs = await screen.findByTestId("header-breadcrumbs");
    expect(screen.queryByTestId("text-header-page-name")).toBeNull();
    expect(within(crumbs).getByText("Project Center").getAttribute("href")).toBe("/dashboard/projects");
    expect(within(crumbs).getByText("Requests").getAttribute("href")).toBe("/dashboard/projects/requests");
    expect(within(crumbs).getByText("Patio rebuild").getAttribute("aria-current")).toBe("page");
    expect(within(crumbs).getByText("Project Center").closest("li")?.className).toContain("hidden sm:inline-flex");
    expect(within(crumbs).getByText("Patio rebuild").closest("li")?.className).not.toContain("hidden");
  });
  it("renders a single header row with breadcrumbs inside it", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    const header = /<header[\s\S]*?<\/header>/.exec(app)![0];
    expect(header).toContain("<AppBreadcrumb />");
    expect(app.match(/<AppBreadcrumb \/>/g)).toHaveLength(1);
  });
});

describe("combined bell", () => {
  it("splits unread items into Needs you and Updates with matching counts and no pulse", async () => {
    mount(<NotificationsDropdown />);
    const bell = screen.getByTestId("button-notifications");
    await waitFor(() => expect(screen.getByTestId("badge-unread-count").textContent).toBe("4"));
    expect(bell.className).not.toContain("animate-pulse");
    await userEvent.click(bell);
    expect(await screen.findByTestId("count-bell-needs")).toHaveProperty("textContent", "2");
    expect(screen.getByTestId("count-bell-updates").textContent).toBe("2");
    expect(screen.getByTestId("mention-row-m1")).toBeTruthy();
    expect(screen.getByTestId("notification-item-o1")).toBeTruthy();
    expect(screen.queryByTestId("notification-item-c1")).toBeNull();
    await userEvent.click(screen.getByTestId("tab-bell-updates"));
    expect(screen.getByTestId("tab-bell-updates").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("notification-item-c1")).toBeTruthy();
    expect(screen.getByTestId("notification-item-c2")).toBeTruthy();
    expect(screen.queryByTestId("notification-item-r1")).toBeNull();
    expect(screen.getByTestId("link-view-all-notifications").getAttribute("href")).toBe("/dashboard/notifications");
    expect(screen.getByTestId("link-view-all-mentions").getAttribute("href")).toBe("/dashboard/mentions");
  });
  it("clears one item through the existing read endpoint and updates the counts", async () => {
    mount(<NotificationsDropdown />);
    await waitFor(() => expect(screen.getByTestId("badge-unread-count").textContent).toBe("4"));
    await userEvent.click(screen.getByTestId("button-notifications"));
    await userEvent.click(await screen.findByTestId("button-clear-o1"));
    await waitFor(() => expect(screen.queryByTestId("notification-item-o1")).toBeNull());
    expect(fx.api.mock.calls.filter(c => c[0] === "PATCH").map(c => c[1])).toEqual(["/api/notifications/o1/read"]);
    expect(screen.getByTestId("count-bell-needs").textContent).toBe("1");
    expect(screen.getByTestId("badge-unread-count").textContent).toBe("3");
    await userEvent.click(screen.getByTestId("button-clear-m1"));
    await waitFor(() => expect(screen.queryByTestId("mention-row-m1")).toBeNull());
    expect(screen.queryByTestId("count-bell-needs")).toBeNull();
    expect(screen.getByTestId("text-bell-empty").textContent).toBe("Nothing needs you right now.");
    expect(screen.getByTestId("badge-unread-count").className).not.toContain("destructive");
  });
  it("clears all updates without touching Needs you", async () => {
    mount(<NotificationsDropdown />);
    await waitFor(() => expect(screen.getByTestId("badge-unread-count").textContent).toBe("4"));
    await userEvent.click(screen.getByTestId("button-notifications"));
    await userEvent.click(screen.getByTestId("tab-bell-updates"));
    await userEvent.click(screen.getByTestId("button-clear-all-updates"));
    await waitFor(() => expect(screen.getByTestId("text-bell-empty").textContent).toBe("No new updates."));
    expect(fx.api.mock.calls.filter(c => c[0] === "PATCH").map(c => c[1]).sort())
      .toEqual(["/api/notifications/c1/read", "/api/notifications/c2/read"]);
    expect(fx.api.mock.calls.some(c => String(c[1]).includes("read-all"))).toBe(false);
    expect(screen.getByTestId("count-bell-needs").textContent).toBe("2");
  });
  it("has Spanish text for the new labels", async () => {
    await i18n.changeLanguage("es");
    mount(<NotificationsDropdown />);
    await waitFor(() => expect(screen.getByTestId("badge-unread-count").textContent).toBe("4"));
    expect(screen.getByTestId("button-notifications").getAttribute("aria-label")).toBe("Notificaciones, 4 sin leer");
    await userEvent.click(screen.getByTestId("button-notifications"));
    expect(screen.getByTestId("tab-bell-needs").textContent).toContain("Te necesita");
    expect(screen.getByTestId("tab-bell-updates").textContent).toContain("Novedades");
    expect(screen.getByTestId("text-notification-type-o1").textContent).toBe("Vencido");
  });
});

describe("New with the current customer", () => {
  it("parses customer pages and adds the customer to New links", () => {
    expect(customerIdFromLocation("/dashboard/customers/cust-1")).toBe("cust-1");
    expect(customerIdFromLocation("/dashboard/customers/cust-1/billing")).toBe("cust-1");
    for (const path of ["/dashboard/customers", "/dashboard/customers/map", "/dashboard/customers/new", "/dashboard/customers/by-qb/9", "/dashboard/tickets/x"]) {
      expect(customerIdFromLocation(path)).toBeNull();
    }
    expect(withCustomer("/dashboard/tickets/new?workType=contract", "c 1")).toBe("/dashboard/tickets/new?workType=contract&customerId=c%201");
    expect(withCustomer("/dashboard/contracts/new", "c1")).toBe("/dashboard/contracts/new?customerId=c1");
    expect(withCustomer("/dashboard/contracts/new", null)).toBe("/dashboard/contracts/new");
  });
  const hrefs = () => ({
    contract: screen.getByTestId("menu-new-task-contract").getAttribute("href"),
    extra: screen.getByTestId("menu-new-task-extra-work").getAttribute("href"),
    todo: screen.getByTestId("menu-new-task-todo").getAttribute("href"),
    request: screen.getByTestId("menu-new-estimate-request").getAttribute("href"),
    contractNew: screen.getByTestId("menu-new-contract").getAttribute("href"),
    more: screen.getByTestId("menu-new-more").getAttribute("href"),
  });
  async function openNew() {
    await userEvent.click(screen.getByTestId("button-topbar-new"));
    await userEvent.click(await screen.findByTestId("menu-new-task"));
  }
  it("starts every item with the customer on a customer page, and the chip removes it", async () => {
    mount(<TopbarMenus />, "/dashboard/customers/cust-1");
    await waitFor(() => expect(fx.api.mock.calls.some(c => c[1] === "/api/customers/cust-1")).toBe(true));
    await openNew();
    expect((await screen.findByTestId("text-new-customer-name")).textContent).toBe("Aspen Ridge HOA");
    expect(hrefs()).toEqual({
      contract: "/dashboard/tickets/new?workType=contract&customerId=cust-1",
      extra: "/dashboard/tickets/new?workType=extra_work&customerId=cust-1",
      todo: "/dashboard/tickets/new?workType=admin&customerId=cust-1",
      request: "/dashboard/projects/requests/new?customerId=cust-1",
      contractNew: "/dashboard/contracts/new?customerId=cust-1",
      more: "/dashboard/tickets/new?customerId=cust-1",
    });
    expect(screen.getByTestId("chip-new-customer").getAttribute("aria-label")).toBe("Remove Aspen Ridge HOA from new items");
    await userEvent.click(screen.getByTestId("chip-new-customer"));
    expect(screen.queryByTestId("chip-new-customer")).toBeNull();
    expect(hrefs()).toEqual({
      contract: "/dashboard/tickets/new?workType=contract",
      extra: "/dashboard/tickets/new?workType=extra_work",
      todo: "/dashboard/tickets/new?workType=admin",
      request: "/dashboard/projects/requests/new",
      contractNew: "/dashboard/contracts/new",
      more: "/dashboard/tickets/new",
    });
  });
  it("opens blank on other pages and fetches no customer", async () => {
    mount(<TopbarMenus />, "/dashboard/tickets/my");
    await openNew();
    expect(screen.queryByTestId("chip-new-customer")).toBeNull();
    expect(hrefs().more).toBe("/dashboard/tickets/new");
    expect(fx.api.mock.calls.some(c => String(c[1]).startsWith("/api/customers"))).toBe(false);
  });
  it.each(["field_manager", "crew_supervisor", "mapping"])("stays hidden for %s", role => {
    fx.user = { ...fx.user, activeRole: role, accessRole: role };
    mount(<TopbarMenus />, "/dashboard/customers/cust-1");
    expect(screen.queryByTestId("button-topbar-new")).toBeNull();
    expect(fx.api).not.toHaveBeenCalled();
  });
});
