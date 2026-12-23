// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import type { ProjectListDto, ProjectListItemDto, ProjectRailCountsDto } from "@shared/schema";

const fx = vi.hoisted(() => ({
  user: { id: "u1", activeCompanyId: "c1", activeRole: "office", accessRole: "office", activeTags: [] as string[], isSuperAdminBool: false },
  list: null as unknown,
  listError: null as Error | null,
  urls: [] as string[],
}));

vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  return {
    ...real,
    apiRequest: async (_method: string, url: string) => {
      fx.urls.push(url);
      if (url === "/api/projects/counts") {
        const counts: ProjectRailCountsDto = { all: 6, requests: 3, estimates: 7, readyToSchedule: 1, scheduled: 1, inProgress: 2, needsBilling: 2, closed: 1 };
        return { json: async () => counts };
      }
      if (fx.listError) throw fx.listError;
      return { json: async () => fx.list };
    },
  };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));

import i18n from "@/i18n";
import "@/test/domMatchers";
import ProjectCenterPage from "./ProjectCenterPage";

let narrow = false;

function item(over: Partial<ProjectListItemDto> & Pick<ProjectListItemDto, "estimateId" | "step">): ProjectListItemDto {
  return {
    estimateNumber: `EST-${over.estimateId.slice(1).padStart(4, "0")}`, estimateTitle: `Estimate ${over.estimateId}`, versionNumber: 1,
    customerId: "cust", customerName: "Customer", ticketId: `t-${over.estimateId}`, ticketTitle: null, managerName: null, acceptedAt: null,
    valueCents: 0, workCompleteCents: 0, billedCents: 0, paidCents: 0, draftCents: 0, leftToBillCents: 0, needsBillingCents: 0, billedAheadCents: 0,
    nextVisit: null, lastUpdate: null, lastInvoice: null, draft: null, deposit: "paid",
    ...over,
  };
}

/** Seven projects covering every step. */
const FIXTURE: ProjectListItemDto[] = [
  item({ estimateId: "e1", step: "ready_to_schedule", ticketTitle: "Aspen Court Patio", customerName: "Aspen HOA", managerName: "Ana Ruiz",
    valueCents: 1_200_000, leftToBillCents: 1_200_000, deposit: "none" }),
  item({ estimateId: "e2", step: "scheduled", ticketTitle: "Bluff Trail Retaining Wall", customerName: "Bluff Partners", managerName: "Ben Cole",
    valueCents: 6_000_000, leftToBillCents: 6_000_000, deposit: "unpaid",
    nextVisit: { date: "2026-12-18", crewName: "Crew 2", weekStart: "2026-12-14" } }),
  item({ estimateId: "e3", step: "in_progress", ticketTitle: "Hunters Glen Commons", customerName: "Hunters Glen", managerName: "Ana Ruiz",
    valueCents: 8_460_000, workCompleteCents: 4_000_000, billedCents: 2_000_000, paidCents: 1_000_000, needsBillingCents: 2_000_000,
    draftCents: 500_000, leftToBillCents: 6_460_000, draft: { id: "d3", number: "PR-2001", totalCents: 500_000 },
    lastUpdate: { at: "2026-12-15T18:00:00.000Z", byName: "Carlos Diaz", source: "update" } }),
  item({ estimateId: "e4", step: "needs_billing", ticketTitle: "Cedar Ridge Plantings", customerName: "Cedar Ridge", managerName: "Ben Cole",
    valueCents: 3_000_000, workCompleteCents: 3_000_000, billedCents: 1_000_000, needsBillingCents: 2_000_000, leftToBillCents: 2_000_000,
    lastInvoice: { id: "i4", number: "PR-1990", stage: "progress", status: "issued", paymentState: "unpaid", invoiceDate: "2026-12-01" } as ProjectListItemDto["lastInvoice"] }),
  item({ estimateId: "e5", step: "needs_billing", ticketTitle: "Dove Creek Lighting", customerName: "Dove Creek", managerName: "Ana Ruiz",
    valueCents: 500_000, workCompleteCents: 500_000, billedCents: 500_000 }),
  item({ estimateId: "e6", step: "closed", ticketTitle: "Elm Street Sod", customerName: "Elm Street", managerName: "Ben Cole",
    valueCents: 2_000_000, workCompleteCents: 2_000_000, billedCents: 2_000_000, paidCents: 2_000_000,
    lastInvoice: { id: "i6", number: "PR-1950", stage: "final", status: "issued", paymentState: "paid", invoiceDate: "2026-11-20" } as ProjectListItemDto["lastInvoice"] }),
  item({ estimateId: "e7", step: "in_progress", ticketId: null, estimateTitle: "Fox Hollow Drainage", customerName: "Fox Hollow",
    valueCents: 900_000, workCompleteCents: 300_000, billedCents: 600_000, billedAheadCents: 300_000, leftToBillCents: 300_000 }),
];

function listDto(items: ProjectListItemDto[]): ProjectListDto {
  return {
    items,
    counts: { all: 6, readyToSchedule: 1, scheduled: 1, inProgress: 2, needsBilling: 2, closed: 1 },
    totals: { valueCents: 0, workCompleteCents: 0, billedCents: 0, paidCents: 0, needsBillingCents: 0, leftToBillCents: 0 },
  };
}

function renderPage(search = "") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { hook, searchHook, history } = memoryLocation({ path: `/dashboard/projects${search}`, record: true });
  const utils = render(
    <QueryClientProvider client={qc}>
      <Router hook={hook} searchHook={searchHook}><ProjectCenterPage /></Router>
    </QueryClientProvider>,
  );
  return { ...utils, history };
}

const rowIds = () => screen.queryAllByTestId(/^row-project-e/).map(r => r.getAttribute("data-testid")!.replace("row-project-", ""));
const tile = (k: string) => screen.getByTestId(`tile-value-${k}`).textContent;

beforeEach(async () => {
  narrow = false;
  fx.list = listDto(FIXTURE);
  fx.listError = null;
  fx.urls = [];
  await i18n.changeLanguage("en");
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: narrow, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Project Center page", () => {
  it("shows section rows only on All, Needs Billing first, then Work, closed last", async () => {
    renderPage();
    await screen.findByTestId("row-project-e1");
    const sections = screen.getAllByTestId(/^section-/).map(s => s.getAttribute("data-testid"));
    expect(sections).toEqual(["section-billing", "section-work", "section-closed"]);
    expect(rowIds()).toEqual(["e4", "e5", "e3", "e2", "e1", "e7", "e6"]);
    expect(screen.getByTestId("section-work")).toHaveTextContent("4 projects · $165,600.00");
    expect(screen.getByTestId("text-section-needs-work")).toHaveTextContent("$20,000.00 needs billing");
    expect(screen.queryByTestId("text-section-needs-closed")).toBeNull();
    expect(screen.queryByTestId(/^chip-step-/)).toBeNull();
    expect(screen.getByTestId("text-sort-note")).toHaveTextContent("Sorted by needs billing, then left to bill · closed last");
    expect(screen.getByTestId("step-pipeline")).toBeInTheDocument();
    expect(screen.queryByTestId("step-tracker")).toBeNull();
    expect(screen.getByTestId("flow-all")).toHaveAttribute("aria-current", "page");
  });

  it("sums tiles over projects that aren't closed on All", async () => {
    renderPage();
    await screen.findByTestId("row-project-e1");
    expect(tile("projects")).toBe("6");
    expect(screen.getByTestId("tile-projects")).toHaveTextContent("not closed");
    expect(tile("value")).toBe("$200.6K");
    expect(tile("work")).toBe("$78K");
    expect(screen.getByTestId("tile-work")).toHaveTextContent("39% of the value");
    expect(tile("billed")).toBe("$41K");
    expect(screen.getByTestId("tile-billed")).toHaveTextContent("20% · $10K paid");
    expect(tile("needs_billing")).toBe("$40K");
    expect(screen.getByTestId("tile-needs_billing")).toHaveTextContent("2 to bill");
    expect(tile("left")).toBe("$159.6K");
    expect(screen.getByTestId("tile-needs_billing")).toHaveAttribute("data-hot", "true");
    for (const k of ["projects", "value", "work", "billed", "left"]) expect(screen.getByTestId(`tile-${k}`)).not.toHaveAttribute("data-hot");
  });

  it.each([
    ["work", ["e3", "e2", "e1", "e7"], "Work", "Step 3 of 5 · Work"],
    ["ready_to_schedule", ["e1"], "Ready to schedule", "Step 3 of 5 · Work · Ready to schedule"],
    ["scheduled", ["e2"], "Scheduled", "Step 3 of 5 · Work · Scheduled"],
    ["in_progress", ["e3", "e7"], "In progress", "Step 3 of 5 · Work · In progress"],
    ["needs_billing", ["e4", "e5"], "Needs Billing", "Step 4 of 5 · Needs Billing"],
    ["closed", ["e6"], "Closed", "Step 5 of 5 · Closed"],
  ])("filters the %s view and its tiles follow the view", async (view, ids, title, eyebrow) => {
    renderPage(`?view=${view}`);
    await screen.findByTestId(`row-project-${ids[0]}`);
    expect(rowIds()).toEqual(ids);
    expect(screen.queryAllByTestId(/^section-/)).toHaveLength(0);
    expect(screen.getByTestId("step-band-title")).toHaveTextContent(title);
    expect(screen.getByTestId("step-band-eyebrow")).toHaveTextContent(eyebrow);
    expect(screen.getByTestId("step-tracker")).toBeInTheDocument();
    expect(tile("projects")).toBe(String(ids.length));
    expect(screen.getByTestId("tile-projects")).toHaveTextContent("in this view");
    expect(screen.getByTestId("text-sort-note")).not.toHaveTextContent("closed last");
    expect(screen.getByTestId(`flow-${view}`)).toHaveAttribute("aria-current", "page");
    for (const id of ids) expect(screen.getByTestId(`chip-step-${id}`)).toBeInTheDocument();
  });

  it("lights the Needs Billing tile only above zero", async () => {
    renderPage("?view=closed");
    await screen.findByTestId("row-project-e6");
    expect(tile("needs_billing")).toBe("$0");
    expect(screen.getByTestId("tile-needs_billing")).not.toHaveAttribute("data-hot");
    cleanup();
    renderPage("?view=needs_billing");
    await screen.findByTestId("row-project-e4");
    expect(screen.getByTestId("tile-needs_billing")).toHaveAttribute("data-hot", "true");
    expect(tile("needs_billing")).toBe("$20K");
  });

  it("shows hint pills in order and only where they apply", async () => {
    renderPage();
    await screen.findByTestId("row-project-e1");
    expect(screen.getByTestId("hint-draft-e3")).toHaveTextContent("Draft PR-2001");
    expect(screen.getByTestId("hint-deposit-unpaid-e2")).toHaveTextContent("Deposit not paid yet");
    expect(screen.getByTestId("hint-no-deposit-e1")).toHaveTextContent("No deposit billed");
    expect(screen.getByTestId("hint-billed-ahead-e7")).toHaveTextContent("Billed ahead $3,000.00");
    expect(screen.queryByTestId("hint-no-deposit-e3")).toBeNull();
    expect(screen.queryAllByTestId(/^hint-/)).toHaveLength(4);
  });

  it("links Create invoice, rows and visit lines to the right places", async () => {
    const { history } = renderPage();
    await screen.findByTestId("row-project-e1");
    expect(screen.getByTestId("button-create-invoice-e3")).toHaveAttribute("href", "/dashboard/projects/jobs/t-e3?bill=work&return=%2Fdashboard%2Fprojects#project-billing");
    expect(screen.getByTestId("button-create-invoice-e4")).toHaveAttribute("href", "/dashboard/projects/jobs/t-e4?bill=work&return=%2Fdashboard%2Fprojects#project-billing");
    expect(screen.queryByTestId("button-create-invoice-e5")).toBeNull();
    expect(screen.getByTestId("link-project-e7")).toHaveAttribute("href", "/dashboard/estimates/builder/e7?return=%2Fdashboard%2Fprojects#project-billing");
    expect(screen.getByTestId("link-project-e7")).toHaveTextContent("Fox Hollow Drainage");
    expect(screen.getByTestId("link-visit-e2")).toHaveAttribute("href", "/dashboard/scheduling?week=2026-12-14");
    expect(screen.getByTestId("link-visit-e2")).toHaveTextContent("Fri, Dec 18 · Crew 2 · Scheduling");
    expect(screen.getByTestId("link-visit-e1")).toHaveAttribute("href", "/dashboard/scheduling");
    expect(screen.getByTestId("link-visit-e1")).toHaveTextContent("Not scheduled · Schedule it");
    expect(screen.queryByTestId("link-visit-e4")).toBeNull();
    expect(screen.queryByTestId("link-visit-e6")).toBeNull();
    const row = screen.getByTestId("row-project-e4");
    expect(row).toHaveTextContent("Cedar Ridge · EST-0004 v1 · Ben Cole");
    expect(row).toHaveTextContent("PR-1990Dec 1 · unpaid");
    expect(screen.getByTestId("row-project-e6")).toHaveTextContent("Nov 20 · paid");
    expect(screen.getByTestId("row-project-e3")).toHaveTextContent("updated Dec 15 · Carlos");
    expect(screen.getByTestId("row-project-e1")).toHaveTextContent("no progress yet");
    // No recorded progress: the line under Work complete matches the percentage.
    expect(screen.getByTestId("row-project-e4")).toHaveTextContent("work complete");
    expect(screen.getByTestId("row-project-e4")).not.toHaveTextContent("no progress yet");
    expect(screen.getByTestId("row-project-e7")).toHaveTextContent("from invoices billed");
    expect(screen.getByTestId("row-project-e7")).not.toHaveTextContent("no progress yet");
    expect(screen.getByTestId("text-value-e3")).toHaveTextContent("$84.6K");
    fireEvent.click(row);
    expect(history.at(-1)).toBe("/dashboard/projects/jobs/t-e4?return=%2Fdashboard%2Fprojects#project-billing");
  });

  it("filters by search, size and manager", async () => {
    renderPage();
    await screen.findByTestId("row-project-e1");
    fireEvent.change(screen.getByTestId("input-project-search"), { target: { value: "cedar" } });
    expect(rowIds()).toEqual(["e4"]);
    fireEvent.change(screen.getByTestId("input-project-search"), { target: { value: "EST-0007" } });
    expect(rowIds()).toEqual(["e7"]);
    fireEvent.change(screen.getByTestId("input-project-search"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("button-size-10k"));
    expect(rowIds()).toEqual(["e4", "e3", "e2", "e1", "e6"]);
    expect(screen.getByTestId("button-size-10k")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("button-size-50k"));
    expect(rowIds()).toEqual(["e3", "e2"]);
    expect(tile("projects")).toBe("2");
    fireEvent.click(screen.getByTestId("button-size-all"));
    const select = screen.getByTestId("select-project-manager") as HTMLSelectElement;
    expect([...select.options].map(o => o.value)).toEqual(["", "Ana Ruiz", "Ben Cole"]);
    fireEvent.change(select, { target: { value: "Ben Cole" } });
    expect(rowIds()).toEqual(["e4", "e2", "e6"]);
    expect(screen.getAllByTestId(/^section-/).map(s => s.getAttribute("data-testid"))).toEqual(["section-billing", "section-work", "section-closed"]);
  });

  it("shows loading skeleton, then the empty state", async () => {
    fx.list = listDto([]);
    renderPage();
    expect(screen.getAllByTestId("row-project-skeleton").length).toBeGreaterThan(0);
    expect(await screen.findByTestId("text-projects-empty")).toHaveTextContent("No projects here.");
  });

  it("explains when the Invoice Center is off", async () => {
    fx.listError = new Error('404: {"error":"INVOICE_CENTER_DISABLED"}');
    renderPage();
    expect(await screen.findByTestId("text-project-center-disabled")).toHaveTextContent("The Project Center needs the Invoice Center turned on.");
    expect(screen.queryByTestId("table-projects")).toBeNull();
  });

  it("renders the narrow pill strip and Spanish strings", async () => {
    narrow = true;
    await i18n.changeLanguage("es");
    renderPage("?view=needs_billing");
    await screen.findByTestId("row-project-e4");
    expect(screen.getByTestId("flow-rail-pills")).toBeInTheDocument();
    expect(screen.getByTestId("step-band-title")).toHaveTextContent("Por facturar");
    expect(screen.getByTestId("button-create-invoice-e4")).toHaveTextContent("Crear factura");
    await waitFor(() => expect(fx.urls).toContain("/api/projects/counts"));
  });
});
