// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import type { RfpActionTicket } from "@shared/schema";
import "@/i18n";
import i18n from "@/i18n";
import BidsBoardPage from "./BidsBoardPage";
import { apiRequest } from "@/lib/queryClient";
import { denverToday } from "@/lib/estimateBuilder";
import { addDaysYmd } from "@/lib/estimateActionList";
import { RFP_LIST_STATE_KEY } from "@/lib/rfpActionList";

const auth = vi.hoisted(() => ({ user: { id: "u1", name: "Randy", activeCompanyId: "c1", activeRole: "admin", accessRole: "admin" } as Record<string, unknown> }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: vi.fn() }));
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));

beforeAll(() => {
  Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  window.scrollTo = vi.fn() as never;
});

const today = denverToday();
const contract = (o: Partial<RfpActionTicket["contracts"][number]> = {}) => ({
  bidTicketId: null, agreementId: "agr1", termId: "term1", customerName: "Prop", line: "landscape", form: "ours",
  seasonLabel: "2027", displayStatus: "sent", annualPriceCents: 4151500, snowPricing: null, ...o,
});
function rk(id: string, bucket: RfpActionTicket["nextAction"]["bucket"], urgency: "red" | "amber" | null, o: Partial<RfpActionTicket> = {}): RfpActionTicket {
  return {
    id, title: `RFP ${id}`, typeKey: "rfp_request", statusKey: "reviewing", statusName: "Reviewing",
    customer: { id: `c-${id}`, name: `Property ${id}` }, assignee: { id: "u2", name: "Mike" }, priority: "normal", daysInStage: 5,
    followUpDate: null, followUpNote: null, answers: { service_request_type: "Maintenance only" }, contracts: [],
    nextAction: { bucket, urgency, reason: { key: "rfpActions.reason.reviewing", params: { count: 5 } } }, ...o,
  };
}
const rows: RfpActionTicket[] = [
  rk("st", "start", "red", { statusKey: "new", assignee: null, daysInStage: 9, answers: { service_request_type: "Snow Removal Only", proposal_due_date: addDaysYmd(today, 2) },
    nextAction: { bucket: "start", urgency: "red", reason: { key: "rfpActions.reason.responseDue", params: { count: 2, date: addDaysYmd(today, 2) } }, detail: { key: "rfpActions.reason.unassigned", params: { count: 9 } } } }),
  rk("rv", "review", "amber"),
  rk("dr", "draft", null, { statusKey: "proposal_draft", nextAction: { bucket: "draft", urgency: null, reason: { key: "rfpActions.reason.noContract", params: { count: 1 } } } }),
  rk("dc", "draft", "amber", { statusKey: "proposal_draft", contracts: [contract({ agreementId: "agrD", termId: "tD", displayStatus: "draft", annualPriceCents: 120000 })],
    nextAction: { bucket: "draft", urgency: "amber", reason: { key: "rfpActions.reason.contractNotSent" } } }),
  rk("fu", "follow_up", "red", { statusKey: "proposal_sent", followUpNote: "Left a voicemail", contracts: [contract()],
    nextAction: { bucket: "follow_up", urgency: "red", reason: { key: "rfpActions.reason.followUpOverdue", params: { count: 3 } }, detail: { key: "rfpActions.reason.note", params: { note: "Left a voicemail" } } } }),
  rk("ob", "onboard", null, { statusKey: "onboarding", nextAction: { bucket: "onboard", urgency: null, reason: { key: "rfpActions.reason.checklist", params: { done: 2, total: 4 } } } }),
  rk("wt", "waiting", null, { statusKey: "awarded", assignee: { id: "u1", name: "Randy" }, nextAction: { bucket: "waiting", urgency: null, reason: { key: "rfpActions.reason.verbalYes" } } }),
];
const team = [
  { companyUser: { userId: "u1", isActive: true }, user: { id: "u1", name: "Randy" } },
  { companyUser: { userId: "u2", isActive: true }, user: { id: "u2", name: "Mike" } },
];
const details = {
  ticket: { id: "rv", documents: ["/objects/uploads/abc"], documentNames: ["RFP packet.pdf"] },
  statuses: [
    { id: "s-new", statusKey: "new", fields: [{ id: "f-src", fieldKey: "request_source" }, { id: "f-scope", fieldKey: "service_scope" }, { id: "f-start", fieldKey: "desired_start_date" }] },
    { id: "s-rev", statusKey: "reviewing", fields: [] }, { id: "s-walk", statusKey: "site_visit", fields: [] },
  ],
  fieldValues: [{ fieldId: "f-src", value: "Property Manager" }, { fieldId: "f-scope", value: "Weekly mow, 12 acres" }, { fieldId: "f-start", value: "2027-03-01" }],
  statusHistory: [
    { id: "h1", fromStatusId: null, toStatusId: "s-new", notes: null, createdAt: "2026-11-02T15:00:00Z" },
    { id: "h2", fromStatusId: "s-new", toStatusId: "s-rev", notes: "Packet in", createdAt: "2026-11-04T15:00:00Z" },
  ],
};
const ok = (v: unknown) => ({ json: async () => v }) as Response;
let boardData: { stages: { key: string; tickets: RfpActionTicket[] }[] };
function mockApi(extra?: (m: string, u: string, b: unknown) => unknown) {
  vi.mocked(apiRequest).mockImplementation(async (m: string, u: string, b?: unknown) => {
    const r = extra?.(m, u, b);
    if (r !== undefined) return r as Response;
    if (u === "/api/companies/users") return ok(team);
    if (u === "/api/bids/board") return ok(boardData);
    return ok({});
  });
}
const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => details }) as Response);

function renderPage(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const loc = memoryLocation({ path: "/dashboard/bids", record: true });
  const utils = render(<QueryClientProvider client={client}><Router hook={loc.hook}><main data-testid="page-scroller"><BidsBoardPage /></main></Router></QueryClientProvider>);
  return { ...utils, loc, client };
}

beforeEach(() => {
  boardData = { stages: [{ key: "reviewing", tickets: rows }] };
  sessionStorage.clear();
  vi.stubGlobal("fetch", fetchSpy);
  mockApi();
});
afterEach(async () => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); await i18n.changeLanguage("en"); });

describe.each(["en", "es"])("RFPs What needs you page (%s)", (lang) => {
  beforeEach(async () => { await i18n.changeLanguage(lang); });

  it("renders header, cards, scopes and counts, default Needs action", async () => {
    renderPage();
    await screen.findByTestId("row-st");
    expect(screen.getByText(i18n.t("rfpActions.title"))).toBeTruthy();
    expect(screen.getByTestId("text-summary").textContent).toContain(i18n.t("rfpActions.summary.need", { count: 6 }));
    expect(screen.getByTestId("text-summary").textContent).toContain(i18n.t("rfpActions.summary.urgent", { count: 2 }));
    expect(screen.getByTestId("button-new-rfp-request").getAttribute("href")).toBe("/dashboard/tickets/new?workType=rfp_request");
    expect(screen.getByTestId("button-new-rfp-request").textContent).toContain(i18n.t("rfpActions.newRequest"));
    expect(screen.getByTestId("scope-action").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("count-scope-urgent").textContent).toBe("2");
    expect(screen.getByTestId("count-scope-action").textContent).toBe("6");
    expect(screen.getByTestId("count-scope-waiting").textContent).toBe("1");
    expect(screen.getByTestId("count-scope-all").textContent).toBe("7");
    expect(screen.getByTestId("count-bucket-draft").textContent).toBe("2");
    expect(screen.getByTestId("dot-bucket-start")).toBeTruthy();
    expect(screen.queryByTestId("dot-bucket-review")).toBeNull();
    expect(screen.getByTestId("card-bucket-onboard").textContent).toContain(i18n.t("rfpActions.bucket.onboard.label"));
    expect(screen.queryByTestId("row-wt")).toBeNull();
    // Sort: red first, longest in step first.
    const ids = within(screen.getByTestId("list-rfps")).getAllByRole("listitem").map(li => li.getAttribute("data-testid"));
    expect(ids.slice(0, 2)).toEqual(["row-st", "row-fu"]);
    expect(screen.getByTestId("text-reason-st").textContent).toBe(i18n.t("rfpActions.reason.responseDue", { count: 2 }));
    expect(screen.getByTestId("text-due-st").getAttribute("data-soon")).toBe("true");
    expect(screen.queryByTestId("rail-rfp_request")).toBeNull();
    fireEvent.click(screen.getByTestId("scope-waiting"));
    expect(screen.getByTestId("row-wt").className).toContain("bg-muted/20");
    fireEvent.click(screen.getByTestId("scope-urgent"));
    expect(screen.queryByTestId("row-rv")).toBeNull();
  });

  it("card filter toggles on and off", async () => {
    renderPage();
    await screen.findByTestId("row-st");
    fireEvent.click(screen.getByTestId("card-bucket-draft"));
    expect(screen.getByTestId("card-bucket-draft").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("row-st")).toBeNull();
    expect(screen.getByTestId("row-dr")).toBeTruthy();
    expect(screen.getByTestId("text-bucket-filter").textContent).toContain(i18n.t("rfpActions.bucket.draft.label"));
    fireEvent.click(screen.getByTestId("card-bucket-draft"));
    expect(screen.getByTestId("row-st")).toBeTruthy();
    expect(screen.queryByTestId("text-bucket-filter")).toBeNull();
  });

  it("search covers property, title and service; assignee filter", async () => {
    renderPage();
    await screen.findByTestId("row-st");
    fireEvent.change(screen.getByTestId("input-search-rfps"), { target: { value: "snow removal" } });
    expect(screen.getByTestId("row-st")).toBeTruthy();
    expect(screen.queryByTestId("row-rv")).toBeNull();
    fireEvent.change(screen.getByTestId("input-search-rfps"), { target: { value: "property rv" } });
    expect(screen.getByTestId("row-rv")).toBeTruthy();
    fireEvent.change(screen.getByTestId("input-search-rfps"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("select-assignee"), { target: { value: "unassigned" } });
    expect(screen.getByTestId("row-st")).toBeTruthy();
    expect(screen.queryByTestId("row-rv")).toBeNull();
    fireEvent.change(screen.getByTestId("select-assignee"), { target: { value: "zzz-nobody" } });
    expect(screen.getByTestId("empty-rfps").textContent).toBe(i18n.t("rfpActions.empty"));
  });

  it("translates seeded service answers and searches the displayed service", async () => {
    renderPage();
    await screen.findByTestId("row-st");
    expect(screen.getByTestId("text-service-st").textContent).toBe(i18n.t("rfpActions.answers.service.snow"));
    fireEvent.change(screen.getByTestId("input-search-rfps"), { target: { value: lang === "es" ? "nieve" : "snow" } });
    expect(screen.getByTestId("row-st")).toBeTruthy();
    expect(screen.queryByTestId("row-rv")).toBeNull();
  });

  it("saves and restores the app main scroll position, including unmount", async () => {
    const first = renderPage();
    await screen.findByTestId("row-rv");
    const scroller = screen.getByTestId("page-scroller");
    scroller.scrollTop = 420;
    fireEvent.scroll(scroller);
    expect(JSON.parse(sessionStorage.getItem(RFP_LIST_STATE_KEY)!).scrollY).toBe(420);
    first.unmount();
    expect(JSON.parse(sessionStorage.getItem(RFP_LIST_STATE_KEY)!).scrollY).toBe(420);
    renderPage();
    await screen.findByTestId("row-rv");
    await waitFor(() => expect(screen.getByTestId("page-scroller").scrollTop).toBe(420));
  });

  it("each primary action renders the right control and target", async () => {
    renderPage();
    await screen.findByTestId("row-st");
    expect(screen.getByTestId("act-st").getAttribute("data-action")).toBe("assign");
    expect(screen.getByTestId("act-fu").getAttribute("data-action")).toBe("followUp");
    expect(screen.getByTestId("act-dr").getAttribute("href")).toBe("/dashboard/contracts/new?fromRfp=dr");
    expect(screen.getByTestId("act-dc").getAttribute("href")).toBe("/dashboard/contracts/agrD");
    expect(screen.getByTestId("act-rv").getAttribute("href")).toBe("/dashboard/tickets/rv?from=rfps");
    expect(screen.getByTestId("act-ob").getAttribute("href")).toBe("/dashboard/tickets/ob?from=rfps");
    expect(screen.getByTestId("link-ticket-rv").getAttribute("href")).toBe("/dashboard/tickets/rv?from=rfps");
    expect(screen.getByTestId("act-fu").textContent).toBe(i18n.t("rfpActions.actions.logFollowUp"));
  });

  it("a row expands with ladder, request, contract and activity, then collapses", async () => {
    const { client } = renderPage();
    await screen.findByTestId("row-rv");
    const toggle = screen.getByTestId("toggle-rv");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("row-rv").className).toContain("rfp-open");
    await screen.findByTestId("ladder-rv");
    expect(fetchSpy).toHaveBeenCalledWith("/api/tickets/rv/details", expect.objectContaining({ credentials: "include", headers: { "X-Company-Id": "c1" } }));
    expect(client.getQueryData(["/api/tickets", "rv", "details", "c1", "u1"])).toEqual(details);
    expect(screen.getByTestId("ladder-rv-step-reviewing").getAttribute("aria-current")).toBe("step");
    expect(screen.getByTestId("ladder-rv-step-new").getAttribute("data-state")).toBe("done");
    expect(screen.getByTestId("ladder-rv-step-reviewing").textContent).toContain(i18n.t("rfpLadder.step.reviewing"));
    expect(screen.getByTestId("ladder-rv-caption").textContent).toBe(i18n.t("rfpLadder.caption.step", { n: 2, total: 8 }));
    expect(screen.getByTestId("detail-source-rv").textContent).toBe(i18n.t("rfpActions.answers.source.propertyManager"));
    expect(screen.getByTestId("detail-scope-rv").textContent).toContain("Weekly mow");
    expect(screen.getByTestId("link-doc-rv-0").getAttribute("href")).toBe("/objects/uploads/abc");
    expect(screen.getByTestId("detail-no-contract-rv").textContent).toBe(i18n.t("rfpActions.details.noContract"));
    expect(screen.getByTestId("activity-h2").textContent).toContain(i18n.t("rfpActions.details.movedTo", { step: i18n.t("rfpLadder.step.reviewing") }));
    expect(screen.getByTestId("panel-open-ticket-rv").getAttribute("href")).toBe("/dashboard/tickets/rv?from=rfps");
    // Keyboard and multiple open rows.
    const other = screen.getByTestId("toggle-fu");
    fireEvent.keyDown(other, { key: "Enter" });
    expect(other.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByTestId("detail-contract-term1")).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("panel-rv")).toBeNull();
    // Clicking a link inside the row does not toggle.
    fireEvent.click(screen.getByTestId("link-ticket-rv"));
    expect(screen.getByTestId("toggle-rv").getAttribute("aria-expanded")).toBe("false");
  });

  it("details error shows inline retry", async () => {
    fetchSpy.mockResolvedValueOnce({ ok: false, json: async () => ({}) } as Response);
    renderPage();
    fireEvent.click(await screen.findByTestId("toggle-rv"));
    expect(await screen.findByTestId("panel-error-rv")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-panel-retry-rv"));
    expect(await screen.findByTestId("ladder-rv")).toBeTruthy();
  });

  it("restores state after navigating away and back, dropping stale ids", async () => {
    const first = renderPage();
    await screen.findByTestId("row-rv");
    fireEvent.click(screen.getByTestId("scope-all"));
    fireEvent.click(screen.getByTestId("card-bucket-review"));
    fireEvent.change(screen.getByTestId("input-search-rfps"), { target: { value: "property" } });
    fireEvent.change(screen.getByTestId("select-assignee"), { target: { value: "u2" } });
    fireEvent.click(screen.getByTestId("toggle-rv"));
    fireEvent.click(screen.getByTestId("link-ticket-rv"));
    const saved = JSON.parse(sessionStorage.getItem(RFP_LIST_STATE_KEY)!);
    expect(saved).toMatchObject({ scope: "all", bucket: "review", search: "property", assignee: "u2", open: ["rv"] });
    first.unmount();
    sessionStorage.setItem(RFP_LIST_STATE_KEY, JSON.stringify({ ...saved, open: ["rv", "gone"] }));
    renderPage();
    await screen.findByTestId("row-rv");
    expect(screen.getByTestId("scope-all").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("card-bucket-review").getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByTestId("input-search-rfps") as HTMLInputElement).value).toBe("property");
    expect((screen.getByTestId("select-assignee") as HTMLSelectElement).value).toBe("u2");
    await waitFor(() => expect(screen.getByTestId("toggle-rv").getAttribute("aria-expanded")).toBe("true"));
    await waitFor(() => expect(JSON.parse(sessionStorage.getItem(RFP_LIST_STATE_KEY)!).open).toEqual(["rv"]));
  });
});

describe("RFPs page guards", () => {
  it("does not restore a stored URL or state at the thirty-minute boundary", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000);
    try {
      sessionStorage.setItem(RFP_LIST_STATE_KEY, JSON.stringify({ v: 1, owner: "c1|u1|admin", savedAt: 0,
        scope: "all", bucket: "review", search: "must not restore", assignee: "everyone", open: ["rv"], scrollY: 200,
        url: "https://example.invalid/not-a-return-target" }));
      const page = renderPage();
      await screen.findByTestId("row-st");
      expect(screen.getByTestId("scope-action").getAttribute("aria-pressed")).toBe("true");
      expect((screen.getByTestId("input-search-rfps") as HTMLInputElement).value).toBe("");
      expect(page.loc.history?.at(-1)).toBe("/dashboard/bids");
    } finally { clock.mockRestore(); }
  });

  it("ignores state older than 30 minutes or from another user", async () => {
    sessionStorage.setItem(RFP_LIST_STATE_KEY, JSON.stringify({ v: 1, owner: "c1|u1|admin", savedAt: Date.now() - 31 * 60_000, scope: "all", bucket: null, search: "x", assignee: "everyone", open: [], scrollY: 0 }));
    const a = renderPage();
    await screen.findByTestId("row-st");
    expect(screen.getByTestId("scope-action").getAttribute("aria-pressed")).toBe("true");
    a.unmount();
    sessionStorage.setItem(RFP_LIST_STATE_KEY, JSON.stringify({ v: 1, owner: "c2|u9|admin", savedAt: Date.now(), scope: "all", bucket: null, search: "x", assignee: "everyone", open: [], scrollY: 0 }));
    renderPage();
    await screen.findByTestId("row-st");
    expect((screen.getByTestId("input-search-rfps") as HTMLInputElement).value).toBe("");
  });

  it("assigns from the list via PATCH and refreshes", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId("row-st");
    await user.click(screen.getByTestId("act-st"));
    await user.click(await screen.findByTestId("assign-st-u2"));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("PATCH", "/api/tickets/st", { assignedToId: "u2" }, { headers: { "X-Company-Id": "c1" } }));
    expect(toastSpy).toHaveBeenCalledWith({ title: i18n.t("rfpActions.toast.assigned", { name: "Mike" }) });
  });

  it("logs a follow-up through the widened FollowUpDialog", async () => {
    renderPage();
    await screen.findByTestId("row-fu");
    fireEvent.click(screen.getByTestId("act-fu"));
    const dlg = await screen.findByTestId("dialog-follow-up");
    expect(within(dlg).getByTestId("text-follow-up-last").textContent).toContain("Left a voicemail");
    expect(within(dlg).getByTestId("text-follow-up-desc").textContent).toContain("$41,515");
    fireEvent.change(within(dlg).getByTestId("input-follow-up-note"), { target: { value: "Spoke to PM" } });
    await act(async () => { fireEvent.click(within(dlg).getByTestId("button-save-follow-up")); });
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("PATCH", "/api/tickets/fu",
      { followUpDate: addDaysYmd(today, 7), followUpNote: "Spoke to PM" }, { headers: { "X-Company-Id": "c1" } }));
    await waitFor(() => expect(screen.queryByTestId("dialog-follow-up")).toBeNull());
  });

  it("keeps the dialog open with an error when the follow-up save fails", async () => {
    mockApi((m) => m === "PATCH" ? Promise.reject(new Error("500: no")) : undefined);
    renderPage();
    fireEvent.click(await screen.findByTestId("act-fu"));
    const dlg = await screen.findByTestId("dialog-follow-up");
    await act(async () => { fireEvent.click(within(dlg).getByTestId("button-save-follow-up")); });
    expect((await screen.findByTestId("error-follow-up")).textContent).toBe(i18n.t("rfpActions.toast.followUpFailed"));
  });

  it("shows error with retry and the urgent empty link", async () => {
    vi.mocked(apiRequest).mockImplementation(async (_m: string, u: string) => {
      if (u === "/api/bids/board") throw new Error("down");
      return ok(team);
    });
    renderPage();
    expect(await screen.findByTestId("rfps-error")).toBeTruthy();
    boardData = { stages: [{ key: "x", tickets: [rows[1]] }] };
    mockApi();
    fireEvent.click(screen.getByTestId("button-rfps-retry"));
    await screen.findByTestId("row-rv");
    fireEvent.click(screen.getByTestId("scope-urgent"));
    fireEvent.click(screen.getByTestId("button-see-needs-action"));
    expect(screen.getByTestId("scope-action").getAttribute("aria-pressed")).toBe("true");
  });

  it.each(["en", "es"])("/dashboard/bids renders the RFP list (not the old board) with the localized title in %s", async language => {
    await i18n.changeLanguage(language);
    renderPage();
    expect(await screen.findByTestId("rfps-action-list")).toBeTruthy();
    expect(screen.queryByTestId("bids-board")).toBeNull();
    expect(document.title).toBe(`${language === "en" ? "RFPs" : "RFP"} | High Plains Property Maintenance`);
    await i18n.changeLanguage("en");
  });

  it("renders nothing for non-office roles", () => {
    auth.user = { ...auth.user, accessRole: "field" };
    const { container } = renderPage();
    expect(container.textContent).toBe("");
    auth.user = { ...auth.user, accessRole: "admin" };
  });
});
