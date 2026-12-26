// @vitest-environment jsdom
// IC12: the invoice draft uses the estimate line editor (search, swap, reset, duplicate, sections).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({
  user: { id: "u1", activeCompanyId: "c1", activeRole: "office", activeTags: [] as string[], isSuperAdminBool: false } as Record<string, unknown>,
  request: null as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  fx.request = vi.fn();
  return { ...real, apiRequest: (...a: unknown[]) => (fx.request as unknown as (...x: unknown[]) => unknown)(...a) };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));

import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import InvoiceEditorPage from "./InvoiceEditor";
import { invoiceOrderFrom, invoicePatchBody, toEstimateLine } from "@/components/invoices/InvoiceLineEditor";
import { RevisionBanner } from "@/components/invoices/InvoiceRevisions";
import { InvoiceDetailsCard } from "@/components/invoices/InvoiceDetailsCard";
import type { InvoiceDetailDto } from "@/lib/invoices";

const T = "2026-11-24T22:10:00.000Z";
const ready = { ready: true, problems: [], warnings: [] };
type Obj = Record<string, unknown>;
function line(id: string, over: Obj = {}) {
  return { id, companyId: "c1", invoiceId: "i1", displayOrder: 0, category: "landscape_labor", description: `Line ${id}`, quantity: "2.00", unit: "hr",
    rateCents: 8500, amountCents: 17000, sourceType: "manual", sourceId: null, sourceLabel: null, rateKey: null, termId: null, rateSource: null,
    resolvedRateCents: null, live: true, addedById: null, createdAt: T, updatedAt: T, lineType: null, detail: null,
    plantCatalogItemId: null, hardscapeCatalogItemId: null, irrigationCatalogItemId: null, quickItemId: null, unitCostCents: null, ...over };
}
function inv(over: Obj = {}) {
  const lines: Obj[] = (over.lines as Obj[] | undefined) ?? [line("l1")];
  const subtotal = lines.reduce((n, l) => n + ((l.amountCents as number | null) ?? 0), 0);
  return { id: "i1", companyId: "c1", customerId: "cust1", invoicePrefix: "PR", invoiceSeq: 1001, revision: 0, kind: "standalone", periodMonth: null,
    title: "Replace 3 dead junipers", status: "draft", qboState: "not_pushed", deliveryState: "not_sent", paymentState: "unpaid", txnDate: null, dueDate: null,
    termsLabel: null, poNumber: null, memo: null, billToSnapshot: null, workLocationSnapshot: null, subtotalCents: subtotal, workLocationLabel: null,
    workLocationDescription: null, laborDiscountKind: null, laborDiscountValue: null, laborDiscountLabel: null, totalDiscountKind: null, totalDiscountValue: null,
    totalDiscountLabel: null, laborDiscountCents: 0, totalDiscountCents: 0, preTaxTotalCents: subtotal, taxCents: null, totalCents: null, balanceCents: null,
    qboInvoiceId: null, qboSyncToken: null, qboDocNumber: null, qboLastSyncedAt: null, supersedesInvoiceId: null, pdfObjectKey: null, sourceSummary: "Manual",
    createdById: null, issuedById: null, issuedAt: null, cancelledAt: null, cancelReason: null, createdAt: T, updatedAt: T,
    number: "PR-1001", customerName: "Northview Townhomes", lineCount: lines.length, unpricedCount: 0, pushReadiness: ready,
    propertyAddress: "410 Prairie Rd, Fort Collins", ...over, lines };
}

const qi = (id: string, kind: string, label: string, o: Obj = {}) => ({
  id, kind, label, defaultUnit: "EA", defaultRateCents: 4500, umbrellaKey: kind === "fee" ? "fees_surcharges" : "landscape_labor", isActive: true, sortOrder: 0,
  companyId: "c1", serviceCategoryId: null, serviceCategoryName: null, serviceCategoryIsActive: null, ...o,
});
/** Catalog GETs for the seven searches; everything else is per test. */
function catalogGet(url: string): unknown {
  // Invoices read catalogs through invoice-authorized endpoints (IC12 review): same shapes, invoice auth.
  if (url.startsWith("/api/invoices/picker/plants")) return catalogGet("/api/plant-library/items");
  if (url.startsWith("/api/invoices/picker/hardscape")) return catalogGet("/api/hardscape-catalog");
  if (url.startsWith("/api/invoices/picker/irrigation")) return catalogGet("/api/irrigation-catalog");
  if (url.startsWith("/api/invoices/picker/quick-items")) return catalogGet(url.replace("/api/invoices/picker/quick-items", "/api/quick-items"));
  if (url.startsWith("/api/invoices/picker/service-categories")) return catalogGet("/api/estimates/service-categories");
  if (/^\/api\/invoices\/[^/]+\/labor-rates/.test(url)) return catalogGet("/api/estimates/rates/preview");
  if (url.startsWith("/api/plant-library/items")) return [{ varietyKey: "pa.v", commonName: "Pampas grass", botanicalName: "Cortaderia", category: "grass", sizes: [
    { id: "ps1", isActive: true, productCode: "P1", sizeCode: "1", sizeLabel: "#1", onHand: 4, salePrice: "18", wholesaleCost: "7" }] }];
  if (url.startsWith("/api/hardscape-catalog")) return { categories: [], items: [
    { id: "h1", name: "Paver patio", sku: null, description: null, unit: "SF", category: "general", retailPriceCents: 1200, wholesaleCostCents: null, isActive: true, umbrellaKey: "landscape_materials" }] };
  if (url.startsWith("/api/irrigation-catalog")) return { categories: [], brands: [], items: [] };
  if (url.startsWith("/api/estimates/rates/preview")) return { items: [
    { rateKey: "irrigation_hourly", label: "Irrigation tech", unit: "HR", priceText: null, cardRateCents: 9500, cardPriceText: null, contractRateCents: 9800,
      contractPriceText: null, rateCents: 9800, source: "contract", line: "irrigation", termId: "t1" }], governingContexts: [] };
  if (url.startsWith("/api/quick-items?kind=fee")) return [qi("fe1", "fee", "Pallet disposal")];
  if (url.startsWith("/api/quick-items")) return [];
  if (url.startsWith("/api/estimates/service-categories")) return [];
  if (url.startsWith("/api/estimates/catalog-matches")) return [];
  return undefined;
}

let detail: Obj = inv();
let mutate: (method: string, url: string, body: Obj) => unknown = () => detail;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
beforeEach(async () => {
  queryClient.clear();
  detail = inv();
  mutate = () => detail;
  fx.request.mockReset();
  fx.request.mockImplementation(async (method: string, url: string, body: Obj) => {
    if (method !== "GET") return json(await mutate(method, url, body), method === "POST" ? 201 : 200);
    const path = url.split("?")[0];
    if (path === "/api/invoices/feature") return json({ enabled: true });
    if (path === "/api/invoices/i1") return json(detail);
    if (path === "/api/invoices/i1/events") return json([]);
    if (path === "/api/invoices/payments/status") return json({ lastCheckedAt: null, running: false });
    const c = catalogGet(url);
    if (c !== undefined) return json(c);
    throw new Error(`404: {"error":"NOT_MOCKED","key":"${method} ${path}"}`);
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  await i18n.changeLanguage("en");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mountEditor() {
  const { hook } = memoryLocation({ path: "/dashboard/invoicing/invoices/i1" });
  return render(<QueryClientProvider client={queryClient}><TooltipProvider><Router hook={hook}>
    <Route path="/dashboard/invoicing/invoices/:id" component={InvoiceEditorPage} /></Router></TooltipProvider></QueryClientProvider>);
}
const sent = (method: string, url: string) => fx.request.mock.calls.filter((c) => c[0] === method && c[1] === url);
describe.each(["en", "es"])("IC15 invoice screens in %s", language => {
  beforeEach(async () => { await i18n.changeLanguage(language); });
  it("dismisses Revise with Not now, never Keep draft", async () => {
    detail = inv({ status: "issued", qboInvoiceId: "mock", paymentState: "unpaid" });
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-revise-invoice"));
    const button = await screen.findByRole("button", { name: language === "en" ? "Not now" : "Ahora no" });
    expect(screen.queryByRole("button", { name: language === "en" ? "Keep draft" : "Conservar borrador" })).toBeNull();
    fireEvent.click(button);
    expect(screen.queryByRole("button", { name: language === "en" ? "Not now" : "Ahora no" })).toBeNull();
  });
  it("pluralizes single and multiple section lines through the shared estimate component", async () => {
    detail = inv({ lines: [line("l1", { sectionLabel: "One" }), line("l2", { sectionLabel: "Two", displayOrder: 1 }), line("l3", { sectionLabel: "Two", displayOrder: 2 })] });
    mountEditor();
    expect(await screen.findByText(language === "en" ? "1 line" : "1 línea")).toBeTruthy();
    expect(await screen.findByText(language === "en" ? "2 lines" : "2 líneas")).toBeTruthy();
  });
  it("assembles three plural-aware revision summary parts including singular changed", () => {
    const invoice = inv({ supersedesInvoiceId: "old", revision: 1,
      revisionChanges: { added: 1, removed: 2, changed: 1, beforeCents: 10000, afterCents: 20000 } });
    render(<Router><RevisionBanner invoice={invoice as unknown as InvoiceDetailDto} /></Router>);
    expect(screen.getByTestId("revision-diff").textContent).toContain(language === "en"
      ? "1 line added · 2 removed · 1 changed" : "1 línea añadida · 2 eliminadas · 1 modificada");
  });
  it.each([
    ["draft", "unpaid", "drafts"], ["cancelled", "paid", "drafts"], ["issued", "paid", "paid"],
    ["issued", "partial", "in_quickbooks"], ["issued", "unpaid", "in_quickbooks"],
    ["void", "paid", "in_quickbooks"], ["superseded", "paid", "in_quickbooks"],
  ])("selects rail %s/%s correctly", async (status, paymentState, key) => {
    detail = inv({ status, paymentState }); mountEditor();
    await screen.findByTestId("page-invoice-editor");
    await waitFor(() => expect(screen.getByTestId(`rail-${key}`).getAttribute("aria-current")).toBe("page"));
  });
  it("lets the full long title own remaining width and uses a wrapping field", async () => {
    const title = "A sixty character invoice title for landscaping work on site";
    expect(title.length).toBe(60);
    detail = inv({ title }); mountEditor();
    const input = await screen.findByTestId("input-invoice-title");
    expect((input as HTMLTextAreaElement).value).toBe(title);
    expect(input.tagName).toBe("TEXTAREA");
    expect(input.parentElement?.className).toContain("flex-[1_1_36rem]");
    expect(input.closest("header")?.querySelector(".flex-wrap")).toBeTruthy();
  });
  it.each([["West gate", "Behind barn", "· Behind barn"], ["", "Behind barn", "Behind barn"], ["West gate", "", null]])(
    "separates job work-location only when both parts exist", (label, description, expected) => {
      const invoice = inv({ workLocationLabel: label, workLocationDescription: description, propertyAddress: "", sourceJob: { id: "job" } });
      render(<InvoiceDetailsCard invoice={invoice as unknown as InvoiceDetailDto} editable={false} companyId="c1" userId="u1" onPatch={async () => true} />);
      expect(screen.queryByTestId("text-work-location-description")?.textContent ?? null).toBe(expected);
    });
  it("adds the default positive surcharge using captured-company PATCH, edits dollars and removes it", async () => {
    mutate = (_m, _u, body) => {
      if ("fuelSurcharge" in body) {
        const f = body.fuelSurcharge as { kind: string; value: string; label: string } | null;
        detail = { ...detail, fuelSurchargeKind: f?.kind ?? null, fuelSurchargeValue: f ? 299 : null,
          fuelSurchargeLabel: f?.label ?? null, fuelSurchargeCents: f ? 508 : 0, preTaxTotalCents: f ? 17508 : 17000 };
      }
      return detail;
    };
    mountEditor();
    fireEvent.click(await screen.findByTestId("button-add-discount-fuel"));
    expect((screen.getByTestId("input-discount-fuel-value") as HTMLInputElement).value).toBe("2.99");
    expect((screen.getByTestId("input-discount-fuel-label") as HTMLInputElement).value).toBe("Fuel surcharge");
    fireEvent.click(screen.getByTestId("button-discount-fuel-save"));
    expect((await screen.findByTestId("text-discount-fuel-amount")).textContent).toContain("+");
    const call = sent("PATCH", "/api/invoices/i1")[0];
    expect(call[2]).toEqual({ fuelSurcharge: { kind: "percent", value: "2.99", label: "Fuel surcharge" } });
    expect(call[3]).toMatchObject({ headers: { "X-Company-Id": "c1" } });
    fireEvent.click(screen.getByTestId("button-edit-discount-fuel"));
    fireEvent.click(screen.getByTestId("toggle-discount-fuel-amount"));
    fireEvent.change(screen.getByTestId("input-discount-fuel-value"), { target: { value: "50" } });
    fireEvent.change(screen.getByTestId("input-discount-fuel-label"), { target: { value: "Fuel fee" } });
    fireEvent.click(screen.getByTestId("button-discount-fuel-save"));
    await waitFor(() => expect(sent("PATCH", "/api/invoices/i1")).toHaveLength(2));
    expect(sent("PATCH", "/api/invoices/i1")[1][2]).toEqual({ fuelSurcharge: { kind: "amount", value: "50", label: "Fuel fee" } });
    fireEvent.click(await screen.findByTestId("button-remove-discount-fuel"));
    await screen.findByTestId("button-add-discount-fuel");
    expect(sent("PATCH", "/api/invoices/i1")[2][2]).toEqual({ fuelSurcharge: null });
  });
  it.each([0, 5382])("shows issued surcharge only when positive (%s) without edit controls", async cents => {
    detail = inv({ status: "issued", fuelSurchargeKind: "percent", fuelSurchargeValue: 299, fuelSurchargeCents: cents });
    mountEditor(); await screen.findByTestId("page-invoice-editor");
    expect(!!screen.queryByTestId("row-discount-fuel")).toBe(cents > 0);
    expect(screen.queryByTestId("button-add-discount-fuel")).toBeNull();
    expect(screen.queryByTestId("button-edit-discount-fuel")).toBeNull();
    expect(screen.queryByTestId("button-remove-discount-fuel")).toBeNull();
  });
});
async function search(bar: string, q: string) {
  fireEvent.change(await screen.findByTestId(`input-section-search-${bar}`), { target: { value: q } });
  return within(await screen.findByTestId(`panel-section-search-${bar}`));
}
function openLineMenu(id: string) {
  const trigger = screen.getByTestId(`button-line-menu-${id}`);
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
}

describe("IC12 invoice line editor", () => {
  it("1: an irrigation labor line from search gets the contract rate, unit HR and the estimate row layout", async () => {
    const added = line("lab", { displayOrder: 1, category: "irrigation_labor", description: "Irrigation tech", quantity: "1", unit: "HR", rateCents: 9800,
      amountCents: 9800, lineType: "labor", rateKey: "irrigation_hourly", rateSource: "contract", termId: "t1" });
    mutate = (m, u) => { if (m === "POST" && u === "/api/invoices/i1/lines") detail = inv({ lines: [line("l1"), added] }); return detail; };
    mountEditor();
    const panel = await search("invoice", "irr");
    fireEvent.click(await panel.findByTestId("search-option-labor-irrigation_hourly"));
    await waitFor(() => expect(sent("POST", "/api/invoices/i1/lines")).toHaveLength(1));
    const [, , body, opts] = sent("POST", "/api/invoices/i1/lines")[0];
    expect(body).toEqual({ lineType: "labor", rateKey: "irrigation_hourly", quantity: "1" });
    expect(opts.headers["X-Company-Id"]).toBe("c1");
    const row = await screen.findByTestId("row-line-lab");
    expect(row.getAttribute("data-line-type")).toBe("labor");
    expect(row.className).toContain("estimate-line-row");
    expect(screen.getByTestId("text-unit-lab").textContent).toBe("HR");
    expect((screen.getByTestId("input-rate-lab") as HTMLInputElement).value).toBe("98.00");
    expect(screen.getByTestId("text-extended-lab").textContent).toBe("$98.00");
    expect(within(screen.getByTestId("card-section-irrigation_labor")).getByTestId("row-line-lab")).toBeTruthy();
  });

  it("2: plant, hardscape and fee rows land in their category cards; a Custom line can be saved to the catalog", async () => {
    const lines: Obj[] = [line("l1")];
    const byBody: Record<string, Obj> = {
      plant: line("pl", { category: "plants", description: "Pampas grass #1", unit: "EA", lineType: "plant", plantCatalogItemId: "ps1", rateSource: "catalog", detail: "Plant Library · grass · #1" }),
      hardscape: line("hs", { category: "landscape_materials", description: "Paver patio", unit: "SF", lineType: "hardscape", hardscapeCatalogItemId: "h1", rateSource: "catalog" }),
      fee: line("fe", { category: "fees_surcharges", description: "Pallet disposal", unit: "EA", lineType: "fee", quickItemId: "fe1", rateSource: "quick_list" }),
      custom: line("cu", { category: "landscape_materials", description: "Rip rap", unit: "CU. YD", lineType: "hardscape", hardscapeCatalogItemId: "h9", rateSource: "catalog", detail: "6in" }),
    };
    mutate = (m, u, b) => {
      if (m === "POST" && u === "/api/invoices/i1/lines") { lines.push({ ...byBody[b.lineType as string], displayOrder: lines.length }); detail = inv({ lines: [...lines] }); }
      return detail;
    };
    mountEditor();
    let panel = await search("invoice", "pa");
    fireEvent.click(await panel.findByTestId("search-option-plant-pa.v-P1"));
    await screen.findByTestId("row-line-pl");
    panel = await search("invoice", "pav");
    fireEvent.click(await panel.findByTestId("search-option-hardscape-h1"));
    await screen.findByTestId("row-line-hs");
    panel = await search("invoice", "pallet");
    fireEvent.click(await panel.findByTestId("search-option-fee-fe1"));
    await screen.findByTestId("row-line-fe");
    expect(sent("POST", "/api/invoices/i1/lines").map((c) => c[2])).toEqual([
      { lineType: "plant", plantCatalogItemId: "ps1", quantity: "1" },
      { lineType: "hardscape", hardscapeCatalogItemId: "h1", quantity: "1" },
      { lineType: "fee", quickItemId: "fe1", quantity: "1" },
    ]);
    expect(within(screen.getByTestId("card-section-plants")).getByTestId("row-line-pl")).toBeTruthy();
    expect(within(screen.getByTestId("card-section-landscape_materials")).getByTestId("row-line-hs")).toBeTruthy();
    expect(within(screen.getByTestId("card-section-fees_surcharges")).getByTestId("row-line-fe")).toBeTruthy();
    expect((screen.getByTestId("input-description-pl") as HTMLInputElement).value).toBe("Plant Library · grass · #1");
    // Plant palette controls are estimate-only.
    expect(screen.queryByTestId("toggle-palette-pl")).toBeNull();

    panel = await search("invoice", "rip rap");
    fireEvent.click(await panel.findByTestId("search-create-custom"));
    await screen.findByTestId("dialog-add-line");
    fireEvent.click(await screen.findByTestId("chip-custom-category-hardscape"));
    fireEvent.click(screen.getByTestId("checkbox-save-catalog"));
    fireEvent.change(screen.getByTestId("input-free-name"), { target: { value: "Rip rap" } });
    fireEvent.change(screen.getByTestId("input-free-rate"), { target: { value: "60" } });
    fireEvent.change(screen.getByTestId("input-free-quantity"), { target: { value: "3" } });
    fireEvent.change(screen.getByTestId("select-free-unit"), { target: { value: "CU. YD" } });
    fireEvent.change(screen.getByTestId("input-free-detail"), { target: { value: "6in" } });
    fireEvent.click(screen.getByTestId("button-free-add"));
    await screen.findByTestId("row-line-cu");
    const custom = sent("POST", "/api/invoices/i1/lines")[3][2];
    expect(custom).toEqual({ lineType: "custom", quantity: "3", name: "Rip rap", detail: "6in", unit: "CU. YD", unitPriceCents: 6000,
      umbrellaKey: "landscape_materials", reportCategory: "Hardscape & materials", saveToCatalog: { catalog: "hardscape" } });
    expect(custom).not.toHaveProperty("sectionId");
    expect(within(screen.getByTestId("card-section-landscape_materials")).getByTestId("row-line-cu")).toBeTruthy();
  });

  it("3: Swap posts a replace that keeps the price; Reset to catalog price sends priceOnly and keeps the edited detail", async () => {
    const hs = line("hs", { category: "landscape_materials", description: "Paver patio", unit: "SF", quantity: "10", rateCents: 1500, amountCents: 15000,
      lineType: "hardscape", hardscapeCatalogItemId: "h1", rateSource: "manual", detail: "Edited by office" });
    detail = inv({ lines: [hs] });
    mutate = (m, u, b) => {
      if (u === "/api/invoices/i1/lines/hs/replace") detail = inv({ lines: [b.priceOnly ? { ...hs, rateCents: 1200, amountCents: 12000, rateSource: "catalog" } : hs] });
      return detail;
    };
    mountEditor();
    await screen.findByTestId("row-line-hs");
    openLineMenu("hs");
    fireEvent.click(await screen.findByTestId("menu-reset-price-hs"));
    await waitFor(() => expect(sent("POST", "/api/invoices/i1/lines/hs/replace")).toHaveLength(1));
    expect(sent("POST", "/api/invoices/i1/lines/hs/replace")[0][2]).toEqual({ lineType: "hardscape", hardscapeCatalogItemId: "h1", keepPrice: false, priceOnly: true });
    await waitFor(() => expect(screen.getByTestId("text-extended-hs").textContent).toBe("$120.00"));
    expect((screen.getByTestId("input-description-hs") as HTMLInputElement).value).toBe("Edited by office");
    expect(screen.queryByTestId("menu-reset-price-hs")).toBeNull();

    fireEvent.click(screen.getByTestId("text-line-name-hs"));
    const panel = await search("swap-hs", "pav");
    fireEvent.click(await panel.findByTestId("search-option-hardscape-h1"));
    await waitFor(() => expect(sent("POST", "/api/invoices/i1/lines/hs/replace")).toHaveLength(2));
    expect(sent("POST", "/api/invoices/i1/lines/hs/replace")[1][2]).toEqual({ lineType: "hardscape", hardscapeCatalogItemId: "h1", keepPrice: true });
  });

  it("4: an MA draft search offers no plant, hardscape or labor rows, only fees", async () => {
    detail = inv({ invoicePrefix: "MA", number: "MA-1001", lines: [line("l1", { category: "grounds_contract" })] });
    mountEditor();
    const panel = await search("invoice", "pa");
    expect(await panel.findByTestId("search-option-fee-fe1")).toBeTruthy();
    expect(panel.queryByTestId("search-option-plant-pa.v-P1")).toBeNull();
    expect(panel.queryByTestId("search-option-hardscape-h1")).toBeNull();
    expect(panel.queryByTestId("search-option-labor-irrigation_hourly")).toBeNull();
  });

  it("4b: an MA Custom line can post to the draft's own contract category, which is never saved to a catalog", async () => {
    detail = inv({ invoicePrefix: "MA", number: "MA-1001", lines: [line("l1", { category: "grounds_contract" })] });
    mutate = (m, u) => {
      if (m === "POST" && u === "/api/invoices/i1/lines") detail = inv({ invoicePrefix: "MA", number: "MA-1001", lines: [line("l1", { category: "grounds_contract" }),
        line("cu", { displayOrder: 1, category: "chemical_contract", description: "Extra weed spray", unit: "EA", lineType: "custom", rateSource: "manual" })] });
      return detail;
    };
    mountEditor();
    const panel = await search("invoice", "weed");
    fireEvent.click(await panel.findByTestId("search-create-custom"));
    await screen.findByTestId("dialog-add-line");
    expect(screen.queryByTestId("chip-custom-category-hardscape")).toBeNull();
    expect(await screen.findByTestId("chip-custom-category-invoice-grounds_contract")).toBeTruthy();
    fireEvent.click(screen.getByTestId("chip-custom-category-invoice-chemical_contract"));
    expect((screen.getByTestId("checkbox-save-catalog") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId("text-save-reason").textContent).toBe("Contract categories are for this invoice only");
    fireEvent.change(screen.getByTestId("input-free-name"), { target: { value: "Extra weed spray" } });
    fireEvent.change(screen.getByTestId("input-free-rate"), { target: { value: "40" } });
    fireEvent.click(screen.getByTestId("button-free-add"));
    await screen.findByTestId("row-line-cu");
    expect(sent("POST", "/api/invoices/i1/lines")[0][2]).toEqual({ lineType: "custom", quantity: "1", name: "Extra weed spray", unit: "EA",
      unitPriceCents: 4000, umbrellaKey: "chemical_contract", reportCategory: "Chemical contract" });
    expect(within(screen.getByTestId("card-section-chemical_contract")).getByTestId("row-line-cu")).toBeTruthy();
  });

  it("4c: a billing-tagged field user searches labor and fees through invoice endpoints and cannot save to a catalog", async () => {
    fx.user = { ...fx.user, activeRole: "crew_supervisor", activeTags: ["billing"] };
    try {
      mountEditor();
      let panel = await search("invoice", "irr");
      expect(await panel.findByTestId("search-option-labor-irrigation_hourly")).toBeTruthy();
      panel = await search("invoice", "pallet");
      expect(await panel.findByTestId("search-option-fee-fe1")).toBeTruthy();
      const gets = fx.request.mock.calls.filter((c) => c[0] === "GET").map((c) => String(c[1]));
      expect(gets.some((u) => u.startsWith("/api/invoices/i1/labor-rates"))).toBe(true);
      expect(gets.some((u) => u.startsWith("/api/invoices/picker/quick-items?kind=fee"))).toBe(true);
      // No estimate- or catalog-protected reads.
      expect(gets.filter((u) => /^\/api\/(estimates|quick-items|plant-library|hardscape-catalog|irrigation-catalog)/.test(u))).toEqual([]);
      fireEvent.click(await panel.findByTestId("search-create-custom"));
      fireEvent.click(await screen.findByTestId("chip-custom-category-fees"));
      expect((screen.getByTestId("checkbox-save-catalog") as HTMLInputElement).disabled).toBe(true);
      expect(screen.getByTestId("text-save-reason").textContent).toBe("Only admin and office users can add catalog items");
    } finally { fx.user = { ...fx.user, activeRole: "office", activeTags: [] }; }
  });

  it("5: a sectioned draft shows a card and search per section; new lines join that card's section", async () => {
    const a = line("a", { sectionLabel: "Front entrance", sourceType: "estimate_line" });
    const b = line("b", { displayOrder: 1, sectionLabel: "Mailboxes", category: "plants", sourceType: "estimate_line" });
    detail = inv({ lines: [a, b] });
    mutate = (m, u, body) => {
      if (m === "POST" && u === "/api/invoices/i1/lines") detail = inv({ lines: [a, b, line("n", { displayOrder: 2, sectionLabel: body.sectionLabel, category: "fees_surcharges",
        description: "Pallet disposal", lineType: "fee", quickItemId: "fe1", rateSource: "quick_list" })] });
      return detail;
    };
    mountEditor();
    await screen.findByTestId("card-section-section:Front entrance");
    expect(screen.getByTestId("card-section-section:Mailboxes")).toBeTruthy();
    const panel = await search("section:Mailboxes", "pallet");
    fireEvent.click(await panel.findByTestId("search-option-fee-fe1"));
    await waitFor(() => expect(sent("POST", "/api/invoices/i1/lines")).toHaveLength(1));
    expect(sent("POST", "/api/invoices/i1/lines")[0][2]).toEqual({ lineType: "fee", quickItemId: "fe1", quantity: "1", sectionLabel: "Mailboxes" });
    expect(within(await screen.findByTestId("card-section-section:Mailboxes")).getByTestId("row-line-n")).toBeTruthy();
  });

  it("6: duplicate and remove update rows and totals from the response without a reload", async () => {
    const hs = line("hs", { category: "landscape_materials", description: "Paver patio", unit: "SF", lineType: "hardscape", hardscapeCatalogItemId: "h1", rateSource: "catalog" });
    detail = inv({ lines: [hs] });
    mutate = (m, u) => {
      if (u === "/api/invoices/i1/lines/hs/duplicate") detail = inv({ lines: [hs, { ...hs, id: "hs2", displayOrder: 1 }] });
      if (m === "DELETE" && u === "/api/invoices/i1/lines/hs2") detail = inv({ lines: [hs] });
      return detail;
    };
    mountEditor();
    await screen.findByTestId("row-line-hs");
    const gets = () => fx.request.mock.calls.filter((c) => c[0] === "GET" && c[1] === "/api/invoices/i1").length;
    const before = gets();
    openLineMenu("hs");
    fireEvent.click(await screen.findByTestId("menu-duplicate-hs"));
    await screen.findByTestId("row-line-hs2");
    expect(sent("POST", "/api/invoices/i1/lines/hs/duplicate")[0][2]).toEqual({});
    expect(screen.getByTestId("text-section-subtotal-landscape_materials").textContent).toBe("$340.00");
    expect(screen.getByTestId("text-invoice-pretax").textContent).toBe("$340.00");
    openLineMenu("hs2");
    fireEvent.click(await screen.findByTestId("menu-remove-line-hs2"));
    await waitFor(() => expect(screen.queryByTestId("row-line-hs2")).toBeNull());
    expect(screen.getByTestId("text-invoice-pretax").textContent).toBe("$170.00");
    expect(gets()).toBe(before);
  });

  it("an empty draft shows the empty card with a search bar", async () => {
    detail = inv({ lines: [] });
    mountEditor();
    expect(await screen.findByTestId("text-section-empty-invoice-new")).toBeTruthy();
    expect(screen.getByTestId("input-section-search-invoice-new")).toBeTruthy();
  });
});

describe("IC12 adapters", () => {
  it("legacy lines keep no catalog reference and show a category icon", () => {
    const l = toEstimateLine(line("x", { category: "plants", rateKey: "landscape_hourly", rateSource: "contract", quantity: null, amountCents: null }) as never, "g");
    expect(l).toMatchObject({ lineType: "plant", rateKey: null, priceSource: "contract", quantity: "", needsPrice: true, sectionId: "g" });
  });
  it("maps estimate patch names to invoice fields", () => {
    expect(invoicePatchBody({ name: "A", unitPriceCents: 5, quantity: "2" })).toEqual({ description: "A", rateCents: 5, quantity: "2" });
    expect(invoicePatchBody({ detail: null })).toEqual({ detail: null });
  });
  it("rejects a drag that moves a line into another group", () => {
    const sections = [{ id: "g1", lines: [{ id: "a" }, { id: "b" }] }, { id: "g2", lines: [{ id: "c" }] }] as never;
    expect(invoiceOrderFrom({ sections: [{ id: "g1", lineIds: ["b", "a"] }, { id: "g2", lineIds: ["c"] }] }, sections)).toEqual(["b", "a", "c"]);
    expect(invoiceOrderFrom({ sections: [{ id: "g1", lineIds: ["a"] }, { id: "g2", lineIds: ["b", "c"] }] }, sections)).toBeNull();
  });
});
