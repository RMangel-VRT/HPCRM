// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const fx = vi.hoisted(() => ({
  user: { id: "u1", activeCompanyId: "co1" } as { id: string; activeCompanyId: string },
  api: vi.fn(), toast: vi.fn(), upload: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: fx.toast }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...a: unknown[]) => fx.api(...a) }));
vi.mock("@/lib/contractUpload", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/contractUpload")>()), uploadContractFile: (...a: unknown[]) => fx.upload(...a) }));
import NewContractPage from "@/pages/NewContractPage";
import { applyPreset, blankLine } from "@/components/contracts/paymentDraft";
import { initialScope, newDraft, sessionKey } from "@/components/contracts/newContractDraft";
import i18n from "@/i18n";
import { STARTING_SERVICE_CALENDAR } from "../../../../lib/db/src/serviceCalendarContracts";

const customer = (o: object = {}) => ({ id: "c1", companyId: "co1", name: "Elm Court HOA", isParent: "false", street: "12 Elm St", city: "Denver", state: "CO", zip: "80202", ...o });
const ok = (data: unknown) => Promise.resolve({ json: async () => data });
let posts = 0;
function routes(over: Record<string, unknown> = {}) {
  fx.api.mockImplementation((method: string, url: string) => {
    if (method === "POST" && url === "/api/contract-center/contracts") { posts++; return ok({ id: "a1", createdTermId: "t1", terms: [{ id: "t1" }] }); }
    const path = url.split("?")[0];
    if (path in over) return ok(over[path]);
    if (path === "/api/contract-center/contracts") return ok([]);
    if (path === "/api/service-calendar") return ok({entries: [], usage: []});
    if (path === "/api/customers/c1") return ok(customer());
    if (path === "/api/customers/c1/contacts") return ok([{ name: "Pat Lee", phones: ["303-555-0100"], emails: ["pat@elm.test"], isPrimary: "true" }]);
    if (path === "/api/contract-center/rate-card") return ok([]);
    if (path === "/api/property-management-companies") return ok([]);
    if (path === "/api/customers") return ok({ customers: [customer(), customer({ id: "p1", name: "Parent Co", isParent: "true" }), customer({ id: "x1", name: "Foreign", companyId: "co2" })] });
    return Promise.reject(new Error("404: not found"));
  });
}
function mount() {
  const loc = memoryLocation({ path: "/dashboard/contracts/new", record: true });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => <QueryClientProvider client={qc}><Router hook={loc.hook}><NewContractPage /></Router></QueryClientProvider>;
  const r = render(ui());
  return { loc, qc, rerender: () => r.rerender(ui()), unmount: r.unmount };
}
const draft = (o: object = {}) => {
  const pay = applyPreset(blankLine("Grounds maintenance", { total: "12000" }), "equal12", 11);
  return { ...newDraft("2026-10-12"), step: 6, customerId: "c1", customerName: "Elm Court HOA", line: "landscape", form: "theirs", payments: [pay], ...o };
};
const store = (u = "u1", co = "co1", d: object = draft()) => window.sessionStorage.setItem(sessionKey(co, u), JSON.stringify(d));
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 40)); });
const existingAgreement = (id = "existing", terms: object[] = [], extra: object = {}) => ({
  id, customerId: "c1", customerName: "Elm Court HOA", state: "ended_no_decision",
  nextSeasonTerms: [{ id: `${id}-source`, seasonLabel: "2025–26", line: "landscape", startDate: "2025-10-01",
    endDate: "2026-10-31", status: "signed", displayStatus: "expired", annualPriceCents: 120000, ...extra }, ...terms],
});

beforeEach(() => { posts = 0; fx.api.mockReset(); fx.toast.mockReset(); fx.upload.mockReset(); window.sessionStorage.clear(); window.history.replaceState(null, "", "/"); fx.user = { id: "u1", activeCompanyId: "co1" }; routes(); });
afterEach(cleanup);

describe("New contract flow", () => {
  it("keeps numeric snow edits and manual-wording protection through saved drafts", async () => {
    store("u1", "co1", draft({ step: 2, line: "snow", form: "ours" }));
    const first = mount();
    await settle();
    fireEvent.change(screen.getByTestId("input-snowWalksInches"), { target: { value: "2" } });
    fireEvent.change(screen.getByTestId("input-snowDrivesInches"), { target: { value: "4" } });
    expect((screen.getByTestId("input-snow-triggers") as HTMLTextAreaElement).value)
      .toBe("Two inches (2”) on sidewalks and steps & Four inches (4”) on streets and drives");
    fireEvent.change(screen.getByTestId("input-snow-triggers"), { target: { value: "By request only" } });
    await settle();
    first.unmount();
    mount();
    await settle();
    fireEvent.change(screen.getByTestId("input-snowWalksInches"), { target: { value: "0" } });
    expect((screen.getByTestId("input-snow-triggers") as HTMLTextAreaElement).value).toBe("By request only");
    expect((screen.getByTestId("input-snowWalksInches") as HTMLInputElement).value).toBe("0");
    expect((screen.getByTestId("input-snowDrivesInches") as HTMLInputElement).value).toBe("4");
  });
  it("shows bounded depth inputs but never rewrites their form", async () => {
    store("u1", "co1", draft({ step: 2, line: "snow", form: "theirs", snowTriggers: "Their contract" }));
    mount(); await settle();
    const input = screen.getByTestId("input-snowWalksInches") as HTMLInputElement;
    expect(input.min).toBe("0"); expect(input.max).toBe("48"); expect(input.placeholder).toBe("Not stated");
    fireEvent.change(input, { target: { value: "2" } });
    expect((screen.getByTestId("input-snow-triggers") as HTMLTextAreaElement).value).toBe("Their contract");
  });
  it("shows every matching agreement with a default only for exactly one eligible destination", async () => {
    store("u1", "co1", draft({ form: "ours" }));
    routes({ "/api/contract-center/contracts": [existingAgreement(), existingAgreement("blocked", [{
      id: "pending", seasonLabel: "Pending", line: "landscape", startDate: "2027-01-01", endDate: "2027-12-31",
      status: "sent", displayStatus: "sent", renewedFromTermId: "blocked-source", annualPriceCents: 130000,
    }])] });
    const mounted = mount(); await settle();
    const invalidate = vi.spyOn(mounted.qc, "invalidateQueries");
    expect(screen.getByTestId("next-season-panel").textContent).toContain("Elm Court HOA already has a Landscape contract");
    const choices = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(choices).toHaveLength(3); expect(choices[0].checked).toBe(true); expect(choices[1].disabled).toBe(true);
    expect(screen.getByTestId("next-season-panel").textContent).toContain("2025–26 already has a sent renewal");
    expect(screen.getAllByRole("link", { name: "Open" })[0].getAttribute("target")).toBe("_blank");
    await userEvent.click(screen.getByTestId("button-create-contract")); await settle();
    const call = fx.api.mock.calls.find(c => c[0] === "POST")!;
    expect(call[2]).toMatchObject({ agreementId: "existing" }); expect(call[2].separateReason).toBeUndefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["/api/contract-center/contracts", "a1"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["revenueV2"] });
  });
  it("keeps unmatched creation unchanged and blocks creation if lookup fails", async () => {
    store("u1", "co1", draft({ form: "ours" }));
    routes({ "/api/contract-center/contracts": [existingAgreement("snow", [], { line: "snow" })] });
    const m = mount(); await settle();
    expect(screen.queryByTestId("next-season-panel")).toBeNull();
    await userEvent.click(screen.getByTestId("button-create-contract")); await settle();
    const body = fx.api.mock.calls.find(c => c[0] === "POST")![2];
    expect(body.agreementId).toBeUndefined(); expect(body.separateReason).toBeUndefined();
    m.unmount(); store("u1", "co1", draft({ form: "ours" }));
    const route = fx.api.getMockImplementation()!;
    fx.api.mockImplementation((...args: unknown[]) => String(args[1]).startsWith("/api/contract-center/contracts?")
      ? Promise.reject(new Error("offline")) : route(...args));
    mount(); await settle();
    expect(screen.getByRole("alert").textContent).toContain("Existing contracts could not be checked.");
    expect((screen.getByTestId("button-create-contract") as HTMLButtonElement).disabled).toBe(true);
  });
  it("requires an explicit destination for multiple eligible agreements", async () => {
    store("u1", "co1", draft({ form: "ours" }));
    routes({ "/api/contract-center/contracts": [existingAgreement("a"), existingAgreement("b")] });
    mount(); await settle();
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).every(r => !r.checked)).toBe(true);
    expect((screen.getByTestId("button-create-contract") as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getAllByRole("radio")[1]);
    expect((screen.getByTestId("button-create-contract") as HTMLButtonElement).disabled).toBe(false);
  });
  it("disables overlapping next seasons and requires a trimmed separate reason", async () => {
    store("u1", "co1", draft({ form: "ours" }));
    routes({ "/api/contract-center/contracts": [existingAgreement("existing", [], { endDate: "2027-12-31" })] });
    mount(); await settle();
    expect((screen.getAllByRole("radio")[0] as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId("next-season-panel").textContent).toContain("overlaps 2025–26");
    await userEvent.click(screen.getByRole("radio", { name: "Create a separate contract" }));
    const reason = screen.getByTestId("separate-contract-reason");
    expect(reason.getAttribute("maxlength")).toBe("200");
    fireEvent.change(reason, { target: { value: "  " } });
    expect((screen.getByTestId("button-create-contract") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(reason, { target: { value: "  Different parcel  " } });
    await userEvent.click(screen.getByTestId("button-create-contract")); await settle();
    const call = fx.api.mock.calls.find(c => c[0] === "POST")!;
    expect(call[2]).toMatchObject({ separateReason: "Different parcel" }); expect(call[2].agreementId).toBeUndefined();
  });
  it("re-evaluates line matches and ignores inherited, closed and not-renewing agreements", async () => {
    store("u1", "co1", draft({ step: 1 }));
    routes({ "/api/contract-center/contracts": [existingAgreement("snow", [], { line: "snow" }),
      { ...existingAgreement("parent"), viaParent: true },
      { ...existingAgreement("closed"), state: "closed" },
      { ...existingAgreement("not-renewing"), notRenewing: true },
    ] });
    mount(); await settle();
    expect(screen.queryByTestId("next-season-panel")).toBeNull();
    await userEvent.click(screen.getByTestId("card-type-snow"));
    expect(screen.getByTestId("next-season-panel").textContent).toContain("Snow contract");
    await userEvent.click(screen.getByTestId("card-type-both"));
    expect(screen.getByTestId("next-season-panel").textContent).toContain("Landscape + Snow contract");
    await userEvent.click(screen.getByTestId("card-type-landscape"));
    expect(screen.queryByTestId("next-season-panel")).toBeNull();
    const lookup = fx.api.mock.calls.find(c => c[1].startsWith("/api/contract-center/contracts?"))!;
    expect(lookup[1]).toBe("/api/contract-center/contracts?customerId=c1");
  });
  it("uploads to createdTermId and preserves that destination through a persisted upload retry", async () => {
    store();
    routes({ "/api/contract-center/contracts": [existingAgreement()] });
    const route = fx.api.getMockImplementation()!;
    fx.api.mockImplementation((...args: unknown[]) => {
      if (args[0] === "POST") {
        posts++;
        return ok({ id: "existing", createdTermId: "exact-new", terms: [{ id: "source" }, { id: "exact-new" }, { id: "future-cancelled" }] });
      }
      return route(...args);
    });
    fx.upload.mockRejectedValueOnce(new Error("retry"));
    const m = mount(); await settle();
    await userEvent.upload(screen.getByTestId("input-their-form"), new File(["x"], "new.pdf", { type: "application/pdf" }));
    await userEvent.click(screen.getByTestId("button-create-contract")); await settle();
    expect(fx.upload.mock.calls[0][0]).toMatchObject({
      uploadUrlPath: "/api/contract-center/terms/exact-new/documents/upload-url",
      registerPath: "/api/contract-center/terms/exact-new/documents",
    });
    expect(JSON.parse(window.sessionStorage.getItem(sessionKey("co1", "u1"))!).created).toEqual({ agreementId: "existing", termId: "exact-new" });
    m.unmount(); const remount = mount(); await settle();
    await userEvent.upload(screen.getByTestId("input-their-form"), new File(["x"], "new.pdf", { type: "application/pdf" }));
    fx.upload.mockResolvedValueOnce({});
    await userEvent.click(screen.getByTestId("button-retry-upload")); await settle();
    expect(posts).toBe(1);
    expect(fx.upload.mock.calls[1][0].registerPath).toBe("/api/contract-center/terms/exact-new/documents");
    expect(remount.loc.history.at(-1)).toBe("/dashboard/contracts/existing");
  });
  it("uses the same destination choice from an RFP and navigates to the agreement", async () => {
    window.history.replaceState(null, "", "/?fromRfp=rfp1");
    window.sessionStorage.setItem(sessionKey("co1", "u1", "rfp1"), JSON.stringify(draft({ form: "ours", bidTicketId: "rfp1" })));
    routes({ "/api/contract-center/contracts": [existingAgreement()], "/api/tickets/rfp1/details": { ticket: { id: "rfp1", title: "Rebid" } } });
    const m = mount(); await settle();
    await userEvent.click(screen.getByTestId("button-create-contract")); await settle();
    expect(fx.api.mock.calls.find(c => c[0] === "POST")![2]).toMatchObject({ agreementId: "existing", bidTicketId: "rfp1" });
    expect(m.loc.history.at(-1)).toBe("/dashboard/contracts/a1");
  });
  it("requires review of an older draft without discarding entered scope or silently accepting hard-coded defaults", async () => {
    store("u1", "co1", draft({step: 3, scope: initialScope("landscape"), scopePolicy: undefined}));
    routes({"/api/service-calendar": {entries: STARTING_SERVICE_CALENDAR, usage: []}});
    mount(); await settle();
    expect(screen.getByRole("alert").textContent).toContain("predates calendar package defaults");
    fireEvent.click(screen.getByTestId("button-next"));
    expect(screen.getByTestId("step-body-3")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-scope-hoa")); await settle();
    expect(screen.getByTestId("switch-scope-fertilization").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("button-next"));
    expect(screen.getByTestId("step-body-4")).toBeTruthy();
    expect(fx.api.mock.calls.some(c => c[0] === "POST" || c[0] === "PUT")).toBe(false);
  });
  it("opens step 3 with live package defaults, and the HOA preset clears contract counts without writing", async () => {
    store("u1", "co1", draft({step: 3}));
    routes({"/api/service-calendar": {entries: STARTING_SERVICE_CALENDAR, usage: []}});
    mount(); await settle();
    expect(screen.getByTestId("switch-scope-fertilization").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("switch-scope-native_areas").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("switch-scope-backflow").getAttribute("aria-checked")).toBe("false");
    const qty = screen.getByTestId("input-qty-cleanups") as HTMLInputElement;
    expect(qty.value).toBe(""); expect(qty.placeholder).toBe("Standard (3)");
    fireEvent.change(qty, {target: {value: "2"}});
    fireEvent.click(screen.getByTestId("button-scope-hoa"));
    expect(qty.value).toBe("");
    expect(fx.api.mock.calls.some(c => c[0] === "POST" || c[0] === "PUT")).toBe(false);
  });
  it("blocks landscape defaults during calendar loading/failure and does not reuse another company's package", async () => {
    store("u1", "co1", draft({step: 3}));
    let fail!: (e: Error) => void;
    const route = fx.api.getMockImplementation()!;
    fx.api.mockImplementation((method, url, ...args) => url === "/api/service-calendar"
      ? new Promise((_resolve, reject) => {fail = reject;}) : route(method, url, ...args));
    const page = mount(); await settle();
    expect(screen.getByText("Loading this company's Service calendar…")).toBeTruthy();
    expect((screen.getByTestId("button-scope-hoa") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {fail(new Error("calendar unavailable"));}); await settle();
    expect(screen.getByRole("alert").textContent).toContain("calendar could not be loaded");
    fireEvent.click(screen.getByTestId("button-next"));
    expect(screen.getByTestId("step-body-3")).toBeTruthy();
    routes({"/api/service-calendar": {entries: STARTING_SERVICE_CALENDAR, usage: []}});
    fireEvent.click(screen.getByText("Retry")); await settle();
    expect(screen.getByTestId("switch-scope-cleanups").getAttribute("aria-checked")).toBe("true");
    fx.user = {...fx.user, activeCompanyId: "co2"};
    store("u1", "co2", draft({step: 3}));
    routes({"/api/service-calendar": {entries: [], usage: []}});
    page.rerender(); await settle();
    expect(screen.getByText(/This company has no Service calendar/)).toBeTruthy();
    expect(screen.getByTestId("switch-scope-cleanups").getAttribute("aria-checked")).toBe("false");
    expect(fx.api).toHaveBeenCalledWith("GET", "/api/service-calendar", undefined, {headers: {"X-Company-Id": "co2"}});
  });
  it("creates a valid smaller campaign count without requiring changes to its stored months", async () => {
    await i18n.changeLanguage("en");
    const spread = [0,0,1,0,0,0,0,0,0,0,2,0];
    store("u1", "co1", draft({step: 3, scope: initialScope("landscape")
      .filter(r => r.serviceKey === "cleanups")
      .map(r => ({...r, included: true, quantity: 3, monthSpread: spread})), rates: []}));
    mount(); await settle();
    fireEvent.change(screen.getByTestId("input-qty-cleanups"), {target: {value: "2"}});
    expect(screen.queryByTestId("warn-spread-cleanups")).toBeNull();
    expect(screen.getByTestId("note-calendar-timing-cleanups").textContent).toContain("Stored months do not affect rounds");
    await userEvent.click(screen.getByTestId("button-next"));
    expect(screen.getByTestId("step-body-4")).toBeTruthy();
    await userEvent.click(screen.getByTestId("button-next"));
    await userEvent.click(screen.getByTestId("button-next"));
    await userEvent.click(screen.getByTestId("button-create-contract"));
    await waitFor(() => expect(posts).toBe(1));
    const body = fx.api.mock.calls.find(([method, url]) => method === "POST" && url === "/api/contract-center/contracts")?.[2];
    expect(body.scope).toEqual([expect.objectContaining({serviceKey: "cleanups", quantity: 2, monthSpread: spread})]);
  });
  it.each(["en", "es"])("prefills an isolated RFP draft with its explanatory banner in %s", async language => {
    await i18n.changeLanguage(language);
    store("u1", "co1", draft({ notes: "Unrelated ordinary draft" }));
    routes({ "/api/tickets/r1/details": { ticket: { id: "r1", title: "RFP test", customerId: "c1", estimateNumber: "R-42" },
      customer: customer(), statuses: [{ fields: [{ id: "service", fieldKey: "service_request_type" }] }],
      fieldValues: [{ fieldId: "service", value: "Maintenance & Snow Removal" }] } });
    window.history.replaceState(null, "", "/dashboard/contracts/new?fromRfp=r1");
    mount();
    expect((await screen.findByTestId("rfp-contract-banner")).textContent).toBe(i18n.t("rfpContracts.banner", { title: "RFP test" }));
    await waitFor(() => expect(screen.getByTestId("text-selected-customer").textContent).toBe("Elm Court HOA"));
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(sessionKey("co1", "u1", "r1"))!).line).toBe("both"));
    const saved = JSON.parse(window.sessionStorage.getItem(sessionKey("co1", "u1", "r1"))!);
    expect(saved.notes).toBe("Bid for RFP R-42: RFP test");
    // Scope starts only when the company's calendar has been read at step 3.
    expect(saved.scope).toBeNull();
    expect(JSON.parse(window.sessionStorage.getItem(sessionKey("co1", "u1"))!).notes).toBe("Unrelated ordinary draft");
  });
  it("restores user edits rather than overwriting them, binds the RFP on submit and returns to it", async () => {
    await i18n.changeLanguage("en");
    window.sessionStorage.setItem(sessionKey("co1", "u1", "r1"), JSON.stringify(draft({ bidTicketId: "r1", form: "ours", notes: "My edited bid" })));
    routes({ "/api/tickets/r1/details": { ticket: { id: "r1", title: "RFP test", customerId: "c1" },
      customer: customer(), statuses: [], fieldValues: [] } });
    window.history.replaceState(null, "", "/dashboard/contracts/new?fromRfp=r1");
    const m = mount();
    await screen.findByTestId("button-create-contract");
    await settle();
    expect(JSON.parse(window.sessionStorage.getItem(sessionKey("co1", "u1", "r1"))!).notes).toBe("My edited bid");
    await userEvent.click(screen.getByTestId("button-create-contract"));
    await waitFor(() => expect(m.loc.history?.at(-1)).toBe("/dashboard/contracts/a1"));
    const call = fx.api.mock.calls.find(c => c[0] === "POST" && c[1] === "/api/contract-center/contracts");
    expect(call?.[2]).toMatchObject({ bidTicketId: "r1", term: { notes: "My edited bid" } });
  });
  it("shows inline validation on Next", async () => {
    mount();
    await userEvent.click(screen.getByTestId("button-next"));
    expect(screen.getByTestId("errors-step").textContent).toContain("Choose a customer");
    expect(screen.getByTestId("step-body-1")).toBeTruthy();
  });
  it("rejects foreign prefilled customers", async () => {
    for (const [id, body] of [["x9", customer({ id: "x9", companyId: "co2" })]] as const) {
      window.history.replaceState(null, "", `/dashboard/contracts/new?customerId=${id}`);
      routes({ [`/api/customers/${id}`]: body });
      const m = mount();
      await settle();
      expect(screen.queryByTestId("selected-customer")).toBeNull();
      expect(screen.getByTestId("errors-step")).toBeTruthy();
      m.unmount(); window.sessionStorage.clear();
    }
  });
  it("accepts a parent from URL preselection and verifies a saved parent draft before creating", async () => {
    const parent = customer({ id: "p1", name: "Parent Co", isParent: "true" });
    routes({ "/api/customers/p1": parent, "/api/customers/p1/contacts": [] });
    window.history.replaceState(null, "", "/dashboard/contracts/new?customerId=p1");
    const first = mount(); await settle();
    expect(screen.getByTestId("text-selected-customer").textContent).toBe("Parent Co");
    first.unmount(); window.sessionStorage.clear();
    store("u1", "co1", draft({ customerId: "p1", customerName: "Stale saved name" }));
    window.history.replaceState(null, "", "/dashboard/contracts/new");
    mount(); await settle();
    await userEvent.click(screen.getByTestId("button-create-contract"));
    await settle();
    expect(posts).toBe(1);
    expect(fx.api).toHaveBeenCalledWith("GET", "/api/customers/p1");
    expect(fx.api).toHaveBeenCalledWith("POST", "/api/contract-center/contracts", expect.objectContaining({ customerId: "p1" }),
      { headers: { "X-Company-Id": fx.user.activeCompanyId } });
  });
  it("makes parents selectable in search without exposing foreign customers", async () => {
    routes({ "/api/customers/p1": customer({ id: "p1", name: "Parent Co", isParent: "true" }), "/api/customers/p1/contacts": [] });
    mount(); await settle();
    const search = screen.getByPlaceholderText(/Search customers/i);
    await userEvent.type(search, "Parent"); await settle();
    const option = await screen.findByText("Parent Co");
    expect((option.closest("button") as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(option); await settle();
    expect(screen.getByTestId("text-selected-customer").textContent).toBe("Parent Co");
    expect(screen.queryByText("Foreign")).toBeNull();
  });
  it("prefills a valid customer with street and primary contact", async () => {
    window.history.replaceState(null, "", "/dashboard/contracts/new?customerId=c1");
    mount(); await settle();
    expect(screen.getByTestId("text-selected-customer").textContent).toBe("Elm Court HOA");
    await userEvent.click(screen.getByTestId("card-type-landscape")); await userEvent.click(screen.getByTestId("card-form-ours"));
    await userEvent.click(screen.getByTestId("button-next"));
    expect((screen.getByTestId("input-project-address") as HTMLInputElement).value).toContain("12 Elm St");
    expect((screen.getByTestId("input-project-contact") as HTMLInputElement).value).toBe("Pat Lee");
    expect((screen.getByTestId("input-contact-email") as HTMLInputElement).value).toBe("pat@elm.test");
  });
  it("keeps drafts separate per login and company", async () => {
    store("u1", "co1", { ...draft(), step: 1 });
    const m = mount(); await settle();
    expect(screen.getByTestId("text-selected-customer").textContent).toBe("Elm Court HOA");
    fx.user = { id: "u2", activeCompanyId: "co1" }; m.rerender(); await settle();
    expect(screen.queryByTestId("selected-customer")).toBeNull();
    fx.user = { id: "u1", activeCompanyId: "co2" }; m.rerender(); await settle();
    expect(screen.queryByTestId("selected-customer")).toBeNull();
    expect(JSON.parse(window.sessionStorage.getItem(sessionKey("co1", "u1"))!).customerId).toBe("c1");
    expect(window.sessionStorage.getItem(sessionKey("co2", "u1"))).not.toContain("c1");
  });
  it("blocks create when the stored customer is not verified", async () => {
    store("u1", "co1", draft({ customerId: "x1" }));
    routes({ "/api/customers/x1": customer({ id: "x1", companyId: "co2" }) });
    mount(); await settle();
    await userEvent.click(screen.getByTestId("button-create-contract")); await settle();
    expect(posts).toBe(0);
    expect(screen.getByTestId("errors-step").textContent).toMatch(/customer/i);
  });
  it("creates once, recovers a failed upload and never posts again after reload", async () => {
    store();
    fx.upload.mockRejectedValueOnce(new Error("Upload failed"));
    const m = mount(); await settle();
    const file = new File(["x"], "form.pdf", { type: "application/pdf" });
    await userEvent.upload(screen.getByTestId("input-their-form"), file);
    await userEvent.click(screen.getByTestId("button-create-contract")); await settle();
    expect(posts).toBe(1);
    expect(screen.getByTestId("upload-recovery").textContent).toContain("did not upload");
    expect(screen.queryByTestId("button-create-contract")).toBeNull();
    m.unmount();
    mount(); await settle();
    expect(screen.getByTestId("upload-recovery").textContent).toContain("already created");
    expect(screen.queryByTestId("button-create-contract")).toBeNull();
    expect((screen.getByTestId("button-retry-upload") as HTMLButtonElement).disabled).toBe(true);
    await userEvent.upload(screen.getByTestId("input-their-form"), file);
    fx.upload.mockResolvedValueOnce({});
    await userEvent.click(screen.getByTestId("button-retry-upload")); await settle();
    expect(posts).toBe(1);
    expect(fx.upload).toHaveBeenCalledTimes(2);
    expect(fx.toast).toHaveBeenCalledWith({ title: "Draft created" });
    expect(window.sessionStorage.getItem(sessionKey("co1", "u1"))).toBeNull();
  });
  it("ignores a double click on Create", async () => {
    store(); store("u1", "co1", draft({ form: "ours" }));
    mount(); await settle();
    const b = screen.getByTestId("button-create-contract");
    fireEvent.click(b); fireEvent.click(b); await settle();
    expect(posts).toBe(1);
  });
  it("uses an inline confirmation before discarding an unuploaded selected file", async () => {
    store(); mount(); await settle();
    await userEvent.upload(screen.getByTestId("input-their-form"), new File(["x"], "form.pdf", { type: "application/pdf" }));
    await userEvent.click(screen.getByTestId("button-start-over"));
    expect(screen.getByTestId("confirm-file-leave").textContent).toContain("has not been uploaded");
    expect(screen.getByTestId("step-body-6")).toBeTruthy();
    await userEvent.click(screen.getByTestId("button-confirm-file-leave"));
    expect(screen.queryByTestId("confirm-file-leave")).toBeNull();
    expect(screen.getByTestId("step-body-1")).toBeTruthy();
    expect(posts).toBe(0);
  });
  it("renders both current edited and custom rates in the review", async () => {
    const base = { line: "landscape", category: "Extras", priceText: null, unit: "per visit", minimum: null, cardPriceText: null };
    store("u1", "co1", draft({ rates: [
      { ...base, rateKey: "rate_additional_mowing", label: "Additional mowing", priceCents: 60000, cardPriceCents: 60000, input: "610" },
      { ...base, rateKey: "custom_mulch", label: "Seasonal mulch", priceCents: 25000, cardPriceCents: null, input: "250" },
    ] }));
    mount(); await settle();
    expect(screen.getByTestId("review-rates").textContent).toContain("Additional mowing $610");
    expect(screen.getByTestId("review-rates").textContent).toContain("Seasonal mulch (custom) $250");
  });
});
