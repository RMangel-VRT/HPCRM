// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({
  user: {} as Record<string, unknown>,
  request: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  fx.request = vi.fn();
  return { ...real, apiRequest: (...a: unknown[]) => (fx.request as unknown as (...x: unknown[]) => unknown)(...a) };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/components/estimates/PdfPreviewDialog", () => ({ DocumentPdfPreviewDialog: () => null }));

import i18n from "@/i18n";
import en from "@/i18n/locales/en";
import es from "@/i18n/locales/es";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProjectProgressCard } from "./ProjectProgressCard";
import { ProjectBillingPanel } from "./ProjectBillingPanel";
import { ProjectStepBand } from "./ProjectStepBand";
import type { ProjectLedgerDto, ProjectLedgerInvoiceDto, ProjectLedgerLineDto, ProjectProgressDto } from "@shared/schema";

const T = "2026-12-14T18:00:00.000Z";

type LineSpec = { id: string; sec: string; name: string; qty: string; unit: string; rate: number; complete?: number; billed?: number };
const BASE_LINES: LineSpec[] = [
  { id: "main", sec: "Irrigation", name: "Mainline", qty: "1850.00", unit: "LF", rate: 1800 },
  { id: "lat", sec: "Irrigation", name: "Laterals", qty: "1.00", unit: "lot", rate: 1200000 },
  { id: "valve", sec: "Irrigation", name: "Valves", qty: "24.00", unit: "ea", rate: 25000 },
  { id: "shrub", sec: "Planting", name: "Shrubs, 5 gal", qty: "100.00", unit: "ea", rate: 5000 },
];

/** A small Westfield-style project: no discounts, so line net = line amount. */
function buildLedger(opts: {
  complete?: Record<string, number>;
  /** Issued progress invoice billing these fractions (done to date = fraction). */
  billed?: Record<string, number>;
  deposit?: number;
  progress?: Partial<ProjectProgressDto>;
} = {}): ProjectLedgerDto {
  const invoices: ProjectLedgerInvoiceDto[] = [];
  const lines: ProjectLedgerLineDto[] = BASE_LINES.map((l) => {
    const amount = Math.round(Number(l.qty) * l.rate);
    const complete = opts.complete?.[l.id] ?? 0;
    return {
      id: l.id, sectionId: `sec-${l.sec}`, section: l.sec, name: l.name, unit: l.unit, quantity: l.qty,
      rateCents: l.rate, amountCents: amount, lineType: "custom", category: "landscape_labor" as const, reportCategory: "Labor", laborDiscountShareCents: 0, totalDiscountShareCents: 0,
      billedCents: 0, draftCents: 0, leftCents: amount, doneToDate: 0, removed: false, overBilled: false, cells: {},
      completeToDate: complete, valueCompleteCents: Math.round(amount * complete),
    };
  });
  const addInvoice = (id: string, number: string, stage: "deposit" | "progress", fractions: Record<string, number>) => {
    let gross = 0;
    for (const line of lines) {
      const f = fractions[line.id];
      if (f == null) continue;
      const amt = Math.round(line.amountCents * f) - line.billedCents;
      line.billedCents += amt;
      line.leftCents = line.amountCents - line.billedCents;
      if (stage !== "deposit") line.doneToDate = f;
      line.cells[id] = { invoiceId: id, amountCents: amt, fraction: amt / line.amountCents, doneToDate: stage === "deposit" ? null : f, laborDiscountCents: 0, totalDiscountCents: 0 };
      gross += amt;
    }
    invoices.push({
      id, number, title: number, stage, rawBillingStage: stage, status: "issued", deliveryState: "sent", paymentState: "unpaid",
      invoiceDate: "2026-11-03", paidAt: null, pdfObjectKey: null, estimateGrossCents: gross, laborDiscountCents: 0,
      totalDiscountCents: 0, totalCents: gross, estimateNetCents: gross,
    });
  };
  if (opts.deposit) addInvoice("inv-dep", "PR-1031", "deposit", Object.fromEntries(lines.map((l) => [l.id, opts.deposit!])));
  if (opts.billed) addInvoice("inv-p1", "PR-1044", "progress", opts.billed);
  const net = lines.reduce((s, l) => s + l.amountCents, 0);
  const billedCents = invoices.reduce((s, i) => s + i.estimateNetCents, 0);
  const work = lines.reduce((s, l) => s + l.valueCompleteCents, 0);
  return {
    estimate: {
      estimateId: "est-1", estimateNumber: "EST-1077", title: "Westfield Condos irrigation", ticketId: "tkt-1",
      versionId: "ver-1", versionNumber: 2, grossCents: net, laborDiscountCents: 0, totalDiscountCents: 0, netCents: net,
    },
    hasProgressInvoices: invoices.length > 0,
    depositPaid: false,
    invoices,
    lines,
    extras: [],
    totals: { estimateNetCents: net, billedCents, paidCents: 0, draftCents: 0, leftToBillCents: net - billedCents },
    progress: {
      workCompleteCents: work,
      needsBillingCents: Math.max(0, work - billedCents),
      billedAheadCents: Math.max(0, billedCents - work),
      step: work > 0 ? "in_progress" : "ready_to_schedule",
      nextVisit: null,
      lastUpdate: null,
      history: [],
      ...opts.progress,
    },
  };
}

let handler: (method: string, url: string, body: unknown) => unknown;
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });
function routes(map: Record<string, unknown>) {
  handler = (method, url, body) => {
    const key = `${method} ${url.split("?")[0]}`;
    if (!(key in map)) throw new Error(`404: {"error":"NOT_MOCKED","key":"${key}"}`);
    const v = map[key];
    if (v instanceof Error) throw v;
    return typeof v === "function" ? (v as (b: unknown) => unknown)(body) : v;
  };
}
const OFFICE = { id: "u1", activeCompanyId: "c1", activeRole: "office", accessRole: "office", activeTags: [] as string[], isSuperAdminBool: false };

beforeEach(async () => {
  queryClient.clear();
  fx.user = { ...OFFICE };
  fx.request.mockReset();
  fx.request.mockImplementation(async (m: string, u: string, b: unknown) => json(await handler(m, u, b)));
  await i18n.changeLanguage("en");
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function mount(el: React.ReactNode) {
  const { hook } = memoryLocation({ path: "/" });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider><Router hook={hook}>{el}</Router></TooltipProvider>
    </QueryClientProvider>,
  );
}
const ledgerRoutes = (ledger: ProjectLedgerDto, extra: Record<string, unknown> = {}) =>
  routes({ "GET /api/invoices/feature": { enabled: true }, "GET /api/estimates/est-1/billing": ledger, ...extra });

describe("PC4 ProjectProgressCard", () => {
  it("shows the green callout, both bars, the grouped lines table, history and next visit when completed work isn't invoiced", async () => {
    const ledger = buildLedger({
      complete: { main: 1200 / 1850, lat: 0.4, valve: 1 },
      progress: {
        lastUpdate: { at: T, byName: "Randy Hughes", source: "update", invoiceNumber: null },
        nextVisit: { visitId: "v1", date: "2026-12-17", crewName: "Crew 1", status: "planned" },
        history: Array.from({ length: 6 }, (_, i) => ({
          id: `h${i}`, at: T, byName: "Randy Hughes", source: i === 1 ? "invoice" as const : "update" as const,
          invoiceNumber: i === 1 ? "PR-1044" : null, note: i === 0 ? "Mainline trenching past the clubhouse" : null, workCompleteCents: 4_000_000 - i * 100_000,
        })),
      },
    });
    ledgerRoutes(ledger);
    const onBillWork = vi.fn();
    mount(<ProjectProgressCard estimateId="est-1" ticketId="tkt-1" onBillWork={onBillWork} />);

    const card = await screen.findByTestId("card-project-progress");
    expect(within(card).getByTestId("text-progress-last-updated").textContent).toBe("Last updated Dec 14 by Randy");
    const callout = within(card).getByTestId("callout-needs-billing");
    expect(callout.textContent).toContain(`${(ledger.progress.needsBillingCents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })} of completed work isn't invoiced yet.`);
    expect(within(card).queryByTestId("callout-billed-ahead")).toBeNull();
    fireEvent.click(within(callout).getByTestId("button-callout-create-invoice"));
    fireEvent.click(within(card).getByTestId("button-progress-create-invoice"));
    expect(onBillWork).toHaveBeenCalledTimes(2);

    expect(within(card).getByTestId("text-progress-work").textContent).toMatch(/^\$[\d,.]+ · \d+(\.\d)?% of \$56,300\.00$/);
    expect(within(card).getByTestId("text-progress-needs-left").textContent).toContain("Needs billing");
    expect(within(card).getByTestId("text-progress-complete-main").textContent).toBe("1,200 of 1,850 LF");
    expect(within(card).getByTestId("text-progress-complete-lat").textContent).toBe("40%");
    expect(within(card).getByTestId("icon-progress-complete-valve")).toBeTruthy();
    expect(within(card).queryByTestId("icon-progress-complete-main")).toBeNull();

    // Newest 5 history rows, then Show all; invoice rows read "Billed on PR-####".
    expect(within(card).getAllByTestId(/^progress-history-h\d$/)).toHaveLength(5);
    expect(within(card).getByTestId("progress-history-h1").textContent).toContain("Billed on PR-1044");
    expect(within(card).getByTestId("text-progress-history-note-h0").textContent).toBe("Mainline trenching past the clubhouse");
    fireEvent.click(within(card).getByTestId("button-progress-show-history"));
    expect(within(card).getAllByTestId(/^progress-history-h\d$/)).toHaveLength(6);

    expect(within(card).getByTestId("text-next-visit").textContent).toContain("Thu, Dec 17 · Crew 1 · Open in Scheduling");
    expect(within(card).getByTestId("link-next-visit-scheduling").getAttribute("href")).toBe("/dashboard/scheduling?week=2026-12-14");
    expect(within(card).getByTestId("button-update-progress")).toBeTruthy();
  });

  it("shows the neutral billed-ahead callout after a deposit with no progress, and Schedule it without a visit", async () => {
    const ledger = buildLedger({ deposit: 0.25 });
    expect(ledger.progress.billedAheadCents).toBeGreaterThan(0);
    ledgerRoutes(ledger);
    mount(<ProjectProgressCard estimateId="est-1" onBillWork={() => {}} />);
    const callout = await screen.findByTestId("callout-billed-ahead");
    expect(callout.textContent).toBe("Billed ahead of the work by $14,075.00. That's normal after a deposit.");
    expect(callout.className).toContain("pp-callout--ahead");
    expect(callout.className).not.toMatch(/purple|violet/);
    expect(screen.queryByTestId("callout-needs-billing")).toBeNull();
    expect(screen.getByTestId("text-progress-last-updated").textContent).toBe("No progress recorded yet");
    expect(screen.getByTestId("link-next-visit-schedule-it").getAttribute("href")).toBe("/dashboard/scheduling");
  });

  it("says Work complete for a finished job with no progress records, keeping the History empty state", async () => {
    // Ticket reached Work completed: every line counts as complete without any record.
    const ledger = buildLedger({ complete: { main: 1, lat: 1, valve: 1, shrub: 1 } });
    expect(ledger.progress.workCompleteCents).toBe(ledger.totals.estimateNetCents);
    ledgerRoutes(ledger);
    mount(<ProjectProgressCard estimateId="est-1" onBillWork={() => {}} />);
    await screen.findByTestId("card-project-progress");
    expect(screen.getByTestId("text-progress-last-updated").textContent).toBe("Work complete");
    expect(screen.getByTestId("text-progress-history-empty").textContent).toBe("No progress recorded yet");
  });

  it("says From invoices billed when unrecorded work is partly complete", async () => {
    const ledger = buildLedger({ complete: { main: 0.5 }, billed: { main: 0.5 } });
    ledgerRoutes(ledger);
    mount(<ProjectProgressCard estimateId="est-1" onBillWork={() => {}} />);
    await screen.findByTestId("card-project-progress");
    expect(screen.getByTestId("text-progress-last-updated").textContent).toBe("From invoices billed");
  });

  it("shows no callout when work complete equals billed", async () => {
    const ledger = buildLedger({ complete: { main: 0.5 }, billed: { main: 0.5 } });
    expect(ledger.progress.needsBillingCents).toBe(0);
    expect(ledger.progress.billedAheadCents).toBe(0);
    ledgerRoutes(ledger);
    mount(<ProjectProgressCard estimateId="est-1" onBillWork={() => {}} />);
    await screen.findByTestId("card-project-progress");
    expect(screen.queryByTestId("callout-needs-billing")).toBeNull();
    expect(screen.queryByTestId("callout-billed-ahead")).toBeNull();
  });

  it("hides Update progress for a billing-tagged user who isn't office", async () => {
    fx.user = { ...OFFICE, activeRole: "field", accessRole: "field", activeTags: ["billing"] };
    ledgerRoutes(buildLedger({ complete: { main: 0.5 } }));
    mount(<ProjectProgressCard estimateId="est-1" onBillWork={() => {}} />);
    await screen.findByTestId("card-project-progress");
    expect(screen.queryByTestId("button-update-progress")).toBeNull();
    expect(screen.getByTestId("button-progress-create-invoice")).toBeTruthy();
  });

  it("renders nothing and makes no calls for users without billing access", () => {
    fx.user = { ...OFFICE, activeRole: "field", accessRole: "field", activeTags: [] };
    routes({});
    mount(<ProjectProgressCard estimateId="est-1" onBillWork={() => {}} />);
    expect(screen.queryByTestId("card-project-progress")).toBeNull();
    expect(fx.request).not.toHaveBeenCalled();
  });
});

describe("PC4 project step band", () => {
  it("uses the project's step colour, crumb, eyebrow with the Work sub-view and description", async () => {
    ledgerRoutes(buildLedger({ complete: { main: 0.5 } }));
    mount(<ProjectStepBand estimateId="est-1" title="Westfield Condos – irrigation" customerName="Westfield HOA" managerName="Randy Hughes" />);
    const band = await screen.findByTestId("step-band");
    expect(band.getAttribute("data-step")).toBe("work");
    expect(band.getAttribute("style")).toContain("var(--stage-work)");
    expect(screen.getByTestId("step-band-eyebrow").textContent).toBe("Step 3 of 5 · Work · In progress");
    expect(screen.getByTestId("step-band-title").textContent).toBe("Westfield Condos – irrigation");
    expect(screen.getByTestId("step-band-description").textContent).toBe("Westfield HOA · EST-1077 v2 · Randy Hughes");
    expect(screen.getByTestId("link-crumb-project-center").getAttribute("href")).toBe("/dashboard/projects");
    expect(screen.getByTestId("step-tracker")).toBeTruthy();
  });
});

describe("PC4 UpdateProgressDialog", () => {
  async function openDialog(ledger: ProjectLedgerDto, extra: Record<string, unknown> = {}) {
    ledgerRoutes(ledger, extra);
    mount(<ProjectProgressCard estimateId="est-1" ticketId="tkt-1" onBillWork={() => {}} />);
    fireEvent.click(await screen.findByTestId("button-update-progress"));
    return screen.findByTestId("dialog-update-progress");
  }

  it("renders counted and lump-sum rows, disables Save with no changes, and posts only the changed lines", async () => {
    const ledger = buildLedger({ complete: { main: 1200 / 1850, lat: 0.4 } });
    let posted: unknown = null;
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const dialog = await openDialog(ledger, { "POST /api/tickets/tkt-1/progress": (b: unknown) => { posted = b; return ledger; } });

    expect(within(dialog).getByTestId("text-progress-estimate-main").textContent).toBe("1,850 LF @ $18.00 = $33,300.00");
    expect((within(dialog).getByTestId("input-progress-main") as HTMLInputElement).value).toBe("1200");
    expect(within(dialog).getByTestId("progress-row-main").textContent).toContain("of 1,850 LF");
    expect((within(dialog).getByTestId("input-progress-lat") as HTMLInputElement).value).toBe("40");
    expect(within(dialog).getByTestId("progress-row-lat").textContent).toContain("%");
    const save = within(dialog).getByTestId("button-progress-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(within(dialog).getByTestId("input-progress-main"), { target: { value: "1500" } });
    fireEvent.change(within(dialog).getByTestId("input-progress-lat"), { target: { value: "60" } });
    expect(within(dialog).getByTestId("text-progress-row-value-main").textContent).toBe("$27,000.00");
    // Live footer: 27,000 + 7,200 = 34,200 complete, nothing billed.
    expect(within(dialog).getByTestId("text-progress-footer").textContent).toBe(
      "Work complete $34,200.00 (60.7%) · billed $0.00 · needs billing $34,200.00",
    );
    fireEvent.change(within(dialog).getByTestId("input-progress-note"), { target: { value: "Laterals past the pool" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByTestId("dialog-update-progress")).toBeNull());
    expect(posted).toEqual({
      lines: [
        { estimateLineId: "main", completeQuantity: 1500 },
        { estimateLineId: "lat", completePercent: 60 },
      ],
      note: "Laterals past the pool",
    });
    const keys = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey?: unknown }).queryKey));
    expect(keys).toContain(JSON.stringify(["/api/projects"]));
    expect(keys).toContain(JSON.stringify(["/api/projects/counts"]));
    expect(keys).toContain(JSON.stringify(["project-billing", "c1", "u1"]));
  });

  it("posts to the estimate route on the estimate page, with Mark section 100%", async () => {
    const ledger = buildLedger();
    let posted: unknown = null;
    ledgerRoutes(ledger, { "POST /api/estimates/est-1/progress": (b: unknown) => { posted = b; return ledger; } });
    mount(<ProjectProgressCard estimateId="est-1" onBillWork={() => {}} />);
    fireEvent.click(await screen.findByTestId("button-update-progress"));
    const dialog = await screen.findByTestId("dialog-update-progress");
    fireEvent.click(within(dialog).getByTestId("button-progress-mark-section-Planting"));
    expect((within(dialog).getByTestId("input-progress-shrub") as HTMLInputElement).value).toBe("100");
    fireEvent.click(within(dialog).getByTestId("button-progress-save"));
    await waitFor(() => expect(posted).toEqual({ lines: [{ estimateLineId: "shrub", completeQuantity: 100 }] }));
  });

  it("warns in amber when a line goes below what's already billed, but still allows saving", async () => {
    const ledger = buildLedger({ complete: { lat: 0.6 }, billed: { lat: 0.6 } });
    const dialog = await openDialog(ledger, { "POST /api/tickets/tkt-1/progress": ledger });
    expect(within(dialog).queryByTestId("warning-below-billed-lat")).toBeNull();
    fireEvent.change(within(dialog).getByTestId("input-progress-lat"), { target: { value: "50" } });
    const warning = within(dialog).getByTestId("warning-below-billed-lat");
    expect(warning.textContent).toBe("Below what's already billed (60%). The project will show as billed ahead.");
    expect(warning.className).toContain("pp-warn");
    expect((within(dialog).getByTestId("button-progress-save") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows server error codes in plain words", async () => {
    const ledger = buildLedger();
    const dialog = await openDialog(ledger, {
      "POST /api/tickets/tkt-1/progress": new Error('409: {"error":"LINE_NOT_ON_ESTIMATE"}'),
    });
    fireEvent.click(within(dialog).getByTestId("button-progress-mark-main"));
    fireEvent.click(within(dialog).getByTestId("button-progress-save"));
    expect((await within(dialog).findByTestId("alert-progress-error")).textContent).toBe(
      "One of these lines is no longer on the accepted estimate. Reload and try again.",
    );
  });
});

describe("PC4 Bill dialog starts from recorded progress", () => {
  it("starts a line recorded at 80% with 40% billed at 80%", async () => {
    const ledger = buildLedger({ complete: { main: 0.8 }, billed: { main: 0.4 } });
    ledgerRoutes(ledger);
    mount(<ProjectBillingPanel estimateId="est-1" />);
    await screen.findByTestId("panel-project-billing");
    expect(screen.getByTestId("button-bill-work").textContent).toBe("Create invoice");
    fireEvent.click(screen.getByTestId("button-bill-work"));
    const dialog = await screen.findByTestId("dialog-bill-work");
    expect((within(dialog).getByTestId("input-work-done-main") as HTMLInputElement).value).toBe("1480");
    // Lines with no recorded progress still start at what's billed (0).
    expect((within(dialog).getByTestId("input-work-done-valve") as HTMLInputElement).value).toBe("0");
  });
});

describe("PC4 wording", () => {
  const values = (o: unknown): string[] =>
    typeof o === "string" ? [o] : o && typeof o === "object" ? Object.values(o).flatMap(values) : [];

  it("uses Complete, never Done, in the progress-billing strings (en and es)", () => {
    const enText = values(en.projectBilling);
    expect(enText.filter((s) => /done to date|value done|\bdone\b/i.test(s))).toEqual([]);
    expect(values(es.projectBilling).filter((s) => /avance a la fecha/i.test(s))).toEqual([]);
    expect(en.projectBilling.mode.done).toBe("Complete to date");
    expect(en.projectBilling.work.colValueDone).toBe("Value complete");
  });

  it("says Create invoice on every button that starts a bill", async () => {
    expect(en.projectBilling.actions).toMatchObject({
      billWork: "Create invoice", billDeposit: "Create deposit invoice", billRemaining: "Create final invoice",
      billWorkUpdatesDraft: "Create invoice (updates draft {{number}})",
    });
    expect(en.projectBilling.invoiceBox).toMatchObject({
      billNext: "Create next invoice", billNextDraft: "Create next invoice (open draft {{number}})",
    });
    expect(es.projectBilling.actions.billWork).toBe("Crear factura");
    ledgerRoutes(buildLedger());
    mount(<ProjectBillingPanel estimateId="est-1" />);
    await screen.findByTestId("panel-project-billing");
    expect(screen.getByTestId("button-mode-done").textContent).toBe("Complete to date");
    expect(screen.getByTestId("button-bill-deposit").textContent).toBe("Create deposit invoice");
    expect(screen.getByTestId("button-bill-remaining").textContent).toBe("Create final invoice");
  });
});
