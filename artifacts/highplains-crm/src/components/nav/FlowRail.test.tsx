// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { FlowRail } from "./FlowRail";
import { projectCenterSteps, projectCenterToolGroups } from "./projectCenterRail";
import i18n from "@/i18n";
import "@/test/domMatchers";
import type { ProjectRailCountsDto } from "@shared/schema";

let narrow = false;
beforeEach(() => {
  narrow = false;
  void i18n.changeLanguage("en");
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: narrow, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const t = (k: string) => i18n.t(k);
const COUNTS: ProjectRailCountsDto = { all: 9, requests: 3, estimates: 7, readyToSchedule: 2, scheduled: 4, inProgress: 5, needsBilling: 6, closed: 8 };

function renderRail(activeKey: string, counts: Partial<ProjectRailCountsDto> | undefined = COUNTS) {
  const { hook } = memoryLocation({ path: "/dashboard/projects" });
  return render(
    <Router hook={hook}>
      <FlowRail
        title="Project Center"
        ariaLabel="Project Center navigation"
        activeKey={activeKey}
        all={{ key: "all", label: "All projects", href: "/dashboard/projects" }}
        flowLabel="The project flow"
        steps={projectCenterSteps(t, counts)}
        toolGroups={projectCenterToolGroups(t)}
      />
    </Router>,
  );
}

describe("FlowRail", () => {
  it("fills the Work step when one of its subs is active, and marks only the sub as the current page", () => {
    renderRail("scheduled");
    expect(screen.getByTestId("flow-step-work")).toHaveAttribute("data-current", "true");
    expect(screen.getByTestId("flow-step-needs_billing")).not.toHaveAttribute("data-current");
    expect(screen.getByTestId("flow-scheduled")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("flow-work")).not.toHaveAttribute("aria-current");
    expect(screen.getByTestId("flow-all")).not.toHaveAttribute("aria-current");
  });

  it("marks All projects current on the all view", () => {
    renderRail("all");
    expect(screen.getByTestId("flow-all")).toHaveAttribute("aria-current", "page");
    expect(screen.queryAllByRole("link", { current: "page" })).toHaveLength(1);
  });

  it("shows counts only on Requests, Ready to schedule and Needs Billing", () => {
    renderRail("all");
    const counts = screen.getAllByTestId("flow-count").map(c => c.textContent);
    expect(counts).toEqual(["3", "2", "6"]);
    expect(within(screen.getByTestId("flow-requests")).getByTestId("flow-count")).toHaveTextContent("3");
    expect(within(screen.getByTestId("flow-ready_to_schedule")).getByTestId("flow-count")).toHaveTextContent("2");
    expect(within(screen.getByTestId("flow-needs_billing")).getByTestId("flow-count")).toHaveTextContent("6");
    for (const key of ["estimates", "work", "closed", "scheduled", "in_progress", "est_drafts"]) {
      expect(within(screen.getByTestId(`flow-${key}`)).queryByTestId("flow-count")).toBeNull();
    }
  });

  it("hides counts at zero and while counts are loading", () => {
    renderRail("all", { ...COUNTS, requests: 0, readyToSchedule: 0, needsBilling: 0 });
    expect(screen.queryAllByTestId("flow-count")).toHaveLength(0);
    cleanup();
    renderRail("all", {});
    expect(screen.queryAllByTestId("flow-count")).toHaveLength(0);
  });

  it("links every step and sub to the agreed destinations", () => {
    renderRail("all");
    const href = (k: string) => screen.getByTestId(`flow-${k}`).getAttribute("href");
    expect(href("requests")).toBe("/dashboard/estimates?stage=requests");
    expect(href("estimates")).toBe("/dashboard/estimates?stage=estimates");
    expect(href("est_drafts")).toBe("/dashboard/estimates/builder?status=open");
    expect(href("est_sent")).toBe("/dashboard/estimates/builder?status=sent");
    expect(href("est_accepted")).toBe("/dashboard/estimates/builder?status=accepted");
    expect(href("est_declined")).toBe("/dashboard/estimates/builder?status=declined");
    expect(href("work")).toBe("/dashboard/projects?view=work");
    expect(href("ready_to_schedule")).toBe("/dashboard/projects?view=ready_to_schedule");
    expect(href("scheduled")).toBe("/dashboard/projects?view=scheduled");
    expect(href("in_progress")).toBe("/dashboard/projects?view=in_progress");
    expect(href("needs_billing")).toBe("/dashboard/projects?view=needs_billing");
    expect(href("closed")).toBe("/dashboard/projects?view=closed");
    expect(screen.getByTestId("flow-step-closed")).toHaveAttribute("data-last", "true");
  });

  it("renders the Scheduling shortcut card linking out", () => {
    renderRail("work");
    const card = screen.getByTestId("flow-shortcut-work");
    expect(card).toHaveAttribute("href", "/dashboard/scheduling");
    expect(card).toHaveTextContent("Scheduling");
    expect(card).toHaveTextContent("Crews & calendar");
  });

  it("renders Catalog and Settings with short labels and the estimates rail destinations", () => {
    renderRail("all");
    const catalog = screen.getByTestId("flow-group-catalog");
    expect(within(catalog).getByRole("heading")).toHaveTextContent("Catalog");
    expect(within(catalog).getAllByRole("link").map(a => a.textContent)).toEqual(
      ["Hardscape", "Irrigation", "Plant library", "Library", "Matches", "Services", "Equipment & fees"]);
    expect(screen.getByTestId("flow-hardscape")).toHaveAttribute("href", "/dashboard/estimates/catalogs/hardscape");
    expect(screen.getByTestId("flow-matches").className).toContain("flow-rail__tool--indented");
    const settings = screen.getByTestId("flow-group-settings");
    expect(within(settings).getAllByRole("link").map(a => a.textContent)).toEqual(["Labor & rates", "QuickBooks setup"]);
    expect(screen.queryByTestId("flow-builder")).toBeNull();
  });

  it("renders a pill strip on narrow screens with steps, subs, the shortcut and tools after a divider", () => {
    narrow = true;
    renderRail("needs_billing");
    const strip = screen.getByTestId("flow-rail-pills");
    expect(screen.queryByRole("list")).toBeNull();
    const pills = within(strip).getAllByRole("link").map(a => a.getAttribute("data-testid"));
    expect(pills.slice(0, 13)).toEqual([
      "flow-all", "flow-requests", "flow-estimates", "flow-est_drafts", "flow-est_sent", "flow-est_accepted", "flow-est_declined",
      "flow-work", "flow-ready_to_schedule", "flow-scheduled", "flow-in_progress", "flow-shortcut-work", "flow-needs_billing",
    ]);
    expect(pills).toContain("flow-labor_rates");
    expect(screen.getByTestId("flow-group-divider")).toBeInTheDocument();
    expect(screen.getByTestId("flow-needs_billing")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("flow-needs_billing")).toHaveTextContent("4 · Needs Billing6");
  });
});
