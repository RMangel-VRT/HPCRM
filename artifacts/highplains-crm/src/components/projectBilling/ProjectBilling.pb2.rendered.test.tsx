// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const fx = vi.hoisted(() => ({
  user: {
    id: "u1",
    activeCompanyId: "c1",
    activeRole: "office",
    accessRole: "office",
    activeTags: [] as string[],
    isSuperAdminBool: false,
  } as Record<string, unknown>,
  request: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("@/lib/queryClient", async (orig) => {
  const real = await orig<typeof import("@/lib/queryClient")>();
  fx.request = vi.fn();
  return { ...real, apiRequest: (...a: unknown[]) => (fx.request as unknown as (...x: unknown[]) => unknown)(...a) };
});
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: fx.user }) }));
vi.mock("@/hooks/use-breadcrumbs", () => ({ useSetBreadcrumbs: () => {} }));
vi.mock("@/components/estimates/PdfPreviewDialog", () => ({
  DocumentPdfPreviewDialog: (p: { open: boolean; frameTitle: string; onClose: () => void }) =>
    p.open ? <div data-testid="mock-pdf-preview">{p.frameTitle}<button type="button" onClick={p.onClose}>close</button></div> : null,
}));

import i18n from "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProjectBillingPanel } from "./ProjectBillingPanel";
import { ProjectBillingInvoiceBox } from "./ProjectBillingInvoiceBox";
import { SourceJobCard } from "@/components/invoices/InvoiceSourceJob";
import { InvoiceTable } from "@/components/invoices/InvoiceTable";
import { invoicingRailSections } from "@/components/invoices/InvoicingRail";
import { ProjectsInProgressContent } from "@/pages/ProjectsInProgressPage";
import type {
  InvoiceDetailDto,
  InvoiceListItemDto,
  ProjectInProgressItemDto,
  ProjectLedgerDto,
  ProjectLedgerLineDto,
} from "@shared/schema";

const T = "2026-12-14T18:00:00.000Z";

/** Exact EST-1042 Hunters Glen Commons – Phase 2 Renovation sample from the mockup and PB1. */
function buildEst1042Ledger(opts: {
  includeDraft?: boolean;
  includeRemoved?: boolean;
  includeExtra?: boolean;
  includeOverBilled?: boolean;
  noInvoices?: boolean;
} = {}): ProjectLedgerDto {
  const includeDraft = opts.includeDraft ?? true;
  const noInvoices = opts.noInvoices ?? false;

  const rawLines = [
    { id: "turf", sec: "Demolition & grading", name: "Turf removal & disposal", qty: "42000.00", unit: "SF", rate: 45 },
    { id: "grade", sec: "Demolition & grading", name: "Fine grading", qty: "42000.00", unit: "SF", rate: 18 },
    { id: "main", sec: "Irrigation", name: "Mainline & lateral replacement", qty: "1.00", unit: "lot", rate: 4850000 },
    { id: "ctrl", sec: "Irrigation", name: "Controllers – Hunter HCC", qty: "4.00", unit: "ea", rate: 285000 },
    { id: "drip", sec: "Irrigation", name: "Drip zones", qty: "26.00", unit: "zones", rate: 115000 },
    { id: "flag", sec: "Hardscape", name: "Flagstone walkways", qty: "3200.00", unit: "SF", rate: 1850 },
    { id: "wall", sec: "Hardscape", name: "Boulder retaining wall", qty: "180.00", unit: "LF", rate: 14500 },
    { id: "shrub", sec: "Plants & sod", name: "Shrubs, 5 gal", qty: "640.00", unit: "ea", rate: 4800 },
    { id: "tree", sec: "Plants & sod", name: "Trees, 2\" caliper", qty: "38.00", unit: "ea", rate: 46500 },
    { id: "sod", sec: "Plants & sod", name: "Sod – Kentucky bluegrass", qty: "18000.00", unit: "SF", rate: 92 },
  ].map((l) => ({ ...l, amt: Math.round(Number(l.qty) * l.rate) }));

  const GROSS = rawLines.reduce((s, l) => s + l.amt, 0); // 26,650,000 ($266,500.00)
  const DISC = 651000; // $6,510.00
  const NET = GROSS - DISC; // 25,999,000 ($259,990.00)

  // Distribute discount shares across lines proportionally with last-line rounding
  let discAcc = 0;
  const lineDiscShares = rawLines.map((l, idx) => {
    const share = idx === rawLines.length - 1 ? DISC - discAcc : Math.round((DISC * l.amt) / GROSS);
    discAcc += share;
    return share;
  });

  const invSpecs: Array<{
    id: string;
    number: string;
    stage: "deposit" | "progress" | "final";
    status: "issued" | "draft";
    paymentState: "paid" | "unpaid";
    invoiceDate: string;
    paidAt: string | null;
    target: Record<string, number>;
  }> = noInvoices
    ? []
    : [
        {
          id: "inv-1031",
          number: "PR-1031",
          stage: "deposit",
          status: "issued",
          paymentState: "paid",
          invoiceDate: "2026-10-06",
          paidAt: "2026-10-14T15:00:00.000Z",
          target: Object.fromEntries(rawLines.map((l) => [l.id, 0.25])),
        },
        {
          id: "inv-1044",
          number: "PR-1044",
          stage: "progress",
          status: "issued",
          paymentState: "paid",
          invoiceDate: "2026-11-03",
          paidAt: "2026-11-20T15:00:00.000Z",
          target: { turf: 1, grade: 1, main: 0.6, drip: 10 / 26 },
        },
        {
          id: "inv-1058",
          number: "PR-1058",
          stage: "progress",
          status: "issued",
          paymentState: "unpaid",
          invoiceDate: "2026-12-01",
          paidAt: null,
          target: { main: 1, ctrl: 1, drip: 1, flag: 1200 / 3200 },
        },
        ...(includeDraft
          ? [
              {
                id: "inv-1066",
                number: "PR-1066",
                stage: "progress" as const,
                status: "draft" as const,
                paymentState: "unpaid" as const,
                invoiceDate: "2026-12-14",
                paidAt: null,
                target: { flag: 2400 / 3200, wall: 90 / 180 },
              },
            ]
          : []),
      ];

  const cum: Record<string, number> = {};
  const priorDisc: Record<string, number> = {};
  const done: Record<string, number> = {};
  const lines: ProjectLedgerLineDto[] = rawLines.map((l, idx) => {
    cum[l.id] = 0;
    priorDisc[l.id] = 0;
    done[l.id] = 0;
    return {
      id: l.id,
      sectionId: `sec-${l.sec}`,
      section: l.sec,
      name: l.name,
      unit: l.unit,
      quantity: l.qty,
      rateCents: l.rate,
      amountCents: l.amt,
      lineType: "custom",
      laborDiscountShareCents: 0,
      totalDiscountShareCents: lineDiscShares[idx],
      billedCents: 0,
      draftCents: 0,
      leftCents: l.amt,
      doneToDate: 0,
      removed: false,
      overBilled: false,
      cells: {},
      completeToDate: 0,
      valueCompleteCents: 0,
    };
  });

  const invoices = invSpecs.map((spec) => {
    let gross = 0;
    let totalDisc = 0;
    for (const line of lines) {
      const t = spec.target[line.id];
      if (t == null) continue;
      if (spec.stage !== "deposit") done[line.id] = Math.max(done[line.id], t);
      const want = t >= 1 ? line.amountCents : Math.round(line.amountCents * t);
      const amt = Math.max(0, want - cum[line.id]);
      if (amt <= 0) continue;
      const takesToFull = cum[line.id] + amt >= line.amountCents;
      const dShare = takesToFull
        ? Math.max(0, line.totalDiscountShareCents - priorDisc[line.id])
        : Math.round((line.totalDiscountShareCents * amt) / line.amountCents);
      cum[line.id] += amt;
      priorDisc[line.id] += dShare;
      gross += amt;
      totalDisc += dShare;
      if (spec.status === "issued") line.billedCents += amt;
      else line.draftCents += amt;
      line.cells[spec.id] = {
        invoiceId: spec.id,
        amountCents: amt,
        fraction: amt / line.amountCents,
        doneToDate: spec.stage === "deposit" ? null : done[line.id],
        laborDiscountCents: 0,
        totalDiscountCents: dShare,
      };
    }
    const net = gross - totalDisc;
    return {
      id: spec.id,
      number: spec.number,
      title: `Phase 2 Renovation – ${spec.stage}`,
      stage: spec.stage,
      rawBillingStage: spec.stage,
      status: spec.status,
      deliveryState: spec.status === "issued" ? ("sent" as const) : ("not_sent" as const),
      paymentState: spec.paymentState,
      invoiceDate: spec.invoiceDate,
      paidAt: spec.paidAt,
      pdfObjectKey: spec.status === "issued" ? `pdfs/${spec.id}.pdf` : null,
      estimateGrossCents: gross,
      laborDiscountCents: 0,
      totalDiscountCents: totalDisc,
      totalCents: net,
      estimateNetCents: net,
    };
  });

  for (const line of lines) {
    line.leftCents = line.amountCents - line.billedCents - line.draftCents;
    line.doneToDate = done[line.id];
    if (line.billedCents + line.draftCents >= line.amountCents) line.doneToDate = 1;
  }

  if (opts.includeOverBilled) {
    const flag = lines.find((l) => l.id === "flag")!;
    flag.billedCents = flag.amountCents + 50000;
    flag.leftCents = -50000;
    flag.overBilled = true;
  }

  if (opts.includeRemoved && invoices.length > 0) {
    lines.push({
      id: "removed-1",
      sectionId: "sec-old",
      section: "Hardscape",
      name: "Old concrete pad",
      unit: "SF",
      quantity: "100.00",
      rateCents: 1000,
      amountCents: 0,
      lineType: "custom",
      laborDiscountShareCents: 0,
      totalDiscountShareCents: 0,
      billedCents: 25000,
      draftCents: 0,
      leftCents: -25000,
      doneToDate: 1,
      removed: true,
      overBilled: true,
      completeToDate: 1,
      valueCompleteCents: 0,
      cells: {
        [invoices[0].id]: {
          invoiceId: invoices[0].id,
          amountCents: 25000,
          fraction: null,
          doneToDate: 1,
          laborDiscountCents: 0,
          totalDiscountCents: 0,
        },
      },
    });
  }

  const billedCents = invoices.filter((i) => i.status === "issued").reduce((s, i) => s + i.estimateNetCents, 0);
  const paidCents = invoices.filter((i) => i.status === "issued" && i.paymentState === "paid").reduce((s, i) => s + i.estimateNetCents, 0);
  const draftCents = invoices.filter((i) => i.status === "draft").reduce((s, i) => s + i.estimateNetCents, 0);

  return {
    estimate: {
      estimateId: "est-1042",
      estimateNumber: "EST-1042",
      title: "Hunters Glen Commons – Phase 2 Renovation",
      ticketId: "tkt-1042",
      versionId: "ver-2",
      versionNumber: 2,
      grossCents: GROSS,
      laborDiscountCents: 0,
      totalDiscountCents: DISC,
      netCents: NET,
    },
    hasProgressInvoices: invoices.length > 0,
    depositPaid: invoices.some((i) => i.stage === "deposit" && i.paymentState === "paid"),
    invoices,
    lines,
    extras: opts.includeExtra && invoices.length > 0
      ? [
          {
            id: "extra-1",
            invoiceId: invoices[0].id,
            invoiceNumber: invoices[0].number,
            sectionLabel: null,
            category: "landscape_materials",
            description: "Emergency utility locate fee",
            unit: "ea",
            quantity: "1.00",
            rateCents: 45000,
            amountCents: 45000,
            label: "Extra (not on estimate)",
          },
        ]
      : [],
    totals: {
      estimateNetCents: NET,
      billedCents,
      paidCents,
      draftCents,
      leftToBillCents: NET - billedCents - draftCents,
    },
    progress: {
      workCompleteCents: 0,
      needsBillingCents: 0,
      billedAheadCents: 0,
      step: "in_progress",
      nextVisit: null,
      lastUpdate: null,
      history: [],
    },
  };
}

type Handler = (method: string, url: string, body: unknown) => unknown;
let handler: Handler;
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });

function routes(map: Record<string, unknown | ((body: unknown, url: string) => unknown)>) {
  handler = (method, url, body) => {
    const baseKey = `${method} ${url.split("?")[0]}`;
    const fullKey = `${method} ${url}`;
    const matched = fullKey in map ? map[fullKey] : baseKey in map ? map[baseKey] : undefined;
    if (matched === undefined) {
      throw new Error(`404: {"error":"NOT_MOCKED","key":"${fullKey}"}`);
    }
    if (matched instanceof Error) throw matched;
    return typeof matched === "function" ? (matched as (b: unknown, u: string) => unknown)(body, url) : matched;
  };
}

beforeEach(async () => {
  queryClient.clear();
  fx.user = {
    id: "u1",
    activeCompanyId: "c1",
    activeRole: "office",
    accessRole: "office",
    activeTags: [],
    isSuperAdminBool: false,
  };
  fx.request.mockReset();
  fx.request.mockImplementation(async (m: string, u: string, b: unknown) => json(await handler(m, u, b)));
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

function mount(el: React.ReactNode, path = "/") {
  const { hook } = memoryLocation({ path });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Router hook={hook}>{el}</Router>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe("PB2 ProjectBillingPanel", () => {
  it("renders tiles, stacked bar, ordered invoice columns with tinted draft, totals, and switches between all three display modes", async () => {
    const ledger = buildEst1042Ledger();
    routes({
      "GET /api/invoices/feature": { enabled: true },
      "GET /api/estimates/est-1042/billing": ledger,
    });

    mount(<ProjectBillingPanel estimateId="est-1042" />);

    expect(await screen.findByTestId("panel-project-billing")).toBeTruthy();
    expect(screen.getByTestId("badge-deposit-paid").textContent).toContain("Deposit paid");
    expect(screen.getByTestId("tile-pb-estimate").textContent).toContain("$260,000.00");
    expect(screen.getByTestId("tile-pb-draft").textContent).toContain("PR-1066");
    expect(screen.getByTestId("bar-seg-paid")).toBeTruthy();
    expect(screen.getByTestId("bar-seg-sent")).toBeTruthy();
    expect(screen.getByTestId("bar-seg-draft")).toBeTruthy();
    // Draft amber has one owner: the --money-draft tokens, never a hard-coded hex.
    expect(screen.getByTestId("bar-seg-draft").getAttribute("style")).toContain("var(--money-draft) 0 4px, var(--money-draft-2) 4px 8px");
    expect(screen.getByTestId("tile-pb-draft").className).toContain("border-t-[color:var(--money-draft)]");

    // Invoice columns in order; draft column tinted
    const headers = screen.getAllByTestId(/^col-invoice-/);
    expect(headers.map((h) => h.getAttribute("data-testid"))).toEqual([
      "col-invoice-inv-1031",
      "col-invoice-inv-1044",
      "col-invoice-inv-1058",
      "col-invoice-inv-1066",
    ]);
    expect(screen.getByTestId("col-invoice-inv-1066").className).toContain("bg-amber-50");

    // Totals row sums to estimate
    const totalRow = screen.getByTestId("pb-row-total");
    expect(totalRow.textContent).toContain("$260,000.00");
    const colSum = ledger.invoices.reduce((s, i) => s + i.estimateNetCents, 0) + ledger.totals.leftToBillCents;
    expect(colSum).toBe(ledger.totals.estimateNetCents);

    // Mode 1: $
    expect(screen.getByTestId("pb-cell-drip-inv-1031").textContent).toContain("$7,475.00");

    // Mode 2: % of line
    fireEvent.click(screen.getByTestId("button-mode-percent"));
    expect(screen.getByTestId("pb-cell-drip-inv-1031").textContent).toBe("25%");

    // Mode 3: Done to date
    fireEvent.click(screen.getByTestId("button-mode-done"));
    expect(screen.getByTestId("pb-cell-drip-inv-1031").textContent).toContain("advance");
    expect(screen.getByTestId("pb-cell-drip-inv-1031").textContent).toContain("25%");
    expect(screen.getByTestId("pb-cell-drip-inv-1044").textContent).toBe("10 of 26 zones");
    expect(screen.getByTestId("pb-cell-main-inv-1044").textContent).toBe("60%");

    // Clicking invoice number opens PDF preview
    fireEvent.click(screen.getByTestId("button-preview-invoice-inv-1031"));
    expect(screen.getByTestId("mock-pdf-preview").textContent).toContain("PR-1031");
  });

  it("renders removed, extra, and over-billed rows", async () => {
    const ledger = buildEst1042Ledger({ includeRemoved: true, includeExtra: true, includeOverBilled: true });
    routes({
      "GET /api/invoices/feature": { enabled: true },
      "GET /api/estimates/est-1042/billing": ledger,
    });

    mount(<ProjectBillingPanel estimateId="est-1042" />);

    expect(await screen.findByTestId("pb-line-removed-removed-1")).toBeTruthy();
    expect(screen.getByTestId("pb-line-removed-removed-1").textContent).toContain("Removed in v2");
    expect(screen.getByTestId("pb-line-extra-extra-1").textContent).toContain("Extra (not on estimate)");
    expect(screen.getByTestId("pb-line-extra-extra-1").textContent).toContain("Emergency utility locate fee");
    expect(screen.getByTestId("text-overbilled-flag").textContent).toContain("Over-billed by $22,700.00");
  });

  it("hides the panel completely for non-billing roles and makes zero API calls", () => {
    fx.user = {
      id: "u2",
      activeCompanyId: "c1",
      activeRole: "field",
      accessRole: "field",
      activeTags: [],
      isSuperAdminBool: false,
    };
    routes({});
    mount(<ProjectBillingPanel estimateId="est-1042" />);
    expect(screen.queryByTestId("panel-project-billing")).toBeNull();
    expect(fx.request).not.toHaveBeenCalled();
  });
});

describe("PB2 BillWorkDialog & BillDepositDialog", () => {
  it("opens on the 5 open lines with 5 fully billed lines hidden, reveals them read-only, supports mark section 100%, enforces recorded floor, handles 409, and refreshes from server on save", async () => {
    let ledger = buildEst1042Ledger();
    let progressCalls = 0;
    routes({
      "GET /api/invoices/feature": { enabled: true },
      "GET /api/estimates/est-1042/billing": () => ledger,
      "POST /api/estimates/est-1042/billing/progress": () => {
        progressCalls += 1;
        if (progressCalls === 1) {
          throw new Error('409: {"error":"DONE_TO_DATE_DECREASE","message":"Flagstone cannot go below 1,200 SF."}');
        }
        // Return updated invoice and mutate server ledger so refresh shows server truth
        ledger = buildEst1042Ledger({ includeDraft: true });
        return {
          id: "inv-1066",
          number: "PR-1066",
          status: "draft",
          preTaxTotalCents: 100000,
          revisions: [],
        };
      },
    });

    mount(<ProjectBillingPanel estimateId="est-1042" />);
    await screen.findByTestId("panel-project-billing");

    // Open work dialog
    fireEvent.click(screen.getByTestId("button-bill-work"));
    const dialog = await screen.findByTestId("dialog-bill-work");
    expect(within(dialog).getByTestId("banner-work-existing-draft").textContent).toContain("PR-1066");

    // Opens on 5 open lines; 5 fully billed lines hidden behind green ✓ box
    expect(within(dialog).getAllByTestId(/^work-line-open-/)).toHaveLength(5);
    expect(within(dialog).queryAllByTestId(/^work-line-full-/)).toHaveLength(0);
    const hiddenBox = within(dialog).getByTestId("box-hidden-full-lines");
    expect(hiddenBox.textContent).toContain("5 lines are billed in full");

    // Four after-discount tiles match panel after discount
    expect(within(dialog).getByTestId("tile-work-billed").textContent).toContain("$157,284.32");
    expect(screen.getByTestId("tile-pb-billed").textContent).toContain("$157,284.32");
    expect(within(dialog).getByTestId("tile-work-rem-before").textContent).toContain("5 of 10 lines open");

    // Per-line three-part bar and "Still to bill" text
    expect(within(dialog).getByTestId("work-line-bar-flag")).toBeTruthy();
    expect(within(dialog).getByTestId("work-line-open-flag").textContent).toContain("Still to bill");

    // Clicking "Show them" reveals the 5 fully billed lines read-only with their invoices
    fireEvent.click(within(dialog).getByTestId("button-show-full-lines"));
    expect(within(dialog).getAllByTestId(/^work-line-full-/)).toHaveLength(5);
    expect(within(dialog).getByTestId("work-line-full-drip").textContent).toContain("PR-1031");
    expect(within(dialog).getByTestId("work-line-full-drip").textContent).toContain("PR-1044");
    expect(within(dialog).getByTestId("work-line-full-drip").textContent).toContain("PR-1058");

    // Input cannot go below recorded done-to-date (flag has 1200 SF recorded on PR-1058)
    const flagInput = within(dialog).getByTestId("input-work-done-flag") as HTMLInputElement;
    fireEvent.change(flagInput, { target: { value: "500" } });
    expect(Number(flagInput.value)).toBe(1200);

    // Mark section 100% done (Plants & sod)
    fireEvent.click(within(dialog).getByTestId("button-mark-section-done-Plants & sod"));
    expect((within(dialog).getByTestId("input-work-done-shrub") as HTMLInputElement).value).toBe("640");
    expect((within(dialog).getByTestId("input-work-done-tree") as HTMLInputElement).value).toBe("38");
    expect((within(dialog).getByTestId("input-work-done-sod") as HTMLInputElement).value).toBe("18000");

    // First submit triggers 409 and shows message inline
    fireEvent.click(within(dialog).getByTestId("button-submit-work"));
    expect((await within(dialog).findByTestId("alert-work-error")).textContent).toContain(
      "Flagstone cannot go below 1,200 SF.",
    );

    // Second submit succeeds, closes dialog, and refetches ledger from server
    const ledgerCallsBefore = fx.request.mock.calls.filter((c) => c[1] === "/api/estimates/est-1042/billing").length;
    fireEvent.click(within(dialog).getByTestId("button-submit-work"));
    await waitFor(() => expect(screen.queryByTestId("dialog-bill-work")).toBeNull());
    await waitFor(() => {
      const ledgerCallsAfter = fx.request.mock.calls.filter((c) => c[1] === "/api/estimates/est-1042/billing").length;
      expect(ledgerCallsAfter).toBeGreaterThan(ledgerCallsBefore);
    });
  });

  it("shows deposit preview and amber warning when invoices already exist", async () => {
    const ledger = buildEst1042Ledger();
    routes({
      "GET /api/invoices/feature": { enabled: true },
      "GET /api/estimates/est-1042/billing": ledger,
    });

    mount(<ProjectBillingPanel estimateId="est-1042" />);
    await screen.findByTestId("panel-project-billing");

    fireEvent.click(screen.getByTestId("button-bill-deposit"));
    const dialog = await screen.findByTestId("dialog-bill-deposit");
    expect(within(dialog).getByTestId("banner-deposit-existing-invoices").textContent).toContain("25%");
    expect(within(dialog).getByTestId("table-deposit-preview").textContent).toContain("Demolition & grading");

    // Changing percent to 50 updates warning & preview
    fireEvent.change(within(dialog).getByTestId("input-deposit-percent"), { target: { value: "50" } });
    expect(within(dialog).getByTestId("banner-deposit-existing-invoices").textContent).toContain("50%");
    expect(within(dialog).getByTestId("button-submit-deposit").textContent).toContain("PR-1066");
  });
});

describe("PB2 Invoice page box & SourceJobCard", () => {
  const baseInvoice: InvoiceDetailDto = {
    id: "inv-1058",
    companyId: "c1",
    customerId: "cust1",
    invoicePrefix: "PR",
    invoiceSeq: 1058,
    revision: 0,
    kind: "standalone",
    periodMonth: null,
    title: "Progress 2",
    status: "issued",
    qboState: "pushed",
    deliveryState: "sent",
    paymentState: "unpaid",
    txnDate: "2026-12-01",
    dueDate: "2026-12-31",
    termsLabel: "Net 30",
    poNumber: null,
    memo: null,
    billToSnapshot: null,
    workLocationSnapshot: null,
    subtotalCents: 6970000,
    workLocationLabel: null,
    workLocationDescription: null,
    laborDiscountKind: null,
    laborDiscountValue: null,
    laborDiscountLabel: null,
    totalDiscountKind: "amount",
    totalDiscountValue: 170261,
    totalDiscountLabel: "Discount",
    laborDiscountCents: 0,
    totalDiscountCents: 170261,
    preTaxTotalCents: 6799739,
    fuelSurchargeKind: null,
    fuelSurchargeValue: null,
    fuelSurchargeLabel: null,
    fuelSurchargeCents: 0,
    taxCents: 0,
    totalCents: 6799739,
    balanceCents: 6799739,
    qboInvoiceId: "qbo-1",
    qboSyncToken: "0",
    qboDocNumber: "PR-1058",
    qboLastSyncedAt: T,
    supersedesInvoiceId: null,
    pdfObjectKey: "pdfs/inv-1058.pdf",
    sourceSummary: "Estimate EST-1042 v2",
    billingStage: "progress",
    progressEstimateId: "est-1042",
    progressExpectedCents: 6799739,
    createdById: null,
    issuedById: null,
    issuedAt: T,
    cancelledAt: null,
    cancelReason: null,
    createdAt: T,
    updatedAt: T,
    number: "PR-1058",
    customerName: "Legends at Hunters Glen",
    lineCount: 4,
    unpricedCount: 0,
    pushReadiness: { ready: true, problems: [], warnings: [] },
    lines: [],
    propertyAddress: "Thornton, CO",
    sourceJob: {
      id: "tkt-1042",
      title: "Hunters Glen Commons – Phase 2 Renovation",
      typeName: "Project",
      statusName: "In progress",
      completedAt: null,
      workCompletedDate: null,
      quotedPriceCents: null,
      quotedBy: null,
      quotedAt: null,
      quoteChanged: false,
      notes: [],
    },
    acceptedEstimate: { id: "est-1042", number: "EST-1042", version: 2, totalCents: 25999000 },
  };

  it("renders sequence chips in order, links Open project billing and Bill next to existing draft, and updates SourceJobCard wording", async () => {
    const ledger = buildEst1042Ledger({ includeDraft: true });
    routes({
      "GET /api/estimates/est-1042/billing": ledger,
    });

    mount(
      <>
        <ProjectBillingInvoiceBox invoice={baseInvoice} companyId="c1" userId="u1" />
        <SourceJobCard invoice={baseInvoice} editable={false} busy={false} onApplyQuote={async () => true} />
      </>,
      "/dashboard/invoicing/invoices/inv-1058",
    );

    const box = await screen.findByTestId("box-invoice-project-billing");
    const chips = within(box).getAllByTestId(/^chip-pb-invoice-/);
    expect(chips.map((c) => c.getAttribute("data-testid"))).toEqual([
      "chip-pb-invoice-inv-1031",
      "chip-pb-invoice-inv-1044",
      "chip-pb-invoice-inv-1058",
      "chip-pb-invoice-inv-1066",
    ]);
    expect(within(box).getByTestId("chip-pb-invoice-inv-1058").getAttribute("aria-current")).toBe("page");
    expect(within(box).getByTestId("button-open-project-billing").getAttribute("href")).toBe(
      "/dashboard/tickets/tkt-1042#project-billing",
    );
    expect(within(box).getByTestId("button-bill-next").textContent).toContain("PR-1066");
    expect(within(box).getByTestId("button-bill-next").getAttribute("href")).toBe(
      "/dashboard/invoicing/invoices/inv-1066",
    );
    expect(screen.getByTestId("text-source-job-closes").textContent).toContain(
      "Stays open until every estimate line is billed and sent.",
    );
  });

  it("links Bill next to the ticket work dialog when no draft exists", async () => {
    const ledger = buildEst1042Ledger({ includeDraft: false });
    routes({
      "GET /api/estimates/est-1042/billing": ledger,
    });

    mount(<ProjectBillingInvoiceBox invoice={baseInvoice} companyId="c1" userId="u1" />);
    const box = await screen.findByTestId("box-invoice-project-billing");
    expect(within(box).getByTestId("button-bill-next").textContent).toBe("Bill next");
    expect(within(box).getByTestId("button-bill-next").getAttribute("href")).toBe(
      "/dashboard/tickets/tkt-1042?bill=work#project-billing",
    );
  });
});

describe("PB2 Invoice Center list tags & Projects in progress", () => {
  it("renders clickable Deposit / Progress tags in InvoiceTable linking to the ticket panel", () => {
    const row: InvoiceListItemDto = {
      id: "inv-1031",
      companyId: "c1",
      customerId: "cust1",
      invoicePrefix: "PR",
      invoiceSeq: 1031,
      revision: 0,
      kind: "standalone",
      periodMonth: null,
      title: "Phase 2 Renovation – Deposit",
      status: "draft",
      qboState: "not_pushed",
      deliveryState: "not_sent",
      paymentState: "unpaid",
      txnDate: null,
      dueDate: null,
      termsLabel: null,
      poNumber: null,
      memo: null,
      billToSnapshot: null,
      workLocationSnapshot: null,
      subtotalCents: 6662500,
      workLocationLabel: null,
      workLocationDescription: null,
      laborDiscountKind: null,
      laborDiscountValue: null,
      laborDiscountLabel: null,
      totalDiscountKind: "amount",
      totalDiscountValue: 162750,
      totalDiscountLabel: "Discount",
      laborDiscountCents: 0,
      totalDiscountCents: 162750,
      preTaxTotalCents: 6499750,
      fuelSurchargeKind: null,
      fuelSurchargeValue: null,
      fuelSurchargeLabel: null,
      fuelSurchargeCents: 0,
      taxCents: null,
      totalCents: null,
      balanceCents: null,
      qboInvoiceId: null,
      qboSyncToken: null,
      qboDocNumber: null,
      qboLastSyncedAt: null,
      supersedesInvoiceId: null,
      pdfObjectKey: null,
      sourceSummary: "Estimate EST-1042 v2",
      billingStage: "deposit",
      progressEstimateId: "est-1042",
      progressExpectedCents: 6499750,
      createdById: null,
      issuedById: null,
      issuedAt: null,
      cancelledAt: null,
      cancelReason: null,
      createdAt: T,
      updatedAt: T,
      number: "PR-1031",
      customerName: "Legends at Hunters Glen",
      lineCount: 10,
      unpricedCount: 0,
      pushReadiness: { ready: true, problems: [], warnings: [] },
      progressBadge: {
        stage: "deposit",
        progressNumber: null,
        estimateId: "est-1042",
        estimateNumber: "EST-1042",
        ticketId: "tkt-1042",
      },
    };

    mount(<InvoiceTable rows={[row]} />);
    const tag = screen.getByTestId("tag-progress-invoice-inv-1031");
    expect(tag.textContent).toBe("Deposit · EST-1042");
    expect(tag.getAttribute("href")).toBe("/dashboard/tickets/tkt-1042#project-billing");

    // InvoicingRail includes Projects in progress after Paid
    const sections = invoicingRailSections((k) => k, { drafts: 1, billing: 0 });
    expect(sections[0].items.map((i) => i.key)).toEqual([
      "to_invoice",
      "drafts",
      "in_quickbooks",
      "paid",
      "projects",
    ]);
  });

  it("lists projects sorted by left-to-bill descending and toggles Show finished", async () => {
    const activeItems: ProjectInProgressItemDto[] = [
      {
        estimateId: "est-big",
        estimateNumber: "EST-1042",
        estimateTitle: "Hunters Glen Phase 2",
        versionNumber: 2,
        customerId: "cust1",
        customerName: "Legends at Hunters Glen",
        ticketId: "tkt-1042",
        ticketTitle: "Hunters Glen Commons – Phase 2 Renovation",
        estimateNetCents: 25999000,
        billedCents: 13816729,
        paidCents: 7016990,
        draftCents: 3440000,
        leftToBillCents: 8742271,
        billedPercent: 53.1,
        paidPercent: 27,
        lastInvoice: { id: "inv-1058", number: "PR-1058", stage: "progress", status: "issued", invoiceDate: "2026-12-01" },
        draft: { id: "inv-1066", number: "PR-1066", totalCents: 3440000 },
        finished: false,
      },
      {
        estimateId: "est-small",
        estimateNumber: "EST-1050",
        estimateTitle: "Clubhouse Entry",
        versionNumber: 1,
        customerId: "cust2",
        customerName: "Aspen Ridge HOA",
        ticketId: "tkt-1050",
        ticketTitle: "Clubhouse Entry Refresh",
        estimateNetCents: 2000000,
        billedCents: 1500000,
        paidCents: 1500000,
        draftCents: 0,
        leftToBillCents: 500000,
        billedPercent: 75,
        paidPercent: 75,
        lastInvoice: { id: "inv-1060", number: "PR-1060", stage: "progress", status: "issued", invoiceDate: "2026-12-05" },
        draft: null,
        finished: false,
      },
    ];
    const finishedItem: ProjectInProgressItemDto = {
      estimateId: "est-done",
      estimateNumber: "EST-1001",
      estimateTitle: "North Pond Grading",
      versionNumber: 1,
      customerId: "cust3",
      customerName: "Prairie View",
      ticketId: "tkt-1001",
      ticketTitle: "North Pond Grading",
      estimateNetCents: 1000000,
      billedCents: 1000000,
      paidCents: 1000000,
      draftCents: 0,
      leftToBillCents: 0,
      billedPercent: 100,
      paidPercent: 100,
      lastInvoice: { id: "inv-1010", number: "PR-1010", stage: "final", status: "issued", invoiceDate: "2026-10-01" },
      draft: null,
      finished: true,
    };

    routes({
      "GET /api/invoices/projects-in-progress": activeItems,
      "GET /api/invoices/projects-in-progress?includeFinished=true": [...activeItems, finishedItem],
    });

    mount(<ProjectsInProgressContent companyId="c1" userId="u1" />, "/dashboard/invoicing/projects");

    const rows = await screen.findAllByTestId(/^row-project-/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "row-project-est-big",
      "row-project-est-small",
    ]);
    expect(screen.getByTestId("button-open-project-est-big").getAttribute("href")).toBe(
      "/dashboard/tickets/tkt-1042#project-billing",
    );

    // Toggle Show finished
    fireEvent.click(screen.getByTestId("checkbox-show-finished"));
    await waitFor(() => {
      expect(screen.getByTestId("row-project-est-done")).toBeTruthy();
    });
  });

  it("renders Spanish translations cleanly", async () => {
    await i18n.changeLanguage("es");
    const ledger = buildEst1042Ledger();
    routes({
      "GET /api/invoices/feature": { enabled: true },
      "GET /api/estimates/est-1042/billing": ledger,
    });

    mount(<ProjectBillingPanel estimateId="est-1042" />);
    expect((await screen.findByTestId("text-project-billing-title")).textContent).toBe("Facturación del proyecto");
    expect(screen.getByTestId("button-bill-deposit").textContent).toBe("Facturar depósito");
  });

  it("treats 1 EA as a quantity input and only lump-sum units (lot, ls, l.s., job, lump sum) as % (SB4c §E.2)", async () => {
    const { isLumpSumLine } = await import("@/lib/projectBilling");
    expect(isLumpSumLine({ unit: "EA", quantity: "1.00" })).toBe(false);
    expect(isLumpSumLine({ unit: "ea", quantity: "1" })).toBe(false);
    expect(isLumpSumLine({ unit: "HR", quantity: "1.00" })).toBe(false);
    expect(isLumpSumLine({ unit: "lot", quantity: "1.00" })).toBe(true);
    expect(isLumpSumLine({ unit: "LS", quantity: "1.00" })).toBe(true);
    expect(isLumpSumLine({ unit: "L.S.", quantity: "1.00" })).toBe(true);
    expect(isLumpSumLine({ unit: "Job", quantity: "1.00" })).toBe(true);
    expect(isLumpSumLine({ unit: "Lump Sum", quantity: "1.00" })).toBe(true);
  });
});
