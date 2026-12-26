import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { InvoiceDetailDto, ProjectLedgerDto, ProjectLedgerInvoiceDto, ProjectLedgerLineDto } from "@workspace/db/invoice-contracts";
import { buildInvoiceDocumentModel, renderInvoiceDocument } from "../invoicePdf";
import { invoiceDocumentHtml } from "./invoice";
import { invoiceFixture } from "./fixtures";
import { chromiumExecutable, closeDocumentBrowser } from "./browser";

const EST_1042_SPECS = [
  { id: "turf", section: "Demolition & grading", name: "Turf removal & disposal", qty: "42000.00", unit: "SF", rate: 45, amt: 1_890_000, category: "landscape_materials" as const },
  { id: "grade", section: "Demolition & grading", name: "Fine grading", qty: "42000.00", unit: "SF", rate: 18, amt: 756_000, category: "landscape_materials" as const },
  { id: "main", section: "Irrigation", name: "Mainline & lateral replacement", qty: "1.00", unit: "lot", rate: 4_850_000, amt: 4_850_000, category: "irrigation_materials" as const },
  { id: "ctrl", section: "Irrigation", name: "Controllers – Hunter HCC", qty: "4.00", unit: "ea", rate: 285_000, amt: 1_140_000, category: "irrigation_materials" as const },
  { id: "drip", section: "Irrigation", name: "Drip zones", qty: "26.00", unit: "zones", rate: 115_000, amt: 2_990_000, category: "irrigation_materials" as const },
  { id: "flag", section: "Hardscape", name: "Flagstone walkways", qty: "3200.00", unit: "SF", rate: 1_850, amt: 5_920_000, category: "landscape_materials" as const },
  { id: "wall", section: "Hardscape", name: "Boulder retaining wall", qty: "180.00", unit: "LF", rate: 14_500, amt: 2_610_000, category: "landscape_materials" as const },
  { id: "shrub", section: "Plants & sod", name: "Shrubs, 5 gal", qty: "640.00", unit: "ea", rate: 4_800, amt: 3_072_000, category: "plants" as const },
  { id: "tree", section: "Plants & sod", name: "Trees, 2\" caliper", qty: "38.00", unit: "ea", rate: 46_500, amt: 1_767_000, category: "plants" as const },
  { id: "sod", section: "Plants & sod", name: "Sod – Kentucky bluegrass", qty: "18000.00", unit: "SF", rate: 92, amt: 1_656_000, category: "plants" as const },
];
const EST_GROSS = EST_1042_SPECS.reduce((s, l) => s + l.amt, 0); // 26_651_000
const EST_DISC = 651_000;
const EST_NET = EST_GROSS - EST_DISC; // 26_000_000

interface SampleBillSpec {
  id: string;
  number: string;
  stage: "deposit" | "progress" | "final";
  status: "draft" | "issued";
  date: string;
  targets: Record<string, number>;
}

function buildSampleProject(bills: SampleBillSpec[]) {
  const cum: Record<string, number> = {};
  const done: Record<string, number> = {};
  for (const l of EST_1042_SPECS) { cum[l.id] = 0; done[l.id] = 0; }

  const ledgerLines: ProjectLedgerLineDto[] = EST_1042_SPECS.map(l => ({
    id: l.id,
    sectionId: l.section,
    section: l.section,
    name: l.name,
    unit: l.unit,
    quantity: l.qty,
    rateCents: l.rate,
    amountCents: l.amt,
    lineType: "custom",
    category: "landscape_labor",
    reportCategory: "Labor",
    laborDiscountShareCents: 0,
    totalDiscountShareCents: Math.round((EST_DISC * l.amt) / EST_GROSS),
    billedCents: 0,
    draftCents: 0,
    leftCents: l.amt,
    doneToDate: 0,
    removed: false,
    overBilled: false,
    cells: {},
    completeToDate: 0,
    valueCompleteCents: 0,
  }));
  const lineById = new Map(ledgerLines.map(l => [l.id, l]));

  let discSoFar = 0;
  const ledgerInvoices: ProjectLedgerInvoiceDto[] = [];
  const details = new Map<string, InvoiceDetailDto>();

  for (const bill of bills) {
    let gross = 0;
    const invLines: InvoiceDetailDto["lines"] = [];
    for (const spec of EST_1042_SPECS) {
      const target = bill.targets[spec.id];
      if (target == null) continue;
      const want = target >= 1 ? spec.amt : Math.round(spec.amt * target);
      const amt = Math.max(0, want - cum[spec.id]);
      if (amt <= 0) continue;
      cum[spec.id] += amt;
      if (bill.stage !== "deposit") done[spec.id] = Math.max(done[spec.id], target);
      gross += amt;

      const frac = amt / spec.amt;
      const doneVal = bill.stage === "deposit" ? null : (cum[spec.id] >= spec.amt ? 1 : target);
      const ledgerLine = lineById.get(spec.id)!;
      if (bill.status === "issued") ledgerLine.billedCents += amt;
      else ledgerLine.draftCents += amt;
      ledgerLine.cells[bill.id] = {
        invoiceId: bill.id,
        amountCents: amt,
        fraction: Math.round(frac * 1_000_000) / 1_000_000,
        doneToDate: doneVal,
        laborDiscountCents: 0,
        totalDiscountCents: 0,
      };
      const qtyNum = Math.max(0.01, Math.round(Number(spec.qty) * frac * 100) / 100);
      invLines.push({
        id: `${bill.id}-${spec.id}`,
        companyId: "co-1",
        invoiceId: bill.id,
        displayOrder: invLines.length,
        sectionLabel: spec.section,
        category: spec.category,
        description: spec.name,
        quantity: qtyNum.toFixed(2),
        unit: spec.unit,
        rateCents: spec.rate,
        amountCents: amt,
        sourceType: "estimate_line",
        sourceId: spec.id,
        sourceLabel: "EST-1042 v2",
        rateKey: null,
        termId: null,
        rateSource: "estimate",
        resolvedRateCents: spec.rate,
        lineType: "custom",
        detail: null,
        progressFraction: frac.toFixed(6),
        progressDoneToDate: doneVal != null ? doneVal.toFixed(6) : null,
        progressLaborDiscountCents: 0,
        progressTotalDiscountCents: 0,
        live: true,
        addedById: null,
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      });
    }

    const allBilled = EST_1042_SPECS.every(l => cum[l.id] >= l.amt);
    const disc = allBilled ? EST_DISC - discSoFar : Math.round((EST_DISC * gross) / EST_GROSS);
    discSoFar += disc;
    const net = gross - disc;

    ledgerInvoices.push({
      id: bill.id,
      number: bill.number,
      title: `Hunters Glen Commons – Phase 2 Renovation – ${bill.stage}`,
      stage: bill.stage,
      rawBillingStage: bill.stage,
      status: bill.status,
      deliveryState: bill.status === "issued" ? "sent" : "not_sent",
      paymentState: "unpaid",
      invoiceDate: bill.date,
      estimateGrossCents: gross,
      laborDiscountCents: 0,
      totalDiscountCents: disc,
      totalCents: net,
      estimateNetCents: net,
    });

    details.set(bill.id, {
      id: bill.id,
      companyId: "co-1",
      customerId: "cust-1",
      invoicePrefix: "PR",
      invoiceSeq: Number(bill.number.split("-")[1]),
      number: bill.number,
      revision: 0,
      kind: "standalone",
      periodMonth: null,
      title: `Hunters Glen Commons – Phase 2 Renovation – ${bill.stage}`,
      status: bill.status,
      qboState: bill.status === "issued" ? "pushed" : "not_pushed",
      deliveryState: bill.status === "issued" ? "sent" : "not_sent",
      paymentState: "unpaid",
      txnDate: bill.date,
      dueDate: "2026-12-31",
      termsLabel: "Net 30",
      poNumber: "PO-1042",
      memo: "Per accepted estimate EST-1042, version 2 (accepted Sep 22, 2026)",
      billToSnapshot: { name: "Legends at Hunters Glen", address: "Thornton, CO 80602" },
      workLocationSnapshot: { name: "Hunters Glen Commons", address: "Thornton, CO 80602" },
      workLocationLabel: "Hunters Glen Commons",
      workLocationDescription: "Thornton, CO 80602",
      subtotalCents: gross,
      laborDiscountKind: null,
      laborDiscountValue: null,
      laborDiscountLabel: null,
      laborDiscountCents: 0,
      totalDiscountKind: disc > 0 ? "amount" : null,
      totalDiscountValue: disc > 0 ? disc : null,
      totalDiscountLabel: disc > 0 ? "Project discount" : null,
      totalDiscountCents: disc,
      preTaxTotalCents: net,
      fuelSurchargeKind: null,
      fuelSurchargeValue: null,
      fuelSurchargeLabel: null,
      fuelSurchargeCents: 0,
      taxCents: bill.status === "issued" ? 0 : null,
      totalCents: bill.status === "issued" ? net : null,
      balanceCents: bill.status === "issued" ? net : null,
      qboInvoiceId: bill.status === "issued" ? `qbo-${bill.id}` : null,
      qboSyncToken: null,
      qboDocNumber: null,
      qboLastSyncedAt: null,
      supersedesInvoiceId: null,
      pdfObjectKey: null,
      sourceSummary: "Estimate EST-1042 v2",
      billingStage: bill.stage,
      progressEstimateId: "est-1042",
      progressExpectedCents: net,
      sourceJob: {
        id: "job-1",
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
      acceptedEstimate: { id: "est-1042", number: "EST-1042", version: 2, totalCents: EST_NET },
      createdById: null,
      issuedById: null,
      issuedAt: null,
      cancelledAt: null,
      cancelReason: null,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
      customerName: "Legends at Hunters Glen",
      propertyAddress: "Thornton, CO 80602",
      lineCount: invLines.length,
      unpricedCount: 0,
      pushReadiness: { ready: true, problems: [], warnings: [] },
      lines: invLines,
    } as InvoiceDetailDto);
  }

  const billedCents = ledgerInvoices.filter(i => i.status === "issued").reduce((s, i) => s + i.estimateNetCents, 0);
  const draftCents = ledgerInvoices.filter(i => i.status === "draft").reduce((s, i) => s + i.estimateNetCents, 0);
  const ledger: ProjectLedgerDto = {
    estimate: {
      estimateId: "est-1042",
      estimateNumber: "EST-1042",
      title: "Hunters Glen Commons – Phase 2 Renovation",
      ticketId: "job-1",
      versionId: "ver-2",
      versionNumber: 2,
      grossCents: EST_GROSS,
      laborDiscountCents: 0,
      totalDiscountCents: EST_DISC,
      netCents: EST_NET,
    },
    hasProgressInvoices: true,
    depositPaid: true,
    invoices: ledgerInvoices,
    lines: ledgerLines,
    extras: [],
    totals: {
      estimateNetCents: EST_NET,
      billedCents,
      paidCents: 0,
      draftCents,
      leftToBillCents: EST_NET - billedCents - draftCents,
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

  return { ledger, details };
}

const display = {
  companyName: "High Plains Property Maintenance",
  customerName: "Legends at Hunters Glen",
  customerAddress: "Thornton, CO 80602",
  workLocation: "Hunters Glen Commons\nThornton, CO 80602",
};

const EST_1042_BILLS: SampleBillSpec[] = [
  {
    id: "inv-dep",
    number: "PR-1031",
    stage: "deposit",
    status: "issued",
    date: "2026-10-06",
    targets: Object.fromEntries(EST_1042_SPECS.map(l => [l.id, 0.25])),
  },
  {
    id: "inv-p1",
    number: "PR-1044",
    stage: "progress",
    status: "issued",
    date: "2026-11-03",
    targets: { turf: 1, grade: 1, main: 0.6, drip: 10 / 26 },
  },
  {
    id: "inv-p2",
    number: "PR-1058",
    stage: "progress",
    status: "issued",
    date: "2026-12-01",
    targets: { main: 1, ctrl: 1, drip: 1, flag: 1200 / 3200 },
  },
  {
    id: "inv-final",
    number: "PR-1066",
    stage: "final",
    status: "issued",
    date: "2026-12-14",
    targets: Object.fromEntries(EST_1042_SPECS.map(l => [l.id, 1])),
  },
];

describe("PB3 progress billing invoice PDF model", () => {
  it("computes Progress 2 (PR-1058) box totals, previous numbers, and drip zones line detail", () => {
    const { ledger, details } = buildSampleProject(EST_1042_BILLS);
    const depInv = ledger.invoices.find(i => i.id === "inv-dep")!;
    const p1Inv = ledger.invoices.find(i => i.id === "inv-p1")!;
    const p2Inv = ledger.invoices.find(i => i.id === "inv-p2")!;

    const model = buildInvoiceDocumentModel(details.get("inv-p2")!, display, "2026-12-15", ledger);
    expect(model.progress).toBeDefined();
    expect(model.progress!.estimateLabel).toBe("Estimate EST-1042 v2");
    expect(model.progress!.projectTitle).toBe("Hunters Glen Commons – Phase 2 Renovation");
    expect(model.progress!.stageLabel).toBe("Progress 2 – work completed through Dec 1, 2026");
    expect(model.progress!.estimateTotalCents).toBe(26_000_000);
    expect(model.progress!.previouslyBilledCents).toBe(depInv.totalCents + p1Inv.totalCents);
    expect(model.progress!.previousNumbers).toEqual(["PR-1031", "PR-1044"]);
    expect(model.progress!.thisInvoiceCents).toBe(p2Inv.totalCents);
    expect(model.progress!.remainingAfterCents).toBe(26_000_000 - depInv.totalCents - p1Inv.totalCents - p2Inv.totalCents);

    const dripLine = model.groups.flatMap(g => g.lines).find(l => l.description === "Drip zones");
    expect(dripLine?.progress).toBe("Complete to date: 26 of 26 zones · previously billed $11,500.00");
    // Authoritative stored amountCents preserved verbatim ($29,900 - $11,500 = $18,400)
    expect(dripLine?.amountCents).toBe(1_840_000);
  });

  it("formats Deposit (PR-1031) with 25% stage label, 'none' prior bills, and per-line deposit wording", () => {
    const { ledger, details } = buildSampleProject(EST_1042_BILLS);
    const model = buildInvoiceDocumentModel(details.get("inv-dep")!, display, "2026-12-15", ledger);
    expect(model.progress!.stageLabel).toBe("Deposit – 25% of the accepted estimate");
    expect(model.progress!.previouslyBilledCents).toBe(0);
    expect(model.progress!.previousNumbers).toEqual([]);
    const allLines = model.groups.flatMap(g => g.lines);
    expect(allLines.length).toBe(10);
    for (const line of allLines) {
      expect(line.progress).toBe("Deposit: 25% of this line");
    }
  });

  it("formats lump-sum lines as percent complete to date", () => {
    const { ledger, details } = buildSampleProject(EST_1042_BILLS);
    const model = buildInvoiceDocumentModel(details.get("inv-p1")!, display, "2026-12-15", ledger);
    expect(model.progress!.stageLabel).toBe("Progress 1 – work completed through Nov 3, 2026");
    const mainLine = model.groups.flatMap(g => g.lines).find(l => l.description.startsWith("Mainline"));
    expect(mainLine?.progress).toBe("Complete to date: 60% · previously billed $12,125.00");
  });

  it("enforces the 'as of this invoice' rule so later invoices do not alter earlier boxes", () => {
    const withoutFinal = buildSampleProject(EST_1042_BILLS.slice(0, 3));
    const withFinal = buildSampleProject(EST_1042_BILLS);

    const p2BeforeFinal = buildInvoiceDocumentModel(withoutFinal.details.get("inv-p2")!, display, "2026-12-15", withoutFinal.ledger);
    const p2AfterFinal = buildInvoiceDocumentModel(withFinal.details.get("inv-p2")!, display, "2026-12-15", withFinal.ledger);
    expect(p2AfterFinal.progress).toEqual(p2BeforeFinal.progress);

    const p1BeforeLater = buildInvoiceDocumentModel(withoutFinal.details.get("inv-p1")!, display, "2026-12-15", withoutFinal.ledger);
    const p1AfterLater = buildInvoiceDocumentModel(withFinal.details.get("inv-p1")!, display, "2026-12-15", withFinal.ledger);
    expect(p1AfterLater.progress).toEqual(p1BeforeLater.progress);
    expect(p1AfterLater.progress!.previousNumbers).toEqual(["PR-1031"]);
  });

  it("excludes voided earlier bills (absent from live ledger) and leaves manual extra lines without progress detail", () => {
    // Simulate PR-1044 voided: only PR-1031 (deposit) and PR-1058 (progress) are live in ledger.
    const { ledger, details } = buildSampleProject([
      EST_1042_BILLS[0],
      { ...EST_1042_BILLS[2], id: "inv-p2-after-void" },
    ]);
    const p2 = details.get("inv-p2-after-void")!;
    p2.lines.push({
      ...p2.lines[0],
      id: "manual-extra",
      sourceType: "manual",
      sourceId: null,
      description: "Extra trenching",
      progressFraction: null,
      progressDoneToDate: null,
      amountCents: 50_000,
    });

    const model = buildInvoiceDocumentModel(p2, display, "2026-12-15", ledger);
    expect(model.progress!.previousNumbers).toEqual(["PR-1031"]);
    expect(model.progress!.previouslyBilledCents).toBe(ledger.invoices[0].totalCents);
    const extraLine = model.groups.flatMap(g => g.lines).find(l => l.description === "Extra trenching");
    expect(extraLine?.progress).toBeUndefined();
  });
});

describe("PB3 progress billing invoice PDF template", () => {
  it("keeps a one-shot (non-progress) invoice byte-identical to its predecessor golden", () => {
    expect(createHash("sha256").update(invoiceDocumentHtml(invoiceFixture(13, false))).digest("hex"))
      .toBe("52eb2c80e00b8362e5f03a0cc8a4a46a5db1defc83074ccc7ff34b11a5f3dd8b");
    expect(createHash("sha256").update(invoiceDocumentHtml(invoiceFixture(13, true))).digest("hex"))
      .toBe("c3aeaa28f3c6dcabd307d49592aef801ea070b27401568a56672b8d819e7f45a");
  });

  it("renders progress box below memo + IC18 photo and above lines, with stage title, discount wording, and stage footnotes", () => {
    const { ledger, details } = buildSampleProject(EST_1042_BILLS);

    // Progress 2 with IC18 memo photo
    const p2Model = buildInvoiceDocumentModel(details.get("inv-p2")!, display, "2026-12-15", ledger);
    p2Model.memoPhoto = {
      caption: "Irrigation manifold completed",
      dataUri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    };
    const p2Html = invoiceDocumentHtml(p2Model);
    const memoIdx = p2Html.indexOf("data-memo-photo");
    const boxIdx = p2Html.indexOf("data-progress-box");
    const tableIdx = p2Html.indexOf("data-pricing");
    expect(memoIdx).toBeGreaterThan(-1);
    expect(boxIdx).toBeGreaterThan(memoIdx);
    expect(tableIdx).toBeGreaterThan(boxIdx);
    expect(p2Html).toContain("<strong>Progress 2 – work completed through Dec 1, 2026</strong>");
    expect(p2Html).toContain("PR-1031, PR-1044");
    expect(p2Html).toContain("Project discount – this invoice's share of the $6,510.00 estimate discount");
    expect(p2Html).toContain("Complete to date: 26 of 26 zones · previously billed $11,500.00");
    expect(p2Html).toContain("Progress invoice: amounts reflect work completed to date on the accepted estimate, less amounts billed on earlier invoices.");

    // Deposit
    const depModel = buildInvoiceDocumentModel(details.get("inv-dep")!, display, "2026-12-15", ledger);
    const depHtml = invoiceDocumentHtml(depModel);
    expect(depHtml).toContain("<strong>Deposit – 25% of the accepted estimate</strong>");
    expect(depHtml).toContain('<span class="progress-sub">none</span>');
    expect(depHtml).toContain("Deposit: 25% of this line");
    expect(depHtml).toContain("Deposit invoice: a share of each line of the accepted estimate, billed before work begins.");

    // Final
    const finalModel = buildInvoiceDocumentModel(details.get("inv-final")!, display, "2026-12-15", ledger);
    const finalHtml = invoiceDocumentHtml(finalModel);
    expect(finalHtml).toContain("<strong>Final – work completed through Dec 14, 2026</strong>");
    expect(finalHtml).toContain("PR-1031, PR-1044, PR-1058");
    expect(finalHtml).toContain("Progress invoice: amounts reflect work completed to date on the accepted estimate, less amounts billed on earlier invoices.");
  });
});

let chromiumUnavailable = false;
try { await chromiumExecutable(); } catch { chromiumUnavailable = true; }
afterAll(closeDocumentBrowser);

describe.skipIf(chromiumUnavailable)("PB3 rendered PDF pagination and single-row progress box", () => {
  it("keeps the 4-column progress box in one row on a crowded first page with memo photo and multi-page lines", async () => {
    const { ledger, details } = buildSampleProject(EST_1042_BILLS);
    const p2 = details.get("inv-p2")!;
    // Make page 1 crowded: long memo + memo photo + 18 lines so pagination pushes lines to page 2.
    const model = buildInvoiceDocumentModel(p2, display, "2026-12-15", ledger);
    model.memo = "Per accepted estimate EST-1042, version 2 (accepted Sep 22, 2026). All irrigation zones have been pressure-tested and hardscape base compacted ahead of winter schedule.";
    model.memoPhoto = {
      caption: "Completed irrigation zones & flagstone base",
      dataUri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    };
    const baseLines = model.groups.flatMap(g => g.lines);
    model.groups = [
      { label: "Irrigation", lines: Array.from({ length: 10 }, (_, i) => ({ ...baseLines[i % baseLines.length], description: `${baseLines[i % baseLines.length].description} (area ${i + 1})` })) },
      { label: "Hardscape", lines: Array.from({ length: 8 }, (_, i) => ({ ...baseLines[i % baseLines.length], description: `Flagstone walkway segment ${i + 1}` })) },
    ];

    const bytes = await renderInvoiceDocument(model);
    const pdf = await PDFDocument.load(bytes);
    const pages = execFileSync("pdftotext", ["-layout", "-", "-"], { input: bytes }).toString().split("\f").filter(t => t.trim());
    expect(pages.length).toBe(pdf.getPageCount());
    expect(pages.length).toBeGreaterThanOrEqual(2);

    const page1 = pages[0];
    // Progress box stays intact on page 1 above the lines table.
    expect(page1).toContain("Progress 2 – work completed through Dec 1, 2026");
    expect(page1).toContain("ESTIMATE TOTAL");
    expect(page1).toContain("PREVIOUSLY BILLED");
    expect(page1).toContain("THIS INVOICE");
    expect(page1).toContain("REMAINING");
    expect(page1).toContain("PR-1031, PR-1044");
    expect(page1.indexOf("ESTIMATE TOTAL")).toBeLessThan(page1.indexOf("DESCRIPTION"));

    // All 4 column headings appear on the same horizontal line in -layout output (single-row grid).
    const headerRow = page1.split("\n").find(line =>
      line.includes("ESTIMATE TOTAL") && line.includes("PREVIOUSLY BILLED") && line.includes("THIS INVOICE"),
    );
    expect(headerRow).toBeDefined();

    // All 4 dollar figures appear on the same horizontal line on page 1.
    const figuresRow = page1.split("\n").find(line => line.includes("$260,000.00") && (line.match(/\$[\d,]+\.\d{2}/g)?.length ?? 0) === 4);
    expect(figuresRow).toBeDefined();

    // Totals, discount wording, and footnote appear together on the final page (reading order).
    const readingOrderPages = execFileSync("pdftotext", ["-", "-"], { input: bytes }).toString().split("\f").filter(t => t.trim());
    const lastPageNormalized = readingOrderPages.at(-1)!.replace(/\s+/g, " ");
    expect(lastPageNormalized).toContain("this invoice's share of the $6,510.00 estimate discount");
    expect(lastPageNormalized).toContain("Progress invoice: amounts reflect work completed to date on the accepted estimate");
  }, 30_000);
});
