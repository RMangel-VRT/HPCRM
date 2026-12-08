// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ContractView } from "./ContractPage";
import type { ContractDetail, DetailTerm } from "@/components/contracts/contractTypes";
import { BAND, BAND_ARCHIVED, BAND_CSS, TONE, billingLineTone, invoiceTone, seasonTag } from "@/components/contracts/contractTone";
import { unsavedGuard } from "@/lib/unsavedGuard";

const fx = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u", activeCompanyId: "company", activeRole: "admin" } }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: unknown[]) => fx.api(...args) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/useScopeCalendar", () => ({ useScopeCalendar: () => ({ entries: [], isError: false }) }));
vi.mock("@/components/contracts/contractIntegrity", async original => ({
  ...await original<typeof import("@/components/contracts/contractIntegrity")>(),
  useContractIntegrity: () => ({ data: { count: 0, items: [] }, isLoading: false, isError: false }),
}));
const term = (id: string, overrides: Partial<DetailTerm> = {}): DetailTerm => ({
  id, seasonLabel: "2026–28", startDate: "2026-10-01", endDate: "2028-09-30",
  status: "active", displayStatus: "active", needsReview: false, editable: true, allowedMoves: ["lost"],
  line: "landscape", form: "theirs", annualPriceCents: 3400700, feesAnnualCents: 192000,
  snowPricing: null, durationMonths: 24, contractTotalCents: 6801400, legalName: "Fixture legal name",
  managingAgentName: "Fixture agent", projectContact: "Details-only contact",
  notes: "First line\nSecond line\nThird line\nFourth line\nFull final note",
  billingMonths: [
    { component: "Grounds maintenance", month: "2026-12-01", amountCents: 138535 },
    { component: "Pet waste stations", month: "2026-12-01", amountCents: 16000, isFee: true },
    { component: "Grounds maintenance", month: "2027-01-01", amountCents: 138535 },
    { component: "Excluded", month: "2026-11-01", amountCents: 99999, excludedFromBilling: true },
  ],
  scope: [{ serviceKey: "other:service", line: "landscape", included: true, quantity: 31, unit: "stations",
    monthSpread: Array(12).fill(1), details: { label: "Pet stations" }, priceCents: null, notes: "The full contract wording." }],
  rates: [], history: [], documents: [{ id: "doc", kind: "signed", version: 2, filename: "A long contract filename.pdf",
    storageObjectPath: "/objects/fixture", mimeType: "application/pdf", fileSize: 100, createdAt: "2026-10-06T19:00:00Z", uploadedByName: "Fixture uploader" }],
  ...overrides,
});
const detail = (overrides: Partial<ContractDetail> = {}): ContractDetail => ({
  id: "agreement", customerId: "customer", customer: { id: "customer", name: "Lake Isle fixture" },
  line: "landscape", form: "theirs", companyDay: "2026-12-01", currentTermId: "current",
  state: "good", stateTermId: "current", renewalDue: false, canCorrectPastSeasons: true,
  canRecordNonRenewal: true, canMergeSeparate: true,
  terms: [
    term("past", { seasonLabel: "2024–26", startDate: "2024-10-01", endDate: "2026-09-30", status: "renewed", displayStatus: "renewed", editable: false }),
    term("current"),
    term("future", { seasonLabel: "2028–30", startDate: "2028-10-01", endDate: "2030-09-30", status: "sent", displayStatus: "sent", allowedMoves: ["signed", "lost"] }),
  ], ...overrides,
});
function mount(data = detail(), hash = "") {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
    <Router hook={memoryLocation({ path: "/dashboard/contracts/agreement" }).hook}>
      <ContractView detail={data} initialHash={hash} />
    </Router>
  </QueryClientProvider>);
}
function choose(id: string) {
  fireEvent.click(screen.getByTestId("button-season-selector"));
  fireEvent.click(screen.getByTestId(`chip-term-${id}`));
}
beforeEach(() => {
  fx.api.mockImplementation(async (_method: string, url: string) => ({ json: async () =>
    url.includes("contracted-services-targets") ? {
      parent: false,
      targets: [{ customerId: "customer", customerName: "Lake Isle fixture", agreementId: "agreement" }],
      years: [{ year: 1, startDate: "2026-10-01", endDate: "2027-09-30", label: "2026–27" }],
      defaultYear: 1,
    } : {} }));
  history.replaceState(null, "", "/");
});
afterEach(() => { cleanup(); fx.api.mockReset(); localStorage.clear(); unsavedGuard.setDirty(false); });

describe("CI3 contract page", () => {
  it("defaults to the current season, keeps deep links and lists newest first with dates, prices and a current marker", () => {
    mount();
    expect(window.location.hash).toBe("#term-current");
    expect(screen.queryByTestId("timeline")).toBeNull();
    const selector = screen.getByTestId("button-season-selector"), band = screen.getByTestId("header-contract-band");
    expect(screen.getByTestId("breadcrumb").compareDocumentPosition(selector) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(selector.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(selector);
    const options = screen.getAllByRole("menuitemradio");
    expect(options.map(o => o.getAttribute("data-testid"))).toEqual(["chip-term-future", "chip-term-current", "chip-term-past"]);
    expect(options[1].textContent).toContain("Oct 1, 2026");
    expect(options[1].textContent).toContain("$34,007/yr");
    expect(screen.getByTestId("text-season-current-current").textContent).toBe("current");
    cleanup(); mount(detail(), "#term-past-scope");
    expect(window.location.hash).toBe("#term-past");
    expect(screen.getByTestId("text-season-selector-label").textContent).toBe("2024–26");
  });
  it("supports keyboard navigation and Escape returns focus to the selector", async () => {
    mount(); fireEvent.click(screen.getByTestId("button-season-selector"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("chip-term-current")));
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(screen.getByTestId("chip-term-future"));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByTestId("chip-term-past"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("menu-season-selector")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("button-season-selector"));
  });
  it("shows one status line, no project contact in the band, and renewal only when due", () => {
    mount();
    const header = within(screen.getByTestId("header-contract-band"));
    expect(header.getAllByTestId("pill-status-active")).toHaveLength(1);
    expect(header.getByTestId("text-contract-people").textContent).toContain("Fixture legal name · Managing agent: Fixture agent");
    expect(header.queryByText("Details-only contact")).toBeNull();
    expect(screen.getByTestId("text-detail-projectContact").textContent).toBe("Details-only contact");
    expect(screen.queryByTestId("button-renew-contract")).toBeNull();
    cleanup(); mount(detail({ renewalDue: true }));
    expect((screen.getByTestId("button-renew-contract") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("tile-season-ends").style.borderTopColor).toBe(TONE.amber);
  });
  it("reuses the existing sent-to-signed confirmation and status request", async () => {
    const data = detail({ terms: [term("current", { status: "sent", displayStatus: "sent", allowedMoves: ["signed", "lost"] })] });
    mount(data);
    fireEvent.click(screen.getByTestId("button-context-mark-signed"));
    expect(fx.api.mock.calls.filter(c => c[0] === "POST")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("button-confirm-status"));
    await waitFor(() => expect(fx.api).toHaveBeenCalledWith("POST", "/api/contract-center/terms/current/status", { to: "signed" }, { headers: { "X-Company-Id": "company" } }));
  });
  it.each(["past", "future"])("disables non-current %s actions but retains PDF and correction access separately", async id => {
    mount(detail(), `#term-${id}`);
    expect(screen.getByTestId("header-contract-band").getAttribute("data-archived")).toBe(id === "past" ? "past" : "next");
    expect(screen.getByTestId("text-season-stamp").textContent).toContain(id === "past" ? "PAST SEASON" : "NEXT SEASON");
    expect((screen.getByTestId("button-season-actions") as HTMLButtonElement).disabled).toBe(true);
    if (id === "future") expect((screen.getByTestId("button-context-mark-signed") as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect((screen.getByTestId("button-contracted-services-pdf") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId("strip-readonly-season").textContent).toContain("It's read-only.");
    expect(screen.queryByTestId("chip-state-good")).toBeNull();
    if (id === "past") {
      expect(within(screen.getByTestId("header-contract-band")).getAllByText("Renewed", { exact: true })).toHaveLength(1);
      const strip = screen.getByTestId("strip-readonly-season"), notice = screen.getByTestId("note-past-season");
      expect(strip.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(screen.getByTestId("button-correct-season"));
      expect(screen.getByTestId("input-correction-reason")).toBeTruthy();
      fireEvent.click(screen.getByText("Cancel", { selector: "button" }));
    }
    fireEvent.click(screen.getByTestId("button-back-to-current"));
    expect(window.location.hash).toBe("#term-current");
  });
  it("keeps selector and Back to current changes behind the existing dirty guard", () => {
    mount(detail(), "#term-future");
    fireEvent.click(screen.getByTestId("button-edit-details"));
    fireEvent.change(screen.getByTestId("input-field-po"), { target: { value: "Unsaved PO" } });
    fireEvent.click(screen.getByTestId("button-back-to-current"));
    expect(screen.getByTestId("bar-discard")).toBeTruthy();
    expect(window.location.hash).toBe("#term-future");
    fireEvent.click(screen.getByTestId("button-keep-editing"));
    choose("past");
    expect(screen.getByTestId("bar-discard")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-discard"));
    expect(window.location.hash).toBe("#term-past");
    expect(fx.api.mock.calls.filter(c => c[0] !== "GET")).toHaveLength(0);
  });
  it("moves permitted actions and descriptions into Season without changing their dialogs", () => {
    mount(detail({ terms: [term("current", { canEndEarly: true })] }));
    expect(screen.queryByTestId("button-merge-separate")).toBeNull();
    fireEvent.click(screen.getByTestId("button-season-actions"));
    const menu = within(screen.getByTestId("menu-season-actions"));
    for (const id of ["button-not-renewing", "button-end-early", "button-status-menu", "button-merge-separate"]) expect(menu.getByTestId(id).querySelector("b")).toBeTruthy();
    expect(menu.getByText("Customer left mid-season: keep the worked months, stop billing after a date.")).toBeTruthy();
    fireEvent.click(menu.getByTestId("button-status-menu"));
    fireEvent.click(screen.getByTestId("button-move-lost"));
    expect(screen.getByTestId("bar-confirm-status")).toBeTruthy();
    expect(fx.api.mock.calls.filter(c => c[0] !== "GET")).toHaveLength(0);
  });
  it("uses CI2 next-bill figures and fee subtext without Monthly, Signed or Fees tiles", () => {
    mount();
    expect(screen.getByTestId("text-next-bill-tile").textContent).toBe("$1,545.35");
    expect(screen.getByTestId("tile-next-bill").textContent).toContain("Dec 2026");
    expect(screen.getByTestId("text-tile-next-bill-sub").textContent).toContain("Grounds maintenance");
    expect(screen.getByTestId("text-header-fees").textContent).toBe("+ $1,920 fees");
    expect(screen.getByTestId("text-contract-total").textContent).toBe("$68,014");
    for (const id of ["monthly", "signed", "fees"]) expect(screen.queryByTestId(`tile-${id}`)).toBeNull();
    cleanup(); mount(detail({ companyDay: "2026-12-02" }));
    expect(screen.getByTestId("tile-next-bill").textContent).toContain("Jan 2027");
    expect(screen.getByTestId("text-next-bill-tile").textContent).toBe("$1,385.35");
  });
  it("uses date-only fixed document columns, outlined View and accessible expandable notes and scope", () => {
    mount();
    expect(within(screen.getByTestId("table-documents")).getAllByRole("columnheader").map(e => e.getAttribute("aria-label") || e.textContent)).toEqual(["Kind", "Ver.", "File", "Date", "Actions"]);
    expect(screen.getByTestId("text-uploader-doc").textContent).toBe("Uploaded by Fixture uploader");
    expect(screen.getByTestId("text-document-date-doc").textContent).toBe("Oct 6, 2026");
    expect(screen.getByTestId("text-detail-notes").className).toContain("hp-clamp");
    fireEvent.click(screen.getByTestId("button-toggle-text-detail-notes"));
    expect(screen.getByTestId("button-toggle-text-detail-notes").textContent).toBe("Show less");
    expect(screen.getByTestId("text-detail-notes").textContent).toContain("Full final note");
    fireEvent.click(screen.getByTestId("button-toggle-text-detail-notes"));
    expect(screen.getByTestId("text-detail-notes").className).toContain("hp-clamp");
    expect(screen.queryByTestId("scope-wording-other:service")).toBeNull();
    fireEvent.click(screen.getByTestId("button-scope-expand-other:service"));
    expect(screen.getByTestId("scope-wording-other:service").textContent).toContain("The full contract wording.");
    fireEvent.click(screen.getByTestId("button-scope-expand-other:service"));
    expect(screen.queryByTestId("scope-wording-other:service")).toBeNull();
  });
  it("centralizes tones, archived colors and reduced-motion rules", () => {
    expect(BAND).toBe("hsl(150 9% 33%)");
    expect(BAND_ARCHIVED).toBe("hsl(150 3% 42%)");
    expect(BAND_CSS).toContain("prefers-reduced-motion: reduce");
    expect(BAND_CSS).toContain("transition:none");
    expect(seasonTag(term("sent", { displayStatus: "sent" }), undefined).tone).toBe(TONE.amber);
    expect(seasonTag(term("lost", { displayStatus: "cancelled" }), undefined).tone).toBe(TONE.red);
    expect(["draft", "issued", "paid", null].map(invoiceTone)).toEqual([TONE.amber, TONE.blue, TONE.green, TONE.grey]);
    const lines = [{ name: "Chemical", fee: false }, { name: "Grounds maintenance", fee: false }, { name: "Snow", fee: false }, { name: "Pet waste", fee: true }];
    expect(lines.map(l => billingLineTone(lines, l.name))).toEqual([TONE.chem, TONE.green, TONE.blue, TONE.grey]);
  });
});
