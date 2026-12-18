// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";

const fx = vi.hoisted(() => ({ types: [] as any[], statuses: [] as any[], tickets: [] as any[] }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({
  user: { id: "u", activeCompanyId: "c", activeRole: "admin", accessRole: "admin", activeTags: [] },
}) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("@tanstack/react-query", async original => ({
  ...await original<typeof import("@tanstack/react-query")>(),
  useQuery: ({ queryKey: [key] }: any) => ({
    data: key === "/api/tickets" || key === "/api/tickets/my" ? fx.tickets
      : key === "/api/ticket-types" ? fx.types
      : key === "/api/ticket-type-statuses" || key === "/api/ticket-type-statuses-all" ? fx.statuses
      : undefined,
    isLoading: false, isFetching: false, refetch: vi.fn(),
  }),
}));
import TicketsList from "./TicketsList";
import MyTickets from "./MyTickets";

beforeAll(() => {
  // Radix Select needs these in jsdom.
  Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
});

const ticket = (id: string, type: string, status: string, o: Record<string, unknown> = {}) => ({
  id, ticketTypeId: type, currentStatusId: status, title: `Work ${id}`, priority: "normal", assignedToId: "u",
  workType: "extra_work", completedAt: null, ...o,
});
beforeEach(() => {
  window.history.replaceState(null, "", "/");
  sessionStorage.clear();
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  fx.types = [
    { id: "est", name: "Estimate Request", typeKey: "estimate_request" },
    { id: "proj", name: "Project", typeKey: "project" },
    { id: "todo", name: "To-Do", typeKey: "todo" },
    { id: "task", name: "Task", typeKey: "task" },
  ];
  fx.statuses = [
    { id: "s-new", ticketTypeId: "est", statusKey: "new", name: "New", displayOrder: 1 },
    { id: "s-rts", ticketTypeId: "est", statusKey: "ready_to_schedule", name: "Ready to schedule", displayOrder: 6 },
    { id: "s-todo", ticketTypeId: "todo", statusKey: null, name: "Open", displayOrder: 1 },
    { id: "s-task", ticketTypeId: "task", statusKey: null, name: "Open", displayOrder: 1 },
  ];
  fx.tickets = [
    ticket("request", "est", "s-new", { workType: "estimate_request" }),
    ticket("approved", "est", "s-rts", { workType: "estimate_request" }),
    ticket("todo", "todo", "s-todo", { workType: "shop_todo" }),
    ticket("contract", "task", "s-task", { workType: "contract" }),
  ];
});
afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await i18n.changeLanguage("en"); });

function mount(mine: boolean) {
  const location = memoryLocation({ path: mine ? "/dashboard/tickets/my" : "/dashboard/tickets" });
  return render(<QueryClientProvider client={new QueryClient()}>
    <TooltipProvider><Router hook={location.hook} searchHook={location.searchHook}>
      {mine ? <MyTickets /> : <TicketsList />}
    </Router></TooltipProvider>
  </QueryClientProvider>);
}
const shown = (id: string) => screen.queryAllByText(`Work ${id}`).length > 0;

describe("All tickets without Estimate Request tickets", () => {
  it("shows only the To-Do and the Contract task, with matching counts and selection", () => {
    mount(false);
    expect(["request", "approved", "todo", "contract"].map(shown)).toEqual([false, false, true, true]);
    expect(screen.getByTestId("button-toggle-open-section").textContent).toContain("Open (2)");
    fireEvent.click(screen.getByTestId("button-enter-select-mode"));
    fireEvent.click(screen.getByTestId("button-select-all"));
    expect(screen.getByTestId("text-selected-count").textContent).toBe("2 / 100 selected");
  });

  it("completed paging never counts estimate requests", () => {
    fx.tickets.push(
      ticket("done-request", "est", "s-new", { completedAt: "2026-12-01T12:00:00Z" }),
      ticket("done-task", "task", "s-task", { completedAt: "2026-12-01T12:00:00Z" }),
    );
    mount(false);
    expect(screen.getByTestId("button-toggle-completed-section").textContent).toContain("Completed (1)");
  });

  it("drops the Estimate Request work type and the Estimate Request and Project pills", async () => {
    mount(false);
    expect(screen.queryByTestId("pill-type-est")).toBeNull();
    expect(screen.queryByTestId("pill-type-proj")).toBeNull();
    expect(screen.getByTestId("pill-type-todo")).toBeTruthy();
    expect(screen.getByTestId("pill-type-task")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-toggle-filters"));
    fireEvent.keyDown(screen.getByTestId("select-worktype-filter"), { key: "ArrowDown" });
    expect(await screen.findByRole("option", { name: "Contract" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Shop To-Do" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Estimate Request" })).toBeNull();
  });

  it.each([["en", "Estimate requests and projects live in the Project Center", "Project Center"],
    ["es", "Las solicitudes de estimado y los proyectos están en el Centro de proyectos", "Centro de proyectos"]])(
    "points to the Project Center in %s", async (lang, line, link) => {
      await i18n.changeLanguage(lang);
      mount(false);
      expect(screen.getByTestId("text-project-center-note").textContent).toBe(line);
      expect(screen.getByTestId("link-project-center").textContent).toBe(link);
      expect(screen.getByTestId("link-project-center").getAttribute("href")).toBe("/dashboard/projects");
    });
});

describe("My Tickets is unchanged", () => {
  it("still shows all four tickets and no Project Center note", () => {
    mount(true);
    expect(["request", "approved", "todo", "contract"].map(shown)).toEqual([true, true, true, true]);
    expect(screen.queryByTestId("text-project-center-note")).toBeNull();
  });
});
