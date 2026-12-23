import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { customerServicesFixture } from "@/lib/contractCustomerServices.fixtures";

/* PC5: the customer Projects page replaces Proposals; old proposals stay readable under Past proposals. */
const fx = vi.hoisted(() => ({ role: "admin", data: {} as Record<string, unknown> }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1", activeRole: fx.role, accessRole: fx.role, activeCompanyId: "co1" } }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({
  t: (s: string, o?: Record<string, unknown>) => o && Object.keys(o).filter(k => k !== "defaultValue").length
    ? `${s}${JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => k !== "defaultValue")))}` : s,
  i18n: { language: "en" } }) }));
vi.mock("@tanstack/react-query", async original => ({
  ...await original<typeof import("@tanstack/react-query")>(),
  useQuery: (o: any) => {
    const k = (o.queryKey as unknown[]).filter(x => typeof x === "string" && x !== "" && !["co1", "u1", fx.role].includes(x)).join("|");
    return { data: o.enabled === false ? undefined : fx.data[k], isLoading: false, isError: false, error: null, refetch: vi.fn() };
  },
}));
vi.mock("@/hooks/useCustomerServices", async o => ({ ...await o<object>(), useCustomerServices: () => ({ services: [], isLoading: false, error: null, overdueCount: 0 }) }));
vi.mock("@/hooks/useContractCustomerServices", () => ({ useContractCustomerServices: (id?: string) => ({
  data: id ? customerServicesFixture({ rows: [] }) : undefined, isLoading: false, error: null, unavailable: false, refetch: vi.fn(),
}) }));
vi.mock("@/components/LayerMapViewer", () => ({ default: () => null }));
vi.mock("@/components/CustomerLocationEditor", () => ({ default: () => null }));
vi.mock("@/components/CustomerSchedulingSection", () => ({ default: () => null }));
vi.mock("@/components/TicketListView", () => ({ default: () => null }));
vi.mock("@/components/conversations/CustomerConversationsSection", () => ({ default: () => null }));
vi.mock("@/components/contracts/CustomerContracts", () => ({ CustomerContracts: () => null }));
vi.mock("@/components/qbo/QboCustomerCard", () => ({ default: () => null, cardState: () => "linked" }));
vi.mock("@/components/customerWizard/FinishSetupBanner", () => ({ FinishSetupBanner: () => null, useSetupMissingFields: () => ({ enabled: false, isLoading: false, isError: false, fields: [], refetch: () => {} }) }));
import CustomerDetail from "./CustomerDetail";

const regular = { id: "c1", companyId: "co1", name: "Willow Bend", status: "active", isParent: "false", tags: [] };
const project = (o: Record<string, unknown>) => ({
  estimateNumber: "EST-0001", estimateTitle: "Estimate", versionNumber: 1, customerId: "c1", customerName: "Willow Bend",
  ticketId: null, ticketTitle: null, managerName: null, acceptedAt: "2026-11-01T00:00:00Z", valueCents: 0, workCompleteCents: 0,
  billedCents: 0, paidCents: 0, draftCents: 0, leftToBillCents: 0, needsBillingCents: 0, billedAheadCents: 0,
  nextVisit: null, lastUpdate: null, lastInvoice: null, draft: null, deposit: "none", ...o,
});
// Closed first in the response: the page must sort it last.
const projects = {
  items: [
    project({ estimateId: "est-c", estimateNumber: "EST-0103", estimateTitle: "Retaining wall", versionNumber: 1, step: "closed",
      valueCents: 800000, workCompleteCents: 800000, billedCents: 800000, paidCents: 800000 }),
    project({ estimateId: "est-a", estimateNumber: "EST-0101", estimateTitle: "Patio estimate", versionNumber: 2, ticketId: "t-a", ticketTitle: "Patio rebuild",
      step: "needs_billing", valueCents: 1000000, workCompleteCents: 600000, billedCents: 300000, paidCents: 300000, needsBillingCents: 300000, leftToBillCents: 700000 }),
    project({ estimateId: "est-b", estimateNumber: "EST-0102", estimateTitle: "Front beds", versionNumber: 1, step: "scheduled",
      valueCents: 400000, leftToBillCents: 400000 }),
  ],
  counts: {}, totals: {},
};
const proposals = [{ id: "pr1", title: "Old fall proposal", status: "finalized", proposalNumber: "P-0042", versions: [{ versionNumber: 3 }], createdAt: "2025-09-01T00:00:00Z" }];

const page = (search: string) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>
  <Router ssrPath="/dashboard/customers/c1" ssrSearch={search}><CustomerDetail /></Router></QueryClientProvider>);
const between = (html: string, a: string, b: string) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));

beforeEach(() => {
  fx.role = "admin";
  fx.data = {
    "/api/customers|c1": regular,
    "/api/customers|c1|contract-summary": { asOf: "2026-12-01", coverage: { landscape: true, snow: false }, snowTriggerFlags: [], current: [] },
    "/api/customers|c1|quickbooks-card": { reviews: [], billTo: { name: "W", lines: [] }, effectiveCustomer: { billingEmails: [] } },
    "/api/projects|customer|c1": projects,
  };
});

describe("PC5 page key and links", () => {
  it("the rail shows Projects in the money group and no Proposals page", () => {
    const html = page("tab=dashboard");
    expect(html).toContain('data-testid="nav-item-projects"');
    expect(html).not.toContain('data-testid="nav-item-proposals"');
    expect(html.indexOf('data-testid="nav-item-projects"')).toBeLessThan(html.indexOf('data-testid="nav-item-contracts"'));
  });

  it("?tab=proposals opens Projects › Past proposals", () => {
    fx.data["/api/customers|c1|proposals"] = proposals;
    const html = page("tab=proposals");
    expect(html).toMatch(/data-testid="text-customer-page-heading"[^>]*>customerPages.pages.projects</);
    expect(html).toMatch(/data-testid="view-projects-past-proposals" aria-selected="true"|aria-selected="true"[^>]*data-testid="view-projects-past-proposals"/);
    expect(html).toContain('data-testid="past-proposals"');
  });

  it("?tab=visual-scopes opens Projects › Visual scopes", () => {
    const html = page("tab=visual-scopes");
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="view-projects-scopes"/);
    expect(html).toContain('data-testid="button-new-visual-scope-customer"');
  });

  it.each(["field", "field_manager", "crew_supervisor"])("%s does not get the Projects page or its badge query", role => {
    fx.role = role;
    const html = page("tab=projects");
    expect(html).toContain('data-testid="customer-page-not-available"');
    expect(html).not.toContain('data-testid="nav-item-projects"');
    expect(html).not.toContain('data-testid="projects-page"');
  });
});

describe("PC5 Projects view", () => {
  it("shows three tiles, a compact table with Create invoice, and closed projects last and muted", () => {
    const html = page("tab=projects");
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="view-projects-projects"/);
    expect(html).toMatch(/data-testid="tile-value-active"[^>]*>2</);
    expect(html).toMatch(/data-testid="tile-needs_billing"[^>]*data-hot="true"|data-hot="true"[^>]*data-testid="tile-needs_billing"/);
    expect(html).toContain('data-testid="tile-value-left"');
    const rows = [...html.matchAll(/data-testid="row-customer-project-([\w-]+)"/g)].map(m => m[1]);
    // PC7's order: Needs Billing first, then Work, then Closed last.
    expect(rows).toEqual(["est-a", "est-b", "est-c"]);
    expect(html).toContain('href="/dashboard/tickets/t-a?bill=work#project-billing"');
    expect(html).toContain('href="/dashboard/tickets/t-a#project-billing"');
    expect(html).toContain('href="/dashboard/estimates/est-b#project-billing"');
    expect(html).not.toContain('data-testid="button-create-invoice-est-b"');
    expect(html).toMatch(/data-testid="text-needs-est-b"[^>]*>—</);
    expect(between(html, 'data-testid="row-customer-project-est-a"', "</tr>")).toContain("EST-0101 v2");
    expect(html).toMatch(/<tr class="[^"]*customer-projects__closed[^"]*"[^>]*data-testid="row-customer-project-est-c"/);
    expect(html).not.toMatch(/<tr class="[^"]*customer-projects__closed[^"]*"[^>]*data-testid="row-customer-project-est-a"/);
    expect(between(html, 'data-testid="chip-step-est-b"', "</span></td>")).toContain("projectCenter.subs.scheduled");
    expect(between(html, 'data-testid="chip-step-est-a"', "</span></td>")).toContain("projectCenter.steps.billing");
    expect(html).toContain('href="/dashboard/projects"');
    expect(html).toMatch(/data-testid="badge-count-projects"[^>]*>1</);
  });

  it("empty state when the customer has no projects", () => {
    fx.data["/api/projects|customer|c1"] = { items: [], counts: {}, totals: {} };
    const html = page("tab=projects");
    expect(html).toContain("customerPages.projects.empty");
    expect(html).not.toContain('data-testid="table-customer-projects"');
    expect(html).not.toContain('data-testid="badge-count-projects"');
  });
});

describe("PC5 Past proposals", () => {
  it("is hidden when the customer has no proposals, and an old link falls back to Projects", () => {
    fx.data["/api/customers|c1|proposals"] = [];
    const html = page("tab=projects&view=past-proposals");
    expect(html).not.toContain('data-testid="view-projects-past-proposals"');
    expect(html).not.toContain('data-testid="past-proposals"');
    expect(html).toContain('data-testid="table-customer-projects"');
  });

  it("is shown read-only with the retirement note and table columns when the customer has proposals", () => {
    fx.data["/api/customers|c1|proposals"] = proposals;
    const html = page("tab=projects&view=past-proposals");
    expect(html).toContain('data-testid="view-projects-past-proposals"');
    expect(html).toContain("customerPages.projects.retiredNote");
    expect(html).toContain('data-testid="table-legacy-proposals"');
    expect(html).toContain('data-testid="row-proposal-pr1"');
    expect(html).toContain("Old fall proposal");
    expect(html).not.toContain("/dashboard/tools/proposals");
    expect(html).not.toContain('data-testid="button-new-proposal-customer"');
  });
});

describe("PC5 dashboard", () => {
  it("shows the completed-work-not-billed attention item for one project with money waiting", () => {
    fx.data["/api/customers|c1|proposals"] = [{ id: "d1", title: "Draft", status: "draft" }];
    const html = page("tab=dashboard");
    expect(html).toContain('data-testid="chip-attention-unbilled"');
    expect(html).toContain("cp3.attention.unbilled{&quot;count&quot;:1}");
    expect(html).toContain('data-href="/dashboard/customers/c1?tab=projects"');
    expect(html).not.toContain("chip-attention-drafts");
    expect(html).not.toContain("row-open-proposal");
  });

  it("has no attention item when nothing is waiting", () => {
    fx.data["/api/projects|customer|c1"] = { items: [projects.items[0]], counts: {}, totals: {} };
    expect(page("tab=dashboard")).not.toContain("chip-attention-unbilled");
  });
});
