// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import PropertyDetail from "./PropertyDetail";

const fx = vi.hoisted(() => ({ role: "admin", checklist: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { accessRole: fx.role } }) }));
vi.mock("wouter", async () => ({
  ...await vi.importActual<typeof import("wouter")>("wouter"),
  useRoute: () => [true, { id: "placeholder-property" }],
}));
vi.mock("@/components/ServiceChecklistPanel", () => ({
  default: (props: unknown) => { fx.checklist(props); return <div data-testid="checklist-fixture" />; },
}));
beforeEach(() => { fx.role = "admin"; fx.checklist.mockClear(); });
afterEach(cleanup);

describe("property tabs after retiring Communications", () => {
  it.each(["admin", "office"])("keeps Overview and Service Checklist for %s with no Communications tab", role => {
    fx.role = role;
    render(<PropertyDetail />);
    expect(screen.getAllByRole("tab").map(tab => tab.getAttribute("data-testid"))).toEqual([
      "tab-property-overview", "tab-property-service-checklist",
    ]);
    expect(screen.getByTestId("tab-property-overview").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("1234 River Road, Riverside, CA 92501")).toBeTruthy();
    expect(screen.queryByTestId("tab-property-communications")).toBeNull();
    expect(screen.queryByText("Communications")).toBeNull();
    expect(screen.queryByTestId("section-customer-conversations")).toBeNull();
    fireEvent.mouseDown(screen.getByTestId("tab-property-service-checklist"), { button: 0, ctrlKey: false });
    expect(screen.getByTestId("checklist-fixture")).toBeTruthy();
    expect(fx.checklist).toHaveBeenLastCalledWith({ context: { type: "property", propertyId: "placeholder-property" } });
    fireEvent.mouseDown(screen.getByTestId("tab-property-overview"), { button: 0, ctrlKey: false });
    expect(screen.getByText("1234 River Road, Riverside, CA 92501")).toBeTruthy();
    expect(screen.queryByTestId("checklist-fixture")).toBeNull();
  });

  it.each(["account_manager", "crew_supervisor", "crew"])("keeps the existing Overview-only access for %s", role => {
    fx.role = role;
    render(<PropertyDetail />);
    expect(screen.getAllByRole("tab").map(tab => tab.getAttribute("data-testid"))).toEqual(["tab-property-overview"]);
    expect(screen.queryByTestId("tab-property-communications")).toBeNull();
    expect(fx.checklist).not.toHaveBeenCalled();
  });
});
