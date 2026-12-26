// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route, Router, Switch } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import "@/i18n";
import i18n from "@/i18n";
import EstimateBuilder from "./EstimateBuilder";
import { openEstimateLineMenu, openEstimatePicker } from "./estimateBuilderTestInteractions";
import EstimateBuilderList from "./EstimateBuilderList";
import { isEstimatesHubPage } from "@/components/nav/estimatesRail";
import { distinctContexts } from "@/lib/estimateBuilder";

const auth = vi.hoisted(() => ({ user: { id: "u1", activeCompanyId: "c1", activeRole: "office" } as Record<string, string> }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { ...auth.user, accessRole: auth.user.activeRole } }) }));
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }), toast: toastSpy }));
vi.mock("@/components/CustomerSearchInput", () => ({
  default: (p: { onSelect: (c: { id: string; name: string }) => void; expectedCompanyId?: string }) => (
    <button type="button" data-testid="pick-customer" data-company={p.expectedCompanyId} onClick={() => p.onSelect({ id: "cu1", name: "Ridge HOA" })}>pick</button>
  ),
}));

const T0 = "2025-04-01T10:00:00.000Z";
const zeroU = { plants: 0, landscape_materials: 0, irrigation_materials: 0, landscape_labor: 0, irrigation_labor: 0, fees_surcharges: 0 };
function line(id: string, sectionId: string, lineType: string, o: Record<string, unknown> = {}) {
  return {
    id, companyId: "c1", versionId: "v2", sectionId, lineType, priceSource: "catalog", plantCatalogItemId: null, hardscapeCatalogItemId: null,
    irrigationCatalogItemId: null, quickItemId: null, rateKey: null, termId: null, name: `${lineType} item`, detail: `${lineType} detail`,
    unit: "ea", quantity: "1.00", unitPriceCents: 1000, unitCostCents: 400, extendedCents: 1000, umbrellaKey: "landscape_materials",
    includeInPalette: lineType === "plant", paletteTypeLabel: null, sortOrder: 0, needsPrice: false, createdAt: T0, updatedAt: T0, ...o,
  };
}
type Detail = ReturnType<typeof makeDetail>;
function makeDetail(o: { status?: string; sections?: number; subtotal?: number; updatedAt?: string; versionNumber?: number; voidedAt?: string | null } = {}) {
  const types = ["plant", "hardscape", "irrigation", "labor", "equipment", "fee", "custom"];
  const s1Lines = types.map((ty, i) => line(`l-${ty}`, "s1", ty, {
    sortOrder: i, ...(ty === "labor" ? { needsPrice: true, unitPriceCents: 0, extendedCents: 0, priceSource: "rate_card", unit: "hour", unitCostCents: null } : {}),
    ...(ty === "fee" ? { priceSource: "quick_list", unitCostCents: null } : {}), ...(ty === "custom" ? { priceSource: "manual" } : {}),
  }));
  const sections = [{ id: "s1", companyId: "c1", versionId: "v2", name: "Front yard", sortOrder: 0, lines: s1Lines, createdAt: T0, updatedAt: T0 }];
  if ((o.sections ?? 2) > 1) sections.push({ id: "s2", companyId: "c1", versionId: "v2", name: "Back yard", sortOrder: 1, lines: [], createdAt: T0, updatedAt: T0 });
  const status = o.status ?? "draft";
  const vn = o.versionNumber ?? 2;
  return {
    id: "e1", companyId: "c1", customerId: "cu1", ticketId: "t1", estimateNumber: "E-2025-0042", title: "Spring install", currentVersionId: "v2",
    voidedAt: o.voidedAt ?? null, voidReason: null, createdById: null, createdAt: T0, updatedAt: o.updatedAt ?? T0,
    display: { companyName: "High Plains", customerName: "Ridge HOA", customerAddress: "10 Main St, Boulder CO 80000",
      propertyAddressLines: "10 Main St\nBoulder CO 80000", workLocation: "10 Main St\nBoulder CO 80000",
      workLocationSource: "property" as "property" | "ticket", workLocationInput: { label: null as string | null, details: null as string | null },
      createdByName: null, ticket: null },
    versions: [
      { id: "v2", versionNumber: 2, status, createdAt: T0, updatedAt: T0 },
      { id: "v1", versionNumber: 1, status: "superseded", createdAt: T0, updatedAt: T0 },
    ],
    version: {
      id: vn === 2 ? "v2" : "v1", versionNumber: vn, scopeOfWork: null as string | null, status: vn === 2 ? status : "superseded", companyId: "c1", estimateId: "e1", createdFromVersionId: null,
      sentAt: null, sentById: null, sentMethod: null, acceptedAt: null, acceptedById: null, acceptanceMethod: null, poNumber: null,
      declinedAt: null, declinedById: null, declineReason: null, supersededAt: null, frozenSubtotalCents: null, frozenCostKnownCents: null,
      frozenCostUnknownLines: null, createdById: null, createdAt: T0, updatedAt: o.updatedAt ?? T0, sections,
      totals: { subtotalCents: o.subtotal ?? 873412, costKnownCents: 211050, costUnknownLines: 3, materialMarginPct: 47.2, materialMarginGrossPct: 47.2,
        byUmbrella: { ...zeroU, plants: 412300, landscape_labor: 98050 }, bySection: { s1: o.subtotal ?? 873412, s2: 0 },
        byUmbrellaNet: { ...zeroU, plants: 412300, landscape_labor: 98050 }, bySectionNet: { s1: o.subtotal ?? 873412, s2: 0 },
        laborBaseCents: 0, laborDiscountCents: 0, totalDiscountCents: 0, totalCents: o.subtotal ?? 873412,
        laborDiscountCapped: false, totalDiscountCapped: false, laborDiscountNoLaborLines: false },
    },
  };
}
const rates = { items: [
  { rateKey: "crew", label: "Crew hour", unit: "hour", priceText: null, cardRateCents: 6500, cardPriceText: null, contractRateCents: 6000, contractPriceText: null, rateCents: 6000, source: "contract", termId: "tm1" },
  { rateKey: "design", label: "Design consult", unit: "hour", priceText: "Varies by scope", cardRateCents: null, cardPriceText: "Varies by scope", contractRateCents: null, contractPriceText: null, rateCents: null, source: "rate_card" },
  { rateKey: "ghost", label: "Ghost rate", unit: null, priceText: null, cardRateCents: null, cardPriceText: null, contractRateCents: null, contractPriceText: null, rateCents: null, source: "unset" },
], governingContexts: [{ line: "landscape", termId: "tm1", seasonLabel: "2025 Season" }] };

const fetchMock = vi.fn();
type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
function res(body: unknown, status = 200) {
  return { ok: status < 400, status, statusText: "x", json: async () => body, text: async () => JSON.stringify(body), headers: new Headers() };
}
let detail: Detail;
let handler: (c: Call) => unknown | undefined;
function calls(): Call[] {
  return fetchMock.mock.calls.map(([url, init]: [string, RequestInit | undefined]) => ({
    url: String(url), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  }));
}
const mutations = () => calls().filter((c) => c.method !== "GET");

beforeEach(() => {
  auth.user = { id: "u1", activeCompanyId: "c1", activeRole: "office" };
  detail = makeDetail();
  handler = () => undefined;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const c: Call = { url: String(url), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    const r = handler(c);
    if (r !== undefined) return r;
    if (c.url.startsWith("/api/estimates/rates/preview")) return res(rates);
    if (c.url.startsWith("/api/customers/")) return res({ id: "cu1", name: "Ridge HOA" });
    if (c.url.startsWith("/api/tickets/")) return res({ ticket: { id: "t1", ticketNumber: "T-118", currentStatusId: "ts1" }, statuses: [{ id: "ts1", name: "Estimating" }] });
    if (c.url.startsWith("/api/estimates/e1")) return res(c.url.includes("version=1") ? makeDetail({ versionNumber: 1 }) : detail);
    if (c.url.startsWith("/api/estimates") || c.url.startsWith("/api/plant-library") || c.url.startsWith("/api/quick-items")) return res([]);
    return res({ items: [], categories: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); await i18n.changeLanguage("en"); });

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const loc = memoryLocation({ path, record: true });
  const ui = () => (
    <QueryClientProvider client={client}><Router hook={loc.hook} searchHook={loc.searchHook}>
      <Switch>
        <Route path="/dashboard/estimates/builder/:id" component={EstimateBuilder} />
        <Route path="/dashboard/estimates/builder" component={EstimateBuilderList} />
      </Switch>
    </Router></QueryClientProvider>
  );
  const r = render(ui());
  return { ...r, loc, client, rerenderPage: () => r.rerender(ui()) };
}
const ready = () => screen.findByTestId("text-estimate-total");

describe("builder rendering", () => {
  it("shows the property fallback after Ticket and lets office staff edit a frozen estimate's work location", async () => {
    detail = makeDetail({ status: "accepted" });
    handler = ({ method, url, body, headers }) => {
      if (method !== "PUT" || url !== "/api/estimates/e1/work-location") return;
      expect(new Headers(headers).get("X-Company-Id")).toBe("c1");
      expect(body).toEqual({ label: "Ridge HOA", details: "10 Main St\nBoulder CO 80000" });
      detail.display = { ...detail.display, workLocation: "Ridge HOA\n10 Main St\nBoulder CO 80000",
        workLocationSource: "ticket", workLocationInput: { label: "Ridge HOA", details: "10 Main St\nBoulder CO 80000" } };
      return Response.json({ text: detail.display.workLocation, source: "ticket" });
    };
    renderAt("/dashboard/estimates/builder/e1");
    const location = await screen.findByTestId("cell-work-location");
    expect(location.previousElementSibling?.getAttribute("data-testid")).toBe("cell-ticket");
    expect(within(location).getByTestId("text-work-location-fallback").textContent).toBe("Property address");
    fireEvent.click(within(location).getByTestId("button-edit-work-location"));
    expect((screen.getByTestId("input-work-location-label") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByTestId("button-use-work-property-address"));
    fireEvent.click(screen.getByTestId("button-save-work-location"));
    await waitFor(() => expect(within(location).getByTestId("text-work-location").textContent).toBe("Ridge HOA\n10 Main St\nBoulder CO 80000"));
    expect(within(location).queryByTestId("text-work-location-fallback")).toBeNull();
    expect(mutations()).toHaveLength(1);
  });

  it("shows the work location on a voided estimate without an edit control", async () => {
    detail = makeDetail({ status: "void", voidedAt: T0 });
    renderAt("/dashboard/estimates/builder/e1");
    const area = await screen.findByTestId("cell-work-location");
    expect(within(area).getByTestId("text-work-location").textContent).toContain("10 Main St");
    expect(within(area).queryByTestId("button-edit-work-location")).toBeNull();
  });
  it("renders scope above sections, saves once on changed blur with captured company and uses returned detail", async () => {
    detail.version.scopeOfWork = "Initial scope";
    renderAt("/dashboard/estimates/builder/e1"); await ready();
    const input = screen.getByRole("textbox", { name: "Scope of work" }) as HTMLTextAreaElement;
    expect(input.value).toBe("Initial scope");
    fireEvent.blur(input); expect(mutations()).toHaveLength(0);
    handler = c => {
      if (c.method === "PATCH") {
        detail = makeDetail({ updatedAt: "2025-04-03T10:00:00Z" });
        detail.version.scopeOfWork = "Server scope";
        return res(detail);
      }
      return undefined;
    };
    fireEvent.change(input, { target: { value: "New scope" } });
    fireEvent.blur(input); fireEvent.blur(input);
    await waitFor(() => expect(input.value).toBe("Server scope"));
    expect(mutations()).toHaveLength(1);
    expect(mutations()[0]).toMatchObject({ url: "/api/estimates/e1/versions/v2", body: { scopeOfWork: "New scope" }, headers: { "X-Company-Id": "c1" } });
    fireEvent.blur(input); expect(mutations()).toHaveLength(1);
    expect(within(screen.getByTestId("scope-of-work-card")).getByRole("status").textContent).toContain("Saved");
  });
  it("keeps newer typing during a save and saves the queued blur after the first response", async () => {
    renderAt("/dashboard/estimates/builder/e1"); await ready();
    let finish!: (v: unknown) => void;
    handler = c => c.method === "PATCH" ? new Promise(resolve => { finish = resolve; }) : undefined;
    const input = screen.getByRole("textbox", { name: "Scope of work" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "First scope" } }); fireEvent.blur(input);
    fireEvent.change(input, { target: { value: "Newer typing" } }); fireEvent.blur(input);
    const first = makeDetail({ updatedAt: "2025-04-03T10:00:00Z" }); first.version.scopeOfWork = "First scope";
    await waitFor(() => expect(mutations()).toHaveLength(1));
    await act(async () => finish(res(first)));
    expect(input.value).toBe("Newer typing");
    await waitFor(() => expect(mutations()).toHaveLength(2));
    expect(mutations()[1].body).toEqual({ scopeOfWork: "Newer typing" });
    const second = makeDetail({ updatedAt: "2025-04-04T10:00:00Z" }); second.version.scopeOfWork = "Newer typing";
    await act(async () => finish(res(second)));
    fireEvent.blur(input); expect(mutations()).toHaveLength(2);
  });
  it("retains failed text with retry and normalizes blank text to null", async () => {
    detail.version.scopeOfWork = "Existing";
    renderAt("/dashboard/estimates/builder/e1"); await ready();
    const input = screen.getByRole("textbox", { name: "Scope of work" }) as HTMLTextAreaElement;
    handler = c => c.method === "PATCH" ? res({ error: "INTERNAL_ERROR" }, 500) : undefined;
    fireEvent.change(input, { target: { value: " \n " } }); fireEvent.blur(input);
    await screen.findByRole("button", { name: "Retry" });
    expect(input.value).toBe(" \n "); expect(mutations()[0].body).toEqual({ scopeOfWork: null });
    handler = c => {
      if (c.method === "PATCH") { detail.version.scopeOfWork = null; return res(detail); }
      return undefined;
    };
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(input.value).toBe(""));
  });
  it.each(["accepted", "superseded", "void"])("shows localized locked empty scope for %s", async status => {
    await i18n.changeLanguage("es");
    detail = makeDetail({ status });
    renderAt("/dashboard/estimates/builder/e1"); await ready();
    expect(screen.getByText("Sin alcance del trabajo")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Alcance del trabajo" })).toBeNull();
  });
  it.each(["sent", "declined"])("shows the E1 first-edit controls for a current %s version", async status => {
    detail = makeDetail({ status });
    renderAt("/dashboard/estimates/builder/e1"); await ready();
    expect(screen.getByTestId("banner-edit-revision")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Scope of work" })).toBeTruthy();
  });
  it("shows the scope card even without sections", async () => {
    detail.version.sections = [];
    renderAt("/dashboard/estimates/builder/e1"); await ready();
    expect(screen.getByRole("textbox", { name: "Scope of work" })).toBeTruthy();
  });
  it("renders stored scope read-only on a voided container even when the version is draft", async () => {
    detail = makeDetail({ voidedAt: T0 }); detail.version.scopeOfWork = "Read-only scope\nSecond line";
    renderAt("/dashboard/estimates/builder/e1"); await ready();
    expect(screen.getByText(/Read-only scope/).textContent).toBe("Read-only scope\nSecond line");
    expect(screen.queryByRole("textbox", { name: "Scope of work" })).toBeNull();
  });
  it.each(["company", "user", "version"])("ignores late scope results after a %s switch", async kind => {
    const page = renderAt("/dashboard/estimates/builder/e1"); await ready();
    let finish!: (v: unknown) => void;
    handler = c => c.method === "PATCH" ? new Promise(resolve => { finish = resolve; }) : undefined;
    const input = screen.getByRole("textbox", { name: "Scope of work" });
    fireEvent.change(input, { target: { value: "Old pending scope" } }); fireEvent.blur(input);
    await waitFor(() => expect(mutations()).toHaveLength(1));
    const old = makeDetail({ updatedAt: "2025-04-03T10:00:00Z" }); old.version.scopeOfWork = "Old pending scope";
    detail = makeDetail(); detail.version.scopeOfWork = "New context scope";
    if (kind === "version") act(() => page.loc.navigate("/dashboard/estimates/builder/e1?version=1"));
    else { auth.user = { ...auth.user, ...(kind === "company" ? { activeCompanyId: "c2" } : { id: "u2" }) }; page.rerenderPage(); }
    await ready();
    await act(async () => finish(res(old)));
    expect(screen.queryByDisplayValue("Old pending scope")).toBeNull();
    expect(screen.queryByText("Old pending scope")).toBeNull();
    expect(mutations()).toHaveLength(1);
  });
  it("renders header, every line type, server totals, margin box, hidden zero buckets and lit draft flow", async () => {
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    expect(screen.getByTestId("text-estimate-number").textContent).toBe("E-2025-0042");
    expect(screen.getByTestId("pill-status-draft").textContent).toBe("v2 · Draft");
    await waitFor(() => expect(screen.getByTestId("link-customer").textContent).toBe("Ridge HOA"));
    await waitFor(() => expect(screen.getByTestId("text-ticket-status").textContent).toBe("Estimating"));
    expect(calls().some(c => c.url === "/api/tickets/t1/details" && c.headers["X-Company-Id"] === "c1")).toBe(true);
    expect(screen.getByTestId("link-ticket").getAttribute("href")).toBe("/dashboard/projects/requests/t1?return=%2Fdashboard%2Festimates%2Fbuilder");
    await waitFor(() => expect(screen.getByTestId("chip-rates").textContent).toBe("Contract · 2025 Season"));
    for (const ty of ["plant", "hardscape", "irrigation", "labor", "equipment", "fee", "custom"]) {
      expect(screen.getByTestId(`row-line-l-${ty}`).getAttribute("data-line-type")).toBe(ty);
    }
    const tints = new Set(["plant", "hardscape", "irrigation", "labor", "equipment", "fee", "custom"].map((ty) => screen.getByTestId(`chip-type-l-${ty}`).style.color));
    expect(tints.size).toBe(7);
    expect(screen.getByTestId("input-section-search-s1")).toBeTruthy();
    openEstimateLineMenu("l-labor");
    expect((await screen.findByTestId("badge-source-l-labor")).textContent).toBe("From rate card");
    fireEvent.keyDown(screen.getByTestId("badge-source-l-labor"), { key: "Escape" });
    expect(screen.getByTestId("marker-needs-price-l-labor")).toBeTruthy();
    expect(screen.queryByTestId("marker-needs-price-l-plant")).toBeNull();
    expect(screen.getByTestId("toggle-palette-l-plant").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("toggle-palette-l-hardscape")).toBeNull();
    expect(screen.getByTestId("select-unit-l-equipment")).toBeTruthy();
    expect(screen.queryByTestId("select-unit-l-hardscape")).toBeNull();
    expect(screen.getByTestId("text-estimate-total").textContent).toBe("$8,734.12");
    expect(screen.getByTestId("text-section-subtotal-s1").textContent).toBe("$8,734.12");
    expect(screen.getByTestId("text-section-count-s1").textContent).toBe("7 lines");
    expect(screen.getByTestId("text-known-cost").textContent).toBe("$2,110.50");
    expect(screen.getByTestId("text-margin").textContent).toBe("47.2%");
    expect(screen.getByTestId("text-unknown-cost").textContent).toBe("3 lines without cost (labor, services, equipment, fees) not included");
    expect(screen.getByTestId("row-umbrella-plants")).toBeTruthy();
    expect(screen.getByTestId("row-umbrella-landscape_labor")).toBeTruthy();
    expect(screen.queryByTestId("row-umbrella-irrigation_materials")).toBeNull();
    expect(screen.getByTestId("chip-version-2").textContent).toContain("Draft (editing)");
    expect(screen.getByTestId("button-send-estimate")).toBeTruthy();
    expect(screen.queryByTestId("button-record-accept")).toBeNull();
    expect(screen.queryByTestId("button-revise")).toBeNull();
    expect(screen.getByTestId("chip-version-2").getAttribute("data-current")).toBe("true");
    for (const c of calls()) expect(c.headers["X-Company-Id"]).toBe("c1");
  });

  it("renders every distinct governing context without choosing one", () => {
    expect(distinctContexts([
      { line: "landscape", termId: "a", seasonLabel: "2025" }, { line: "irrigation", termId: null, seasonLabel: null }, { line: "general", termId: "a", seasonLabel: "2025" },
    ])).toEqual([{ termId: "a", seasonLabel: "2025", lines: ["landscape", "general"] }, { termId: null, seasonLabel: null, lines: ["irrigation"] }]);
  });
  it("shows Rate Card when every context is the card, and both chips when they differ", async () => {
    handler = (c) => c.url.startsWith("/api/estimates/rates") ? res({ items: [], governingContexts: [{ line: "landscape", termId: null, seasonLabel: null }] }) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await waitFor(() => expect(screen.getByTestId("chip-rates").textContent).toBe("Rate Card"));
    cleanup();
    handler = (c) => c.url.startsWith("/api/estimates/rates") ? res({ items: [], governingContexts: [
      { line: "landscape", termId: "tm1", seasonLabel: "2025" }, { line: "irrigation", termId: null, seasonLabel: null }] }) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await waitFor(() => expect(screen.getByTestId("chip-rates-tm1").textContent).toContain("Contract · 2025 (landscape)"));
    expect(screen.getByTestId("chip-rates-card").textContent).toContain("Rate Card (irrigation)");
  });
});

describe("inline edits", () => {
  it("shows a muted effective palette label, persists an override and resets to null", async () => {
    handler = c => {
      if (c.method !== "PATCH") return undefined;
      const next = makeDetail({ updatedAt: new Date(Date.now() + mutations().length * 1000).toISOString() });
      Object.assign(next.version.sections[0].lines[0], c.body);
      detail = next;
      return res(next);
    };
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    const label = screen.getByTestId("palette-label-l-plant") as HTMLInputElement;
    expect(label.value).toBe("Other");
    expect(label.className).toContain("text-muted-foreground");
    fireEvent.change(label, { target: { value: "Feature tree" } });
    fireEvent.blur(label);
    await waitFor(() => expect(screen.getByTestId("palette-reset-l-plant")).toBeTruthy());
    expect(mutations()[0].body).toEqual({ paletteTypeLabel: "Feature tree" });
    fireEvent.click(screen.getByTestId("palette-reset-l-plant"));
    await waitFor(() => expect(mutations()[1].body).toEqual({ paletteTypeLabel: null }));
    await waitFor(() => expect((screen.getByTestId("palette-label-l-plant") as HTMLInputElement).value).toBe("Other"));
    for (const call of mutations()) expect(call.headers["X-Company-Id"]).toBe("c1");
  });
  it("shows labels without editing or reset controls on read-only versions", async () => {
    detail = makeDetail({ status: "accepted" });
    Object.assign(detail.version.sections[0].lines[0], { paletteTypeLabel: "Feature tree" });
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    expect(screen.getByTestId("palette-label-readonly-l-plant").textContent).toBe("Feature tree");
    expect(screen.queryByTestId("palette-label-l-plant")).toBeNull();
    expect(screen.queryByTestId("palette-reset-l-plant")).toBeNull();
  });
  it("Enter then blur commits quantity exactly once and shows server totals", async () => {
    handler = (c) => c.method === "PATCH" ? res({ ...makeDetail({ subtotal: 900000, updatedAt: "2025-04-01T11:00:00.000Z" }) }) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    const q = screen.getByTestId("input-quantity-l-hardscape") as HTMLInputElement;
    q.focus();
    fireEvent.change(q, { target: { value: "2.5" } });
    fireEvent.keyDown(q, { key: "Enter" });
    fireEvent.blur(q);
    await waitFor(() => expect(screen.getByTestId("text-estimate-total").textContent).toBe("$9,000.00"));
    const p = mutations();
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ method: "PATCH", url: "/api/estimates/e1/versions/v2/lines/l-hardscape", body: { quantity: "2.5" } });
    expect(p[0].headers["X-Company-Id"]).toBe("c1");
  });

  it("rate converts dollars to cents; invalid input never calls the API", async () => {
    handler = (c) => c.method === "PATCH" ? res(makeDetail({ updatedAt: "2025-04-01T11:00:00.000Z" })) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    const r = screen.getByTestId("input-rate-l-labor") as HTMLInputElement;
    fireEvent.change(r, { target: { value: "1.234" } });
    fireEvent.blur(r);
    expect(mutations()).toHaveLength(0);
    expect(r.value).toBe("");
    fireEvent.change(r, { target: { value: "$1,212.50" } });
    fireEvent.blur(r);
    await waitFor(() => expect(mutations()[0]?.body).toEqual({ unitPriceCents: 121250 }));
  });

  it("resets an excluded plant's rate without changing its description, palette settings or identity", async () => {
    const oldPlant = detail.version.sections[0].lines[0];
    Object.assign(oldPlant, { plantCatalogItemId: "plant-source", priceSource: "manual", detail: "Customer description",
      includeInPalette: false, paletteTypeLabel: "Custom plant type", quantity: "2.00", extendedCents: 2000 });
    const saved = structuredClone(detail);
    Object.assign(saved.version.sections[0].lines[0], { unitPriceCents: 1500, extendedCents: 3000, priceSource: "catalog" });
    saved.updatedAt = "2025-04-01T11:00:00.000Z";
    handler = c => c.method === "POST" && c.url.endsWith("/replace") ? res(saved) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    openEstimateLineMenu("l-plant");
    fireEvent.click(await screen.findByTestId("menu-reset-price-l-plant"));
    await waitFor(() => expect(screen.getByTestId<HTMLInputElement>("input-rate-l-plant").value).toBe("15.00"));
    expect(mutations()).toEqual([expect.objectContaining({
      url: "/api/estimates/e1/versions/v2/lines/l-plant/replace",
      body: { lineType: "plant", plantCatalogItemId: "plant-source", keepPrice: false, priceOnly: true },
    })]);
    expect(screen.getByTestId<HTMLInputElement>("input-description-l-plant").value).toBe("Customer description");
    expect(screen.getByTestId("toggle-palette-l-plant").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId<HTMLInputElement>("input-quantity-l-plant").value).toBe("2.00");
    expect(screen.getByTestId("text-extended-l-plant").textContent).toBe("$30.00");
  });

  it("failed save restores the authoritative value and shows translated feedback", async () => {
    handler = (c) => c.method === "PATCH" ? res({ error: "boom internal" }, 500) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    const q = screen.getByTestId("input-quantity-l-plant") as HTMLInputElement;
    fireEvent.change(q, { target: { value: "9" } });
    fireEvent.blur(q);
    await waitFor(() => expect(q.value).toBe("1.00"));
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Save failed", description: "Something went wrong. Your change was not saved." }));
  });

  it("title edits, palette toggle, unit select, removal and move send exact scoped payloads", async () => {
    handler = (c) => c.method !== "GET" ? res(makeDetail({ updatedAt: "2025-04-01T11:00:00.000Z" })) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    const title = screen.getByTestId("input-estimate-title");
    fireEvent.change(title, { target: { value: " Spring install II " } }); fireEvent.blur(title);
    await waitFor(() => expect(mutations()).toHaveLength(1));
    expect(mutations()[0]).toMatchObject({ method: "PATCH", url: "/api/estimates/e1", body: { title: "Spring install II" } });
    fireEvent.click(screen.getByTestId("toggle-palette-l-plant"));
    fireEvent.change(screen.getByTestId("select-unit-l-equipment"), { target: { value: "DAY" } });
    openEstimateLineMenu("l-fee");
    fireEvent.click(await screen.findByTestId("menu-remove-line-l-fee"));
    await waitFor(() => expect(mutations()).toHaveLength(4));
    openEstimateLineMenu("l-custom");
    fireEvent.keyDown(await screen.findByTestId("menu-move-l-custom"), { key: "ArrowRight" });
    fireEvent.click(await screen.findByTestId("menu-move-l-custom-s2"));
    await waitFor(() => expect(mutations()).toHaveLength(5));
    const m = mutations();
    expect(m[1].body).toEqual({ includeInPalette: false });
    expect(m[2].body).toEqual({ unit: "DAY" });
    expect(m[3]).toMatchObject({ method: "DELETE", url: "/api/estimates/e1/versions/v2/lines/l-fee" });
    expect(m[4]).toMatchObject({ method: "PUT", url: "/api/estimates/e1/versions/v2/order",
      body: { sections: [{ id: "s1", lineIds: expect.not.arrayContaining(["l-custom"]) }, { id: "s2", lineIds: ["l-custom"] }] } });
  });
});

describe("sections", () => {
  it("never offers removal of the last section", async () => {
    detail = makeDetail({ sections: 1 });
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    expect(screen.queryByTestId("button-remove-section-s1")).toBeNull();
  });
  it("confirms removal, adds sections and renames", async () => {
    handler = (c) => c.method !== "GET" ? res(makeDetail({ sections: 1, updatedAt: "2025-04-01T11:00:00.000Z" })) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    fireEvent.click(screen.getByTestId("button-remove-section-s2"));
    fireEvent.click(await screen.findByTestId("button-confirm-remove-section"));
    await waitFor(() => expect(mutations()[0]).toMatchObject({ method: "DELETE", url: "/api/estimates/e1/versions/v2/sections/s2" }));
    await waitFor(() => expect(screen.queryByTestId("card-section-s2")).toBeNull());
    expect(screen.queryByTestId("button-remove-section-s1")).toBeNull();
    fireEvent.click(screen.getByTestId("button-add-section"));
    await waitFor(() => expect(mutations()[1]).toMatchObject({ method: "POST", url: "/api/estimates/e1/versions/v2/sections", body: { name: "New section" } }));
    const name = screen.getByTestId("input-section-name-s1");
    fireEvent.change(name, { target: { value: "Patio" } }); fireEvent.keyDown(name, { key: "Enter" }); fireEvent.blur(name);
    await waitFor(() => expect(mutations()).toHaveLength(3));
    expect(mutations()[2].body).toEqual({ name: "Patio" });
  });
});

describe("read-only and lock", () => {
  it("an accepted current version is read-only with no direct line mutation paths", async () => {
    detail = makeDetail({ status: "accepted" });
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    expect(screen.getByTestId("banner-read-only").textContent).toContain("Accepted");
    expect(screen.queryByTestId("input-estimate-title")).toBeNull();
    expect(screen.getByTestId("text-unit-l-hardscape").textContent).toBe("EA");
    expect(screen.queryByTestId("button-add-section")).toBeNull();
    expect(screen.queryByTestId("bar-add-s1")).toBeNull();
    expect(screen.queryByTestId("button-remove-line-l-plant")).toBeNull();
    const q = screen.getByTestId("input-quantity-l-plant") as HTMLInputElement;
    expect(q.disabled).toBe(true);
    fireEvent.change(q, { target: { value: "5" } }); fireEvent.keyDown(q, { key: "Enter" }); fireEvent.blur(q);
    fireEvent.click(screen.getByTestId("toggle-palette-l-plant"));
    expect(mutations()).toHaveLength(0);
    expect(screen.getByTestId("chip-version-2").textContent).toContain("Accepted");
    expect(screen.getByTestId("chip-version-2").getAttribute("aria-pressed")).toBe("true");
  });
  it("historical ?version=N loads that version read-only with the current version indicated", async () => {
    const { loc } = renderAt("/dashboard/estimates/builder/e1?version=1");
    await ready();
    expect(calls().some((c) => c.url === "/api/estimates/e1?version=1")).toBe(true);
    expect(screen.getByTestId("bar-not-current").textContent).toContain("version 1");
    expect(screen.getByTestId("banner-read-only").getAttribute("data-tone")).toBe("superseded");
    expect(screen.getByTestId("chip-version-1").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("chip-version-2").getAttribute("data-current")).toBe("true");
    expect(screen.queryByTestId("input-estimate-title")).toBeNull();
    fireEvent.click(screen.getByTestId("chip-version-2"));
    await waitFor(() => expect(loc.history?.at(-1)).toBe("/dashboard/estimates/builder/e1"));
  });
  it("void estimate is read-only", async () => {
    detail = makeDetail({ voidedAt: T0 });
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    expect(screen.getByTestId("banner-read-only").textContent).toContain("void");
    expect(screen.queryByTestId("button-add-section")).toBeNull();
  });
  it("VERSION_LOCKED refetches, shows the banner and removes editing", async () => {
    handler = (c) => c.method === "PATCH" ? res({ error: "VERSION_LOCKED" }, 409) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    const gets = () => calls().filter((c) => c.method === "GET" && c.url === "/api/estimates/e1").length;
    const before = gets();
    detail = makeDetail({ status: "sent" });
    const q = screen.getByTestId("input-quantity-l-plant");
    fireEvent.change(q, { target: { value: "3" } }); fireEvent.blur(q);
    expect(await screen.findByTestId("banner-locked")).toBeTruthy();
    await waitFor(() => expect(gets()).toBeGreaterThan(before));
    expect((screen.getByTestId("input-quantity-l-plant") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByTestId("button-add-section")).toBeNull();
  });
  it("missing estimate shows a clear not-found state", async () => {
    handler = (c) => c.url === "/api/estimates/e1" ? res({ error: "not found" }, 404) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    expect((await screen.findByTestId("builder-error")).textContent).toContain("does not exist");
  });
});

describe("races", () => {
  it("drops a mutation response that arrives after a version switch", async () => {
    let release!: () => void;
    handler = (c) => c.method === "PATCH" ? new Promise((r) => { release = () => r(res(makeDetail({ subtotal: 111, updatedAt: "2025-05-01T00:00:00.000Z" }))); }) : undefined;
    const { loc } = renderAt("/dashboard/estimates/builder/e1");
    await ready();
    const q = screen.getByTestId("input-quantity-l-plant");
    fireEvent.change(q, { target: { value: "4" } }); fireEvent.blur(q);
    await waitFor(() => expect(mutations()).toHaveLength(1));
    act(() => loc.navigate("/dashboard/estimates/builder/e1?version=1"));
    await screen.findByTestId("banner-read-only");
    await act(async () => { release(); });
    expect(screen.getByTestId("text-estimate-total").textContent).toBe("$8,734.12");
    expect(toastSpy).not.toHaveBeenCalled();
  });
  it("serializes five rapid edits and keeps later projections across failures and older responses", async () => {
    const pending: Array<(v: unknown) => void> = [];
    handler = (c) => c.method === "PATCH" ? new Promise((r) => pending.push(r)) : undefined;
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    const input = screen.getByTestId("input-quantity-l-plant") as HTMLInputElement;
    for (const value of ["2", "3", "4", "5", "6.25"]) {
      fireEvent.change(input, { target: { value } }); fireEvent.blur(input);
    }
    await waitFor(() => expect(screen.getByTestId("text-extended-l-plant").textContent).toBe("$62.50"));
    expect(input.value).toBe("6.25");
    for (const [i, quantity] of ["2", "3", "4", "5", "6.25"].entries()) {
      await waitFor(() => expect(pending).toHaveLength(i + 1));
      expect(mutations().at(-1)?.body).toEqual({ quantity });
      const next = makeDetail({ subtotal: 5000 + Number(quantity) * 1000, updatedAt: `2025-04-01T12:00:0${i}.000Z` });
      Object.assign(next.version.sections[0].lines[0], { quantity: Number(quantity).toFixed(2), extendedCents: Number(quantity) * 1000 });
      await act(async () => pending[i](i === 1 ? res({ error: "INTERNAL_ERROR" }, 500) : res(next)));
      expect(input.value).toBe("6.25");
    }
    expect(screen.getByTestId("text-estimate-total").textContent).toBe("$112.50");
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Save failed" }));
  });
  it("tenant switch remounts and never shows prior-company values", async () => {
    const { rerenderPage } = renderAt("/dashboard/estimates/builder/e1");
    await ready();
    handler = (c) => c.url === "/api/estimates/e1" ? new Promise(() => {}) : undefined;
    auth.user = { id: "u1", activeCompanyId: "c2", activeRole: "office" };
    rerenderPage();
    expect(screen.queryByTestId("text-estimate-total")).toBeNull();
    expect(screen.getByTestId("builder-loading")).toBeTruthy();
    await waitFor(() => expect(calls().filter((c) => c.url === "/api/estimates/e1").at(-1)?.headers["X-Company-Id"]).toBe("c2"));
  });
});

describe("pickers", () => {
  const ok = () => res(makeDetail({ updatedAt: "2025-04-01T11:00:00.000Z" }), 201);
  async function open(type: string) {
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    const terms: Record<string, string> = { hardscape: "paver", irrigation: "valve", plant: "maple", labor: "design", equipment: "skid", fee: "disposal", custom: "Boulder set" };
    return openEstimatePicker(type, terms[type]);
  }
  const posted = () => mutations().find((c) => c.method === "POST")?.body;

  it("hardscape: search autofocus, category chips, inactive hidden, Enter adds reference + quantity only", async () => {
    handler = (c) => {
      if (c.method === "POST") return ok();
      if (c.url.startsWith("/api/hardscape-catalog")) return res({ categories: ["pavers"], items: [
        { id: "h1", name: "Holland paver", sku: "PV", description: "60mm", unit: "sqft", category: "pavers", retailPriceCents: 875, wholesaleCostCents: 412, isActive: true },
        { id: "h2", name: "Old paver", sku: null, description: null, unit: "sqft", category: "pavers", retailPriceCents: 1, wholesaleCostCents: 1, isActive: false },
      ] });
      return undefined;
    };
    await open("hardscape");
    const search = screen.getByTestId("input-picker-search");
    expect(document.activeElement).toBe(search);
    await screen.findByTestId("option-h1");
    expect(screen.queryByTestId("option-h2")).toBeNull();
    expect(screen.getByTestId("option-h1").textContent).toContain("cost $4.12");
    fireEvent.click(screen.getByTestId("chip-picker-category-pavers"));
    await waitFor(() => expect(calls().some((c) => c.url.includes("category=pavers"))).toBe(true));
    fireEvent.change(screen.getByTestId("input-picker-quantity"), { target: { value: "120" } });
    await screen.findByTestId("option-h1");
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("dialog-add-line")).toBeNull());
    expect(posted()).toEqual({ lineType: "hardscape", sectionId: "s1", quantity: "120", hardscapeCatalogItemId: "h1" });
  });

  it("irrigation: brand filter and reference-only payload", async () => {
    handler = (c) => {
      if (c.method === "POST") return ok();
      if (c.url.startsWith("/api/irrigation-catalog")) return res({ categories: ["valves"], brands: ["Rain Bird"], items: [
        { id: "i1", name: "1in valve", sku: "RB", description: null, unit: "ea", category: "valves", retailPriceCents: 3400, wholesaleCostCents: 2100, isActive: true }] });
      return undefined;
    };
    await open("irrigation");
    fireEvent.click(await screen.findByTestId("chip-picker-brand-Rain Bird"));
    await waitFor(() => expect(calls().some((c) => c.url.includes("brand=Rain"))).toBe(true));
    fireEvent.doubleClick(await screen.findByTestId("option-i1"));
    await waitFor(() => expect(posted()).toEqual({ lineType: "irrigation", sectionId: "s1", quantity: "1", irrigationCatalogItemId: "i1" }));
  });

  it("plant: sends the size-row id (not the variety) and disables sizes without a reference", async () => {
    handler = (c) => {
      if (c.method === "POST") return ok();
      if (c.url.startsWith("/api/plant-library/items")) return res([{ varietyKey: "acer-rubrum", commonName: "Red maple", botanicalName: "Acer rubrum", category: "tree", sizes: [
        { id: "row-15", isActive: true, productCode: "AR15", sizeCode: "15", sizeLabel: "#15", onHand: 0, salePrice: "189.00", wholesaleCost: "92.5" },
        { productCode: "AR5", sizeCode: "5", sizeLabel: "#5", onHand: 3, salePrice: null, wholesaleCost: null },
        { id: "row-x", isActive: false, productCode: "ARX", sizeCode: "x", sizeLabel: "#x", onHand: 9, salePrice: null, wholesaleCost: null }] }]);
      return undefined;
    };
    await open("plant");
    const row = await screen.findByTestId("option-acer-rubrum-AR15");
    expect(calls().some((c) => c.url.includes("inStockOnly=false") && c.url.includes("activeOnly=true"))).toBe(true);
    expect(row.textContent).toContain("0 on hand");
    expect(row.textContent).toContain("cost $92.50");
    expect(screen.queryByTestId("option-acer-rubrum-ARX")).toBeNull();
    fireEvent.click(screen.getByTestId("option-acer-rubrum-AR5"));
    expect(screen.getByTestId("option-acer-rubrum-AR5").textContent).toContain("Size reference unavailable");
    expect(posted()).toBeUndefined();
    fireEvent.doubleClick(row);
    await waitFor(() => expect(posted()).toEqual({ lineType: "plant", sectionId: "s1", quantity: "1", plantCatalogItemId: "row-15" }));
  });

  it("labor: resolved rows with source badges, text-only warning, unset disabled, rateKey only", async () => {
    handler = (c) => c.method === "POST" ? ok() : undefined;
    await open("labor");
    fireEvent.change(screen.getByTestId("input-picker-search"), { target: { value: "" } });
    expect((await screen.findByTestId("warn-design")).textContent).toContain("you'll set the price");
    const ghost = await screen.findByTestId("option-ghost");
    expect(ghost.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(ghost);
    expect(posted()).toBeUndefined();
    expect(screen.getByTestId("option-crew").textContent).toContain("contract");
    fireEvent.keyDown(screen.getByTestId("input-picker-search"), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByTestId("input-picker-search"), { key: "Enter" });
    await waitFor(() => expect(posted()).toEqual({ lineType: "labor", sectionId: "s1", quantity: "1", rateKey: "design" }));
  });

  it.each([["equipment", "landscape_labor"], ["fee", "fees_surcharges"]])("%s quick list hides inactive and Free-type defaults umbrella to %s", async (kind, umbrella) => {
    handler = (c) => {
      if (c.method === "POST") return ok();
      if (c.url.startsWith("/api/quick-items")) return res([
        { id: "q1", kind, label: "Skid steer", defaultUnit: "day", defaultRateCents: null, umbrellaKey: umbrella, isActive: true, sortOrder: 0, companyId: "c1" },
        { id: "q2", kind, label: "Retired", defaultUnit: "day", defaultRateCents: 100, umbrellaKey: umbrella, isActive: false, sortOrder: 1, companyId: "c1" }]);
      return undefined;
    };
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    await openEstimatePicker(kind, "skid");
    expect((await screen.findByTestId("option-q1")).textContent).toContain("no default — you set the price");
    expect(screen.queryByTestId("option-q2")).toBeNull();
    fireEvent.doubleClick(screen.getByTestId("option-__free"));
    expect((screen.getByTestId("select-free-umbrella") as HTMLSelectElement).value).toBe(umbrella);
    fireEvent.change(screen.getByTestId("input-free-name"), { target: { value: "Dump run" } });
    fireEvent.change(screen.getByTestId("select-free-unit"), { target: { value: "FLAT" } });
    fireEvent.change(screen.getByTestId("input-free-rate"), { target: { value: "85" } });
    fireEvent.change(screen.getByTestId("input-free-quantity"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("button-free-add"));
    await waitFor(() => expect(posted()).toEqual({ lineType: kind, sectionId: "s1", quantity: "2", name: "Dump run", unit: "FLAT", unitPriceCents: 8500, umbrellaKey: umbrella }));
  });

  it("quick-list reference sends quickItemId only", async () => {
    handler = (c) => {
      if (c.method === "POST") return ok();
      if (c.url.startsWith("/api/quick-items")) return res([{ id: "q1", kind: "fee", label: "Disposal", defaultUnit: "ea", defaultRateCents: 4500, umbrellaKey: "fees_surcharges", isActive: true, sortOrder: 0, companyId: "c1" }]);
      return undefined;
    };
    await open("fee");
    fireEvent.doubleClick(await screen.findByTestId("option-q1"));
    await waitFor(() => expect(posted()).toEqual({ lineType: "fee", sectionId: "s1", quantity: "1", quickItemId: "q1" }));
  });

  it("custom form requires a category (no default) and validates rate", async () => {
    handler = (c) => c.method === "POST" ? ok() : c.url.startsWith("/api/estimates/service-categories") ? res([]) : undefined;
    await open("custom");
    expect(screen.queryByTestId("select-free-umbrella")).toBeNull();
    expect((screen.getByTestId("button-free-add") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("chip-custom-category-hardscape"));
    fireEvent.change(screen.getByTestId("input-free-name"), { target: { value: "Boulder set" } });
    fireEvent.change(screen.getByTestId("input-free-rate"), { target: { value: "abc" } });
    fireEvent.click(screen.getByTestId("button-free-add"));
    expect(posted()).toBeUndefined();
    fireEvent.change(screen.getByTestId("input-free-rate"), { target: { value: "450" } });
    fireEvent.click(screen.getByTestId("button-free-add"));
    await waitFor(() => expect(posted()).toEqual({ lineType: "custom", sectionId: "s1", quantity: "1", name: "Boulder set", unit: "EA", unitPriceCents: 45000, umbrellaKey: "landscape_materials", reportCategory: "Hardscape & materials" }));
    await waitFor(() => expect(screen.queryByTestId("dialog-add-line")).toBeNull());
  });
});

describe("list page", () => {
  const row = { id: "e1", companyId: "c1", customerId: "cu1", ticketId: "t1", estimateNumber: "E-2025-0042", title: "Spring install", currentVersionId: "v2",
    voidedAt: null, voidReason: null, createdById: null, createdAt: T0, updatedAt: T0, customerName: "Ridge HOA", currentVersionNumber: 2, currentVersionStatus: "draft", subtotalCents: 873412, totalCents: 873412 };
  it("renders rows, searches, toggles void and creates", async () => {
    handler = (c) => {
      if (c.method === "POST" && c.url === "/api/estimates") return res(makeDetail(), 201);
      if (c.url.startsWith("/api/estimates?") || c.url === "/api/estimates") return res([row]);
      return undefined;
    };
    const { loc } = renderAt("/dashboard/estimates/builder");
    const r = await screen.findByTestId("row-estimate-e1");
    expect(within(r).getByTestId("text-subtotal-e1").textContent).toBe("$8,734.12");
    expect(within(r).getByTestId("text-version-e1").textContent).toBe("v2 · Draft");
    expect(within(r).getByTestId("link-ticket-e1").getAttribute("href")).toBe("/dashboard/projects/requests/t1?return=%2Fdashboard%2Festimates%2Fbuilder");
    expect(within(r).getByTestId("link-estimate-e1").getAttribute("href")).toBe("/dashboard/estimates/builder/e1?return=%2Fdashboard%2Festimates%2Fbuilder");
    fireEvent.change(screen.getByTestId("input-search"), { target: { value: "ridge" } });
    await waitFor(() => expect(calls().some((c) => c.url === "/api/estimates?search=ridge")).toBe(true));
    fireEvent.click(screen.getByTestId("switch-show-void"));
    await waitFor(() => expect(calls().some((c) => c.url === "/api/estimates?search=ridge&includeVoid=true")).toBe(true));
    fireEvent.click(screen.getByTestId("button-project-center-new"));
    fireEvent.click(await screen.findByTestId("button-create-estimate"));
    expect(screen.getByTestId("error-customer")).toBeTruthy();
    expect(screen.getByTestId("pick-customer").getAttribute("data-company")).toBe("c1");
    fireEvent.click(screen.getByTestId("pick-customer"));
    fireEvent.change(screen.getByTestId("input-estimate-title"), { target: { value: "Fall cleanup" } });
    fireEvent.click(screen.getByTestId("button-create-estimate"));
    await waitFor(() => expect(loc.history?.at(-1)).toBe("/dashboard/estimates/builder/e1?return=%2Fdashboard%2Festimates%2Fbuilder"));
    expect(mutations()[0]).toMatchObject({ body: { customerId: "cu1", title: "Fall cleanup" }, headers: { "X-Company-Id": "c1" } });
  });
  it("shows error with retry and empty state", async () => {
    handler = (c) => c.url.startsWith("/api/estimates") ? res({ error: "x" }, 500) : undefined;
    renderAt("/dashboard/estimates/builder");
    expect(await screen.findByTestId("estimates-error")).toBeTruthy();
    cleanup();
    handler = () => undefined;
    renderAt("/dashboard/estimates/builder");
    expect(await screen.findByTestId("estimates-empty")).toBeTruthy();
  });
});

describe("navigation and Spanish copy", () => {
  it("the list shows the Project Center menu with Estimates active and catalog entries unchanged", async () => {
    expect(isEstimatesHubPage("/dashboard/estimates/builder")).toBe(true);
    expect(isEstimatesHubPage("/dashboard/estimates/builder/e1")).toBe(true);
    expect(isEstimatesHubPage("/dashboard/estimates")).toBe(false);
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    renderAt("/dashboard/estimates/builder");
    await screen.findByTestId("estimates-empty");
    expect(screen.getByRole("navigation", { name: "Project Center navigation" })).toBeTruthy();
    expect(screen.getByTestId("flow-estimates").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("flow-estimates").getAttribute("href")).toBe("/dashboard/estimates?stage=estimates");
    expect(screen.getByTestId("flow-hardscape").getAttribute("href")).toBe("/dashboard/estimates/catalogs/hardscape");
    expect(screen.getByTestId("step-band").textContent).toContain("Estimates");
  });
  it("renders the builder in Spanish", async () => {
    await i18n.changeLanguage("es");
    renderAt("/dashboard/estimates/builder/e1");
    await ready();
    expect(screen.getByTestId("pill-status-draft").textContent).toBe("v2 · Borrador");
    expect(screen.getByTestId("card-internal-margin").textContent).toContain("INTERNO");
    expect(screen.getByTestId("text-unknown-cost").textContent).toContain("3 líneas sin costo");
    expect(screen.getByTestId("button-add-section").textContent).toContain("Agregar sección");
  });
});
